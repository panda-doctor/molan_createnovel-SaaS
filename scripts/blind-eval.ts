/**
 * 真实模型盲评 CLI（V1.1）。
 *
 *   npm run eval:blind -- --case modern-romance-v1/modern-romance-01 --target chapter --pairs 8 --user <uid>
 *   npm run eval:blind -- ... --confirm-cost [--judge] [--seed 20261219] [--out-dir eval-results]
 *
 * 输出两份文件：
 *   - blind-*.json：只含匿名 X/Y 文本与评分标准，交给人工盲评；
 *   - blind-*-key.json：reveal key（哪份是 legacy/Profile）、Prompt 哈希、Token/耗时，评审结束后再揭盲。
 * 无 Key 时默认拒绝；--allow-mock 仅用于验证流水线，报告会明确标记 mock。
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { config } from '../apps/api/src/config';
import { apiKeyFor } from '../apps/api/src/api-key';
import { getGoldenCase, goldenDatasetSummary } from '../apps/api/src/prompt-eval-dataset';
import { MAX_BLIND_PAIRS, MIN_BLIND_PAIRS, runBlindEvaluation, type BlindEvalTarget } from '../apps/api/src/blind-eval';

interface Args {
  caseId?: string;
  target?: string;
  pairs: number;
  seed?: number;
  user: string;
  actor: string;
  confirmCost: boolean;
  allowMock: boolean;
  judge: boolean;
  outDir: string;
}

function parseArgs(argv: string[]): Args {
  const args: Args = {
    pairs: MIN_BLIND_PAIRS, user: '', actor: 'system:ops', confirmCost: false,
    allowMock: false, judge: false, outDir: 'eval-results',
  };
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    const next = argv[index + 1];
    switch (token) {
      case '--case': args.caseId = next; index += 1; break;
      case '--target': args.target = next; index += 1; break;
      case '--pairs': args.pairs = Number(next); index += 1; break;
      case '--seed': args.seed = Number(next); index += 1; break;
      case '--user': args.user = next ?? ''; index += 1; break;
      case '--actor': args.actor = next ?? ''; index += 1; break;
      case '--out-dir': args.outDir = next ?? 'eval-results'; index += 1; break;
      case '--confirm-cost': args.confirmCost = true; break;
      case '--allow-mock': args.allowMock = true; break;
      case '--judge': args.judge = true; break;
      default: break;
    }
  }
  return args;
}

const line = (text = '') => process.stdout.write(`${text}\n`);
const TARGETS: BlindEvalTarget[] = ['chapter', 'style', 'pacing'];

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));
  if (!Number.isFinite(args.pairs)) {
    line('错误：--pairs 必须是数字（8-12）');
    return 1;
  }
  if (args.seed !== undefined && !Number.isFinite(args.seed)) {
    line('错误：--seed 必须是数字');
    return 1;
  }
  const summary = goldenDatasetSummary();
  line(`数据库：${config.dbPath}`);
  line(`黄金测试集：${summary.version}，${summary.datasets.length} 个题材 / ${summary.totalCases} 个案例`);
  if (!args.caseId || !args.target || !TARGETS.includes(args.target as BlindEvalTarget)) {
    line('用法：eval:blind --case <id> --target <chapter|style|pacing> --pairs <8-12> --user <uid> --confirm-cost [--judge]');
    line('      加 --allow-mock 可在无 Key 时验证盲评流水线（结果不可作为效果结论）');
    return 1;
  }
  const testCase = getGoldenCase(args.caseId);
  if (!testCase) {
    line(`错误：找不到黄金案例 ${args.caseId}`);
    return 1;
  }
  const pairs = Math.min(MAX_BLIND_PAIRS, Math.max(1, Math.trunc(args.pairs)));
  const hasKey = Boolean(args.user && apiKeyFor(args.user));
  line(`案例：${testCase.id}｜题材：${testCase.genreLabel}｜目标：${args.target}`);
  line(`配对：${pairs} 对（每对 legacy + WritingProfile 各生成 1 次，共 ${pairs * 2 + (args.judge ? pairs : 0)} 次调用${args.judge ? `，其中 AI 裁判 ${pairs} 次` : ''}）`);
  line(`模式：${hasKey ? '真实模型' : args.allowMock ? 'mock 冒烟（结果不能作为效果结论）' : '未绑定 Key，拒绝执行'}`);
  line(`匿名输出目录：${resolve(args.outDir)}`);
  if (pairs < MIN_BLIND_PAIRS) line(`⚠ 配对数 ${pairs} < ${MIN_BLIND_PAIRS}：仅适合冒烟`);
  if (!hasKey && !args.allowMock) {
    line('错误：请用 --user 指定已绑定真实 API Key 的用户，或显式加 --allow-mock 仅验证流水线。');
    return 1;
  }
  if (!args.confirmCost) {
    line('dry-run：未调用模型。确认成本与 Key 后加 --confirm-cost 执行。');
    return 0;
  }

  const result = await runBlindEvaluation({
    userId: args.user,
    caseId: testCase.id,
    target: args.target as BlindEvalTarget,
    pairs,
    seed: args.seed,
    allowMock: args.allowMock,
    judge: args.judge,
    actor: args.actor,
  });
  mkdirSync(args.outDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const base = `blind-${testCase.datasetId}-${testCase.subgenre}-${args.target}-${stamp}`;
  const sheetPath = resolve(args.outDir, `${base}.json`);
  const keyPath = resolve(args.outDir, `${base}-key.json`);

  writeFileSync(sheetPath, JSON.stringify({
    type: 'blind-eval-sheet',
    version: 'v1.1',
    target: args.target,
    caseId: testCase.id,
    genre: testCase.genreLabel,
    focus: testCase.focus,
    rubric: testCase.expected,
    mock: result.mock,
    instructions: '请人工盲评每组 X/Y：按 rubric 评估题材匹配、风格一致性、语言自然度、叙事吸引力，记录偏好与理由；不要猜测版本。',
    pairs: result.pairs,
  }, null, 2), 'utf8');
  writeFileSync(keyPath, JSON.stringify({
    type: 'blind-eval-key',
    version: 'v1.1',
    caseId: testCase.id,
    target: args.target,
    seed: result.seed,
    variables: result.variables,
    revealKey: result.revealKey,
  }, null, 2), 'utf8');

  line('盲评生成完成：');
  line(`  匿名盲评表：${sheetPath}`);
  line(`  揭盲文件：${keyPath}`);
  line(`  Prompt 哈希：legacy=${String(result.variables.baselinePromptHash).slice(0, 12)} profile=${String(result.variables.candidatePromptHash).slice(0, 12)}`);
  if (args.judge) line(`  AI 盲评裁判：${JSON.stringify(result.variables.judge)}`);
  if (result.warning) line(`  ⚠ ${result.warning}`);
  line('人工盲评完成后，用揭盲文件映射 X/Y 的版本来源；AI 裁判分数仅作辅助。');
  return 0;
}

main()
  .then((code) => process.exit(code))
  .catch((error) => {
    process.stderr.write(`错误：${(error as Error).message}\n`);
    process.exit(1);
  });
