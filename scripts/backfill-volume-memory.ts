/**
 * 补齐缺失的卷级长程记忆（volume_summaries / character_states）。
 *
 * 用法：
 *   npm run memory:backfill -- --book <bookId> [--dry-run]
 *
 * 只重算卷摘要，不改正文；已有摘要的卷会跳过，因此可重复执行。
 */
import { config } from '../apps/api/src/config';
import { many, one } from '../apps/api/src/db';
import { compressVolume } from '../apps/api/src/volume-memory';

function argValue(name: string): string {
  const index = process.argv.indexOf(name);
  return index >= 0 ? String(process.argv[index + 1] ?? '') : '';
}

async function main(): Promise<void> {
  const bookId = argValue('--book');
  const dryRun = process.argv.includes('--dry-run');
  if (!bookId) {
    console.error('用法：npm run memory:backfill -- --book <bookId> [--dry-run]');
    process.exitCode = 1;
    return;
  }
  const book = one<{ id: string; title: string; user_id: string }>(
    'SELECT id, title, user_id FROM books WHERE id = ?', bookId,
  );
  if (!book) {
    console.error(`找不到书籍：${bookId}`);
    process.exitCode = 1;
    return;
  }

  const missing = many<{ volume_index: number; chapters: number }>(
    `SELECT v.volume_index, COUNT(c.id) AS chapters
       FROM volumes v
       LEFT JOIN chapters c ON c.book_id = v.book_id AND c.volume_index = v.volume_index
      WHERE v.book_id = ?
        AND NOT EXISTS (
          SELECT 1 FROM volume_summaries s
           WHERE s.book_id = v.book_id AND s.volume_index = v.volume_index
        )
      GROUP BY v.volume_index
      ORDER BY v.volume_index`,
    bookId,
  );
  console.log(`《${book.title}》缺少卷摘要：${missing.length} 卷`);
  for (const row of missing) {
    if (row.chapters === 0) {
      console.log(`- 第${row.volume_index}卷：无章节，跳过`);
      continue;
    }
    if (dryRun) {
      console.log(`- 第${row.volume_index}卷：将补 ${row.chapters} 章的摘要`);
      continue;
    }
    const ok = await compressVolume(book.user_id, book.id, book.title, row.volume_index);
    console.log(`- 第${row.volume_index}卷：${ok ? '已补齐' : '失败/已存在'}`);
  }
  console.log(`数据库：${config.dbPath}${dryRun ? '（dry-run，未写入）' : ''}`);
}

void main();
