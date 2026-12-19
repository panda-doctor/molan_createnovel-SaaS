/**
 * 真实模型盲评（V1.1）。
 *
 * 目的：在同一模型、同一参数、同一黄金案例下，比较 legacy（无画像）与
 * WritingProfile 的输出；展示给评审的 X/Y 顺序按 seed 随机交换，盲评表不含版本标签。
 *
 * 安全护栏：
 *   - 无真实 Key 时默认拒绝运行（--allow-mock 仅用于流水线冒烟，不能作为效果结论）；
 *   - revealKey 单独存放，不写入盲评表；
 *   - AI 盲评裁判只是辅助，不替代人工盲评。
 */
import { createHash } from 'node:crypto';
import { EVAL_TARGET_DEFINITIONS, MIN_TRUSTWORTHY_SAMPLES, type PromptEvalVariant } from './prompt-eval';
import { getGoldenCase } from './prompt-eval-dataset';
import { apiKeyFor, llmTargetFor } from './api-key';
import { callLlm } from './llm';
import { exec, logEvent, now, uid } from './db';
import { logger } from './logger';
import { buildBlindPairJudgePrompt, parseBlindJudge, type BlindJudgeResult } from './eval-judge';

export type BlindEvalTarget = 'chapter' | 'style' | 'pacing';
export const MIN_BLIND_PAIRS = 8;
export const MAX_BLIND_PAIRS = 12;

export interface BlindPair {
  pairId: string;
  optionX: { text: string; chars: number };
  optionY: { text: string; chars: number };
  judge?: BlindJudgeResult | null;
}

export interface BlindRevealEntry {
  pairId: string;
  optionX: 'legacy' | 'profile';
  optionY: 'legacy' | 'profile';
  baselinePromptHash: string;
  candidatePromptHash: string;
  baselineTokens: number;
  candidateTokens: number;
  baselineLatencyMs: number;
  candidateLatencyMs: number;
}

export interface BlindEvalResult {
  caseId: string;
  target: BlindEvalTarget;
  seed: number;
  pairs: BlindPair[];
  revealKey: BlindRevealEntry[];
  variables: Record<string, unknown>;
  warning?: string;
  mock: boolean;
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function clampPairs(value: number): number {
  const n = Math.trunc(Number.isFinite(value) ? value : MIN_BLIND_PAIRS);
  return Math.min(MAX_BLIND_PAIRS, Math.max(1, n));
}

export async function runBlindEvaluation(args: {
  userId: string;
  caseId: string;
  target: BlindEvalTarget;
  pairs?: number;
  seed?: number;
  allowMock?: boolean;
  judge?: boolean;
  actor?: string;
}): Promise<BlindEvalResult> {
  const definition = EVAL_TARGET_DEFINITIONS[args.target];
  if (!definition) throw new Error(`不支持的盲评目标：${args.target}`);
  const testCase = getGoldenCase(args.caseId);
  if (!testCase) throw new Error(`找不到黄金案例：${args.caseId}`);
  const hasRealKey = Boolean(apiKeyFor(args.userId));
  if (!hasRealKey && !args.allowMock) {
    throw new Error('真实模型盲评需要已绑定 API Key 的用户（--user <uid>）；--allow-mock 仅用于流水线冒烟');
  }

  const pairCount = clampPairs(args.pairs ?? MIN_BLIND_PAIRS);
  const seed = Number.isFinite(args.seed) ? Math.trunc(args.seed as number) : 20261219;
  const baseline: PromptEvalVariant = { id: 'legacy', label: 'legacy', profile: null };
  const candidate: PromptEvalVariant = { id: 'profile', label: 'WritingProfile', profile: testCase.writingProfile };
  const baselinePrompt = definition.buildPrompt(testCase, baseline);
  const candidatePrompt = definition.buildPrompt(testCase, candidate);
  const baselinePromptHash = sha256(baselinePrompt);
  const candidatePromptHash = sha256(candidatePrompt);

  const generate = async (variant: PromptEvalVariant, prompt: string) => {
    return callLlm({
      userId: args.userId,
      apiKey: apiKeyFor(args.userId),
      prompt,
      json: definition.json,
      temperature: definition.temperature,
      maxTokens: definition.maxTokens,
      mock: () => definition.mockOutput(testCase, variant),
    });
  };

  const pairs: BlindPair[] = [];
  const revealKey: BlindRevealEntry[] = [];
  let judgeProfile = 0;
  let judgeLegacy = 0;
  let judgeTie = 0;
  let judgeAvailable = 0;

  for (let index = 1; index <= pairCount; index += 1) {
    const pairId = `pair-${String(index).padStart(2, '0')}`;
    const baselineResult = await generate(baseline, baselinePrompt);
    const candidateResult = await generate(candidate, candidatePrompt);
    const xIsProfile = parseInt(sha256(`${seed}:${pairId}`).slice(0, 8), 16) % 2 === 0;
    const optionXText = xIsProfile ? candidateResult.content : baselineResult.content;
    const optionYText = xIsProfile ? baselineResult.content : candidateResult.content;

    let judge: BlindJudgeResult | null = null;
    if (args.judge) {
      try {
        const judgeResult = await callLlm({
          userId: args.userId,
          apiKey: apiKeyFor(args.userId),
          prompt: buildBlindPairJudgePrompt({
            target: args.target,
            caseFocus: testCase.focus,
            rubric: testCase.expected.weights,
            optionX: optionXText,
            optionY: optionYText,
          }),
          json: true,
          temperature: 0.1,
          maxTokens: 1600,
          mock: () => JSON.stringify({
            winner: 'tie', confidence: 50,
            scores: {
              X: { styleConsistency: 60, genreFit: 60, naturalness: 60, engagement: 60 },
              Y: { styleConsistency: 60, genreFit: 60, naturalness: 60, engagement: 60 },
            },
            rationale: '演示模式：仅验证盲评裁判流程，不代表真实评估。',
          }),
        });
        judge = parseBlindJudge(judgeResult.content);
      } catch (error) {
        logger.warn('blind_judge_failed', { pairId, message: (error as Error).message.slice(0, 160) });
      }
    }
    if (judge) {
      judgeAvailable += 1;
      if (judge.winner === 'tie') judgeTie += 1;
      else {
        const winnerIsProfile = (judge.winner === 'X') === xIsProfile;
        if (winnerIsProfile) judgeProfile += 1;
        else judgeLegacy += 1;
      }
    }

    pairs.push({
      pairId,
      optionX: { text: optionXText, chars: optionXText.replace(/\s/g, '').length },
      optionY: { text: optionYText, chars: optionYText.replace(/\s/g, '').length },
      ...(judge ? { judge } : {}),
    });
    revealKey.push({
      pairId,
      optionX: xIsProfile ? 'profile' : 'legacy',
      optionY: xIsProfile ? 'legacy' : 'profile',
      baselinePromptHash,
      candidatePromptHash,
      baselineTokens: baselineResult.promptTokens + baselineResult.completionTokens,
      candidateTokens: candidateResult.promptTokens + candidateResult.completionTokens,
      baselineLatencyMs: baselineResult.latencyMs,
      candidateLatencyMs: candidateResult.latencyMs,
    });
  }

  const warning = pairCount < MIN_BLIND_PAIRS
    ? `配对数 ${pairCount} < ${MIN_BLIND_PAIRS}：仅适合冒烟，不足以形成盲评结论`
    : undefined;
  const variables = {
    mode: 'blind',
    target: args.target,
    caseId: testCase.id,
    datasetId: testCase.datasetId,
    datasetVersion: testCase.datasetVersion,
    genre: testCase.genre,
    subgenre: testCase.subgenre,
    seed,
    pairs: pairCount,
    allowMock: Boolean(args.allowMock),
    mock: !hasRealKey,
    model: hasRealKey ? llmTargetFor(args.userId).model : 'demo',
    baselinePromptHash,
    candidatePromptHash,
    judge: args.judge ? { available: judgeAvailable, profileWins: judgeProfile, legacyWins: judgeLegacy, ties: judgeTie } : null,
  };
  const metrics = {
    pairs: pairCount,
    revealKey,
    avgBaselineTokens: Math.round(revealKey.reduce((sum, item) => sum + item.baselineTokens, 0) / pairCount),
    avgCandidateTokens: Math.round(revealKey.reduce((sum, item) => sum + item.candidateTokens, 0) / pairCount),
    avgBaselineLatencyMs: Math.round(revealKey.reduce((sum, item) => sum + item.baselineLatencyMs, 0) / pairCount),
    avgCandidateLatencyMs: Math.round(revealKey.reduce((sum, item) => sum + item.candidateLatencyMs, 0) / pairCount),
  };

  exec(
    `INSERT INTO prompt_eval_runs (id, user_id, book_id, segment_key, target, case_id, dataset_id,
      baseline_json, candidate_json, variables_json, metrics_json, samples_json, samples_kept, actor, created_at)
     VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, ?, ?)`,
    uid(), args.userId, testCase.id, `blind-${args.target}`, testCase.id, testCase.datasetId,
    JSON.stringify({ variant: 'legacy', promptHash: baselinePromptHash }),
    JSON.stringify({ variant: 'profile', promptHash: candidatePromptHash, profileHash: sha256(JSON.stringify(testCase.writingProfile)) }),
    JSON.stringify(variables), JSON.stringify(metrics), args.actor ?? '', now(),
  );
  logEvent(args.userId, 'blind_eval_done', { caseId: testCase.id, target: args.target, pairs: pairCount, mock: variables.mock });

  return { caseId: testCase.id, target: args.target, seed, pairs, revealKey, variables, warning, mock: Boolean(variables.mock) };
}
