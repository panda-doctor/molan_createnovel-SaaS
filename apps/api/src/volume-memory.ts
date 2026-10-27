/**
 * 卷级长程记忆。
 *
 * 解决的问题：记忆窗口原先只有「最近 3 章摘要」，第 50 章生成时第 20 章发生过什么
 * 完全不进提示词；卷蓝图的防重演要求也只覆盖**卷内**（"同一事件在卷内只出现一次"），
 * 跨卷重演没有任何机制保障。
 *
 * 做法：一卷全部章节写完后，把该卷各章摘要交给**一次**模型调用压缩成 200-300 字卷级概要；
 * 后续章节生成时把已完成卷的概要注入提示词。
 *
 * 可靠性约定：
 *   - 概要生成失败**不阻断**卷任务（只告警 + 记事件），也不写半成品；
 *   - 已有概要时不重复生成（同一卷只压缩一次），避免浪费模型调用；
 *   - 注入有双重上限（最近 N 卷 + 总字数），20 卷的书不会把提示词撑爆。
 */
import { buildVolumeSummaryPrompt } from '@novel/engine';
import { apiKeyFor } from './api-key';
import { config } from './config';
import { exec, logEvent, many, now, one, uid } from './db';
import { callLlm } from './llm';
import { logger } from './logger';
import { mockVolumeSummary } from './mock';

/** 注入时最多带几卷概要（更早的卷由更早的概要间接覆盖） */
export const MAX_VOLUME_SUMMARIES = 5;
/** 注入的卷概要总字数上限，避免挤掉细纲与红线的注意力 */
export const MAX_VOLUME_SUMMARY_CHARS = 2000;

export interface VolumeSummaryRow {
  volume_index: number;
  summary: string;
  source: string;
}

export function listVolumeSummaries(bookId: string): VolumeSummaryRow[] {
  return many<VolumeSummaryRow>(
    'SELECT volume_index, summary, source FROM volume_summaries WHERE book_id = ? ORDER BY volume_index ASC',
    bookId,
  );
}

/**
 * 注入用文本：取最近 MAX_VOLUME_SUMMARIES 卷，并按总字数上限截断。
 * 没有任何卷概要时返回空串 —— 调用方据此不注入该段（存量书输出不变）。
 */
export function volumeSummariesText(bookId: string): string {
  const rows = listVolumeSummaries(bookId);
  if (!rows.length) return '';

  const recent = rows.slice(-MAX_VOLUME_SUMMARIES);
  const lines: string[] = [];
  let used = 0;
  for (const row of recent) {
    const line = `第${row.volume_index}卷：${row.summary}`;
    if (used + line.length > MAX_VOLUME_SUMMARY_CHARS) break;
    lines.push(line);
    used += line.length;
  }
  return lines.join('\n');
}

/**
 * 把某一卷的各章摘要压缩成卷级概要并落库。
 * 返回是否写入；任何失败都只告警，不抛给调用方（卷任务不应因此失败）。
 */
export async function compressVolume(
  userId: string,
  bookId: string,
  bookTitle: string,
  volumeIndex: number,
): Promise<boolean> {
  const existing = one<{ id: string }>(
    'SELECT id FROM volume_summaries WHERE book_id = ? AND volume_index = ?', bookId, volumeIndex,
  );
  if (existing) return false;

  const chapters = many<{ chapter_index: number; summary: string }>(
    `SELECT chapter_index, summary FROM chapters
     WHERE book_id = ? AND volume_index = ? ORDER BY chapter_index ASC`,
    bookId, volumeIndex,
  );
  if (!chapters.length) return false;

  const joined = chapters.map((row) => `ch${row.chapter_index}：${row.summary}`).join('\n');
  try {
    const result = await callLlm({
      userId,
      apiKey: apiKeyFor(userId),
      prompt: buildVolumeSummaryPrompt({ bookTitle, volumeIndex, chapterSummaries: joined }),
      temperature: 0.3,
      maxTokens: 800,
      mock: () => mockVolumeSummary(volumeIndex, chapters),
    });
    const summary = result.content.trim();
    // 空输出不写半成品：宁可没有卷概要，也不要往记忆里塞一条空记录
    if (!summary) {
      logger.warn('volume_summary_empty', { bookId, volumeIndex });
      return false;
    }
    exec(
      `INSERT INTO volume_summaries (id, book_id, volume_index, summary, source, chars, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (book_id, volume_index) DO NOTHING`,
      uid(), bookId, volumeIndex, summary, apiKeyFor(userId) ? 'compressed' : 'mock',
      summary.length, now(),
    );
    logEvent(userId, 'volume_summary_ready', { bookId, volumeIndex, chars: summary.length });
    logger.info('volume_summary_ready', { bookId, volumeIndex, chars: summary.length });
    return true;
  } catch (error) {
    // 长程记忆是增强项：失败只记录，不影响本卷结果与后续章节生成
    logger.warn('volume_summary_failed', { bookId, volumeIndex, message: (error as Error).message.slice(0, 160) });
    logEvent(userId, 'volume_summary_failed', { bookId, volumeIndex, message: (error as Error).message.slice(0, 200) });
    return false;
  }
}