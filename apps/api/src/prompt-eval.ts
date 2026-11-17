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
  CHARACTER_ROLES, buildCanonPrompt, randomOrientation, type Orientation,
} from '@novel/engine';
import { createHash } from 'node:crypto';
import { apiKeyFor, llmTargetFor } from './api-key';
import { validateCanon } from './canon';
import { exec, logEvent, many, now, one, uid } from './db';
import { callLlm, extractJson } from './llm';
import { logger } from './logger';
import { mockCanon } from './mock';
import { segmentBody, segmentDefault, segmentKeys } from './prompt-store';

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
  /** 跨样本姓名重复率：N 个样本的全部人名里，重复出现的名字占比（越低越不同质） */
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

function metricOf(samples: Array<Record<string, unknown>>, latencies: number[]): EvalMetrics {
  const allNames: string[] = [];
  let valid = 0;
  let castTotal = 0;
  let fieldFilled = 0;
  let fieldTotal = 0;
  let roleOk = 0;
  let roleSeen = 0;
  let chars = 0;
  const failures: string[] = [];

  const FIELDS = ['personality', 'speech_style', 'deep_motivation', 'appearance_signature', 'growth_arc'];

  for (const canon of samples) {
    const check = validateCanon(canon);
    if (check.ok) valid += 1;
    else if (failures.length < 5) failures.push(check.issues.join('；'));

    const team = (canon.protagonist_team as Array<Record<string, unknown>> | undefined) ?? [];
    castTotal += team.length;
    for (const member of team) {
      const name = String(member.name ?? '').trim();
      if (name) allNames.push(name);
      for (const field of FIELDS) {
        fieldTotal += 1;
        const value = member[field];
        const filled = Array.isArray(value) ? value.length > 0 : Boolean(String(value ?? '').trim());
        if (filled) fieldFilled += 1;
      }
      roleSeen += 1;
      if ((CHARACTER_ROLES as readonly string[]).includes(String(member.role ?? '').trim())) roleOk += 1;
    }
    chars += JSON.stringify(canon).length;
  }

  const unique = new Set(allNames);
  const samplesCount = Math.max(1, samples.length);
  return {
    samples: samples.length,
    validRate: valid / samplesCount,
    avgCastSize: castTotal / samplesCount,
    fieldFillRate: fieldTotal ? fieldFilled / fieldTotal : 0,
    roleVocabRate: roleSeen ? roleOk / roleSeen : 0,
    // 跨样本重复率：重复出现的名字占比。同一名字在多本书里反复出现 = 同质化信号
    nameRepeatRate: allNames.length ? 1 - unique.size / allNames.length : 0,
    distinctNames: unique.size,
    avgChars: chars / samplesCount,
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

  return { metrics: metricOf(collected, latencies), bodies };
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