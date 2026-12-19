/**
 * 黄金集回归：对真实历史章节跑 QC 与指标，锁定行为不被提示词/规则改动悄悄改变。
 * 用法：npx tsx packages/engine/evals/run-eval.ts [--write]
 * 数据源：run_build/jishi_chapters 下的人工定稿章节（已复制到 fixtures/）。
 */
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { analyzeProse, runQc } from '../src/index';

const fixtureDir = fileURLToPath(new URL('./fixtures', import.meta.url));
const files = readdirSync(fixtureDir).filter((f) => f.endsWith('.txt')).sort();

interface Expectation {
  hard: boolean;
  aiCount: number;
  outsideQuoteCount: number;
  wordCount: number;
}

const expectedPath = join(fixtureDir, 'expected.json');
const expected: Record<string, Expectation> = JSON.parse(readFileSync(expectedPath, 'utf8'));

// 空夹具必须判失败：没有 .txt 时循环 0 次会"自然通过"，让 CI 变成假绿。
if (files.length === 0) {
  console.error('回归失败：fixtures 目录没有任何 .txt 夹具，空跑不算通过。');
  process.exit(1);
}
const missingFixtures = Object.keys(expected).filter((name) => !files.includes(name));
if (missingFixtures.length > 0) {
  console.error(`回归失败：expected.json 里的夹具缺失：${missingFixtures.join(', ')}`);
  process.exit(1);
}

const writeMode = process.argv.includes('--write');
const rows: Record<string, Expectation> = {};
let failed = 0;

console.log('fixture'.padEnd(26), 'words'.padStart(6), 'AI'.padStart(4), '我'.padStart(4), 'hard'.padStart(6), 'hook'.padStart(6));
for (const file of files) {
  const text = readFileSync(join(fixtureDir, file), 'utf8');
  const qc = runQc(text);
  const metrics = analyzeProse(text);
  rows[file] = {
    hard: qc.hard,
    aiCount: qc.aiCount,
    outsideQuoteCount: qc.outsideQuoteCount,
    wordCount: qc.wordCount,
  };
  const mark = !expected[file]
    ? ' NEW'
    : expected[file].hard === qc.hard && expected[file].outsideQuoteCount === qc.outsideQuoteCount
      ? ''
      : ' DRIFT';
  if (mark === ' DRIFT') failed += 1;
  console.log(
    file.padEnd(26),
    String(qc.wordCount).padStart(6),
    String(qc.aiCount).padStart(4),
    String(qc.outsideQuoteCount).padStart(4),
    String(qc.hard).padStart(6),
    String(metrics.openingHook).padStart(6),
    mark,
  );
}

if (writeMode) {
  const fs = await import('node:fs');
  fs.writeFileSync(expectedPath, `${JSON.stringify(rows, null, 2)}\n`, 'utf8');
  console.log(`\n已写入基线：${expectedPath}`);
  process.exit(0);
}

if (failed > 0) {
  console.error(`\n回归失败：${failed} 个夹具与基线不一致。若为有意变更，请用 --write 更新基线并说明原因。`);
  process.exit(1);
}
console.log('\n回归通过：全部夹具与基线一致。');
