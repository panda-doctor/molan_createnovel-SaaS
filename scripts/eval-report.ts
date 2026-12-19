/**
 * 评测记录查询 CLI：读回 prompt_eval_runs（target/blind 评测没有 book_id，用 case_id/dataset_id 定位）。
 *
 *   npm run eval:report
 *   npm run eval:report -- --case modern-romance-v1/modern-romance-01
 *   npm run eval:report -- --target chapter --limit 10
 */
import { listEvalRunsBy } from '../apps/api/src/prompt-eval';

interface Args {
  caseId?: string;
  datasetId?: string;
  target?: string;
  bookId?: string;
  limit: number;
}

function parseArgs(argv: string[]): Args {
  const args: Args = { limit: 20 };
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    const next = argv[index + 1];
    switch (token) {
      case '--case': args.caseId = next; index += 1; break;
      case '--dataset': args.datasetId = next; index += 1; break;
      case '--target': args.target = next; index += 1; break;
      case '--book': args.bookId = next; index += 1; break;
      case '--limit': args.limit = Number(next); index += 1; break;
      default: break;
    }
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
const rows = listEvalRunsBy({
  caseId: args.caseId, datasetId: args.datasetId, target: args.target, bookId: args.bookId, limit: args.limit,
});
if (!rows.length) {
  process.stdout.write('没有匹配的评测记录。\n');
  process.exit(0);
}
for (const row of rows) {
  let metrics: { baseline?: { samples?: number; validRate?: number }; candidate?: { samples?: number; validRate?: number } } = {};
  try {
    metrics = JSON.parse(row.metrics_json) as typeof metrics;
  } catch {
    /* 旧记录 metrics_json 非法时照常打印其他字段 */
  }
  const fmt = (side?: { samples?: number; validRate?: number }) => (
    side ? `samples=${side.samples ?? '-'} validRate=${typeof side.validRate === 'number' ? side.validRate.toFixed(2) : '-'}` : '-'
  );
  process.stdout.write([
    row.created_at, row.target ?? '-', row.case_id ?? row.segment_key, row.dataset_id ?? '-',
    `actor=${row.actor}`, `kept=${row.samples_kept}`, `baseline[${fmt(metrics.baseline)}]`,
    `candidate[${fmt(metrics.candidate)}]`, row.id,
  ].join(' | ') + '\n');
}
