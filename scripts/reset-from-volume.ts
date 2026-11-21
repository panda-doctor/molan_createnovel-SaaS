/**
 * 从指定卷起重置生成数据（只删该卷及之后的章节/蓝图/摘要，不动 canon 与前卷正文）。
 *
 * 用法：
 *   npm run reset:from-volume -- --book <bookId> --volume 3 --dry-run
 *   npm run reset:from-volume -- --book <bookId> --volume 3 --confirm RESET
 *
 * 执行前请先备份数据库；脚本自身不会删除数据，除非 confirm 明确等于 RESET。
 */
import { config } from '../apps/api/src/config';
import { exec, many, one, transaction } from '../apps/api/src/db';

function argValue(name: string): string {
  const index = process.argv.indexOf(name);
  return index >= 0 ? String(process.argv[index + 1] ?? '') : '';
}

function count(sql: string, ...params: unknown[]): number {
  return one<{ n: number }>(sql, ...params)?.n ?? 0;
}

function main(): void {
  const bookId = argValue('--book');
  const volumeIndex = Number(argValue('--volume'));
  const confirm = argValue('--confirm');
  const dryRun = process.argv.includes('--dry-run');
  if (!bookId || !Number.isInteger(volumeIndex) || volumeIndex < 2) {
    console.error('用法：npm run reset:from-volume -- --book <bookId> --volume <>=2> [--dry-run|--confirm RESET]');
    process.exitCode = 1;
    return;
  }

  const book = one<{ id: string; title: string; volume_size: number; total_chapters: number }>(
    'SELECT id, title, volume_size, total_chapters FROM books WHERE id = ?', bookId,
  );
  if (!book) {
    console.error(`找不到书籍：${bookId}`);
    process.exitCode = 1;
    return;
  }
  if (volumeIndex > Math.ceil(book.total_chapters / book.volume_size)) {
    console.error('卷号超出范围');
    process.exitCode = 1;
    return;
  }

  const startChapter = (volumeIndex - 1) * book.volume_size + 1;
  const active = many<{ id: string; type: string; status: string; volume_index: number; chapter_index: number | null }>(
    `SELECT id, type, status, volume_index, chapter_index FROM jobs
      WHERE book_id = ? AND status IN ('queued','running')
        AND (volume_index >= ? OR chapter_index >= ?)`,
    bookId, volumeIndex, startChapter,
  );
  if (active.length) {
    console.error(`存在运行中/排队中的任务，先停止或等待完成：${active.map((job) => job.id).join(', ')}`);
    process.exitCode = 1;
    return;
  }

  const chapters = count('SELECT COUNT(*) AS n FROM chapters WHERE book_id = ? AND chapter_index >= ?', bookId, startChapter);
  const volumes = count('SELECT COUNT(*) AS n FROM volumes WHERE book_id = ? AND volume_index >= ?', bookId, volumeIndex);
  const versions = count(
    `SELECT COUNT(*) AS n FROM chapter_versions cv JOIN chapters c ON c.id = cv.chapter_id
      WHERE c.book_id = ? AND c.chapter_index >= ?`,
    bookId, startChapter,
  );
  const summaries = count('SELECT COUNT(*) AS n FROM volume_summaries WHERE book_id = ? AND volume_index >= ?', bookId, volumeIndex);
  const states = count('SELECT COUNT(*) AS n FROM character_states WHERE book_id = ? AND volume_index >= ?', bookId, volumeIndex);
  const jobs = count(
    'SELECT COUNT(*) AS n FROM jobs WHERE book_id = ? AND (volume_index >= ? OR chapter_index >= ?)',
    bookId, volumeIndex, startChapter,
  );

  console.log(`《${book.title}》从第 ${volumeIndex} 卷（第 ${startChapter} 章）起重置`);
  console.log(`将删除：章节 ${chapters}，版本 ${versions}，卷蓝图 ${volumes}，卷摘要 ${summaries}，人物状态 ${states}，任务 ${jobs}`);
  console.log(`数据库：${config.dbPath}`);
  if (dryRun) {
    console.log('dry-run：未写入数据库');
    return;
  }
  if (confirm !== 'RESET') {
    console.error('拒绝执行：请加 --confirm RESET（并先备份数据库）');
    process.exitCode = 1;
    return;
  }

  transaction(() => {
    exec(
      'DELETE FROM feedback WHERE chapter_id IN (SELECT id FROM chapters WHERE book_id = ? AND chapter_index >= ?)',
      bookId, startChapter,
    );
    exec(
      'DELETE FROM generation_logs WHERE book_id = ? AND chapter_index >= ?',
      bookId, startChapter,
    );
    exec(
      'DELETE FROM jobs WHERE book_id = ? AND (volume_index >= ? OR chapter_index >= ?)',
      bookId, volumeIndex, startChapter,
    );
    exec(
      'DELETE FROM chapters WHERE book_id = ? AND chapter_index >= ?',
      bookId, startChapter,
    );
    exec('DELETE FROM volumes WHERE book_id = ? AND volume_index >= ?', bookId, volumeIndex);
    exec('DELETE FROM volume_summaries WHERE book_id = ? AND volume_index >= ?', bookId, volumeIndex);
    exec('DELETE FROM character_states WHERE book_id = ? AND volume_index >= ?', bookId, volumeIndex);
    exec('UPDATE books SET updated_at = ? WHERE id = ?', new Date().toISOString(), bookId);
  });
  console.log('重置完成。现在从第 1 卷进入书籍页，点对应卷「生成蓝图」/「生成本卷」即可续写。');
}

main();
