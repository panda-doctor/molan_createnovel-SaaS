/**
 * 重新生成单章（用于修复已落库的重复/坏稿）。
 *
 * 用法：
 *   npm run regen:chapter -- --book <bookId> --chapter 12
 */
import { config } from '../apps/api/src/config';
import { exec, one } from '../apps/api/src/db';
import { enqueueChapter } from '../apps/api/src/generation';

function argValue(name: string): string {
  const index = process.argv.indexOf(name);
  return index >= 0 ? String(process.argv[index + 1] ?? '') : '';
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function main(): Promise<void> {
  const bookId = argValue('--book');
  const chapterIndex = Number(argValue('--chapter'));
  if (!bookId || !Number.isInteger(chapterIndex) || chapterIndex < 1) {
    console.error('用法：npm run regen:chapter -- --book <bookId> --chapter <n>');
    process.exitCode = 1;
    return;
  }
  const book = one<{ id: string; user_id: string; title: string; volume_size: number }>(
    'SELECT id, user_id, title, volume_size FROM books WHERE id = ?', bookId,
  );
  if (!book) {
    console.error(`找不到书籍：${bookId}`);
    process.exitCode = 1;
    return;
  }
  const existing = one<{ id: string }>(
    'SELECT id FROM chapters WHERE book_id = ? AND chapter_index = ?', bookId, chapterIndex,
  );
  if (!existing) {
    console.error(`找不到第 ${chapterIndex} 章`);
    process.exitCode = 1;
    return;
  }
  const volumeIndex = Math.ceil(chapterIndex / book.volume_size);
  const volume = one<{ id: string; volume_index: number }>(
    'SELECT id, volume_index FROM volumes WHERE book_id = ? AND volume_index = ?', bookId, volumeIndex,
  );
  if (!volume) {
    console.error(`找不到第 ${volumeIndex} 卷蓝图`);
    process.exitCode = 1;
    return;
  }

  const jobId = enqueueChapter(book.user_id, book.id, volumeIndex, chapterIndex, 'regen');
  console.log(`已入队：${jobId}（第 ${chapterIndex} 章）`);
  let last = '';
  for (;;) {
    await sleep(3000);
    const job = one<{ status: string; stage: string; message: string; error_code: string | null }>(
      'SELECT status, stage, message, error_code FROM jobs WHERE id = ?', jobId,
    );
    if (!job) {
      console.error('任务记录消失');
      process.exitCode = 1;
      return;
    }
    if (job.stage !== last) {
      last = job.stage;
      console.log(job.stage);
    }
    if (job.status === 'succeeded') {
      const chapter = one<{ word_count: number }>(
        'SELECT word_count FROM chapters WHERE book_id = ? AND chapter_index = ?', bookId, chapterIndex,
      );
      console.log(`完成：${chapter?.word_count ?? 0} 字 · ${config.dbPath}`);
      return;
    }
    if (job.status === 'failed' || job.status === 'cancelled') {
      console.error(`失败：${job.message || job.error_code || job.status}`);
      process.exitCode = 1;
      return;
    }
  }
}

void main();
