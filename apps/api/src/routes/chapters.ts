import { Router } from 'express';
import { z } from 'zod';
import { analyzeProse, buildLocalRewritePrompt, runQc } from '@novel/engine';
import { exec, logEvent, many, now, one, parseJson, run, uid } from '../db';
import { requireAuth } from '../auth';
import { apiKeyFor, enqueueChapter } from '../generation';
import { refreshChapterSummary, scheduleSummaryRefresh } from '../memory';
import { isUnlimited, limitsForUser, planOf, trialBlock } from '../plans';
import { quotaFor, regenUsed } from '../quotas';
import { callLlm } from '../llm';
import { assertContentAllowed, isModerationBlocked } from '../moderation';
import { asyncHandler } from '../http';
import { povConstraintFor, profileBlockFor, profileFromRow, qcOptionsFor } from '../writing-profile';

export const chaptersRouter = Router();
chaptersRouter.use(requireAuth);

interface ChapterRow {
  id: string; book_id: string; volume_index: number; chapter_index: number; title: string;
  content: string; word_count: number; summary: string; status: string;
  qc_json: string | null; review_json: string | null; metrics_json: string | null;
  rounds: number; human_edited: number; summary_stale: number; updated_at: string;
  ai_generated: number; ai_label_version: string | null; ai_model: string | null;
  review_note: string | null;
  /** 生成追溯（见 generation.ts 的 promptSnapshot / memoryTrace） */
  prompt_hash: string | null; prompt_versions_json: string | null; memory_json: string | null;
  /** 生成这一章时的画像快照（c.writing_profile_json） */
  writing_profile_json?: string | null;
  /** 书当前的画像（b.writing_profile_json 的别名；生成后改过画像时与上面不同） */
  book_writing_profile_json?: string | null;
}

function ownChapter(userId: string, chapterId: string): ChapterRow | undefined {
  return one<ChapterRow>(
    `SELECT c.*, b.writing_profile_json AS book_writing_profile_json FROM chapters c JOIN books b ON b.id = c.book_id
     WHERE c.id = ? AND b.user_id = ?`, chapterId, userId,
  );
}

function nextVersionNo(chapterId: string): number {
  const row = one<{ maxNo: number }>('SELECT COALESCE(MAX(version_no), 0) AS maxNo FROM chapter_versions WHERE chapter_id = ?', chapterId);
  return (row?.maxNo ?? 0) + 1;
}

function chapterProfile(chapter: ChapterRow) {
  return profileFromRow({ writing_profile_json: chapter.book_writing_profile_json ?? null });
}

function addVersion(chapterId: string, source: string, content: string, note: string): void {
  exec(
    'INSERT INTO chapter_versions (id, chapter_id, version_no, source, content, word_count, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    uid(), chapterId, nextVersionNo(chapterId), source, content, runQc(content).wordCount, note, now(),
  );
}

chaptersRouter.get('/:id', (req, res) => {
  const chapter = ownChapter(req.user!.id, req.params.id);
  if (!chapter) {
    res.status(404).json({ error: 'not_found', message: '章节不存在' });
    return;
  }
  res.json({
    id: chapter.id,
    bookId: chapter.book_id,
    volumeIndex: chapter.volume_index,
    chapterIndex: chapter.chapter_index,
    title: chapter.title,
    content: chapter.content,
    wordCount: chapter.word_count,
    summary: chapter.summary,
    // 正文改过但摘要还没重算完：前端据此显示"记忆待更新"
    summaryStale: Boolean(chapter.summary_stale),
    status: chapter.status,
    rounds: chapter.rounds,
    humanEdited: Boolean(chapter.human_edited),
    aiGenerated: Boolean(chapter.ai_generated),
    aiLabelVersion: chapter.ai_label_version ?? null,
    aiModel: chapter.ai_model ?? null,
    qc: parseJson(chapter.qc_json, null),
    review: parseJson(chapter.review_json, null),
    writingProfile: profileFromRow(chapter),
    metrics: parseJson(chapter.metrics_json, null),
    reviewNote: chapter.review_note ?? '',
    // 生成追溯：这一章用的是哪一版提示词、以及实际注入了哪些记忆（不含正文，无隐私面）
    promptHash: chapter.prompt_hash ?? null,
    promptVersions: parseJson(chapter.prompt_versions_json, null),
    memory: parseJson(chapter.memory_json, null),
    updatedAt: chapter.updated_at,
  });
});

/**
 * 人工保存：生成新版本，保留完整版本链（可 diff、可回滚）。
 * 并发保护：请求带上读取时的 updatedAt，条件更新失败返回 409（不带则视为强制覆盖）。
 * 记忆保护：正文变了就把 summary_stale 置 1，并异步重算摘要，避免下一章按旧摘要生成。
 */
chaptersRouter.patch('/:id', asyncHandler(async (req, res) => {
  const chapter = ownChapter(req.user!.id, req.params.id);
  if (!chapter) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  const parsed = z.object({
    content: z.string().min(1),
    note: z.string().max(120).optional(),
    updatedAt: z.string().min(1).max(40).optional(),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_input', message: '正文不能为空' });
    return;
  }
  const content = parsed.data.content;
  try {
    await assertContentAllowed({ text: content, scene: 'rewrite_output', userId: req.user!.id, chapterId: req.params.id });
  } catch (error) {
    if (isModerationBlocked(error)) {
      res.status(422).json({ error: 'content_rejected', message: (error as Error).message });
      return;
    }
    throw error;
  }
  const profile = chapterProfile(chapter);
  const qc = runQc(content, qcOptionsFor(profile));
  const metrics = analyzeProse(content);
  const nextUpdatedAt = now();
  const changes = parsed.data.updatedAt
    ? run(
      `UPDATE chapters SET content = ?, word_count = ?, qc_json = ?, metrics_json = ?, human_edited = 1,
        summary_stale = 1, updated_at = ?
       WHERE id = ? AND updated_at = ?`,
      content, qc.wordCount, JSON.stringify(qc), JSON.stringify(metrics), nextUpdatedAt,
      chapter.id, parsed.data.updatedAt,
    )
    : run(
      `UPDATE chapters SET content = ?, word_count = ?, qc_json = ?, metrics_json = ?, human_edited = 1,
        summary_stale = 1, updated_at = ?
       WHERE id = ?`,
      content, qc.wordCount, JSON.stringify(qc), JSON.stringify(metrics), nextUpdatedAt, chapter.id,
    );

  if (changes === 0) {
    const latest = ownChapter(req.user!.id, chapter.id);
    res.status(409).json({
      error: 'conflict',
      message: '章节已在其他窗口被修改，请载入最新版本后再保存',
      currentUpdatedAt: latest?.updated_at ?? null,
      currentWordCount: latest?.word_count ?? null,
    });
    return;
  }

  addVersion(chapter.id, 'human', content, parsed.data.note ?? '人工保存');
  scheduleSummaryRefresh(chapter.id);
  logEvent(req.user!.id, 'chapter_saved', { chapterId: chapter.id, wordCount: qc.wordCount, summaryStale: true });
  res.json({ ok: true, wordCount: qc.wordCount, qc, metrics, updatedAt: nextUpdatedAt, summaryStale: true });
}));

/** 手动重算记忆：后台刷新失败（如 Key 失效）时，给作者一个重试入口。 */
chaptersRouter.post('/:id/summary', asyncHandler(async (req, res) => {
  const chapter = ownChapter(req.user!.id, req.params.id);
  if (!chapter) {
    res.status(404).json({ error: 'not_found', message: '章节不存在' });
    return;
  }
  const summary = await refreshChapterSummary(chapter.id);
  logEvent(req.user!.id, 'chapter_summary_refreshed', { chapterId: chapter.id, manual: true });
  res.json({ ok: true, summary, summaryStale: false });
}));

/**
 * 人工编辑记忆：模型摘要写错（人名/情节/伏笔）时，作者可直接修正措辞，而不只是重算。
 * 摘要会注入后续 3 章的提示词，因此内容同样需要过审（场景与正文保存一致）。
 *
 * 并发保护与正文保存同一套语义：带 updatedAt 基线时条件更新，0 行返回 409。
 * 与后台重算的关系：`memory.refreshChapterSummary` 用的是 `WHERE id = ? AND updated_at = ?`，
 * 这里写入时更新了 updated_at，因此正在并发跑的异步重算会被那次条件更新自然拒绝，
 * 不会覆盖作者刚改好的摘要（集成测试「手改摘要不被并发重算覆盖」固化该不变量）。
 */
chaptersRouter.patch('/:id/summary', asyncHandler(async (req, res) => {
  const chapter = ownChapter(req.user!.id, req.params.id);
  if (!chapter) {
    res.status(404).json({ error: 'not_found', message: '章节不存在' });
    return;
  }
  // 试用到期不拦：摘要编辑属于「手动改稿」，与 PATCH /chapters/:id 的口径一致
  const parsed = z.object({
    summary: z.string().trim().min(1).max(600),
    updatedAt: z.string().min(1).max(40).optional(),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_input', message: '摘要不能为空，且不超过 600 字' });
    return;
  }

  const summary = parsed.data.summary;
  try {
    await assertContentAllowed({ text: summary, scene: 'rewrite_output', userId: req.user!.id, chapterId: req.params.id });
  } catch (error) {
    if (isModerationBlocked(error)) {
      res.status(422).json({ error: 'content_rejected', message: (error as Error).message });
      return;
    }
    throw error;
  }

  const nextUpdatedAt = now();
  const changes = parsed.data.updatedAt
    ? run(
      'UPDATE chapters SET summary = ?, summary_stale = 0, updated_at = ? WHERE id = ? AND updated_at = ?',
      summary, nextUpdatedAt, chapter.id, parsed.data.updatedAt,
    )
    : run(
      'UPDATE chapters SET summary = ?, summary_stale = 0, updated_at = ? WHERE id = ?',
      summary, nextUpdatedAt, chapter.id,
    );

  if (changes === 0) {
    const latest = ownChapter(req.user!.id, chapter.id);
    res.status(409).json({
      error: 'conflict',
      message: '章节已在其他窗口被修改，请载入最新版本后再保存',
      currentUpdatedAt: latest?.updated_at ?? null,
    });
    return;
  }

  logEvent(req.user!.id, 'chapter_summary_edited', {
    chapterId: chapter.id, before: chapter.summary.length, after: summary.length,
  });
  res.json({ ok: true, summary, summaryStale: false, updatedAt: nextUpdatedAt });
}));

/**
 * 删除章节：版本链随外键级联删除；feedback 无外键，需显式清理。
 * 删除后重跑整卷只会补这一章（生成进度以「章节是否存在」为唯一事实源）。
 */
chaptersRouter.delete('/:id', (req, res) => {
  const chapter = ownChapter(req.user!.id, req.params.id);
  if (!chapter) {
    res.status(404).json({ error: 'not_found', message: '章节不存在' });
    return;
  }
  exec('DELETE FROM feedback WHERE chapter_id = ?', chapter.id);
  exec('DELETE FROM chapters WHERE id = ?', chapter.id);
  exec('UPDATE books SET updated_at = ? WHERE id = ?', now(), chapter.book_id);
  logEvent(req.user!.id, 'chapter_deleted', { chapterId: chapter.id, chapterIndex: chapter.chapter_index });
  res.json({ ok: true, chapterIndex: chapter.chapter_index });
});

/**
 * 单章重新生成：异步任务，前端用 SSE 跟踪。
 * 覆盖正文并追加新版本，历史版本仍可回滚。
 */
chaptersRouter.post('/:id/regenerate', asyncHandler(async (req, res) => {
  const chapter = ownChapter(req.user!.id, req.params.id);
  if (!chapter) {
    res.status(404).json({ error: 'not_found', message: '章节不存在' });
    return;
  }
  const blocked = trialBlock(req.user!);
  if (blocked) {
    res.status(403).json(blocked);
    return;
  }

  // 免费版：导出 TXT 后不再允许重生成；每章仅 1 次免费重生成
  if (!isUnlimited(req.user!) && planOf(req.user!.plan) === 'trial') {
    const book = one<{ exported_at: string | null }>(
      'SELECT exported_at FROM books WHERE id = ? AND user_id = ?',
      chapter.book_id, req.user!.id,
    );
    if (book?.exported_at) {
      res.status(403).json({
        error: 'export_locked',
        message: '这本书已导出 TXT，免费版不再支持重新生成；如需继续打磨请升级方案',
      });
      return;
    }

    // 试用版每日额度覆盖“新章 + 重生成”：当天已生成过一章后，旧章也不能再重生成。
    const quota = quotaFor(req.user!.id, chapter.book_id, req.user!.plan, isUnlimited(req.user!));
    if (planOf(req.user!.plan) === 'trial' && quota.remaining !== null && quota.remaining <= 0) {
      res.status(403).json({
        error: 'daily_limit',
        message: '今日生成额度已用完（每天 1 章，重生成也计入），明天再来或升级方案',
      });
      return;
    }

    const limit = limitsForUser(req.user!).freeRegeneratePerChapter ?? 0;
    if (regenUsed(chapter.book_id, chapter.chapter_index) >= limit) {
      res.status(403).json({
        error: 'regen_limit',
        message: '该章已使用过 1 次免费重生成额度',
      });
      return;
    }
  }

  const jobId = enqueueChapter(req.user!.id, chapter.book_id, chapter.volume_index, chapter.chapter_index, 'regen');
  logEvent(req.user!.id, 'chapter_regenerate_started', {
    chapterId: chapter.id, chapterIndex: chapter.chapter_index, jobId,
  });
  res.status(202).json({ jobId });
}));

chaptersRouter.get('/:id/versions', (req, res) => {
  const chapter = ownChapter(req.user!.id, req.params.id);
  if (!chapter) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  const versions = many<Record<string, unknown>>(
    'SELECT version_no, source, word_count, note, created_at FROM chapter_versions WHERE chapter_id = ? ORDER BY version_no DESC',
    chapter.id,
  );
  res.json(versions);
});

chaptersRouter.get('/:id/versions/:versionNo', (req, res) => {
  const chapter = ownChapter(req.user!.id, req.params.id);
  if (!chapter) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  const version = one<{ version_no: number; content: string; source: string; created_at: string }>(
    'SELECT version_no, content, source, created_at FROM chapter_versions WHERE chapter_id = ? AND version_no = ?',
    chapter.id, Number(req.params.versionNo),
  );
  if (!version) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  res.json(version);
});

chaptersRouter.post('/:id/rollback', (req, res) => {
  const chapter = ownChapter(req.user!.id, req.params.id);
  if (!chapter) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  const parsed = z.object({ versionNo: z.number().int().min(1) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_input' });
    return;
  }
  const version = one<{ content: string }>(
    'SELECT content FROM chapter_versions WHERE chapter_id = ? AND version_no = ?',
    chapter.id, parsed.data.versionNo,
  );
  if (!version) {
    res.status(404).json({ error: 'version_not_found' });
    return;
  }
  const qc = runQc(version.content, qcOptionsFor(chapterProfile(chapter)));
  const nextUpdatedAt = now();
  exec(
    `UPDATE chapters SET content = ?, word_count = ?, qc_json = ?, metrics_json = ?, human_edited = 1,
      summary_stale = 1, updated_at = ?
     WHERE id = ?`,
    version.content, qc.wordCount, JSON.stringify(qc), JSON.stringify(analyzeProse(version.content)), nextUpdatedAt,
    chapter.id,
  );
  addVersion(chapter.id, 'rollback', version.content, `回滚到 v${parsed.data.versionNo}`);
  scheduleSummaryRefresh(chapter.id);
  logEvent(req.user!.id, 'chapter_rolled_back', { chapterId: chapter.id, versionNo: parsed.data.versionNo, summaryStale: true });
  res.json({ ok: true, content: version.content, updatedAt: nextUpdatedAt, summaryStale: true });
});

/** 局部重写：返回预览文本，不直接落库（作者确认后再 PATCH 保存）。 */
chaptersRouter.post('/:id/rewrite', asyncHandler(async (req, res) => {
  const chapter = ownChapter(req.user!.id, req.params.id);
  if (!chapter) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  const blocked = trialBlock(req.user!);
  if (blocked) {
    res.status(403).json(blocked);
    return;
  }
  const parsed = z.object({
    selection: z.string().min(1).max(4000),
    instruction: z.string().max(200).default('提升画面感与节奏，保持人物语气一致'),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_input', message: '请先选中要改写的段落' });
    return;
  }

  const { selection, instruction } = parsed.data;
  const position = chapter.content.indexOf(selection);
  if (position === -1) {
    res.status(400).json({ error: 'selection_not_found', message: '选中内容与正文不匹配，请重新选择' });
    return;
  }
  const before = chapter.content.slice(Math.max(0, position - 400), position);
  const after = chapter.content.slice(position + selection.length, position + selection.length + 400);
  const target = { min: Math.max(60, Math.round(selection.length * 0.8)), max: Math.round(selection.length * 1.2) };

  const profile = chapterProfile(chapter);
  const profileBlock = profileBlockFor(profile);
  const chapterRow = one<{ title: string }>('SELECT title FROM books WHERE id = ?', chapter.book_id);
  const result = await callLlm({
    userId: req.user!.id,
    apiKey: apiKeyFor(req.user!.id),
    temperature: 0.7,
    maxTokens: 2048,
    prompt: buildLocalRewritePrompt({
      bookTitle: chapterRow?.title ?? '本书', chapterIndex: chapter.chapter_index, before, selection, after, instruction, targetWords: target,
      writingProfileBlock: profileBlock,
      povConstraint: povConstraintFor(profile),
    }),
    mock: () => selection,
  });

  try {
    await assertContentAllowed({ text: result.content, scene: 'rewrite_output', userId: req.user!.id, chapterId: req.params.id });
  } catch (error) {
    if (isModerationBlocked(error)) {
      res.status(422).json({ error: 'content_rejected', message: (error as Error).message });
      return;
    }
    throw error;
  }

  logEvent(req.user!.id, 'chapter_local_rewrite', { chapterId: chapter.id, mock: result.mock });
  res.json({ text: result.content.trim(), mock: result.mock });
}));

chaptersRouter.post('/:id/approve', (req, res) => {
  const chapter = ownChapter(req.user!.id, req.params.id);
  if (!chapter) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  exec(
    "UPDATE chapters SET status = 'approved', review_note = NULL, updated_at = ? WHERE id = ?",
    now(), chapter.id,
  );
  logEvent(req.user!.id, 'chapter_approved', { chapterId: chapter.id });
  res.json({ ok: true, status: 'approved' });
});

/**
 * 打回修改：人工审稿结论，章节回到 needs_review，原因存 review_note。
 * 与 feedback 区分：feedback 评价模型是否有用，review_note 是作者给下一轮的具体修改要求。
 */
chaptersRouter.post('/:id/reject', (req, res) => {
  const chapter = ownChapter(req.user!.id, req.params.id);
  if (!chapter) {
    res.status(404).json({ error: 'not_found', message: '章节不存在' });
    return;
  }
  const parsed = z.object({
    reason: z.string().max(300).optional().default(''),
  }).safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_input', message: '打回原因最多 300 字' });
    return;
  }
  const reason = parsed.data.reason.trim();
  exec(
    "UPDATE chapters SET status = 'needs_review', review_note = ?, updated_at = ? WHERE id = ?",
    reason || null, now(), chapter.id,
  );
  logEvent(req.user!.id, 'chapter_rejected', { chapterId: chapter.id, hasReason: Boolean(reason) });
  res.json({ ok: true, status: 'needs_review', reviewNote: reason });
});

chaptersRouter.post('/:id/feedback', (req, res) => {
  const chapter = ownChapter(req.user!.id, req.params.id);
  if (!chapter) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  const parsed = z.object({
    verdict: z.enum(['useful', 'useless']),
    reason: z.string().max(300).default(''),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_input' });
    return;
  }
  exec(
    'INSERT INTO feedback (id, user_id, chapter_id, verdict, reason, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    uid(), req.user!.id, chapter.id, parsed.data.verdict, parsed.data.reason, now(),
  );
  logEvent(req.user!.id, 'chapter_feedback', { chapterId: chapter.id, verdict: parsed.data.verdict });
  res.json({ ok: true });
});
