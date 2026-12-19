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
import { LLM_BUDGETS } from './llm-budgets';
import { exec, logEvent, many, now, one, transaction, uid } from './db';
import { profileBlockFor, profileFromRow } from './writing-profile';
import { callLlm, extractJson } from './llm';
import { logger } from './logger';
import { mockVolumeSummary } from './mock';

/** 注入时最多带几卷概要（更早的卷由更早的概要间接覆盖） */
export const MAX_VOLUME_SUMMARIES = 5;
/** 注入的卷概要总字数上限，避免挤掉细纲与红线的注意力 */
export const MAX_VOLUME_SUMMARY_CHARS = 2000;
/** 注入的人物状态总字数上限 */
export const MAX_CHARACTER_STATE_CHARS = 800;
/** 人物状态的四个字段 → 注入时的中文标签 */
const STATE_LABELS: Record<string, string> = {
  status: '当前处境',
  knows: '已知信息',
  relations: '关系',
  goals: '目标与阻力',
};

export interface CharacterStateRow {
  character_id: string;
  volume_index: number;
  state_json: string;
}

export function listCharacterStates(bookId: string): CharacterStateRow[] {
  return many<CharacterStateRow>(
    `SELECT character_id, volume_index, state_json FROM character_states
     WHERE book_id = ? ORDER BY character_id ASC, volume_index ASC`,
    bookId,
  );
}

/**
 * 「差异注入」文本：每个角色取**最新**状态行，只输出与上一卷不同的字段。
 *
 * 为什么只注入差异：canon 段（canonSlim）已经占了 570+ 字符，如果每章再把人物档案整份
 * 重复一遍，就会挤掉细纲与红线的注意力。只有"变了的部分"才是这一章真正需要的信息。
 * 首次出现（没有上一卷）时输出全部字段；与上一卷完全相同则整条不注入。
 * 没有任何状态记录时返回空串 —— 调用方据此不注入该段（存量书输出不变）。
 *
 * `currentVolume` 用于防泄底（R7）：只取 `volume_index < currentVolume` 的状态。
 * 重生成第 N 卷的章节时，第 N 卷及以后的"结局状态"不能进入提示词。
 * 默认值为 Infinity 仅为兼容旧调用/测试；生产调用必须显式传当前卷号。
 */
export function characterStatesText(bookId: string, currentVolume = Number.POSITIVE_INFINITY): string {
  const rows = listCharacterStates(bookId).filter((row) => row.volume_index < currentVolume);
  if (!rows.length) return '';

  // 按角色归并，保留最后两卷用于比对
  const byCharacter = new Map<string, Array<{ volume: number; state: Record<string, unknown> }>>();
  for (const row of rows) {
    const state = JSON.parse(row.state_json) as Record<string, unknown>;
    const list = byCharacter.get(row.character_id) ?? [];
    list.push({ volume: row.volume_index, state });
    byCharacter.set(row.character_id, list);
  }

  const lines: string[] = [];
  let used = 0;
  for (const characterId of [...byCharacter.keys()].sort()) {
    const history = byCharacter.get(characterId)!;
    const latest = history[history.length - 1].state;
    const previous = history.length > 1 ? history[history.length - 2].state : null;
    const name = String(latest.name ?? characterId);

    const parts: string[] = [];
    for (const [field, label] of Object.entries(STATE_LABELS)) {
      const value = String(latest[field] ?? '').trim();
      if (!value) continue;
      // 与上一卷相同 → 不是"差异"，不注入
      if (previous && String(previous[field] ?? '').trim() === value) continue;
      parts.push(`${label}：${value}`);
    }
    if (!parts.length) continue;

    const line = `${name}（${parts.join('；')}）`;
    if (used + line.length > MAX_CHARACTER_STATE_CHARS) break;
    lines.push(line);
    used += line.length;
  }
  return lines.join('\n');
}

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
 * 给下一卷蓝图/首章使用的“上一卷交接包”。
 * 优先用压缩摘要；摘要缺失或失败时，用卷末悬念 + 末 3 章摘要兜底，
 * 保证上一卷的记忆断裂不会直接变成下一卷“新开一个故事”。
 */
export function previousVolumeHandoff(bookId: string, volumeIndex: number): string {
  if (volumeIndex <= 1) return '';
  const previousIndex = volumeIndex - 1;
  const volume = one<{ volume_index: number; title: string; cliffhanger: string }>(
    'SELECT volume_index, title, cliffhanger FROM volumes WHERE book_id = ? AND volume_index = ?',
    bookId, previousIndex,
  );
  const summary = one<{ summary: string }>(
    'SELECT summary FROM volume_summaries WHERE book_id = ? AND volume_index = ?',
    bookId, previousIndex,
  );
  const lastChapters = many<{ chapter_index: number; summary: string }>(
    `SELECT chapter_index, summary FROM chapters
     WHERE book_id = ? AND volume_index = ? AND summary <> ''
     ORDER BY chapter_index DESC LIMIT 3`,
    bookId, previousIndex,
  ).reverse();
  const states = characterStatesText(bookId, volumeIndex);
  const lines: string[] = [];

  if (volume) {
    lines.push(`第${previousIndex}卷《${volume.title || '未命名'}》`);
    if (volume.cliffhanger) lines.push(`卷末悬念：${volume.cliffhanger}`);
  }
  if (summary?.summary) {
    lines.push(`卷级概要：${summary.summary}`);
  } else if (!volume && !lastChapters.length) {
    return '';
  }
  if (lastChapters.length) {
    lines.push(`卷末章节摘要：${lastChapters.map((row) => `ch${row.chapter_index}：${row.summary}`).join('；')}`);
  }
  if (states) lines.push(`人物当前状态：${states}`);
  lines.push('硬性承接：本卷第一章必须从上一卷结尾的时间、地点、人物关系和未完成动作继续，禁止重置关系或另起无关故事。');
  return lines.join('\n').slice(0, 1800);
}

/**
 * 注入用文本：取当前卷之前的最近 MAX_VOLUME_SUMMARIES 卷，并按总字数上限截断。
 * 没有任何卷概要时返回空串 —— 调用方据此不注入该段（存量书输出不变）。
 *
 * `currentVolume` 用于防泄底（R7）：只取 `volume_index < currentVolume` 的概要。
 * 重生成第 N 卷章节时若把第 N 卷概要注入，模型会提前看到本卷结局。
 * 默认值为 Infinity 仅为兼容旧调用/测试；生产调用必须显式传当前卷号。
 */
export function volumeSummariesText(bookId: string, currentVolume = Number.POSITIVE_INFINITY): string {
  const rows = listVolumeSummaries(bookId).filter((row) => row.volume_index < currentVolume);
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
  // 演示模式需要人名来造人物状态；真实模型从摘要里自己读，不依赖这个
  const canon = one<{ canon_json: string | null; writing_profile_json: string | null }>(
    'SELECT canon_json, writing_profile_json FROM books WHERE id = ?', bookId,
  );
  const profile = profileFromRow(canon);
  const heroNames = ((JSON.parse(canon?.canon_json ?? '{}') as { protagonist_team?: Array<{ name?: string }> })
    .protagonist_team ?? []).map((item) => String(item.name ?? '')).filter(Boolean);
  try {
    const result = await callLlm({
      userId,
      apiKey: apiKeyFor(userId),
      prompt: buildVolumeSummaryPrompt({
        bookTitle, volumeIndex, chapterSummaries: joined,
        writingProfileBlock: profileBlockFor(profile),
      }),
      temperature: 0.3,
      maxTokens: LLM_BUDGETS.memorySummary,
      json: true,
      mock: () => mockVolumeSummary(volumeIndex, chapters, heroNames),
    });

    // 结构化输出：散文概要 + 本卷发生变化的人物状态。
    // 解析失败**降级**为「把原文当概要」（= P2a 行为）——人物状态是增强项，不该拖垮卷概要。
    const parsed = extractJson<{ volume_summary?: unknown; character_states?: unknown }>(result.content);
    const structured = parsed && typeof parsed.volume_summary === 'string' && parsed.volume_summary.trim()
      ? parsed.volume_summary.trim()
      : result.content.trim();
    const states = Array.isArray(parsed?.character_states)
      ? (parsed!.character_states as Array<Record<string, unknown>>).filter((item) => item && typeof item === 'object')
      : [];

    // 空输出不写半成品：宁可没有卷概要，也不要往记忆里塞一条空记录
    if (!structured) {
      logger.warn('volume_summary_empty', { bookId, volumeIndex });
      return false;
    }

    // 概要与人状态一起落库：要么都成功，要么都不写（避免只剩半条记忆）
    transaction(() => {
      exec(
        `INSERT INTO volume_summaries (id, book_id, volume_index, summary, source, chars, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (book_id, volume_index) DO NOTHING`,
        uid(), bookId, volumeIndex, structured, apiKeyFor(userId) ? 'compressed' : 'mock',
        structured.length, now(),
      );
      for (const state of states) {
        const characterId = String(state.id ?? '').trim();
        if (!characterId) continue;
        exec(
          `INSERT INTO character_states (id, book_id, character_id, volume_index, state_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT (book_id, character_id, volume_index) DO NOTHING`,
          uid(), bookId, characterId, volumeIndex, JSON.stringify(state), now(),
        );
      }
    });

    logEvent(userId, 'volume_summary_ready', { bookId, volumeIndex, chars: structured.length, characterStates: states.length });
    logger.info('volume_summary_ready', { bookId, volumeIndex, chars: structured.length, characterStates: states.length });
    return true;
  } catch (error) {
    // 长程记忆是增强项：失败只记录，不影响本卷结果与后续章节生成
    logger.warn('volume_summary_failed', { bookId, volumeIndex, message: (error as Error).message.slice(0, 160) });
    logEvent(userId, 'volume_summary_failed', { bookId, volumeIndex, message: (error as Error).message.slice(0, 200) });
    return false;
  }
}