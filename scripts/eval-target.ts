/**
 * 通用提示词目标 A/B 评测 CLI（V1.1）。
 *
 *   npm run eval:target -- --list
 *   npm run eval:target -- --case modern-romance-v1/modern-romance-01 --target chapter --samples 3
 *   npm run eval:target -- --case ... --target style --samples 3 --confirm-cost [--keep-samples]
 *
 * 默认 dry-run：只打印成本预估与 Prompt 哈希，不调用模型。
 * baseline = legacy（无画像），candidate = 黄金测试集默认 WritingProfile。
 */
import { config } from '../apps/api/src/config';
import { apiKeyFor } from '../apps/api/src/api-key';
import {
  EVAL_TARGET_DEFINITIONS, MAX_EVAL_SAMPLES, MIN_TRUSTWORTHY_SAMPLES,
  estimateTargetEvalCost, runTargetEval, type PromptEvalTargetId, type PromptEvalTargetMetrics,
} from '../apps/api/src/prompt-eval';
import {
  goldenDatasetSummary, listGoldenCases, loadGoldenDatasets,
} from '../apps/api/src/prompt-eval-dataset';

interface Args {
  caseId?: string;
  target?: string;
  samples: number;
  confirmCost: boolean;
  keepSamples: boolean;
  actor: string;
  userId: string;
  allowMock: boolean;
  list: boolean;
}

function parseArgs(argv: string[]): Args {
  const args: Args = { samples: MIN_TRUSTWORTHY_SAMPLES, confirmCost: false, keepSamples: false, actor: 'system:ops', userId: '', allowMock: false, list: false };
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    const next = argv[index + 1];
    switch (token) {
      case '--case': args.caseId = next; index += 1; break;
      case '--target': args.target = next; index += 1; break;
      case '--samples': args.samples = Number(next); index += 1; break;
      case '--actor': args.actor = next; index += 1; break;
      case '--user': args.userId = next; index += 1; break;
      case '--confirm-cost': args.confirmCost = true; break;
      case '--keep-samples': args.keepSamples = true; break;
      case '--allow-mock': args.allowMock = true; break;
      case '--list': args.list = true; break;
      default: break;
    }
  }
  return args;
}

const line = (text = '') => process.stdout.write(`${text}\n`);
const pct = (value: number) => `${(value * 100).toFixed(1)}%`;

function printTargets(): void {
  line('可评测目标：');
  for (const def of Object.values(EVAL_TARGET_DEFINITIONS)) {
    line(`  ${def.target.padEnd(10)} ${def.label}：${def.description}`);
  }
}

function printMetrics(label: string, metrics: PromptEvalTargetMetrics): void {
  line(`  ${label}：样本 ${metrics.samples}，成功率 ${pct(metrics.successRate)}，平均 ${Math.round(metrics.avgChars)} 字符，平均耗时 ${Math.round(metrics.avgLatencyMs)}ms`);
  for (const [key, value] of Object.entries(metrics.metrics)) {
    const display = key.includes('Rate') || key.includes('rate') ? pct(value) : value.toFixed(2);
    line(`    ${key}: ${display}`);
  }
  if (metrics.failures.length) line(`    失败：${metrics.failures.slice(0, 2).join(' / ')}`);
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));
  line(`数据库：${config.dbPath}`);
  const summary = goldenDatasetSummary();
  line(`黄金测试集：${summary.version}，${summary.datasets.length} 个题材 / ${summary.totalCases} 个案例`);

  if (args.list || !args.caseId || !args.target) {
    printTargets();
    line('题材与案例：');
    for (const ds of loadGoldenDatasets()) {
      line(`  ${ds.datasetId}（${ds.genre.label}）`);
      for (const item of ds.cases) line(`    ${item.id}  ${item.focus}`);
    }
    if (!args.list) {
      line('\n用法：eval:target --case <id> --target <目标> --samples <N> [--user <uid>] --confirm-cost [--keep-samples]');
      return args.list ? 0 : 1;
    }
    return 0;
  }

  const target = args.target as PromptEvalTargetId;
  if (!EVAL_TARGET_DEFINITIONS[target]) {
    line(`错误：不支持的评测目标 ${args.target}；可选：${Object.keys(EVAL_TARGET_DEFINITIONS).join('、')}`);
    return 1;
  }
  const testCase = listGoldenCases().find((item) => item.id === args.caseId);
  if (!testCase) {
    line(`错误：找不到黄金案例 ${args.caseId}；使用 --list 查看全部案例`);
    return 1;
  }

  const samples = Math.min(MAX_EVAL_SAMPLES, Math.max(1, Math.trunc(args.samples)));
  if (!Number.isFinite(args.samples)) {
    line('错误：--samples 必须是数字');
    return 1;
  }
  const hasKey = Boolean(args.userId && apiKeyFor(args.userId));
  if (!hasKey && !args.allowMock) {
    line('错误：请用 --user 指定已绑定真实 API Key 的用户，或显式加 --allow-mock 仅验证流水线（结果不能作为效果结论）。');
    return 1;
  }
  const cost = estimateTargetEvalCost(testCase.id, target, samples);
  line(`案例：${testCase.id}｜题材：${testCase.genreLabel}｜目标：${EVAL_TARGET_DEFINITIONS[target].label}`);
  line(`  焦点：${testCase.focus}｜章节任务：${testCase.chapterTask}`);
  line(`  成本预估：${cost.calls} 次模型调用（两侧各 ${samples} 次），输入约 ${cost.promptChars} 字符`);
  if (samples < MIN_TRUSTWORTHY_SAMPLES) {
    line(`  ⚠ 样本数 ${samples} < ${MIN_TRUSTWORTHY_SAMPLES}：只能判断“是否崩”，不能作为“哪个更好”的结论`);
  }
  if (!args.confirmCost) {
    line('dry-run：未调用模型。确认上面的成本后加 --confirm-cost 执行。');
    return 0;
  }

  const result = await runTargetEval({
    userId: args.userId,
    caseId: testCase.id,
    target,
    samples,
    keepSamples: args.keepSamples,
    actor: args.actor,
  });
  line('评测完成：');
  printMetrics('baseline（legacy）', result.baselineMetrics);
  printMetrics('candidate（WritingProfile）', result.candidateMetrics);
  if (result.warning) line(`  ⚠ ${result.warning}`);
  line('结果已存档到 prompt_eval_runs。');
  return 0;
}

main()
  .then((code) => process.exit(code))
  .catch((error) => {
    process.stderr.write(`错误：${(error as Error).message}\n`);
    process.exit(1);
  });
