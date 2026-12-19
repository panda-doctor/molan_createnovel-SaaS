import {
  buildCanonPrompt, effectiveGenreProfile, findSystemLeak, PLATFORM_BLOCKS, powerSystemFilled,
  randomOrientation, type GenreProfile,
} from '@novel/engine';
import { exec, logEvent, many, now, one, uid } from './db';
import { apiKeyFor } from './api-key';
import { callLlm, classifyLlmError, extractJson, type LlmFailureCode } from './llm';
import { failJob, updateJob } from './generation';
import { enqueueJob, planRank } from './job-queue';
import { LLM_BUDGETS } from './llm-budgets';
import { isCancelled } from './job-cancel';
import { assertContentAllowed, isModerationBlocked } from './moderation';
import { logger } from './logger';
import { promptOverrides } from './prompt-store';
import { mockCanon } from './mock';
import { profileBlockFor, profileFromRow, profileSnapshotForBook } from './writing-profile';

/**
 * 设定卡（canon）异步任务。
 * 建书与生成拆开：POST /books 只落草稿，POST /books/:id/plan 只负责入队，
 * 前端通过 SSE（或轮询兜底）跟进度，任务成功后再拉取书籍，避免长连接失败即丢结果。
 */

/** canon_ready 只出现在 409 响应里，不会写进 jobs.error_code。 */
export type CanonErrorCode = LlmFailureCode | 'canon_invalid' | 'book_missing' | 'canon_ready' | 'interrupted' | 'moderation_blocked' | 'job_internal';

export interface CanonValidation {
  ok: boolean;
  issues: string[];
}

interface BookRow {
  id: string; user_id: string; title: string; genre: string; platform: string; topic: string;
  core_setting: string; status: string; total_chapters: number; volume_size: number;
  words_per_chapter: number; canon_json: string | null;
}

export interface CanonEnqueueResult {
  jobId: string;
  reused: boolean;
}

export interface CanonJobView {
  id: string;
  type: 'canon';
  status: 'queued' | 'running' | 'succeeded' | 'failed';
  stage: string;
  message: string;
  errorCode: CanonErrorCode | null;
  updatedAt: string;
}

/** 结构与 PATCH /books/:id/canon 的校验口径保持一致，避免两处判定漂移。 */
export function validateCanon(canon: unknown, profile?: GenreProfile): CanonValidation {
  const value = (canon ?? {}) as Record<string, unknown>;
  const heroes = Array.isArray(value.protagonist_team) ? value.protagonist_team : [];
  const rules = Array.isArray(value.invariant_rules) ? value.invariant_rules : [];
  const issues: string[] = [];
  if (!value.worldview) issues.push('缺少世界观');
  if (!value.main_line) issues.push('缺少主线');
  if (heroes.length < 2) issues.push('主角团至少 2 人');
  if (rules.length < 3) issues.push('铁律至少 3 条');
  if (profile && profile.engine !== 'system') {
    // 现实向不允许力量体系；幻想向可以有力量，但不允许游戏化系统面板/任务/积分。
    if (!profile.hasPowerSystem && powerSystemFilled(value)) {
      issues.push('现实向题材不应包含力量/能力体系');
    }
    if (findSystemLeak(value)) {
      issues.push(profile.hasPowerSystem
        ? '幻想向题材不应出现系统面板/任务/积分/签到'
        : '现实向题材不应出现系统/金手指/积分/签到');
    }
  }
  return { ok: issues.length === 0, issues };
}

/**
 * 模型产出结构不合格时，把它保留成「草稿」而不是丢弃。
 * 作者据此在新建页补齐人物（补到 ≥2 人）后走 PATCH /books/:id/canon 保存，
 * 不必再付一次模型调用 —— 单次生成失败不再是死胡同。
 * 只写 canon_draft_json、不动 canon_json：后者为空仍是「设定卡未建立」的唯一判据，
 * 因此 draft-cleanup 的 24 小时兜底清理口径不变。
 */
export function salvageCanonDraft(bookId: string, canon: unknown): void {
  try {
    exec(
      'UPDATE books SET canon_draft_json = ?, updated_at = ? WHERE id = ?',
      JSON.stringify(canon ?? {}), now(), bookId,
    );
  } catch (error) {
    // 草稿只是补救手段，落库失败不能掩盖真正的失败原因
    logger.warn('canon_draft_save_failed', { bookId, message: (error as Error).message.slice(0, 160) });
  }
}

/** 生成占位卷结构：明细蓝图在首次触发某一卷时再补写。 */
export function buildVolumes(totalChapters: number, volumeSize: number): { volumes: Array<Record<string, unknown>> } {
  const size = Math.max(1, volumeSize);
  const totalVolumes = Math.max(1, Math.ceil(totalChapters / size));
  return {
    volumes: Array.from({ length: totalVolumes }, (_, index) => ({
      volume_index: index + 1,
      title: `第${index + 1}卷`,
      chapter_plan: {},
    })),
  };
}

class CanonJobError extends Error {
  code: CanonErrorCode;

  constructor(code: CanonErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

/**
 * 阶段快照：canon 没有章号，不能借 `generation_logs.chapter_index` 记录进度，
 * 改用 `jobs.resume_state` 存 `{ phase }`，重启时能看出任务死在哪一步。
 */
function phasePatch(phase: string, stage: string): Record<string, string> {
  return { stage, resume_state: JSON.stringify({ phase }) };
}

function canonErrorCode(error: unknown): CanonErrorCode {
  const code = classifyLlmError(error);
  return code === 'llm_unknown' ? 'job_internal' : code;
}

/**
 * canon 任务的安全外壳：入队执行后也必须兜住未捕获异常，
 * 否则任务会永远停在 queued/running（看门狗只处理 running）。
 */
function runCanonSafely(jobId: string): () => Promise<void> {
  return async () => {
    try {
      await runCanonJob(jobId);
    } catch (error) {
      const status = one<{ status: string }>('SELECT status FROM jobs WHERE id = ?', jobId)?.status;
      if (status === 'queued' || status === 'running') {
        failJob(jobId, ((error as Error)?.message || '设定卡任务异常').slice(0, 300), null, canonErrorCode(error));
      }
      logger.error('canon_job_crashed', { jobId, message: (error as Error).message.slice(0, 200) });
    }
  };
}

function findActiveCanonJob(bookId: string): { id: string } | undefined {
  return one<{ id: string }>(
    "SELECT id FROM jobs WHERE book_id = ? AND volume_index = 0 AND type = 'canon' AND status IN ('queued','running')",
    bookId,
  );
}

/** 书最近的 canon 任务：刷新页面后据此恢复「排队中/生成中/失败」状态。 */
export function latestCanonJob(bookId: string): CanonJobView | null {
  const row = one<{
    id: string; status: string; stage: string; message: string; error_code: string | null; updated_at: string;
  }>(
    "SELECT id, status, stage, message, error_code, updated_at FROM jobs WHERE book_id = ? AND type = 'canon' ORDER BY created_at DESC LIMIT 1",
    bookId,
  );
  if (!row) return null;
  return {
    id: row.id,
    type: 'canon',
    status: row.status as CanonJobView['status'],
    stage: row.stage,
    message: row.message,
    errorCode: (row.error_code as CanonErrorCode | null) ?? null,
    updatedAt: row.updated_at,
  };
}

/**
 * 入队 canon 任务。同一本书的活跃 job 会被复用，重复点击不会消耗额外模型调用。
 * canon 已存在的书直接抛 canon_ready，由路由映射成 409。
 */
export function enqueueCanon(userId: string, bookId: string): CanonEnqueueResult {
  const book = one<BookRow>('SELECT * FROM books WHERE id = ? AND user_id = ?', bookId, userId);
  if (!book) throw new CanonJobError('book_missing', '书籍不存在');
  if (book.canon_json) throw new CanonJobError('canon_ready', '设定卡已存在，无需重复生成');

  const active = findActiveCanonJob(bookId);
  if (active) return { jobId: active.id, reused: true };

  const id = uid();
  const snapshot = profileSnapshotForBook(bookId);
  try {
    exec(
      `INSERT INTO jobs (id, user_id, book_id, type, volume_index, status, total, completed, failed, stage, message,
        writing_profile_json, writing_profile_hash, created_at, updated_at)
       VALUES (?, ?, ?, 'canon', 0, 'queued', 1, 0, 0, '排队中', '', ?, ?, ?, ?)`,
      id, userId, bookId, snapshot?.json ?? null, snapshot?.hash ?? null, now(), now(),
    );
  } catch (error) {
    // 并发点击时唯一索引兜底：返回已经入队的那一个任务
    const existing = findActiveCanonJob(bookId);
    if (existing) return { jobId: existing.id, reused: true };
    throw error;
  }

  logEvent(userId, 'canon_job_enqueued', { bookId, jobId: id });
  // 走统一调度器：受 MAX_CONCURRENT_JOBS 限制、按方案优先级排队、重启可续跑（R3）
  const plan = one<{ plan: string }>('SELECT plan FROM users WHERE id = ?', userId)?.plan;
  enqueueJob(id, planRank(plan), runCanonSafely(id), bookId);
  return { jobId: id, reused: false };
}

/** 执行 canon 任务：阶段推进 → 调模型 → 校验 → 落库；失败保留草稿并写失败码。 */
export async function runCanonJob(jobId: string): Promise<void> {
  const job = one<{ id: string; user_id: string; book_id: string; writing_profile_json: string | null }>(
    'SELECT id, user_id, book_id, writing_profile_json FROM jobs WHERE id = ?', jobId,
  );
  if (!job) return;
  const writingProfile = profileFromRow(job);

  const book = one<BookRow>('SELECT * FROM books WHERE id = ? AND user_id = ?', job.book_id, job.user_id);
  if (!book) {
    failJob(jobId, '书籍不存在或已被删除', null, 'book_missing');
    return;
  }
  if (book.canon_json) {
    updateJob(jobId, { status: 'succeeded', stage: '完成', message: '设定卡已存在，已跳过' });
    return;
  }
  if (isCancelled(jobId)) return;

  try {
    updateJob(jobId, { status: 'running', ...phasePatch('prepared', '准备提示词') });
    // 每次生成随机挑一条人设取向：降低跨书同质化（取向会随 canon 一起落库，便于追溯）
    const orientation = randomOrientation();
    const profile = effectiveGenreProfile(book.genre, book.topic, writingProfile);
    const prompt = buildCanonPrompt({
      topic: book.topic,
      genre: book.genre,
      platform: PLATFORM_BLOCKS[book.platform] ? book.platform : 'generic',
      coreSetting: book.core_setting,
      totalChapters: book.total_chapters,
      volumeSize: book.volume_size,
      wordsPerChapter: book.words_per_chapter,
      orientation,
      writingProfileBlock: profileBlockFor(writingProfile),
      genreProfile: profile,
      overrides: promptOverrides(),
    });

    updateJob(jobId, phasePatch('generating', '生成设定卡'));
    const result = await callLlm({
      userId: job.user_id,
      apiKey: apiKeyFor(job.user_id),
      prompt,
      json: true,
      temperature: 0.5,
      maxTokens: LLM_BUDGETS.canon,
      timeoutMs: 180_000,
      jobId,
      mock: () => JSON.stringify(mockCanon(book.topic, book.genre)),
    });

    if (isCancelled(jobId)) return;
    updateJob(jobId, phasePatch('generated', '校验结构'));
    const canon = extractJson<Record<string, unknown>>(result.content);
    // 记录本次取向：作者能在「JSON 高级」里看到，也解释了不同书的人设为何不同
    if (canon && typeof canon === 'object') canon.orientation = orientation;
    const validation = validateCanon(canon, profile);
    if (!validation.ok) {
      // 保留半成品：作者可以在新建页直接补齐人物后保存，不必重掷模型
      salvageCanonDraft(book.id, canon);
      throw new CanonJobError(
        'canon_invalid',
        `设定卡结构不完整（${validation.issues.join('、')}），可手动补齐后保存，或重试生成`,
      );
    }

    // canon 会注入每一章，输出必须过审后再落库
    await assertContentAllowed({
      text: JSON.stringify(canon),
      scene: 'canon_output',
      userId: job.user_id,
      jobId: job.id,
    });

    updateJob(jobId, phasePatch('persisting', '写入卷结构'));
    const volumes = buildVolumes(book.total_chapters, book.volume_size);
    exec(
      "UPDATE books SET canon_json = ?, volumes_json = ?, canon_draft_json = NULL, status = 'ready', updated_at = ? WHERE id = ?",
      JSON.stringify(canon), JSON.stringify(volumes), now(), book.id,
    );
    updateJob(jobId, {
      status: 'succeeded',
      stage: '完成',
      message: `设定卡已建立，共 ${volumes.volumes.length} 卷`,
    });
    logEvent(job.user_id, 'canon_ready', {
      bookId: book.id, mock: result.mock, volumes: volumes.volumes.length, async: true,
    });
  } catch (error) {
    const code = error instanceof CanonJobError
      ? error.code
      : isModerationBlocked(error)
        ? 'moderation_blocked'
        : classifyLlmError(error);
    const message = ((error as Error)?.message || '设定卡生成失败').slice(0, 300);
    logger.warn('canon_job_failed', { jobId, bookId: book.id, code });
    // 书保持 planning，不自动删除：作者可以重试、返回修改或主动删除
    failJob(jobId, message, null, code);
  }
}

/**
 * 重启续跑（R3）：canon 不写 `generation_logs`（不占章节额度），
 * `recoverStaleJobs` 会跳过 canon，由这里单独收敛：
 *   - 书已删除 → failed / book_missing
 *   - canon 已落库 → succeeded（崩溃发生在"写完 canon、还没标记完成"的窗口）
 *   - 其余 → 重新入队，从头跑一次（canon 的唯一副作用是最后一次性写入，重跑幂等）
 */
export function resumeInterruptedCanonJobs(): void {
  const stale = many<{ id: string; user_id: string; book_id: string; stage: string; resume_state: string | null }>(
    "SELECT id, user_id, book_id, stage, resume_state FROM jobs WHERE type = 'canon' AND status IN ('queued', 'running')",
  );
  if (!stale.length) return;

  let resumed = 0;
  let settled = 0;
  let failed = 0;
  for (const job of stale) {
    const book = one<{ canon_json: string | null }>('SELECT canon_json FROM books WHERE id = ?', job.book_id);
    if (!book) {
      failJob(job.id, '书籍不存在或已被删除', null, 'book_missing');
      failed += 1;
      continue;
    }
    if (book.canon_json) {
      updateJob(job.id, { status: 'succeeded', stage: '完成', message: '重启后收敛：设定卡已存在' });
      settled += 1;
      continue;
    }

    updateJob(job.id, { status: 'queued', ...phasePatch('requeued', '排队中（重启后续跑）') });
    const plan = one<{ plan: string }>('SELECT plan FROM users WHERE id = ?', job.user_id)?.plan;
    enqueueJob(job.id, planRank(plan), runCanonSafely(job.id), job.book_id);
    logger.warn('canon_job_resumed', {
      jobId: job.id, bookId: job.book_id, stage: job.stage, resumeState: job.resume_state,
    });
    resumed += 1;
  }
  logger.warn('canon_jobs_recovered', { total: stale.length, resumed, settled, failed });
}
