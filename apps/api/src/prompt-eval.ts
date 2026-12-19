/**
 * 提示词 A/B 评测（P3b/c）。
 *
 * 三个必须解决的工程问题，否则评测结论不可信：
 *   1. **单次采样没有意义**：同一提示词跑两次的差异可能大于两版提示词之间的差异。
 *      因此按 N 次采样比较**指标分布**，并在 N<3 时明确告知"不能作为结论"。
 *   2. **可比变量必须被证明相同**：两侧的提示词除被评测的那一段外必须逐字相同，
 *      本模块用"归一化后比对"把它变成硬断言（不通过直接拒绝运行）。
 *   3. **隐私与可回放的权衡**：默认只存指标与哈希，`keepSamples` 才写正文样本。
 *
 * 评测目标 `canon` 的指标是**客观可算的**，不需要 LLM 当裁判：
 *   结构合规率、人物字段完整率、**跨样本姓名重复率**（这正是"多本书内容重复"的直接度量）、
 *   平均主角团人数、耗时。演示模式下生成是 topic 确定性的，因此两侧指标必然相同——
 *   那时评测只能验证流水线本身，不能反映真实模型差异（脚本会提示这一点）。
 */
import {
  CHARACTER_ROLES, assembleWritingProfileBlock, buildBlueprintPrompt, buildCanonPrompt,
  buildChapterPrompt, buildReviewPrompt, buildRewritePrompt, runQc, randomOrientation,
  type ChapterBeat, type Orientation, type WritingProfile,
} from '@novel/engine';
import { createHash } from 'node:crypto';
import { apiKeyFor, llmTargetFor } from './api-key';
import { validateCanon } from './canon';
import { exec, logEvent, many, now, one, uid } from './db';
import { callLlm, extractJson } from './llm';
import { logger } from './logger';
import { mockBlueprint, mockCanon, mockReview } from './mock';
import { platformBlockFor, promptOverrides, reviewRoleText, reviewStructText, segmentBody, segmentDefault, segmentKeys, styleBlockFor } from './prompt-store';
import { getGoldenCase, type GoldenCase } from './prompt-eval-dataset';

/** 低于这个样本数，两侧差异无法与采样噪声区分——脚本会明确警告。 */
export const MIN_TRUSTWORTHY_SAMPLES = 3;
/** 单次评测允许的最大样本数（成本护栏：两侧共 2N 次生成） */
export const MAX_EVAL_SAMPLES = 10;

export interface EvalSide {
  /** 0 表示代码默认值 */
  version: number;
  body: string;
  sha256: string;
}

export interface EvalMetrics {
  samples: number;
  /** 结构校验通过率（canon 硬门） */
  validRate: number;
  /** 主角团平均人数 */
  avgCastSize: number;
  /** 人物档案字段完整率（personality/speech_style/deep_motivation/appearance_signature/growth_arc） */
  fieldFillRate: number;
  /** 角色取值落在词表内的比例 */
  roleVocabRate: number;
  /** 跨样本同名率：同一名字在 ≥2 个独立样本里出现 → 占全部不同姓名的比例（越低越不同质） */
  nameRepeatRate: number;
  /** 出现过的不同姓名总数 */
  distinctNames: number;
  avgChars: number;
  avgLatencyMs: number;
  /** 每轮的校验失败原因（最多留最近 5 条，便于定位是哪一步崩的） */
  failures: string[];
}

export interface EvalRunResult {
  segmentKey: string;
  baseline: EvalSide;
  candidate: EvalSide;
  baselineMetrics: EvalMetrics;
  candidateMetrics: EvalMetrics;
  variables: Record<string, unknown>;
  warning?: string;
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** 侧的定义：version 0 = 代码默认值。 */
export function resolveSide(key: string, version: number): EvalSide {
  if (!segmentKeys().includes(key)) throw new Error(`提示词段 ${key} 不在可覆盖白名单内`);
  const body = version === 0 ? segmentDefault(key) : segmentBody(key, version);
  return { version, body, sha256: sha256(body) };
}

/**
 * 提示词等价性硬断言：两侧提示词除被评测的那一段外必须**逐字相同**。
 * 做法：把各自那一段替换成同一个占位符后比对全文——不同就说明还有别的变量在变，
 * 这样的 A/B 结果无法归因，必须拒绝运行。
 */
export function assertPromptEquivalence(args: {
  segmentKey: string;
  baseline: EvalSide;
  candidate: EvalSide;
  build: (overrides: Record<string, string>) => string;
}): string {
  const overrideField = EVAL_TARGETS[args.segmentKey];
  if (!overrideField) {
    throw new Error(
      `提示词段 ${args.segmentKey} 目前不支持 A/B 评测；可评测的是：${Object.keys(EVAL_TARGETS).join('、')}`,
    );
  }
  // 用各自的真实段文本构建完整提示词，再把那一段替换成同一个标记后比对全文。
  // 这是**非平凡**的检查：如果除被评测段外还有任何一处不同，替换后两串仍然不会相等。
  const marker = '<<SEGMENT-UNDER-EVAL>>';
  const left = args.build({ [overrideField]: args.baseline.body }).replace(args.baseline.body, marker);
  const right = args.build({ [overrideField]: args.candidate.body }).replace(args.candidate.body, marker);
  if (left !== right) {
    throw new Error(
      '拒绝运行：两侧提示词除被评测段外仍存在差异，结果无法归因（说明还有其他变量在变，请先固定它们）',
    );
  }
  return left;
}

export interface EvalTargetBook {
  id: string;
  title: string;
  genre: string;
  platform: string;
  topic: string;
  core_setting: string;
  total_chapters: number;
  volume_size: number;
  words_per_chapter: number;
}

/** 可评测的段 → buildCanonPrompt 的 overrides 字段名（只有参与 canon 生成的段可评） */
export const EVAL_TARGETS: Record<string, 'canonSkeleton' | 'canonRequirements'> = {
  'canon.skeleton': 'canonSkeleton',
  'canon.requirements': 'canonRequirements',
};

/** 用固定输入构建 canon 提示词（两侧共用同一函数，保证除评测段外完全一致） */
export function buildCanonEvalPrompt(
  book: EvalTargetBook, orientation: Orientation, overrideField: string, body: string,
): string {
  return buildCanonPrompt({
    topic: book.topic,
    genre: book.genre,
    platform: book.platform,
    coreSetting: book.core_setting,
    totalChapters: book.total_chapters,
    volumeSize: book.volume_size,
    wordsPerChapter: book.words_per_chapter,
    orientation,
    overrides: { [overrideField]: body },
  });
}

export function metricOf(samples: Array<Record<string, unknown>>, latencies: number[], attempted = samples.length): EvalMetrics {
  let valid = 0;
  let castTotal = 0;
  let fieldFilled = 0;
  let fieldTotal = 0;
  let roleOk = 0;
  let roleSeen = 0;
  let chars = 0;
  const failures: string[] = [];
  const sampleNameSets: Array<Set<string>> = [];

  const FIELDS = ['personality', 'speech_style', 'deep_motivation', 'appearance_signature', 'growth_arc'];

  for (const canon of samples) {
    const check = validateCanon(canon);
    if (check.ok) valid += 1;
    else if (failures.length < 5) failures.push(check.issues.join('；'));

    const team = (canon.protagonist_team as Array<Record<string, unknown>> | undefined) ?? [];
    castTotal += team.length;
    const sampleNames = new Set<string>();
    for (const member of team) {
      const name = String(member.name ?? '').trim();
      if (name) sampleNames.add(name);
      for (const field of FIELDS) {
        fieldTotal += 1;
        const value = member[field];
        const filled = Array.isArray(value) ? value.length > 0 : Boolean(String(value ?? '').trim());
        if (filled) fieldFilled += 1;
      }
      roleSeen += 1;
      if ((CHARACTER_ROLES as readonly string[]).includes(String(member.role ?? '').trim())) roleOk += 1;
    }
    sampleNameSets.push(sampleNames);
    chars += JSON.stringify(canon).length;
  }

  // 跨样本同名率：同一个名字在 ≥2 个独立样本里都出现 = 同质化信号。
  // （旧口径"全部人名里重复出现的占比"会把同一本书内正常的多次出场也算进去。）
  const allDistinct = new Set<string>();
  for (const set of sampleNameSets) for (const name of set) allDistinct.add(name);
  let repeatedAcrossSamples = 0;
  for (const name of allDistinct) {
    if (sampleNameSets.filter((set) => set.has(name)).length >= 2) repeatedAcrossSamples += 1;
  }

  // samples = 请求的样本数；validRate 的分母必须是它。解析失败/空输出的样本不能被踢出分母，
  // 否则 5 个坏 JSON 也能报 100% 合规。
  const attemptedCount = Math.max(0, attempted);
  const parsedCount = samples.length;
  return {
    samples: attemptedCount,
    validRate: attemptedCount ? valid / attemptedCount : 0,
    avgCastSize: parsedCount ? castTotal / parsedCount : 0,
    fieldFillRate: fieldTotal ? fieldFilled / fieldTotal : 0,
    roleVocabRate: roleSeen ? roleOk / roleSeen : 0,
    nameRepeatRate: allDistinct.size ? repeatedAcrossSamples / allDistinct.size : 0,
    distinctNames: allDistinct.size,
    avgChars: parsedCount ? chars / parsedCount : 0,
    avgLatencyMs: latencies.length ? latencies.reduce((sum, item) => sum + item, 0) / latencies.length : 0,
    failures,
  };
}

/** 一侧的 N 次采样：走与生产完全相同的 callLlm 路径（演示模式即 mock）。 */
async function sampleSide(
  userId: string, book: EvalTargetBook, side: EvalSide, sideKey: string, samples: number, orientation: Orientation,
): Promise<{ metrics: EvalMetrics; bodies: string[] }> {
  const collected: Array<Record<string, unknown>> = [];
  const latencies: number[] = [];
  const bodies: string[] = [];

  for (let index = 0; index < samples; index += 1) {
    const overrideField = EVAL_TARGETS[sideKey];
    const prompt = buildCanonEvalPrompt(book, orientation, overrideField, side.body);
    const started = Date.now();
    const result = await callLlm({
      userId,
      apiKey: apiKeyFor(userId),
      prompt,
      json: true,
      temperature: 0.5,
      maxTokens: 8192,
      // 无 Key 时走演示数据：此时两侧生成是 topic 确定性的，指标必然相同——
      // 评测只验证流水线，不反映真实模型差异（脚本会明确提示）
      mock: () => JSON.stringify(mockCanon(book.topic, book.genre)),
    });
    latencies.push(Date.now() - started);
    bodies.push(result.content);
    const parsed = extractJson<Record<string, unknown>>(result.content);
    if (parsed && typeof parsed === 'object') collected.push(parsed);
  }

  return { metrics: metricOf(collected, latencies, samples), bodies };
}

/**
 * 执行一次 A/B 评测并存档。
 * **调用方负责**：成本确认（--confirm-cost）与样本留存开关（keepSamples）。
 */
export async function runPromptEval(args: {
  userId: string;
  book: EvalTargetBook;
  segmentKey: string;
  fromVersion: number;
  toVersion: number;
  samples: number;
  keepSamples?: boolean;
  actor?: string;
}): Promise<EvalRunResult> {
  const samples = Math.min(MAX_EVAL_SAMPLES, Math.max(1, Math.trunc(args.samples)));
  const baseline = resolveSide(args.segmentKey, args.fromVersion);
  const candidate = resolveSide(args.segmentKey, args.toVersion);

  // 硬门：两侧提示词除评测段外必须完全一致，否则拒绝运行
  assertPromptEquivalence({
    segmentKey: args.segmentKey,
    baseline,
    candidate,
    build: (overrides) => buildCanonPrompt({
      topic: args.book.topic,
      genre: args.book.genre,
      platform: args.book.platform,
      coreSetting: args.book.core_setting,
      totalChapters: args.book.total_chapters,
      volumeSize: args.book.volume_size,
      wordsPerChapter: args.book.words_per_chapter,
      overrides: overrides as never,
    }),
  });

  // 取向必须两侧固定成同一个：否则差异可能来自取向而不是被评测的段
  const orientation = randomOrientation();
  const baselineSide = await sampleSide(args.userId, args.book, baseline, args.segmentKey, samples, orientation);
  const candidateSide = await sampleSide(args.userId, args.book, candidate, args.segmentKey, samples, orientation);

  const variables = {
    model: apiKeyFor(args.userId) ? llmTargetFor(args.userId).model : 'demo',
    temperature: 0.5,
    maxTokens: 8192,
    orientation,
    bookId: args.book.id,
    inputSha256: sha256(JSON.stringify([
      args.book.topic, args.book.genre, args.book.platform, args.book.core_setting,
      args.book.total_chapters, args.book.volume_size, args.book.words_per_chapter, orientation,
    ])),
    baselineSha256: baseline.sha256,
    candidateSha256: candidate.sha256,
    samples,
  };

  const warning = samples < MIN_TRUSTWORTHY_SAMPLES
    ? `样本数 ${samples} < ${MIN_TRUSTWORTHY_SAMPLES}：只能判断"是否崩"，不能作为"哪个更好"的结论`
    : undefined;

  exec(
    `INSERT INTO prompt_eval_runs (id, user_id, book_id, segment_key, target, baseline_json, candidate_json,
      variables_json, metrics_json, samples_json, samples_kept, actor, created_at)
     VALUES (?, ?, ?, ?, 'canon', ?, ?, ?, ?, ?, ?, ?, ?)`,
    uid(), args.userId, args.book.id, args.segmentKey,
    JSON.stringify({ version: baseline.version, sha256: baseline.sha256 }),
    JSON.stringify({ version: candidate.version, sha256: candidate.sha256 }),
    JSON.stringify(variables),
    JSON.stringify({ baseline: baselineSide.metrics, candidate: candidateSide.metrics }),
    args.keepSamples ? JSON.stringify({ baseline: baselineSide.bodies, candidate: candidateSide.bodies }) : null,
    args.keepSamples ? 1 : 0,
    args.actor ?? '',
    now(),
  );
  logEvent(args.userId, 'prompt_eval_done', {
    bookId: args.book.id, segmentKey: args.segmentKey,
    from: baseline.version, to: candidate.version, samples, keptSamples: Boolean(args.keepSamples),
  });
  logger.info('prompt_eval_done', {
    segmentKey: args.segmentKey, from: baseline.version, to: candidate.version, samples,
  });

  return { segmentKey: args.segmentKey, baseline, candidate, baselineMetrics: baselineSide.metrics, candidateMetrics: candidateSide.metrics, variables, warning };
}

export interface EvalRunRow {
  id: string;
  segment_key: string;
  baseline_json: string;
  candidate_json: string;
  metrics_json: string;
  samples_kept: number;
  actor: string;
  created_at: string;
}

export function listEvalRuns(bookId: string, limit = 20): EvalRunRow[] {
  return many<EvalRunRow>(
    `SELECT id, segment_key, baseline_json, candidate_json, metrics_json, samples_kept, actor, created_at
     FROM prompt_eval_runs WHERE book_id = ? ORDER BY created_at DESC LIMIT ?`,
    bookId, limit,
  );
}

export interface EvalRunFilter {
  bookId?: string;
  caseId?: string;
  datasetId?: string;
  target?: string;
  limit?: number;
}

/** 按 case / dataset / target 查评测记录（target/blind 评测没有 book_id，旧 listEvalRuns(bookId) 查不到它们）。 */
export function listEvalRunsBy(filter: EvalRunFilter): Array<EvalRunRow & {
  book_id: string | null; target: string; case_id: string | null; dataset_id: string | null;
}> {
  const where: string[] = [];
  const params: unknown[] = [];
  if (filter.bookId) { where.push('book_id = ?'); params.push(filter.bookId); }
  if (filter.caseId) { where.push('case_id = ?'); params.push(filter.caseId); }
  if (filter.datasetId) { where.push('dataset_id = ?'); params.push(filter.datasetId); }
  if (filter.target) { where.push('target = ?'); params.push(filter.target); }
  const rawLimit = filter.limit ?? 20;
  const limit = Math.max(1, Math.min(200, Number.isFinite(rawLimit) ? Math.trunc(rawLimit) : 20));
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  return many(
    `SELECT id, book_id, segment_key, target, case_id, dataset_id, baseline_json, candidate_json, metrics_json,
            samples_kept, actor, created_at
       FROM prompt_eval_runs ${clause} ORDER BY created_at DESC LIMIT ?`,
    ...params, limit,
  );
}

/** 当前某段是否存在可评测的覆盖（用于脚本提前报错，而不是跑一半才发现） */
export function evalTargetExists(key: string, version: number): boolean {
  if (version === 0) return Boolean(segmentKeys().includes(key));
  return Boolean(one<{ version: number }>('SELECT version FROM prompt_segments WHERE key = ? AND version = ?', key, version));
}

/** 供脚本打印成本预估：两侧各 N 次生成，按提示词字符数粗估输入量。 */
export function estimateEvalCost(book: EvalTargetBook, samples: number): { calls: number; promptChars: number } {
  const prompt = buildCanonPrompt({
    topic: book.topic, genre: book.genre, platform: book.platform, coreSetting: book.core_setting,
    totalChapters: book.total_chapters, volumeSize: book.volume_size, wordsPerChapter: book.words_per_chapter,
  });
  return { calls: samples * 2, promptChars: prompt.length * samples * 2 };
}

// ---------------------------------------------------------------------------
// V1.1 通用评测框架：七类目标 + 黄金测试集
// ---------------------------------------------------------------------------

export type PromptEvalTargetId = 'canon' | 'blueprint' | 'chapter' | 'review' | 'rewrite' | 'style' | 'pacing';

export interface PromptEvalVariant {
  id: string;
  label?: string;
  /** undefined = 使用测试集默认画像；null = legacy 无画像 */
  profile?: WritingProfile | null;
  /** 可选：直接替换目标段/额外约束，用于提示词版本 A/B */
  promptOverride?: string;
}

export interface PromptEvalTargetMetrics {
  samples: number;
  successRate: number;
  avgChars: number;
  avgLatencyMs: number;
  metrics: Record<string, number>;
  failures: string[];
}

export interface PromptEvalTargetResult {
  target: PromptEvalTargetId;
  caseId: string;
  baseline: PromptEvalVariant;
  candidate: PromptEvalVariant;
  baselineMetrics: PromptEvalTargetMetrics;
  candidateMetrics: PromptEvalTargetMetrics;
  variables: Record<string, unknown>;
  warning?: string;
}

export interface PromptEvalTargetDefinition {
  target: PromptEvalTargetId;
  label: string;
  description: string;
  json: boolean;
  temperature: number;
  maxTokens: number;
  buildPrompt: (testCase: GoldenCase, variant: PromptEvalVariant) => string;
  mockOutput: (testCase: GoldenCase, variant: PromptEvalVariant) => string;
  metrics: (testCase: GoldenCase, variant: PromptEvalVariant, samples: string[], latencies: number[], failures: string[]) => PromptEvalTargetMetrics;
}

function variantProfile(testCase: GoldenCase, variant: PromptEvalVariant): WritingProfile | null {
  return variant.profile === undefined ? testCase.writingProfile : variant.profile;
}

function variantProfileBlock(testCase: GoldenCase, variant: PromptEvalVariant): string | undefined {
  const profile = variantProfile(testCase, variant);
  return profile ? assembleWritingProfileBlock(profile) : undefined;
}

function chapterTargetWords(wordsPerChapter: number): { min: number; max: number } {
  const base = Math.min(Math.max(wordsPerChapter, 1800), 2600);
  return { min: Math.max(1800, Math.round(base * 0.9)), max: Math.min(2800, Math.round(base * 1.1)) };
}

function canonTextOf(testCase: GoldenCase): string {
  return JSON.stringify(testCase.canon);
}

function castTextOf(testCase: GoldenCase): string {
  return JSON.stringify((testCase.canon.protagonist_team as unknown[] | undefined) ?? []);
}

function redlineOf(testCase: GoldenCase): string {
  const rules = (testCase.canon.invariant_rules as string[] | undefined) ?? [];
  const principles = (testCase.canon.behavior_principles as string[] | undefined) ?? [];
  return [...rules, ...principles].map((line) => `- ${line}`).join('\n');
}

function mainLineOf(testCase: GoldenCase): { goal: string; stages: unknown[] } {
  const main = (testCase.canon.main_line ?? {}) as { overall_goal?: string; stages?: unknown[] };
  return { goal: String(main.overall_goal ?? testCase.bookInput.topic), stages: Array.isArray(main.stages) ? main.stages : [] };
}

function ledgerOf(testCase: GoldenCase): string {
  const worldview = (testCase.canon.worldview ?? {}) as Record<string, unknown>;
  const power = (worldview.power_system ?? {}) as Record<string, string>;
  return [power.acquire, power.redeem, power.cost, power.bottom_line].filter(Boolean).join('；');
}

function mockChapterFor(testCase: GoldenCase, variant: PromptEvalVariant): string {
  const voice = variantProfile(testCase, variant)?.narrative.voice ?? 'default';
  const flavor: Record<string, string> = {
    minimal: '门开了。他停住。雨声压在窗外。她没有回头，只把杯子往前推了推。',
    delicate: '她没有立刻回答，指尖在杯沿停了很久，像是在等一句不会轻易说出口的话。',
    conversational: '“你先别急。”他把文件往桌上一放，“这事不是谁嗓门大谁有理。”',
    restrained: '记录显示时间对不上。他把照片放大，门锁边缘有一道新鲜划痕。',
    lyrical: '檐下雨线未歇，她把旧玉扣在掌心，指腹沿着缺了一角的纹路缓缓摩挲。',
    intense: '他把文件推到桌心：“签字，或者我现在把备份发出去。”',
    cinematic: '风沙掠过城墙，远处第一面黑旗从山脊后升起，旗角指向北门。',
    humorous: '他盯着罚款单看了三秒，认真地把“原因”一栏又读了一遍：“在银行门口演大鹅。”',
    default: testCase.sampleChapter,
  };
  const line = flavor[voice] ?? testCase.sampleChapter;
  return [line, testCase.sampleChapter, line, testCase.sampleChapter].join('\n\n');
}

function textMetrics(testCase: GoldenCase, variant: PromptEvalVariant, samples: string[], latencies: number[], failures: string[]): PromptEvalTargetMetrics {
  const nonEmpty = samples.filter((text) => text.trim().length > 0);
  const profile = variantProfile(testCase, variant);
  const qcPass = nonEmpty.filter((text) => !runQc(text, profile?.narrative.pov === 'first_person' ? { allowFirstPerson: true } : {}).hard).length;
  const words = nonEmpty.map((text) => text.replace(/\s/g, '').length);
  const sentences = nonEmpty.map((text) => text.split(/[。！？!?]/).filter((part) => part.trim()).length);
  const paragraphs = nonEmpty.map((text) => text.split(/\n{2,}/).filter((part) => part.trim()).length);
  const dialogueChars = nonEmpty.map((text) => [...text.matchAll(/“([^”]*)”/g)].reduce((sum, match) => sum + match[1].length, 0));
  const totalChars = Math.max(1, words.reduce((sum, value) => sum + value, 0));
  const totalSentences = Math.max(1, sentences.reduce((sum, value) => sum + value, 0));
  const totalParagraphs = Math.max(1, paragraphs.reduce((sum, value) => sum + value, 0));
  const repeated = nonEmpty.reduce((sum, text) => {
    const normalized = text.replace(/\s/g, '');
    const grams = new Map<string, number>();
    for (let i = 0; i + 20 <= normalized.length; i += 20) {
      const gram = normalized.slice(i, i + 20);
      grams.set(gram, (grams.get(gram) ?? 0) + 1);
    }
    const dup = [...grams.values()].filter((count) => count > 1).reduce((acc, count) => acc + count - 1, 0);
    return sum + dup;
  }, 0);
  const conflictMarkers = nonEmpty.reduce((sum, text) => (
    sum + (text.match(/冲突|对峙|争执|拒绝|威胁|决定|代价|转身|沉默|质疑/g)?.length ?? 0)
  ), 0);
  return {
    samples: samples.length,
    successRate: samples.length ? nonEmpty.length / samples.length : 0,
    avgChars: words.length ? words.reduce((sum, value) => sum + value, 0) / words.length : 0,
    avgLatencyMs: latencies.length ? latencies.reduce((sum, value) => sum + value, 0) / latencies.length : 0,
    metrics: {
      qcPassRate: samples.length ? qcPass / samples.length : 0,
      avgSentenceLength: totalSentences ? totalChars / totalSentences : 0,
      avgParagraphLength: totalParagraphs ? totalChars / totalParagraphs : 0,
      dialogueRatio: totalChars ? dialogueChars.reduce((sum, value) => sum + value, 0) / totalChars : 0,
      repetitionRate: totalChars ? repeated / Math.max(1, Math.ceil(totalChars / 20)) : 0,
      conflictMarkerRate: totalChars ? (conflictMarkers / totalChars) * 1000 : 0,
      questionEndingRate: nonEmpty.length ? nonEmpty.filter((text) => /[?？][”"'』」）)】]*\s*$/.test(text.trim())).length / nonEmpty.length : 0,
    },
    failures,
  };
}

function canonMetrics(testCase: GoldenCase, variant: PromptEvalVariant, samples: string[], latencies: number[], failures: string[]): PromptEvalTargetMetrics {
  const parsed = samples.map((text) => extractJson<Record<string, unknown>>(text)).filter((item): item is Record<string, unknown> => Boolean(item));
  const base = metricOf(parsed, latencies, samples.length);
  return {
    samples: samples.length,
    successRate: samples.length ? parsed.length / samples.length : 0,
    avgChars: base.avgChars,
    avgLatencyMs: base.avgLatencyMs,
    metrics: {
      validRate: base.validRate,
      avgCastSize: base.avgCastSize,
      fieldFillRate: base.fieldFillRate,
      roleVocabRate: base.roleVocabRate,
      nameRepeatRate: base.nameRepeatRate,
      distinctNames: base.distinctNames,
    },
    failures: failures.length ? failures : base.failures,
  };
}

export function blueprintMetrics(testCase: GoldenCase, variant: PromptEvalVariant, samples: string[], latencies: number[], failures: string[]): PromptEvalTargetMetrics {
  let covered = 0;
  let entriesTotal = 0;
  let conflicts = 0;
  let hooks = 0;
  let parsedCount = 0;
  const expectedChapters = Math.min(testCase.bookInput.volumeSize, 5);
  const expectedKeys = Array.from({ length: expectedChapters }, (_, index) => String(index + 1));
  for (const text of samples) {
    const parsed = extractJson<Record<string, unknown>>(text);
    if (!parsed || typeof parsed !== 'object') continue;
    parsedCount += 1;
    const chapters = (parsed.chapters && typeof parsed.chapters === 'object' ? parsed.chapters : {}) as Record<string, Record<string, unknown>>;
    // 只统计"本卷应有的章号"；模型多返回的章不参与（否则 coverage 可 > 100%）
    const entries = expectedKeys
      .map((key) => chapters[key])
      .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object');
    const filled = entries.filter((item) => typeof item.task === 'string' && Boolean(item.relationship_change));
    covered += Math.min(filled.length, expectedChapters);
    entriesTotal += entries.length;
    conflicts += entries.reduce((sum, item) => {
      const level = Number(item.conflict_level ?? 0);
      return sum + (Number.isFinite(level) ? Math.min(4, Math.max(0, level)) : 0);
    }, 0);
    hooks += entries.filter((item) => item.hook != null).length;
  }
  // 分母是"请求的样本数 × 应有章数"：解析失败的样本计 0 覆盖。
  const totalChapters = samples.length * expectedChapters;
  return {
    samples: samples.length,
    successRate: samples.length ? parsedCount / samples.length : 0,
    avgChars: samples.length ? samples.reduce((sum, text) => sum + text.length, 0) / samples.length : 0,
    avgLatencyMs: latencies.length ? latencies.reduce((sum, value) => sum + value, 0) / latencies.length : 0,
    metrics: {
      validJsonRate: samples.length ? parsedCount / samples.length : 0,
      chapterCoverageRate: totalChapters ? covered / totalChapters : 0,
      avgConflictLevel: entriesTotal ? conflicts / entriesTotal : 0,
      hookRate: entriesTotal ? hooks / entriesTotal : 0,
    },
    failures,
  };
}

function reviewMetrics(testCase: GoldenCase, variant: PromptEvalVariant, samples: string[], latencies: number[], failures: string[]): PromptEvalTargetMetrics {
  let parsedCount = 0;
  let pass = 0;
  let issuesTotal = 0;
  let p0Total = 0;
  for (const text of samples) {
    const parsed = extractJson<Record<string, unknown>>(text);
    if (!parsed || typeof parsed !== 'object') continue;
    parsedCount += 1;
    if (parsed.verdict === 'pass') pass += 1;
    const issues = Array.isArray(parsed.issues) ? parsed.issues as Array<Record<string, unknown>> : [];
    issuesTotal += issues.length;
    p0Total += issues.filter((issue) => issue.severity === 'P0').length;
  }
  const count = Math.max(1, samples.length);
  return {
    samples: samples.length,
    successRate: samples.length ? parsedCount / count : 0,
    avgChars: samples.length ? samples.reduce((sum, text) => sum + text.length, 0) / samples.length : 0,
    avgLatencyMs: latencies.length ? latencies.reduce((sum, value) => sum + value, 0) / latencies.length : 0,
    metrics: {
      validJsonRate: parsedCount / count,
      passRate: pass / count,
      avgIssues: issuesTotal / count,
      avgP0: p0Total / count,
    },
    failures,
  };
}

function mockOutputFor(target: PromptEvalTargetId, testCase: GoldenCase, variant: PromptEvalVariant): string {
  switch (target) {
    case 'canon': return JSON.stringify(mockCanon(testCase.bookInput.topic, testCase.bookInput.genre));
    case 'blueprint': return JSON.stringify(mockBlueprint(1, 1, Math.min(testCase.bookInput.volumeSize, 5)));
    case 'review': return JSON.stringify(mockReview());
    case 'chapter':
    case 'rewrite':
    case 'style':
    case 'pacing':
    default:
      return mockChapterFor(testCase, variant);
  }
}

function buildTargetPrompt(target: PromptEvalTargetId, testCase: GoldenCase, variant: PromptEvalVariant): string {
  const book = testCase.bookInput;
  const profile = variantProfile(testCase, variant);
  const block = variantProfileBlock(testCase, variant);
  const words = chapterTargetWords(book.wordsPerChapter);
  const main = mainLineOf(testCase);
  const canonText = canonTextOf(testCase);
  const castText = castTextOf(testCase);
  const redline = redlineOf(testCase);
  const beat = testCase.beat;

  switch (target) {
    case 'canon':
      return buildCanonPrompt({
        topic: book.topic,
        genre: book.genre,
        platform: book.platform,
        coreSetting: book.coreSetting,
        totalChapters: book.totalChapters,
        volumeSize: book.volumeSize,
        wordsPerChapter: book.wordsPerChapter,
        writingProfileBlock: block,
        overrides: variant.promptOverride ? { canonRequirements: variant.promptOverride } : promptOverrides(),
      });
    case 'blueprint':
      return buildBlueprintPrompt({
        bookTitle: book.title,
        volumeIndex: 1,
        startChapter: 1,
        endChapter: Math.min(book.volumeSize, 5),
        chapterCount: Math.min(book.volumeSize, 5),
        mainLineGoal: main.goal,
        stageText: JSON.stringify(main.stages),
        previousVolumeText: testCase.memory.volumeSummaries || undefined,
        ledgerText: ledgerOf(testCase),
        writingProfileBlock: block,
        overrides: {
          ...promptOverrides(),
          ...(variant.promptOverride ? { blueprintRequirements: variant.promptOverride } : {}),
        },
      });
    case 'review':
      return buildReviewPrompt({
        chapterIndex: 1,
        chapterTitle: `第1章 ${testCase.focus}`,
        content: testCase.sampleChapter,
        wordCount: testCase.sampleChapter.replace(/\s/g, '').length,
        chapterTask: testCase.chapterTask,
        volumeTheme: String((testCase.canon.main_line as { overall_goal?: string } | undefined)?.overall_goal ?? book.topic),
        volDoneEvents: testCase.memory.prevSummaries,
        outlineText: `本卷主题：${book.title}\n本章任务：${testCase.chapterTask}`,
        canonText,
        castText,
        prevSummaries: testCase.memory.prevSummaries,
        redlineText: redline,
        roleText: reviewRoleText('standard'),
        structText: reviewStructText('standard'),
        beat,
        recentEndings: testCase.memory.recentEndings,
        characterStatesText: testCase.memory.characterStates,
        writingProfileBlock: block,
      });
    case 'rewrite':
      return buildRewritePrompt({
        chapterIndex: 1,
        previousText: testCase.sampleChapter,
        qcBlock: '【QC】请修复字数与用词硬门。',
        p0Block: '【P0】请修复叙事 P0。',
        reviewIssues: '- 第 1 段：冲突推进不足，需加强人物选择。',
        outlineText: `本卷主题：${book.title}\n本章任务：${testCase.chapterTask}`,
        redlineText: redline,
        targetWords: words,
        beat,
        recentEndings: testCase.memory.recentEndings,
        writingProfileBlock: block,
      });
    case 'chapter':
    case 'style':
    case 'pacing':
    default:
      return buildChapterPrompt({
        bookTitle: book.title,
        chapterIndex: 1,
        chapterTask: testCase.chapterTask,
        volumeTheme: String((testCase.canon.main_line as { overall_goal?: string } | undefined)?.overall_goal ?? book.topic),
        genre: book.genre,
        topic: book.topic,
        canonText,
        castText,
        prevSummaries: testCase.memory.prevSummaries,
        outlineText: `本卷主题：${book.title}\n本章任务：${testCase.chapterTask}`,
        redlineText: redline,
        beat,
        recentEndings: testCase.memory.recentEndings,
        ledgerText: ledgerOf(testCase),
        platformBlock: platformBlockFor(book.platform),
        styleBlock: styleBlockFor('default'),
        volumeSummaries: testCase.memory.volumeSummaries,
        characterStates: testCase.memory.characterStates,
        writingProfileBlock: block,
        pov: profile?.narrative.pov,
        targetWords: words,
      });
  }
}

export const EVAL_TARGET_DEFINITIONS: Record<PromptEvalTargetId, PromptEvalTargetDefinition> = {
  canon: {
    target: 'canon', label: '设定卡', description: '世界观/人物/主线的设定质量',
    json: true, temperature: 0.5, maxTokens: 8192,
    buildPrompt: (testCase, variant) => buildTargetPrompt('canon', testCase, variant),
    mockOutput: (testCase, variant) => mockOutputFor('canon', testCase, variant),
    metrics: canonMetrics,
  },
  blueprint: {
    target: 'blueprint', label: '卷蓝图', description: '卷结构与章节节拍质量',
    json: true, temperature: 0.4, maxTokens: 8192,
    buildPrompt: (testCase, variant) => buildTargetPrompt('blueprint', testCase, variant),
    mockOutput: (testCase, variant) => mockOutputFor('blueprint', testCase, variant),
    metrics: blueprintMetrics,
  },
  chapter: {
    target: 'chapter', label: '正文', description: '正文质量与文风表现',
    json: false, temperature: 0.7, maxTokens: 8192,
    buildPrompt: (testCase, variant) => buildTargetPrompt('chapter', testCase, variant),
    mockOutput: (testCase, variant) => mockOutputFor('chapter', testCase, variant),
    metrics: textMetrics,
  },
  review: {
    target: 'review', label: '审稿', description: '审稿准确性与问题发现',
    json: true, temperature: 0.3, maxTokens: 6000,
    buildPrompt: (testCase, variant) => buildTargetPrompt('review', testCase, variant),
    mockOutput: (testCase, variant) => mockOutputFor('review', testCase, variant),
    metrics: reviewMetrics,
  },
  rewrite: {
    target: 'rewrite', label: '重写', description: '重写效果与质量变化',
    json: false, temperature: 0.7, maxTokens: 8192,
    buildPrompt: (testCase, variant) => buildTargetPrompt('rewrite', testCase, variant),
    mockOutput: (testCase, variant) => mockOutputFor('rewrite', testCase, variant),
    metrics: textMetrics,
  },
  style: {
    target: 'style', label: '语言风格', description: '语言风格表现与差异',
    json: false, temperature: 0.7, maxTokens: 8192,
    buildPrompt: (testCase, variant) => buildTargetPrompt('style', testCase, variant),
    mockOutput: (testCase, variant) => mockOutputFor('style', testCase, variant),
    metrics: textMetrics,
  },
  pacing: {
    target: 'pacing', label: '叙事节奏', description: '节奏适配与信息释放',
    json: false, temperature: 0.7, maxTokens: 8192,
    buildPrompt: (testCase, variant) => buildTargetPrompt('pacing', testCase, variant),
    mockOutput: (testCase, variant) => mockOutputFor('pacing', testCase, variant),
    metrics: textMetrics,
  },
};

/** 估算单次目标评测成本：两侧各 N 次模型调用。 */
export function estimateTargetEvalCost(caseId: string, target: PromptEvalTargetId, samples: number): {
  calls: number; promptChars: number; target: PromptEvalTargetId; caseId: string;
} {
  const testCase = getGoldenCase(caseId);
  if (!testCase) throw new Error(`找不到黄金案例：${caseId}`);
  const def = EVAL_TARGET_DEFINITIONS[target];
  if (!def) throw new Error(`不支持的评测目标：${target}`);
  const prompt = def.buildPrompt(testCase, { id: 'profile', profile: testCase.writingProfile });
  return { calls: samples * 2, promptChars: prompt.length * samples * 2, target, caseId };
}

/**
 * 通用 A/B 评测：按目标构建 Prompt，在同一黄金案例上跑 N 次并写入 prompt_eval_runs。
 * 默认 baseline = legacy（无画像），candidate = 测试集默认 WritingProfile。
 */
export async function runTargetEval(args: {
  userId: string;
  caseId: string;
  target: PromptEvalTargetId;
  baseline?: PromptEvalVariant;
  candidate?: PromptEvalVariant;
  samples: number;
  keepSamples?: boolean;
  actor?: string;
}): Promise<PromptEvalTargetResult> {
  const definition = EVAL_TARGET_DEFINITIONS[args.target];
  if (!definition) throw new Error(`不支持的评测目标：${args.target}`);
  const testCase = getGoldenCase(args.caseId);
  if (!testCase) throw new Error(`找不到黄金案例：${args.caseId}`);

  const baseline: PromptEvalVariant = args.baseline ?? { id: 'legacy', label: 'legacy', profile: null };
  const candidate: PromptEvalVariant = args.candidate ?? { id: 'profile', label: 'WritingProfile', profile: testCase.writingProfile };
  const samples = Math.min(MAX_EVAL_SAMPLES, Math.max(1, Math.trunc(args.samples)));

  // promptOverride 只有 canon/blueprint 的构建器真正消费；其他 target 静默忽略会让人以为改了 prompt
  for (const variant of [baseline, candidate]) {
    if (variant.promptOverride && args.target !== 'canon' && args.target !== 'blueprint') {
      throw new Error(`评测目标 ${args.target} 不支持 promptOverride`);
    }
  }
  // 同 prompt 的 A/B 没有意义：防止（例如）style/pacing 的画像覆盖没生效时仍然照跑并产出"无差异"结论
  if (definition.buildPrompt(testCase, baseline) === definition.buildPrompt(testCase, candidate)) {
    throw new Error('两侧提示词完全相同，评测无意义（请检查 candidate 的 profile 与目标）');
  }

  const runSide = async (variant: PromptEvalVariant): Promise<{ outputs: string[]; latencies: number[]; failures: string[]; promptHash: string }> => {
    const prompt = definition.buildPrompt(testCase, variant);
    const promptHash = sha256(prompt);
    const outputs: string[] = [];
    const latencies: number[] = [];
    const failures: string[] = [];
    for (let index = 0; index < samples; index += 1) {
      const started = Date.now();
      try {
        const result = await callLlm({
          userId: args.userId,
          apiKey: apiKeyFor(args.userId),
          prompt,
          json: definition.json,
          temperature: definition.temperature,
          maxTokens: definition.maxTokens,
          mock: () => definition.mockOutput(testCase, variant),
        });
        outputs.push(result.content);
      } catch (error) {
        outputs.push('');
        failures.push(((error as Error)?.message || '样本生成失败').slice(0, 200));
      } finally {
        latencies.push(Date.now() - started);
      }
    }
    return { outputs, latencies, failures, promptHash };
  };

  const baselineSide = await runSide(baseline);
  const candidateSide = await runSide(candidate);
  const baselineMetrics = definition.metrics(testCase, baseline, baselineSide.outputs, baselineSide.latencies, baselineSide.failures);
  const candidateMetrics = definition.metrics(testCase, candidate, candidateSide.outputs, candidateSide.latencies, candidateSide.failures);

  const variables = {
    target: args.target,
    caseId: testCase.id,
    datasetId: testCase.datasetId,
    datasetVersion: testCase.datasetVersion,
    genre: testCase.genre,
    subgenre: testCase.subgenre,
    profileVersion: testCase.writingProfile.profileVersion,
    profileHash: sha256(JSON.stringify(testCase.writingProfile)),
    model: apiKeyFor(args.userId) ? llmTargetFor(args.userId).model : 'demo',
    temperature: definition.temperature,
    maxTokens: definition.maxTokens,
    samples,
    baselineVariant: baseline.id,
    candidateVariant: candidate.id,
    baselinePromptHash: baselineSide.promptHash,
    candidatePromptHash: candidateSide.promptHash,
    rubricVersion: testCase.expected.rubricVersion,
  };
  const warning = samples < MIN_TRUSTWORTHY_SAMPLES
    ? `样本数 ${samples} < ${MIN_TRUSTWORTHY_SAMPLES}：只能判断"是否崩"，不能作为"哪个更好"的结论`
    : undefined;

  exec(
    `INSERT INTO prompt_eval_runs (id, user_id, book_id, segment_key, target, case_id, dataset_id,
      baseline_json, candidate_json, variables_json, metrics_json, samples_json, samples_kept, actor, created_at)
     VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    uid(), args.userId, testCase.id, args.target, testCase.id, testCase.datasetId,
    JSON.stringify({ variant: baseline.id, promptHash: baselineSide.promptHash, profileHash: sha256(JSON.stringify(variantProfile(testCase, baseline))) }),
    JSON.stringify({ variant: candidate.id, promptHash: candidateSide.promptHash, profileHash: sha256(JSON.stringify(variantProfile(testCase, candidate))) }),
    JSON.stringify(variables),
    JSON.stringify({ baseline: baselineMetrics, candidate: candidateMetrics }),
    args.keepSamples ? JSON.stringify({ baseline: baselineSide.outputs, candidate: candidateSide.outputs }) : null,
    args.keepSamples ? 1 : 0,
    args.actor ?? '',
    now(),
  );
  logEvent(args.userId, 'prompt_target_eval_done', {
    target: args.target, caseId: testCase.id, samples, keptSamples: Boolean(args.keepSamples),
  });
  logger.info('prompt_target_eval_done', { target: args.target, caseId: testCase.id, samples });

  return {
    target: args.target,
    caseId: testCase.id,
    baseline,
    candidate,
    baselineMetrics,
    candidateMetrics,
    variables,
    warning,
  };
}
