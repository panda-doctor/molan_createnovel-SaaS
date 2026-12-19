import { buildSummaryPrompt, parseSummary } from '@novel/engine';
import { apiKeyFor } from './api-key';
import { many, one, parseJson, run } from './db';
import { callLlm } from './llm';
import { LLM_BUDGETS } from './llm-budgets';
import { logger } from './logger';
import { mockSummary } from './mock';
import { castFromCanon } from './mock-cast';
import { promptOverrides } from './prompt-store';
import { profileBlockFor, profileFromRow } from './writing-profile';

interface SummaryRow {
  id: string;
  chapter_index: number;
  content: string;
  summary: string;
  updated_at: string;
  user_id: string;
  canon_json: string | null;
  writing_profile_json: string | null;
  topic: string;
}

/**
 * 按当前正文重算单章摘要。
 * 写回时带上读取到的 updated_at 作为条件：若重算期间正文又被改过，
 * 这次结果作废（保留 stale），避免旧正文的摘要覆盖新正文。
 */
export async function refreshChapterSummary(chapterId: string, jobId?: string): Promise<string> {
  const row = one<SummaryRow>(
    `SELECT c.id, c.chapter_index, c.content, c.summary, c.updated_at, b.user_id, b.canon_json, b.topic,
            b.writing_profile_json
     FROM chapters c JOIN books b ON b.id = c.book_id
     WHERE c.id = ?`,
    chapterId,
  );
  if (!row) throw new Error('章节不存在');
  if (!row.content.trim()) return row.summary;

  const result = await callLlm({
    userId: row.user_id,
    apiKey: apiKeyFor(row.user_id),
    temperature: 0.3,
    maxTokens: LLM_BUDGETS.memorySummary,
    jobId,
    chapterIndex: row.chapter_index,
    prompt: buildSummaryPrompt(row.content, promptOverrides(), profileBlockFor(profileFromRow(row))),
    mock: () => mockSummary(row.content, row.chapter_index, castFromCanon(parseJson(row.canon_json, null), row.topic)),
  });

  const summary = parseSummary(result.content, `第${row.chapter_index}章`).summary;
  const changes = run(
    'UPDATE chapters SET summary = ?, summary_stale = 0 WHERE id = ? AND updated_at = ?',
    summary, row.id, row.updated_at,
  );
  if (changes === 0) {
    logger.info('summary_refresh_skipped', { chapterId, reason: 'content_changed' });
  }
  return summary;
}

/** 改稿/回滚后的后台刷新：失败不阻断保存，stale 留给生成前补偿或手动刷新。 */
export function scheduleSummaryRefresh(chapterId: string): void {
  setImmediate(() => {
    void refreshChapterSummary(chapterId).catch((error) => {
      logger.warn('summary_refresh_failed', { chapterId, message: (error as Error).message.slice(0, 160) });
    });
  });
}

/**
 * 生成前补偿：近 3 章里若有 stale 摘要，先同步重算再拼提示词。
 * 只处理滑动窗口内的行，历史章节的 stale 不会拖慢每次生成。
 */
export async function refreshStaleWindow(bookId: string, beforeChapterIndex: number, jobId?: string): Promise<void> {
  const stale = many<{ id: string }>(
    `SELECT id FROM chapters
     WHERE book_id = ? AND chapter_index < ? AND summary_stale = 1
     ORDER BY chapter_index DESC LIMIT 3`,
    bookId, beforeChapterIndex,
  );
  for (const row of stale) {
    try {
      await refreshChapterSummary(row.id, jobId);
    } catch (error) {
      logger.warn('stale_summary_refresh_failed', {
        chapterId: row.id, message: (error as Error).message.slice(0, 160),
      });
    }
  }
}
