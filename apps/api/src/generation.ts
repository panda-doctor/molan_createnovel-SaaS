import { EventEmitter } from 'node:events';
import {
  analyzeProse,
  buildBlueprintPrompt,
  buildChapterPrompt,
  buildEndingRepairPrompt,
  buildGenreReviewBlock,
  buildP0Block,
  buildQcBlock,
  buildReviewPrompt,
  buildRewritePrompt,
  buildSummaryPrompt,
  chapterPlanFromBeats,
  decide,
  effectiveGenreProfile,
  endingGuidanceFor,
  formatIssues,
  genreReviewRubricFor,
  inspectDuplicateText,
  inspectEnding,
  parseBeatSheet,
  parseReview,
  parseSummary,
  pickCast,
  projectCanonForPrompt,
  repairBeatSheet,
  runQc,
  type ChapterBeat,
  type EndingIssue,
  type QcReport,
  type ReviewReport,
  type WritingProfile,
} from '@novel/engine';
import { exec, many, now, one, parseJson, uid } from './db';
import { apiKeyFor } from './api-key';
import { AI_LABEL_VERSION } from './ai-label';
import { chapterTargetWords } from './chapter-target';
import { LLM_BUDGETS } from './llm-budgets';
import { refreshStaleWindow } from './memory';
import { enqueueJobDoneMail } from './mail-outbox';
import { markChapterAi, markChapterLog, markJobLogs, reserveNew, reserveRegen } from './quotas';
import { assertContentAllowed, isModerationBlocked } from './moderation';
import { callLlm, classifyLlmError, extractJson } from './llm';
import { logger } from './logger';
import { composeChapter, mockBlueprint, mockCanon, mockReview, mockSummary } from './mock';
import { castFromCanon } from './mock-cast';
import { normalizeBookPolicies } from './book-policies';
import { characterStatesText, compressVolume, previousVolumeHandoff, volumeSummariesText } from './volume-memory';
import { enqueueJob, planRank, removePending } from './job-queue';
import { isCancelled, markCancelled, clearJob } from './job-cancel';
import {
  platformBlockFor, promptOverrides, reviewRoleText, reviewStructText, segmentSnapshot, styleBlockFor,
} from './prompt-store';
import {
  endingOptionsFor, povConstraintFor, profileBlockFor, profileFromRow, profileSnapshotForBook,
  profileTracking, qcOptionsFor,
} from './writing-profile';

// 保持既有 import 路径可用（chapters.ts 等仍从 generation 取 apiKeyFor）
export { apiKeyFor } from './api-key';

/** 失败码 → 任务汇总里的人类可读短语（只用于 message，不替代机器码） */
const FAILURE_LABEL: Record<string, string> = {
  llm_auth: 'API Key 无效',
  llm_budget: '输出预算耗尽',
  llm_truncated: '输出被截断',
  llm_blocked: '内容被模型拦截',
  llm_empty: '模型未返回内容',
  llm_rate_limit: '模型限流',
  llm_timeout: '模型超时',
  blueprint_failed: '卷蓝图生成失败',
  blueprint_incomplete: '卷蓝图不完整',
};

export const jobEvents = new EventEmitter();

/** 同卷蓝图生成 single-flight：同一进程内并发任务只生成一次。 */
const volumeInflight = new Map<string, Promise<VolumeRow>>();

interface BookRow {
  id: string; user_id: string; title: string; genre: string; platform: string; topic: string;
  core_setting: string; total_chapters: number; volume_size: number; words_per_chapter: number;
  canon_json: string | null; volumes_json: string | null; style_preset: string | null;
  policies_json: string | null;
  writing_profile_json?: string | null;
}
interface VolumeRow {
  id: string; book_id: string; volume_index: number; title: string; theme: string;
  cliffhanger: string; chapter_plan: string; chapter_beats: string | null;
  blueprint_source: string; blueprint_error: string | null;
}

export function canonSlim(canon: Record<string, unknown>, profile: { hasPowerSystem: boolean }): string {  const worldview = (canon.worldview ?? {}) as Record<string, unknown>;
  const slim: Record<string, unknown> = {
    overall_goal: (canon.main_line as Record<string, unknown> | undefined)?.overall_goal ?? '',
    invariant_rules: canon.invariant_rules ?? [],
    behavior_principles: canon.behavior_principles ?? [],
    core_rules: worldview.core_rules ?? [],
    tone: worldview.tone ?? {},
  };
  // 现实向连空字段都不能出现：模型看到 power_system 这个键就会尝试补一个系统
  if (profile.hasPowerSystem) slim.power_system = worldview.power_system ?? {};
  return JSON.stringify(slim);
}

function castFor(
  canon: Record<string, unknown>, chapterIndex: number, castPolicy?: unknown, profile?: WritingProfile | null,
): string {
  const heroes = (canon.protagonist_team as Array<Record<string, unknown>> | undefined) ?? [];
  const villains = (canon.antagonist_profiles as Array<Record<string, unknown>> | undefined) ?? [];
  // 画像只做“软校准”：群像节奏至少固定 3 人；言情/现实向不强行每 3 章塞反派。
  // 未配置画像的书直接走原策略，行为与改造前逐字一致。
  let effective = castPolicy as Record<string, unknown> | undefined;
  if (profile) {
    effective = { ...(effective ?? {}) };
    if (profile.narrative.pacing === 'ensemble') {
      effective.always = Math.max(3, Number(effective.always) || 2);
    }
    if (profile.genre.primary === 'romance' || profile.genre.primary === 'real_life') {
      effective.rotateVillainEvery = 0;
    }
  }
  // 注入前按定位排序（主角 → 配角 → 反派 → 路人），避免路人/反派占据每章必注入的席位；
  return JSON.stringify(pickCast(heroes, villains, chapterIndex, effective as never));
}

function redlineFor(canon: Record<string, unknown>): string {
  const rules = (canon.invariant_rules as string[] | undefined) ?? [];
  const principles = (canon.behavior_principles as string[] | undefined) ?? [];
  return [...rules, ...principles].map((line) => `- ${line}`).join('\n');
}

function ledgerFor(canon: Record<string, unknown>, profile: { hasPowerSystem: boolean }): string {
  // 现实向没有力量体系：不注入金手指账本，避免单章被“系统/积分”带跑
  if (!profile.hasPowerSystem) return '';
  const worldview = (canon.worldview ?? {}) as Record<string, unknown>;
  const power = (worldview.power_system ?? {}) as Record<string, string>;
  return [power.acquire, power.redeem, power.cost, power.bottom_line].filter(Boolean).join('；');
}

/**
 * 蓝图是结构化产物：失败必须显式抛出，由任务层收口为 blueprint_failed，
 * 不能像旧版那样静默写占位任务（否则作者会误以为必须逐章手填）。
 */
export class BlueprintError extends Error {
  code: 'blueprint_failed' | 'blueprint_incomplete';

  constructor(code: 'blueprint_failed' | 'blueprint_incomplete', message: string) {
    super(message);
    this.name = 'BlueprintError';
    this.code = code;
  }
}

/** 旧版 mockBlueprint 的占位文案特征，用于识别历史数据、提示作者重新生成。 */
const PLACEHOLDER_PATTERNS = [/^以一次异常事件切入/, /^推进第\d+个调查节点/, /^本卷最高冲突爆发/];

export function isPlaceholderBlueprintPlan(plan: Record<string, string>): boolean {
  const values = Object.values(plan).filter((value) => typeof value === 'string' && value.trim());
  if (!values.length) return false;
  return values.every((value) => PLACEHOLDER_PATTERNS.some((pattern) => pattern.test(value)));
}

interface BlueprintPayload {
  title?: string;
  theme?: string;
  chapters?: Record<string, unknown>;
  volume_cliffhanger?: string;
}

function parseBlueprint(content: string): BlueprintPayload | null {
  return extractJson<BlueprintPayload>(content);
}

/** 逐章检查覆盖：缺章返回 missing，不再用占位任务补齐真实模型的输出。 */
function coverStructuredBlueprint(raw: Record<string, unknown> | undefined, start: number, count: number) {
  const parsed = parseBeatSheet(raw, start, count);
  const hardIssues = [...parsed.hardIssues];
  const canPersist = parsed.missing.length === 0 && hardIssues.length === 0;
  const beats = canPersist ? repairBeatSheet(parsed.beats, start, count) : null;
  return {
    plan: beats ? chapterPlanFromBeats(beats) : {},
    beats,
    missing: parsed.missing,
    hardIssues,
    softIssues: parsed.softIssues,
    issues: [...hardIssues, ...parsed.softIssues],
  };
}

/** 演示模式仍使用字符串任务；不进入结构化校验。 */
function coverLegacyBlueprint(raw: Record<string, unknown> | undefined, start: number, count: number) {
  const plan: Record<string, string> = {};
  const missing: number[] = [];
  for (let index = start; index < start + count; index += 1) {
    const value = raw?.[String(index)];
    if (typeof value === 'string' && value.trim()) plan[String(index)] = value.trim();
    else missing.push(index);
  }
  return { plan, beats: null as Record<string, ChapterBeat> | null, missing, issues: [] as string[] };
}

function persistVolume(input: {
  existing?: VolumeRow;
  book: BookRow;
  volumeIndex: number;
  title: string;
  theme: string;
  cliffhanger: string;
  plan: Record<string, string>;
  beats?: Record<string, ChapterBeat> | null;
  source: string;
}): VolumeRow {
  const planJson = JSON.stringify(input.plan);
  const beatsJson = input.beats ? JSON.stringify(input.beats) : null;
  if (input.existing) {
    exec(
      `UPDATE volumes SET title = ?, theme = ?, cliffhanger = ?, chapter_plan = ?, chapter_beats = ?,
              blueprint_source = ?, blueprint_error = NULL WHERE id = ?`,
      input.title, input.theme, input.cliffhanger, planJson, beatsJson, input.source, input.existing.id,
    );
    return {
      ...input.existing,
      title: input.title, theme: input.theme, cliffhanger: input.cliffhanger,
      chapter_plan: planJson, chapter_beats: beatsJson,
      blueprint_source: input.source, blueprint_error: null,
    };
  }

  const id = uid();
  try {
    exec(
      `INSERT INTO volumes (id, book_id, volume_index, title, theme, cliffhanger, chapter_plan, chapter_beats, status, blueprint_source)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'planned', ?)`,
      id, input.book.id, input.volumeIndex, input.title, input.theme, input.cliffhanger, planJson, beatsJson, input.source,
    );
  } catch (error) {
    // 多实例/极端竞态：另一个任务已经写入同卷，直接读取已有行，而不是把任务炸成 running。
    if (!String((error as Error).message).includes('UNIQUE constraint failed: volumes')) throw error;
    const raced = one<VolumeRow>('SELECT * FROM volumes WHERE book_id = ? AND volume_index = ?', input.book.id, input.volumeIndex);
    if (raced) return raced;
    throw error;
  }
  return one<VolumeRow>('SELECT * FROM volumes WHERE id = ?', id) as VolumeRow;
}

/** 只把当前卷所属的主线阶段交给蓝图模型，避免把全部阶段混在一起。 */
function stageTextForVolume(stages: unknown, volumeIndex: number): string {
  const list = Array.isArray(stages) ? stages : [];
  const current = list.find((stage) => {
    if (!stage || typeof stage !== 'object') return false;
    const range = (stage as { volume_range?: unknown }).volume_range;
    return Array.isArray(range)
      && range.length >= 2
      && volumeIndex >= Number(range[0])
      && volumeIndex <= Number(range[1]);
  });
  return JSON.stringify(current ? [current] : list);
}

/** 取卷定义；并发任务共享同一次蓝图生成，避免同卷双写。 */
export function ensureVolume(
  userId: string, book: BookRow, volumeIndex: number, jobId?: string, profile?: WritingProfile | null,
): Promise<VolumeRow> {
  const key = `${book.id}:${volumeIndex}-${profile?.profileVersion ?? 'legacy'}`;
  const inflight = volumeInflight.get(key);
  if (inflight) return inflight;

  const pending = buildVolume(userId, book, volumeIndex, { jobId, profile }).finally(() => {
    if (volumeInflight.get(key) === pending) volumeInflight.delete(key);
  });
  volumeInflight.set(key, pending);
  return pending;
}

/**
 * 生成卷蓝图。
 * - 真实模型：必须返回覆盖全部章号的合法 JSON，否则抛 BlueprintError；
 * - 演示模式（未绑定 Key）：允许 mock 占位，并标记 blueprint_source=demo；
 * - force=true 时忽略已有计划，用于「重新生成蓝图」。
 */
async function buildVolume(
  userId: string,
  book: BookRow,
  volumeIndex: number,
  options: { jobId?: string; force?: boolean; profile?: WritingProfile | null } = {},
): Promise<VolumeRow> {
  const existing = one<VolumeRow>('SELECT * FROM volumes WHERE book_id = ? AND volume_index = ?', book.id, volumeIndex);
  // 已有卷计划优先：volume 行自己的 chapter_plan 才是权威；不能依赖 volumes_json 的旧 meta，
  // 否则旧书每次重生成都会误触发一次蓝图生成，蓝图失败就把章节任务打挂。
  const existingPlan = parseJson<Record<string, unknown>>(existing?.chapter_plan, {});
  if (!options.force && existing && Object.keys(existingPlan).length > 0) return existing;

  const start = (volumeIndex - 1) * book.volume_size + 1;
  const count = Math.min(book.volume_size, book.total_chapters - start + 1);
  const writingProfile = options.profile !== undefined ? options.profile : profileFromRow(book);
  const genre = effectiveGenreProfile(book.genre, book.topic, writingProfile);
  const canon = parseJson<Record<string, unknown>>(book.canon_json, {});
  const promptCanon = projectCanonForPrompt(canon, genre);
  const mainLine = (promptCanon.main_line ?? {}) as Record<string, unknown>;

  const prompt = buildBlueprintPrompt({
    bookTitle: book.title,
    volumeIndex,
    startChapter: start,
    endChapter: start + count - 1,
    chapterCount: count,
    mainLineGoal: String(mainLine.overall_goal ?? book.topic),
    stageText: stageTextForVolume(mainLine.stages, volumeIndex),
    previousVolumeText: previousVolumeHandoff(book.id, volumeIndex),
    ledgerText: ledgerFor(promptCanon, genre),
    writingProfileBlock: profileBlockFor(writingProfile),
    overrides: promptOverrides(),
  });

  const call = (extra: string) => callLlm({
    userId,
    apiKey: apiKeyFor(userId),
    prompt: extra ? `${prompt}\n\n${extra}` : prompt,
    json: true,
    temperature: 0.4,
    maxTokens: LLM_BUDGETS.blueprint,
    timeoutMs: 180_000,
    jobId: options.jobId,
    mock: () => JSON.stringify(mockBlueprint(volumeIndex, start, count)),
  });

  const persist = (
    payload: BlueprintPayload | null,
    plan: Record<string, string>,
    source: string,
    beats: Record<string, ChapterBeat> | null = null,
  ) => persistVolume({
    existing,
    book,
    volumeIndex,
    title: payload?.title?.trim() || `第${volumeIndex}卷`,
    theme: payload?.theme?.trim() ?? '',
    cliffhanger: payload?.volume_cliffhanger?.trim() ?? '',
    plan,
    beats,
    source,
  });

  try {
    const first = await call('');
    if (first.mock) {
      const demo = mockBlueprint(volumeIndex, start, count);
      const covered = coverLegacyBlueprint(demo.chapters, start, count);
      return persist(
        { title: demo.title, theme: demo.theme, chapters: demo.chapters, volume_cliffhanger: demo.volume_cliffhanger },
        covered.plan,
        'demo',
      );
    }

    let payload = parseBlueprint(first.content);
    if (!payload) {
      // 非法 JSON：带格式约束重试一次（不把半截/夹带解释的内容当成功）
      const retry = await call('【格式】只输出一个合法 JSON 对象；不要 Markdown 代码块，不要任何解释。');
      payload = retry.mock ? null : parseBlueprint(retry.content);
    }
    if (!payload) {
      throw new BlueprintError('blueprint_failed', '卷蓝图 JSON 解析失败（输出可能被截断），请重试或更换模型');
    }

    let covered = coverStructuredBlueprint(payload.chapters, start, count);
    if (covered.missing.length || covered.hardIssues.length) {
      // 只有缺章/核心字段问题才重试；分布问题交给 repairBeatSheet 修复
      const problems = [
        covered.missing.length ? `缺少第 ${covered.missing.join('、')} 章` : '',
        covered.hardIssues.slice(0, 20).join('；'),
      ].filter(Boolean).join('；');
      const retry = await call(
        `【必须修正】${problems}。本次必须输出第 ${start}-${start + count - 1} 章全部条目，并严格遵守【要求】中的结构、关系变化、冲突分布、结尾方式与钩子规则。`,
      );
      const retryPayload = retry.mock ? null : parseBlueprint(retry.content);
      if (!retryPayload) {
        throw new BlueprintError('blueprint_incomplete', `卷蓝图不合格（重试后仍无法解析）：${problems}`);
      }
      payload = retryPayload;
      covered = coverStructuredBlueprint(payload.chapters, start, count);
      if (covered.missing.length || covered.hardIssues.length) {
        throw new BlueprintError(
          'blueprint_incomplete',
          `卷蓝图不合格（重试后仍不通过）：${[
            covered.missing.length ? `缺少第 ${covered.missing.join('、')} 章` : '',
            covered.hardIssues.slice(0, 10).join('；'),
          ].filter(Boolean).join('；')}`,
        );
      }
    }

    if (covered.softIssues.length) {
      logger.warn('blueprint_repaired', {
        bookId: book.id, volumeIndex, issues: covered.softIssues.slice(0, 20),
      });
    }
    return persist(payload, covered.plan, 'llm', covered.beats);
  } catch (error) {
    // 新卷失败也要留服务端痕迹，避免前端只看到网络超时
    logger.warn('blueprint_failed', {
      bookId: book.id,
      volumeIndex,
      code: (error as { code?: string }).code ?? 'unknown',
      message: String((error as Error).message).slice(0, 500),
    });
    // 保留旧计划，只记录失败原因，避免一次失败把可用蓝图清空
    if (existing) {
      exec(
        'UPDATE volumes SET blueprint_error = ? WHERE id = ?',
        String((error as Error).message).slice(0, 500), existing.id,
      );
    }
    throw error;
  }
}

export interface VolumeBlueprintView {
  volumeIndex: number;
  title: string;
  theme: string;
  cliffhanger: string;
  chapterPlan: Record<string, string>;
  blueprintSource: string;
}

/** 强制蓝图生成去重：客户端超时后重复点击不应重复消耗模型。 */
const blueprintForceInflight = new Map<string, Promise<VolumeRow>>();

/** 编辑器「重新生成蓝图」入口：强制重跑；失败时旧计划保留，blueprint_error 记录原因。 */
export async function regenerateVolumeBlueprint(
  userId: string, bookId: string, volumeIndex: number,
): Promise<VolumeBlueprintView> {
  const book = one<BookRow>('SELECT * FROM books WHERE id = ? AND user_id = ?', bookId, userId);
  if (!book) throw new BlueprintError('blueprint_failed', '书籍不存在');
  const key = `${book.id}:${volumeIndex}`;
  const inflight = blueprintForceInflight.get(key);
  let pending = inflight;
  if (!pending) {
    pending = buildVolume(userId, book, volumeIndex, { force: true, profile: profileFromRow(book) }).finally(() => {
      if (blueprintForceInflight.get(key) === pending) blueprintForceInflight.delete(key);
    });
    blueprintForceInflight.set(key, pending);
  }
  const volume = await pending;
  return {
    volumeIndex: volume.volume_index,
    title: volume.title,
    theme: volume.theme,
    cliffhanger: volume.cliffhanger,
    chapterPlan: parseJson<Record<string, string>>(volume.chapter_plan, {}),
    blueprintSource: volume.blueprint_source,
  };
}

/**
 * 整卷任务：chapterIndexes 由路由按「待生成章节 ∩ 当日剩余额度」算好。
 * 额度在入队时记账（reserved），任务失败会释放。
 */
export function enqueueVolume(
  userId: string, bookId: string, volumeIndex: number, chapterIndexes: number[],
): string {
  const active = one<{ id: string }>(
    "SELECT id FROM jobs WHERE book_id = ? AND volume_index = ? AND type = 'volume' AND status IN ('queued','running')",
    bookId, volumeIndex,
  );
  if (active) return active.id;

  const id = uid();
  const snapshot = profileSnapshotForBook(bookId);
  try {
    exec(
      `INSERT INTO jobs (id, user_id, book_id, type, volume_index, status, total, completed, failed, stage, message,
        writing_profile_json, writing_profile_hash, created_at, updated_at)
       VALUES (?, ?, ?, 'volume', ?, 'queued', ?, 0, 0, '排队中', '', ?, ?, ?, ?)`,
      id, userId, bookId, volumeIndex, chapterIndexes.length,
      snapshot?.json ?? null, snapshot?.hash ?? null, now(), now(),
    );
  } catch (error) {
    if (!String((error as Error).message).includes('UNIQUE constraint failed: jobs')) throw error;
    const raced = one<{ id: string }>(
      "SELECT id FROM jobs WHERE book_id = ? AND volume_index = ? AND type = 'volume' AND status IN ('queued','running')",
      bookId, volumeIndex,
    );
    if (raced) return raced.id;
    throw error;
  }
  reserveNew(userId, bookId, chapterIndexes, id);
  // 交给调度器：全局并发上限 + 按方案优先（工作室 > 创作者 > 试用），同书任务串行
  enqueueJob(id, planOfUser(userId), () => runJobSafely(id, () => runVolumeJob(id, chapterIndexes)), bookId);
  return id;
}

/** 任务优先级取用户当前方案；查不到用户时按最低优先级处理（不阻塞、不报错）。 */
function planOfUser(userId: string): number {
  const row = one<{ plan: string }>('SELECT plan FROM users WHERE id = ?', userId);
  return planRank(row?.plan);
}

/**
 * 单章任务：kind='new' 生成新章，kind='regen' 重新生成已存在章节。
 * 与整卷任务分开去重（按 chapter_index），同卷多章可以各自排队。
 */
export function enqueueChapter(
  userId: string, bookId: string, volumeIndex: number, chapterIndex: number, kind: 'new' | 'regen',
): string {
  const active = one<{ id: string }>(
    "SELECT id FROM jobs WHERE book_id = ? AND chapter_index = ? AND type = 'chapter' AND status IN ('queued','running')",
    bookId, chapterIndex,
  );
  if (active) return active.id;

  const id = uid();
  const snapshot = profileSnapshotForBook(bookId);
  try {
    exec(
      `INSERT INTO jobs (id, user_id, book_id, type, volume_index, chapter_index, status, total, completed, failed, stage, message,
        writing_profile_json, writing_profile_hash, created_at, updated_at)
       VALUES (?, ?, ?, 'chapter', ?, ?, 'queued', 1, 0, 0, '排队中', '', ?, ?, ?, ?)`,
      id, userId, bookId, volumeIndex, chapterIndex,
      snapshot?.json ?? null, snapshot?.hash ?? null, now(), now(),
    );
  } catch (error) {
    if (!String((error as Error).message).includes('UNIQUE constraint failed: jobs')) throw error;
    const raced = one<{ id: string }>(
      "SELECT id FROM jobs WHERE book_id = ? AND chapter_index = ? AND type = 'chapter' AND status IN ('queued','running')",
      bookId, chapterIndex,
    );
    if (raced) return raced.id;
    throw error;
  }
  if (kind === 'new') reserveNew(userId, bookId, [chapterIndex], id);
  else reserveRegen(userId, bookId, chapterIndex, id);

  enqueueJob(
    id, planOfUser(userId),
    () => runJobSafely(id, () => runChapterJob(id, kind), chapterIndex),
    bookId,
  );
  return id;
}

export function updateJob(id: string, patch: Record<string, string | number>): void {
  const current = one<{ status: string }>('SELECT status FROM jobs WHERE id = ?', id)?.status;
  if (!current) return;
  // 已进入终态的任务不再接受进度/结果写入，避免取消后被后续代码覆盖
  if (current === 'succeeded' || current === 'failed' || current === 'cancelled') return;
  const keys = Object.keys(patch);
  const sets = keys.map((key) => `${key} = ?`).join(', ');
  exec(`UPDATE jobs SET ${sets}, updated_at = ? WHERE id = ?`, ...keys.map((k) => patch[k]), now(), id);
  const row = one<Record<string, unknown>>('SELECT * FROM jobs WHERE id = ?', id);
  jobEvents.emit(`job:${id}`, row);
}

interface JobFailure {
  chapterIndex: number | null;
  message: string;
  at: string;
  /** 机器可读失败分类，前端据此给可操作提示 */
  code?: string | null;
}

/** 失败原因落库：jobs.failed 只是计数，排障需要知道是哪一章、为什么失败。 */
function appendJobFailure(
  jobId: string, chapterIndex: number | null, message: string, code: string | null = null,
): void {
  const row = one<{ failures: string | null }>('SELECT failures FROM jobs WHERE id = ?', jobId);
  const list = parseJson<JobFailure[]>(row?.failures, []);
  list.push({ chapterIndex, message: message.slice(0, 300), at: now(), code });
  exec('UPDATE jobs SET failures = ?, updated_at = ? WHERE id = ?', JSON.stringify(list.slice(-20)), now(), jobId);
}

/**
 * 任务失败落库：error 保留原始信息用于排障，error_code 给前端做可操作提示。
 * canon 任务的失败分类由调用方传入，章节任务保持原有行为。
 */
export function failJob(
  id: string, message: string, chapterIndex: number | null = null, errorCode: string | null = null,
): void {
  const current = one<{ status: string }>('SELECT status FROM jobs WHERE id = ?', id)?.status;
  // 已取消/已结束的任务不能被迟到的异常改写成 failed
  if (current !== 'queued' && current !== 'running') return;
  appendJobFailure(id, chapterIndex, message, errorCode);
  // 失败即释放额度：reserved 记录不参与后续配额统计
  markJobLogs(id, 'failed');
  exec('UPDATE jobs SET error_code = ? WHERE id = ?', errorCode, id);
  updateJob(id, { status: 'failed', error: message, stage: '失败' });
}

/**
 * 取消任务（P3）：
 *   - 排队中：移出队列，立即 cancelled，释放全部 reserved 额度；
 *   - 运行中：中断在飞请求，立即 cancelled；runner 检测到取消后退出，不再写终态。
 */
export type CancelOutcome = 'not_found' | 'finished' | 'pending' | 'running';

export function cancelJob(jobId: string, userId: string): CancelOutcome {
  const job = one<{ status: string }>(
    'SELECT status FROM jobs WHERE id = ? AND user_id = ?', jobId, userId,
  );
  if (!job) return 'not_found';
  if (job.status !== 'queued' && job.status !== 'running') return 'finished';

  markCancelled(jobId);
  const removed = removePending(jobId);
  // 释放剩余额度；已完成章节的 done 不受影响
  markJobLogs(jobId, 'failed');
  exec(
    `UPDATE jobs SET status = 'cancelled', stage = ?, error_code = 'cancelled', error = ?, updated_at = ?
      WHERE id = ?`,
    removed ? '已取消' : '正在停止', removed ? '用户取消' : '用户取消，正在停止在飞请求', now(), jobId,
  );
  const row = one<Record<string, unknown>>('SELECT * FROM jobs WHERE id = ?', jobId);
  if (row) jobEvents.emit(`job:${jobId}`, row);
  // 排队任务不会经过 runner 的 finally，这里直接清理信号
  if (removed) clearJob(jobId);
  logger.info('job_cancelled', { jobId, removed });
  return removed ? 'pending' : 'running';
}

function errorCodeFor(error: unknown): string {
  // 蓝图/结构化错误自带语义化 code，优先透传
  const custom = (error as { code?: string })?.code;
  if (custom === 'blueprint_failed' || custom === 'blueprint_incomplete' || custom === 'llm_cancelled') {
    return custom;
  }
  const code = classifyLlmError(error);
  // 唯一约束/代码异常不应展示成“模型未知错误”；前端按可重试的内部错误处理。
  return code === 'llm_unknown' ? 'job_internal' : code;
}

/**
 * 所有任务的安全外壳：
 * 任何未捕获异常都必须把任务收口为 failed 并释放额度，
 * 否则 SSE 永远等不到终态，前端会一直显示加载。
 */
async function runJobSafely(
  jobId: string, task: () => Promise<void>, chapterIndex: number | null = null,
): Promise<void> {
  try {
    await task();
  } catch (error) {
    // 取消是预期路径：不写失败明细、不释放第二次额度
    if (isCancelled(jobId)) {
      logger.info('job_cancelled_runner', { jobId });
      return;
    }
    const status = one<{ status: string }>('SELECT status FROM jobs WHERE id = ?', jobId)?.status;
    const message = (error as Error)?.message?.slice(0, 300) || '任务执行失败';
    // 已经 succeeded 的任务不能因为收尾通知/邮件失败被反向改成 failed
    if (status === 'queued' || status === 'running') {
      failJob(jobId, message, chapterIndex, errorCodeFor(error));
    }
    logger.error('job_failed_uncaught', {
      jobId, chapterIndex, errorCode: errorCodeFor(error), message: message.slice(0, 160),
    });
  }
}

async function runVolumeJob(jobId: string, chapterIndexes: number[]): Promise<void> {
  const job = one<{ id: string; user_id: string; book_id: string; volume_index: number; writing_profile_json: string | null }>(
    'SELECT id, user_id, book_id, volume_index, writing_profile_json FROM jobs WHERE id = ?', jobId,
  );
  if (!job) return;
  const profile = profileFromRow(job);

  const book = one<BookRow>('SELECT * FROM books WHERE id = ? AND user_id = ?', job.book_id, job.user_id);
  if (!book) {
    failJob(jobId, '书籍不存在');
    return;
  }

  updateJob(jobId, { status: 'running', total: chapterIndexes.length, stage: '准备卷蓝图' });
  const volume = await ensureVolume(job.user_id, book, job.volume_index, jobId, profile);
  if (isCancelled(jobId)) return;
  const plan = parseJson<Record<string, string>>(volume.chapter_plan, {});

  if (!chapterIndexes.length) {
    // 卷已完整存在时也要补卷摘要，否则下一卷拿不到长程记忆
    await compressVolume(job.user_id, book.id, book.title, job.volume_index).catch(() => false);
    markJobLogs(jobId, 'done');
    updateJob(jobId, { status: 'succeeded', stage: '完成', message: '本卷章节均已存在，已跳过' });
    return;
  }

  let completed = 0;
  let failed = 0;
  let moderationBlocked = false;
  const failureCodes = new Set<string>();
  for (const chapterIndex of chapterIndexes) {
    if (isCancelled(jobId)) return;
    updateJob(jobId, { stage: `第 ${chapterIndex} 章 · 生成正文` });
    let saved = false;
    let failure = '';
    let failureCode: string | null = null;
    try {
      saved = await generateChapter(job.user_id, book, volume, chapterIndex, plan[String(chapterIndex)] ?? '', jobId, profile);
    } catch (error) {
      // 取消导致的中断不是章节失败
      if (isCancelled(jobId)) return;
      failure = (error as Error).message.slice(0, 300);
      failureCode = (error as { code?: string }).code ?? classifyLlmError(error);
      if (isModerationBlocked(error)) moderationBlocked = true;
      logger.error('chapter_failed', { bookId: book.id, chapterIndex, message: failure.slice(0, 160) });
    }
    completed += 1;
    if (saved) {
      markChapterLog(jobId, chapterIndex, 'done');
    } else {
      failed += 1;
      if (failureCode) failureCodes.add(failureCode);
      markChapterLog(jobId, chapterIndex, 'failed');
      appendJobFailure(jobId, chapterIndex, failure || '章节未能落库（可能已被其他任务写入）', failureCode);
    }
    updateJob(jobId, {
      completed,
      failed,
      stage: saved ? `第 ${chapterIndex} 章 · 完成` : `第 ${chapterIndex} 章 · 失败`,
    });
  }

  // 整卷都因审核被阻断时，任务按失败收口，前端据此提示修改设定而不是重试
  if (isCancelled(jobId)) return;
  if (failed > 0 && failed === completed && moderationBlocked) {
    failJob(jobId, '内容未通过审核，已停止本卷生成，请修改设定或蓝图后重试', null, 'moderation_blocked');
    return;
  }

  if (isCancelled(jobId)) return;
  markJobLogs(jobId, 'done');
  const dominantCode = failureCodes.size === 1 ? [...failureCodes][0] : null;
  const failureHint = dominantCode ? `（${FAILURE_LABEL[dominantCode] ?? dominantCode}）` : '';
  updateJob(jobId, {
    status: 'succeeded',
    stage: '完成',
    message: failed ? `本卷完成：${completed} 章，失败 ${failed} 章${failureHint}` : `本卷完成：${completed} 章`,
  });

  // 整卷写完后压缩出卷级概要，供后续卷做长程记忆（跨卷防重演）。
  // 刻意放在收尾之后且捕获全部异常：长程记忆是增强项，失败不能让本卷白跑。
  if (completed > 0) {
    await compressVolume(job.user_id, book.id, book.title, job.volume_index).catch(() => false);
  }
  if (isCancelled(jobId)) return;
  exec(
    'INSERT INTO notifications (id, user_id, kind, title, body, link, read, created_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?)',
    uid(), job.user_id, 'job', '本卷生成完成', `《${book.title}》第${job.volume_index}卷，共 ${completed} 章`,
    `/app/books/${book.id}`, now(),
  );
  enqueueJobDoneMail({
    userId: job.user_id,
    jobId,
    bookTitle: book.title,
    volumeIndex: job.volume_index,
    failed: failed || undefined,
  });
}

async function runChapterJob(jobId: string, kind: 'new' | 'regen'): Promise<void> {
  const job = one<{
    id: string; user_id: string; book_id: string; volume_index: number; chapter_index: number | null;
    writing_profile_json: string | null;
  }>(
    'SELECT id, user_id, book_id, volume_index, chapter_index, writing_profile_json FROM jobs WHERE id = ?', jobId,
  );
  if (!job || job.chapter_index === null) return;
  const profile = profileFromRow(job);

  const book = one<BookRow>('SELECT * FROM books WHERE id = ? AND user_id = ?', job.book_id, job.user_id);
  if (!book) {
    failJob(jobId, '书籍不存在');
    return;
  }

  updateJob(jobId, {
    status: 'running',
    stage: `第 ${job.chapter_index} 章 · ${kind === 'new' ? '生成正文' : '准备重生成'}`,
  });
  if (isCancelled(jobId)) return;
  const volume = await ensureVolume(job.user_id, book, job.volume_index, jobId, profile);
  if (isCancelled(jobId)) return;
  const plan = parseJson<Record<string, string>>(volume.chapter_plan, {});
  const chapterTask = plan[String(job.chapter_index)] ?? '';

  if (kind === 'new') {
    const saved = await generateChapter(job.user_id, book, volume, job.chapter_index, chapterTask, jobId, profile);
    if (!saved) throw new Error('章节已存在，无法重复生成');
  } else {
    await regenerateChapter(job.user_id, book, volume, job.chapter_index, chapterTask, jobId, profile);
  }

  if (isCancelled(jobId)) return;
  markChapterLog(jobId, job.chapter_index, 'done');

  // 单章生成路径也可能补齐整卷：卷已无缺章时异步压缩卷记忆，供下一卷交接
  const volumeStart = (job.volume_index - 1) * book.volume_size + 1;
  const volumeEnd = Math.min(job.volume_index * book.volume_size, book.total_chapters);
  const present = one<{ n: number }>(
    'SELECT COUNT(*) AS n FROM chapters WHERE book_id = ? AND volume_index = ?',
    job.book_id, job.volume_index,
  )?.n ?? 0;
  if (present >= volumeEnd - volumeStart + 1) {
    void compressVolume(job.user_id, book.id, book.title, job.volume_index).catch(() => false);
  }

  updateJob(jobId, {
    status: 'succeeded', completed: 1, stage: '完成',
    message: kind === 'new'
      ? `第 ${job.chapter_index} 章已生成`
      : `第 ${job.chapter_index} 章已重新生成`,
  });
  const savedChapter = one<{ id: string }>(
    'SELECT id FROM chapters WHERE book_id = ? AND chapter_index = ?',
    job.book_id, job.chapter_index,
  );
  const chapterLink = savedChapter ? `/app/chapters/${savedChapter.id}` : `/app/books/${job.book_id}`;
  exec(
    'INSERT INTO notifications (id, user_id, kind, title, body, link, read, created_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?)',
    uid(), job.user_id, 'job',
    kind === 'new' ? '章节已生成' : '章节已重新生成',
    `《${book.title}》第 ${job.chapter_index} 章`, chapterLink, now(),
  );
  enqueueJobDoneMail({
    userId: job.user_id,
    jobId,
    bookTitle: book.title,
    chapterIndex: job.chapter_index ?? undefined,
  });
}

interface ChapterDraft {
  text: string;
  title: string;
  summary: string;
  qc: QcReport;
  review: ReviewReport | null;
  metrics: ReturnType<typeof analyzeProse>;
  rounds: number;
  status: 'generated' | 'needs_review';
  mock: boolean;
  /** 本章实际使用的模型；mock 为 mock */
  model: string;
  /** 本章使用的提示词段指纹与版本（S7 追溯） */
  promptHash: string;
  promptVersions: string;
  /** 本章注入了哪些记忆（JSON 字符串）：供作者查看，也是提示词 A/B 的可比变量 */
  memoryTrace: string;
}

/**
 * 记忆注入痕迹：只记"注入了什么、多长"，不含正文，因此没有隐私面。
 * 用途：① 作者能看到这章参考了什么；② 提示词 A/B 时确认两侧记忆条件一致。
 */
function memoryTraceOf(input: {
  volumeSummaries: string;
  prevSummaries: string;
  canonText: string;
  castText: string;
  outlineText: string;
  redlineText: string;
  characterStates: string;
}): string {
  return JSON.stringify({
    volumeSummaries: input.volumeSummaries ? input.volumeSummaries.split('\n').length : 0,
    recentChapters: input.prevSummaries && input.prevSummaries !== '无' ? input.prevSummaries.split('\n').length : 0,
    characterStates: input.characterStates ? input.characterStates.split('\n').length : 0,
    chars: {
      canon: input.canonText.length,
      cast: input.castText.length,
      previous: input.prevSummaries.length,
      volumeSummaries: input.volumeSummaries.length,
      characterStates: input.characterStates.length,
      outline: input.outlineText.length,
      redline: input.redlineText.length,
    },
  });
}

function chapterBeatFor(volume: VolumeRow, chapterIndex: number): ChapterBeat | null {
  const beats = parseJson<Record<string, ChapterBeat>>(volume.chapter_beats, {});
  const beat = beats[String(chapterIndex)];
  return beat && typeof beat === 'object' && typeof beat.task === 'string' ? beat : null;
}

/** 只取最近 3 章正文结尾，供本章避免同型收束；不注入整章正文。 */
function recentEndingsFor(bookId: string, chapterIndex: number): string[] {
  return many<{ content: string | null }>(
    `SELECT content FROM chapters
      WHERE book_id = ? AND chapter_index < ? AND content IS NOT NULL AND content <> ''
      ORDER BY chapter_index DESC LIMIT 3`,
    bookId, chapterIndex,
  )
    .reverse()
    .map((row) => String(row.content ?? '').trim().slice(-600))
    .filter(Boolean);
}

/** 供“大段复写”检测使用：保留章号和正文，避免只看最后 12 字漏掉整段复制。 */
function recentChapterTextsFor(bookId: string, chapterIndex: number): Array<{ chapterIndex: number; text: string }> {
  return many<{ chapter_index: number; content: string | null }>(
    `SELECT chapter_index, content FROM chapters
      WHERE book_id = ? AND chapter_index < ? AND content IS NOT NULL AND content <> ''
      ORDER BY chapter_index DESC LIMIT 3`,
    bookId, chapterIndex,
  )
    .reverse()
    .map((row) => ({ chapterIndex: row.chapter_index, text: String(row.content ?? '') }));
}

/** 命中硬问题时只重写最后 1–2 段；失败保留原文，不循环。 */
async function repairChapterEnding(args: {
  userId: string; book: BookRow; chapterIndex: number; text: string; jobId: string;
  beat: ChapterBeat | null; recentEndings: string[]; issues: EndingIssue[];
  writingProfileBlock?: string;
}): Promise<string> {
  const { userId, book, chapterIndex, text, jobId, beat, recentEndings, issues } = args;
  const trimmed = text.trimEnd();
  const paragraphs = trimmed.split(/\n{2,}/);
  const selection = paragraphs.length > 1
    ? paragraphs.slice(-3).join('\n\n')
    : trimmed.slice(-600);
  if (!selection.trim()) return text;
  const prefix = trimmed.slice(0, Math.max(0, trimmed.length - selection.length));
  const result = await callLlm({
    userId,
    apiKey: apiKeyFor(userId),
    prompt: buildEndingRepairPrompt({
      bookTitle: book.title,
      chapterIndex,
      selection,
      beat,
      recentEndings,
      issues,
      writingProfileBlock: args.writingProfileBlock,
    }),
    temperature: 0.5,
    maxTokens: LLM_BUDGETS.endingRepair,
    timeoutMs: 120_000,
    jobId,
    chapterIndex,
    mock: () => selection,
  });
  const repaired = result.content.trim();
  if (!repaired) return text;
  return `${prefix}${prefix.trimEnd() ? '\n\n' : ''}${repaired}`;
}

/**
 * 单章生产：细纲 → 正文 → QC → 审稿 → ≤2 轮重写 → 摘要。
 * 只负责产出草稿，落库策略由调用方决定（首次生成 / 重新生成）。
 */
async function produceChapter(
  userId: string, book: BookRow, volume: VolumeRow, chapterIndex: number, chapterTask: string, jobId: string,
  profile?: WritingProfile | null,
): Promise<ChapterDraft> {
  const canon = parseJson<Record<string, unknown>>(book.canon_json, {});
  const writingProfileBlock = profileBlockFor(profile);
  const genreReviewBlock = profile ? buildGenreReviewBlock(profile) : undefined;
  const qcOptions = qcOptionsFor(profile);
  const endingOptions = endingOptionsFor(profile);
  // 书级策略：未配置时全部取默认值，与改造前行为一致
  const policies = normalizeBookPolicies(parseJson(book.policies_json, null));
  const targetWords = chapterTargetWords(book.words_per_chapter);

  // 人工改稿后摘要可能落后于正文：先补齐近 3 章里标记为 stale 的记忆，再拼提示词
  await refreshStaleWindow(book.id, chapterIndex, jobId);

  // 本章实际使用的提示词段版本快照（S7）：随章节落库，便于追溯与分组对比
  const promptSnapshot = segmentSnapshot();

  // 记忆窗口按书可配。注意：SQLite 里 LIMIT 0 表示"不限制"，所以 0 必须显式跳过查询
  const recentLimit = policies.memory.recentChapters;
  const prev = recentLimit > 0
    ? many<{ summary: string; chapter_index: number }>(
      'SELECT summary, chapter_index FROM chapters WHERE book_id = ? AND chapter_index < ? ORDER BY chapter_index DESC LIMIT ?',
      book.id, chapterIndex, recentLimit,
    ).reverse()
    : [];
  const prevSummaries = prev.length
    ? prev.map((row) => `ch${row.chapter_index}：${row.summary}`).join('\n')
    : '无';

  const outlineText = `本卷主题：${volume.theme}\n本章任务：${chapterTask || '按主线推进，制造新的阻力'}`;
  const genreProfile = effectiveGenreProfile(book.genre, book.topic, profile);
  const promptCanon = projectCanonForPrompt(canon, genreProfile);
  const beat = chapterBeatFor(volume, chapterIndex);
  const recentEndings = recentEndingsFor(book.id, chapterIndex);
  const recentChapterTexts = recentChapterTextsFor(book.id, chapterIndex);
  const endingGuidance = beat ? undefined : endingGuidanceFor(chapterIndex, {
    volumeSize: book.volume_size,
    totalChapters: book.total_chapters,
  });
  const chapterOutlineText = beat
    ? `本卷主题：${volume.theme}\n本章任务：${beat.task}`
    : outlineText;
  const firstChapterOfVolume = chapterIndex === (volume.volume_index - 1) * book.volume_size + 1;
  const volumeHandoff = firstChapterOfVolume ? previousVolumeHandoff(book.id, volume.volume_index) : '';
  const canonText = canonSlim(promptCanon, genreProfile);
  const castText = castFor(promptCanon, chapterIndex, policies.cast, profile);
  const redlineText = redlineFor(promptCanon);
  // 跨卷长程记忆只注入「当前卷之前」的卷：重生成本卷章节时不能提前看到本卷结局（R7）
  const volumeText = volumeSummariesText(book.id, volume.volume_index);
  // 人物当前状态（只含与上一卷不同的字段）：缺失时为空串，两处提示词都不产生该段
  const statesText = characterStatesText(book.id, volume.volume_index);
  const memoryTrace = memoryTraceOf({
    volumeSummaries: volumeText, prevSummaries, canonText, castText, outlineText, redlineText,
    characterStates: statesText,
  });
  const prompt = buildChapterPrompt({
    bookTitle: book.title,
    chapterIndex,
    chapterTask: beat?.task ?? chapterTask,
    volumeTheme: volume.theme,
    genre: book.genre,
    topic: book.topic,
    genreProfile,
    beat,
    recentEndings,
    endingGuidance,
    volumeHandoff: volumeHandoff || undefined,
    canonText,
    castText,
    prevSummaries,
    outlineText: chapterOutlineText,
    redlineText,
    ledgerText: ledgerFor(promptCanon, genreProfile),
    platformBlock: platformBlockFor(book.platform),
    // 文风预设：未知/为空时回落到默认块；有覆盖时优先用覆盖文本（历史书行为不变）
    styleBlock: styleBlockFor(book.style_preset),
    // 跨卷长程记忆：没有卷概要时为空串，提示词不产生该段（存量书输出不变）
    volumeSummaries: volumeText,
    // 人物当前状态只列差异；没有状态记录时同样不产生该段
    characterStates: statesText,
    writingProfileBlock,
    pov: profile?.narrative.pov,
    targetWords,
  });

  const key = apiKeyFor(userId);
  const usedMock: boolean[] = [];
  // 演示模式的人名取自这本书的 canon：正文必须与设定卡一致（作者改过名字也要跟着变）
  const demoCast = castFromCanon(canon, book.topic);
  const mainResult = await callLlm({
    userId, apiKey: key, prompt, temperature: 0.7, maxTokens: LLM_BUDGETS.chapter, jobId, chapterIndex,
    mock: () => { usedMock[0] = true; return composeChapter(chapterIndex, demoCast, book.genre); },
  });

  let text = mainResult.content;
  if (!mainResult.mock) {
    const endingIssues = inspectEnding(text, beat, recentEndings, endingOptions);
    let duplicateIssues = inspectDuplicateText(text, recentChapterTexts);
    const repairIssues = [...endingIssues, ...duplicateIssues];
    if (repairIssues.some((issue) => issue.severity === 'hard')) {
      updateJob(jobId, { stage: `第 ${chapterIndex} 章 · 修正结尾` });
      try {
        const repaired = await repairChapterEnding({
          userId, book, chapterIndex, text, jobId, beat, recentEndings, issues: repairIssues,
          writingProfileBlock,
        });
        if (repaired !== text) {
          logger.info('chapter_ending_repaired', {
            bookId: book.id, chapterIndex, issues: repairIssues.map((i) => i.code),
          });
          text = repaired;
        }
      } catch (error) {
        // 普通结尾修复失败可保留原文；大段复写是必须拦下的硬问题，不能静默落库
        if (duplicateIssues.length) throw error;
        logger.warn('chapter_ending_repair_failed', {
          bookId: book.id, chapterIndex, message: String((error as Error).message).slice(0, 200),
        });
      }
      duplicateIssues = inspectDuplicateText(text, recentChapterTexts);
      if (duplicateIssues.length) {
        throw new Error('章节结尾与最近章节大段重复，已阻止落库，请重试');
      }
    }
  }
  let qc: QcReport = runQc(text, qcOptions);
  let report: ReviewReport | null = null;
  let rounds = 0;
  let pass = false;

  for (let round = 0; round <= 2; round += 1) {
    rounds = round + 1;
    const review = await callLlm({
      userId, apiKey: key, temperature: 0.3, maxTokens: LLM_BUDGETS.review, json: true, jobId, chapterIndex,
      prompt: buildReviewPrompt({
        chapterIndex, chapterTitle: '', content: text, wordCount: qc.wordCount,
        chapterTask, volumeTheme: volume.theme,
        volDoneEvents: prevSummaries,
        outlineText, canonText, castText,
        prevSummaries, redlineText,
        roleText: reviewRoleText(policies.review.tone), structText: reviewStructText(policies.review.tone),
        characterStatesText: statesText,
        beat,
        recentEndings,
        volumeHandoff: volumeHandoff || undefined,
        endingGuidance,
        writingProfileBlock,
        genreReviewBlock,
      }),
      mock: () => JSON.stringify(mockReview()),
    });

    report = parseReview(review.content, profile ? genreReviewRubricFor(profile) : undefined);
    const verdict = decide(report, qc);
    pass = verdict.pass;
    if (pass || round === 2) break;

    updateJob(jobId, { stage: `第 ${chapterIndex} 章 · 重写 ${round + 1}` });
    const rewrite = await callLlm({
      userId, apiKey: key, temperature: 0.7, maxTokens: LLM_BUDGETS.rewrite, jobId, chapterIndex,
      prompt: buildRewritePrompt({
        chapterIndex, previousText: text, qcBlock: buildQcBlock(qc), p0Block: buildP0Block(report),
        reviewIssues: formatIssues(report, qc), outlineText: chapterOutlineText, redlineText: redlineFor(promptCanon), targetWords,
        beat,
        recentEndings,
        volumeHandoff: volumeHandoff || undefined,
        endingGuidance,
        writingProfileBlock,
      }),
      mock: () => composeChapter(chapterIndex, demoCast, book.genre),
    });
    text = rewrite.content;
    const rewriteDuplicate = inspectDuplicateText(text, recentChapterTexts);
    if (rewriteDuplicate.length) {
      throw new Error('重写后仍大段复写最近章节，已阻止落库，请重试');
    }
    qc = runQc(text, qcOptions);
  }

  // 最终正文落库前过审：阻断时抛 ModerationBlockedError，由任务层映射为 moderation_blocked
  await assertContentAllowed({ text, scene: 'chapter_output', userId, jobId });

  const summaryResult = await callLlm({
    userId, apiKey: key, temperature: 0.3, maxTokens: LLM_BUDGETS.summary, jobId, chapterIndex,
    prompt: buildSummaryPrompt(text, promptOverrides(), writingProfileBlock),
    mock: () => mockSummary(text, chapterIndex, demoCast),
  });

  const parsedSummary = parseSummary(summaryResult.content, `第${chapterIndex}章`);
  return {
    text,
    title: `第${chapterIndex}章 ${parsedSummary.title}`,
    summary: parsedSummary.summary,
    qc,
    review: report,
    metrics: analyzeProse(text),
    rounds,
    status: pass ? 'generated' : 'needs_review',
    mock: Boolean(usedMock[0]),
    model: mainResult.model,
    promptHash: promptSnapshot.hash,
    promptVersions: JSON.stringify(promptSnapshot.versions),
    memoryTrace,
  };
}

/** 首次生成：写入章节与 v1 版本；命中唯一约束说明已存在，保持既有版本链不变。 */
async function generateChapter(
  userId: string, book: BookRow, volume: VolumeRow, chapterIndex: number, chapterTask: string, jobId: string,
  profile?: WritingProfile | null,
): Promise<boolean> {
  const draft = await produceChapter(userId, book, volume, chapterIndex, chapterTask, jobId, profile);
  const aiModel = draft.mock ? 'demo' : draft.model;
  const tracking = profileTracking(profile);
  exec(
    `INSERT INTO chapters (id, book_id, volume_index, chapter_index, title, content, word_count, summary, status,
      qc_json, review_json, metrics_json, rounds, human_edited, ai_generated, ai_label_version, ai_model,
      prompt_hash, prompt_versions_json, memory_json,
      writing_profile_json, writing_profile_hash, genre_profile_version, style_profile_version,
      pacing_profile_version, assembler_version, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (book_id, chapter_index) DO NOTHING`,
    uid(), book.id, volume.volume_index, chapterIndex,
    draft.title, draft.text, draft.qc.wordCount, draft.summary, draft.status,
    JSON.stringify(draft.qc), JSON.stringify(draft.review ?? {}), JSON.stringify(draft.metrics),
    draft.rounds, AI_LABEL_VERSION, aiModel, draft.promptHash, draft.promptVersions, draft.memoryTrace,
    tracking.json, tracking.hash, tracking.genreVersion, tracking.styleVersion,
    tracking.pacingVersion, tracking.assemblerVersion, now(), now(),
  );

  const saved = one<{ id: string }>('SELECT id FROM chapters WHERE book_id = ? AND chapter_index = ?', book.id, chapterIndex);
  if (!saved) return false;
  markChapterAi(jobId, chapterIndex, aiModel);

  // 首次落库才写 v1；重跑命中 ON CONFLICT 时保持既有版本链不变
  if (!one('SELECT id FROM chapter_versions WHERE chapter_id = ?', saved.id)) {
    exec(
      'INSERT INTO chapter_versions (id, chapter_id, version_no, source, content, word_count, note, created_at) VALUES (?, ?, 1, ?, ?, ?, ?, ?)',
      uid(), saved.id, draft.mock ? 'ai_demo' : 'ai', draft.text, draft.qc.wordCount,
      `AI 初稿 · ${draft.rounds} 轮 · ${draft.status}`, now(),
    );
  }
  return true;
}

/**
 * 单章重新生成：覆盖正文相关字段，并把新正文追加为新版本（source='ai_regenerate'）。
 * 与首次生成的区别是不做 ON CONFLICT 忽略，历史版本链完整保留，可回滚。
 */
export async function regenerateChapter(
  userId: string, book: BookRow, volume: VolumeRow, chapterIndex: number, chapterTask: string, jobId: string,
  profile?: WritingProfile | null,
): Promise<void> {
  const existing = one<{ id: string }>(
    'SELECT id FROM chapters WHERE book_id = ? AND chapter_index = ?', book.id, chapterIndex,
  );
  if (!existing) throw new Error('章节不存在，无法重新生成');

  const draft = await produceChapter(userId, book, volume, chapterIndex, chapterTask, jobId, profile);
  const aiModel = draft.mock ? 'demo' : draft.model;
  const tracking = profileTracking(profile);
  exec(
    `UPDATE chapters SET title = ?, content = ?, word_count = ?, summary = ?, status = ?,
      qc_json = ?, review_json = ?, metrics_json = ?, rounds = ?, human_edited = 0,
      ai_generated = 1, ai_label_version = ?, ai_model = ?,
      prompt_hash = ?, prompt_versions_json = ?, memory_json = ?,
      writing_profile_json = ?, writing_profile_hash = ?, genre_profile_version = ?,
      style_profile_version = ?, pacing_profile_version = ?, assembler_version = ?,
      summary_stale = 0, updated_at = ?
     WHERE id = ?`,
    draft.title, draft.text, draft.qc.wordCount, draft.summary, draft.status,
    JSON.stringify(draft.qc), JSON.stringify(draft.review ?? {}), JSON.stringify(draft.metrics),
    draft.rounds, AI_LABEL_VERSION, aiModel, draft.promptHash, draft.promptVersions, draft.memoryTrace,
    tracking.json, tracking.hash, tracking.genreVersion, tracking.styleVersion,
    tracking.pacingVersion, tracking.assemblerVersion, now(), existing.id,
  );
  markChapterAi(jobId, chapterIndex, aiModel);

  const versionRow = one<{ maxNo: number }>(
    'SELECT COALESCE(MAX(version_no), 0) AS maxNo FROM chapter_versions WHERE chapter_id = ?', existing.id,
  );
  exec(
    'INSERT INTO chapter_versions (id, chapter_id, version_no, source, content, word_count, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    uid(), existing.id, (versionRow?.maxNo ?? 0) + 1, draft.mock ? 'ai_demo_regenerate' : 'ai_regenerate',
    draft.text, draft.qc.wordCount, `AI 重生成 · ${draft.rounds} 轮 · ${draft.status}`, now(),
  );
}

/**
 * 服务重启后的收敛：**能续跑的续跑，不能的才判失败**。
 *
 * 剩余工作的唯一事实源是 `generation_logs` 里状态仍为 reserved 的记录：
 * 已完成的章节被标为 done，天然被排除，所以卷任务能从断点续跑（章节写入本身是幂等的）。
 * 改造前这里把 queued/running 一律判为 interrupted，用户必须手动重触发。
 * canon 任务不写 generation_logs，不在本函数处理，见 `canon.ts#resumeInterruptedCanonJobs`。
 */
export function recoverStaleJobs(): void {
  const message = '服务重启中断，可重新触发（已生成章节会自动跳过）';
  const stale = many<{ id: string; user_id: string; type: string; book_id: string }>(
    // canon 不写 generation_logs，由 canon.ts#resumeInterruptedCanonJobs 单独收敛
    "SELECT id, user_id, type, book_id FROM jobs WHERE status IN ('queued', 'running') AND type <> 'canon'",
  );
  let resumed = 0;
  let failed = 0;

  for (const job of stale) {
    const remaining = many<{ chapter_index: number | null; kind: string }>(
      "SELECT chapter_index, kind FROM generation_logs WHERE job_id = ? AND status = 'reserved' ORDER BY chapter_index ASC",
      job.id,
    ).filter((row) => row.chapter_index !== null);

    if (remaining.length === 0) {
      // 没有剩余工作（或该任务类型没有预留记录）→ 保持原有语义，收敛为失败并释放额度
      appendJobFailure(job.id, null, message);
      markJobLogs(job.id, 'failed');
      exec(
        "UPDATE jobs SET status = 'failed', error = ?, error_code = 'interrupted', stage = '失败', updated_at = ? WHERE id = ?",
        message, now(), job.id,
      );
      failed += 1;
      continue;
    }

    const priority = planOfUser(job.user_id);
    if (job.type === 'volume') {
      const indexes = remaining.map((row) => row.chapter_index as number);
      updateJob(job.id, {
        status: 'queued', total: indexes.length, completed: 0, failed: 0, stage: '排队中（重启后续跑）',
      });
      enqueueJob(
        job.id, priority,
        () => runJobSafely(job.id, () => runVolumeJob(job.id, indexes)),
        job.book_id,
      );
    } else {
      const kind = remaining[0].kind === 'regen' ? 'regen' : 'new';
      updateJob(job.id, { status: 'queued', stage: '排队中（重启后续跑）' });
      enqueueJob(
        job.id, priority,
        () => runJobSafely(job.id, () => runChapterJob(job.id, kind), remaining[0].chapter_index),
        job.book_id,
      );
    }
    resumed += 1;
  }

  if (stale.length) logger.warn('stale_jobs_recovered', { total: stale.length, resumed, failed });
}
