/**
 * 提示词 A/B 评测 CLI（P3b/c）。
 *
 *   npm run prompt:eval -- --book <id> --key canon.skeleton --from 0 --to 2 --samples 3
 *   npm run prompt:eval -- ... --confirm-cost [--keep-samples] [--actor ops]
 *
 * 反自欺护栏（这是本脚本存在的主要理由）：
 *   1. **默认 dry-run**：不加 --confirm-cost 只打印成本预估与两侧差异，不调用模型；
 *   2. **样本数不足会明确警告**：N<3 时只能判断"是否崩"，不能作为"哪个更好"的结论；
 *   3. **变量必须可比**：两侧提示词除被评测段外逐字相同，否则直接拒绝运行；
 *   4. **默认不留正文**：只存指标与哈希；--keep-samples 才写样本（需自行承担隐私面）。
 *
 * 演示模式（未绑定 Key）下生成是 topic 确定性的，两侧指标必然相同——
 * 脚本会明确提示"此时评测只验证流水线，不反映真实模型差异"。
 */
import { config } from '../apps/api/src/config';
import { apiKeyFor } from '../apps/api/src/api-key';
import { one } from '../apps/api/src/db';
import {
  EVAL_TARGETS, MAX_EVAL_SAMPLES, MIN_TRUSTWORTHY_SAMPLES, estimateEvalCost,
  resolveSide, runPromptEval, type EvalMetrics, type EvalTargetBook,
} from '../apps/api/src/prompt-eval';
import { segmentKeys } from '../apps/api/src/prompt-store';

interface Args {
  book?: string;
  key?: string;
  from?: number;
  to?: number;
  samples: number;
  confirmCost: boolean;
  keepSamples: boolean;
  actor: string;
}

function parseArgs(argv: string[]): Args {
  const args: Args = { samples: MIN_TRUSTWORTHY_SAMPLES, confirmCost: false, keepSamples: false, actor: 'system:ops' };
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    const next = argv[index + 1];
    switch (token) {
      case '--book': args.book = next; index += 1; break;
      case '--key': args.key = next; index += 1; break;
      case '--from': args.from = Number(next); index += 1; break;
      case '--to': args.to = Number(next); index += 1; break;
      case '--samples': args.samples = Number(next); index += 1; break;
      case '--actor': args.actor = next; index += 1; break;
      case '--confirm-cost': args.confirmCost = true; break;
      case '--keep-samples': args.keepSamples = true; break;
      default: break;
    }
  }
  return args;
}

const line = (text = '') => process.stdout.write(`${text}\n`);
const pct = (value: number) => `${(value * 100).toFixed(1)}%`;

function printMetrics(label: string, metrics: EvalMetrics): void {
  line(`  ${label}`);
  line(`    样本数 ${metrics.samples}｜结构合规率 ${pct(metrics.validRate)}｜平均主角团 ${metrics.avgCastSize.toFixed(2)} 人`);
  line(`    字段完整率 ${pct(metrics.fieldFillRate)}｜角色词表合规 ${pct(metrics.roleVocabRate)}｜平均 ${Math.round(metrics.avgChars)} 字符`);
  line(`    跨样本姓名重复率 ${pct(metrics.nameRepeatRate)}（越低越不同质）｜不同姓名 ${metrics.distinctNames} 个｜平均耗时 ${Math.round(metrics.avgLatencyMs)}ms`);
  if (metrics.failures.length) line(`    失败样例：${metrics.failures.slice(0, 2).join(' / ')}`);
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));
  line(`数据库：${config.dbPath}`);

  if (!args.book || !args.key || args.from === undefined || args.to === undefined) {
    line('用法：prompt:eval --book <id> --key <段> --from <版本|0> --to <版本> --samples <N> --confirm-cost');
    line(`可评测的段：${Object.keys(EVAL_TARGETS).join('、')}`);
    line(`全部可覆盖段：${segmentKeys().join('、')}`);
    return 1;
  }
  if (!EVAL_TARGETS[args.key]) {
    return Promise.reject(new Error(`段 ${args.key} 不支持评测；可评测的是：${Object.keys(EVAL_TARGETS).join('、')}`))
      .then(() => 1, (error: Error) => { line(`错误：${error.message}`); return 1; });
  }

  const book = one<EvalTargetBook & { user_id: string }>('SELECT * FROM books WHERE id = ?', args.book);
  if (!book) {
    line(`错误：找不到书籍 ${args.book}`);
    return 1;
  }

  const samples = Math.min(MAX_EVAL_SAMPLES, Math.max(1, Math.trunc(args.samples)));
  const baseline = resolveSide(args.key, args.from);
  const candidate = resolveSide(args.key, args.to);
  const cost = estimateEvalCost(book, samples);
  const demoMode = !apiKeyFor(book.user_id);

  line(`书：《${book.title}》｜段：${args.key}`);
  line(`  基线 v${args.from === 0 ? '0（代码默认）' : args.from}：${baseline.body.length} 字符 sha=${baseline.sha256.slice(0, 12)}`);
  line(`  候选 v${args.to === 0 ? '0（代码默认）' : args.to}：${candidate.body.length} 字符 sha=${candidate.sha256.slice(0, 12)}`);
  line(`  成本预估：${cost.calls} 次模型调用（两侧各 ${samples} 次），输入约 ${cost.promptChars} 字符`);
  if (baseline.sha256 === candidate.sha256) {
    line('  提示：两侧内容相同，评测结果必然是噪声。');
  }
  if (samples < MIN_TRUSTWORTHY_SAMPLES) {
    line(`  ⚠ 样本数 ${samples} < ${MIN_TRUSTWORTHY_SAMPLES}：只能判断"是否崩"，不能作为"哪个更好"的结论。`);
  }
  if (demoMode) {
    line('  ⚠ 未绑定 DeepSeek Key：将走演示数据，两侧生成是 topic 确定性的，指标必然相同。');
    line('    此时评测只验证流水线本身，不反映真实模型差异。');
  }
  if (!args.keepSamples) line('  样本留存：关闭（只存指标与哈希；需要正文样本请加 --keep-samples）');

  if (!args.confirmCost) {
    line('dry-run：未调用模型。确认上面的成本后加 --confirm-cost 执行。');
    return 0;
  }

  const result = await runPromptEval({
    userId: book.user_id,
    book,
    segmentKey: args.key,
    fromVersion: args.from,
    toVersion: args.to,
    samples,
    keepSamples: args.keepSamples,
    actor: args.actor,
  });

  line('评测完成：');
  printMetrics('基线', result.baselineMetrics);
  printMetrics('候选', result.candidateMetrics);
  if (result.warning) line(`  ⚠ ${result.warning}`);
  line('结果已存档到 prompt_eval_runs（可比变量一并记录，便于事后核对）。');
  return 0;
}

main()
  .then((code) => process.exit(code))
  .catch((error) => {
    process.stderr.write(`错误：${(error as Error).message}\n`);
    process.exit(1);
  });