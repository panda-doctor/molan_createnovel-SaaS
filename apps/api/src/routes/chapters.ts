import { Router } from 'express';
import { z } from 'zod';
import { analyzeProse, buildLocalRewritePrompt, runQc } from '@novel/engine';
import { exec, logEvent, many, now, one, parseJson, uid } from '../db';
import { requireAuth } from '../auth';
import { apiKeyFor } from '../generation';
import { callLlm } from '../llm';
import { asyncHandler } from '../http';

export const chaptersRouter = Router();
chaptersRouter.use(requireAuth);

interface ChapterRow {
  id: string; book_id: string; volume_index: number; chapter_index: number; title: string;
  content: string; word_count: number; summary: string; status: string;
  qc_json: string | null; review_json: string | null; metrics_json: string | null;
  rounds: number; human_edited: number; updated_at: string;
}

function ownChapter(userId: string, chapterId: string): ChapterRow | undefined {
  return one<ChapterRow>(
    `SELECT c.* FROM chapters c JOIN books b ON b.id = c.book_id
     WHERE c.id = ? AND b.user_id = ?`, chapterId, userId,
  );
}

function nextVersionNo(chapterId: string): number {
  const row = one<{ maxNo: number }>('SELECT COALESCE(MAX(version_no), 0) AS maxNo FROM chapter_versions WHERE chapter_id = ?', chapterId);
  return (row?.maxNo ?? 0) + 1;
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
    status: chapter.status,
    rounds: chapter.rounds,
    humanEdited: Boolean(chapter.human_edited),
    qc: parseJson(chapter.qc_json, null),
    review: parseJson(chapter.review_json, null),
    metrics: parseJson(chapter.metrics_json, null),
    updatedAt: chapter.updated_at,
  });
});

/** 人工保存：生成新版本，保留完整版本链（可 diff、可回滚）。 */
chaptersRouter.patch('/:id', (req, res) => {
  const chapter = ownChapter(req.user!.id, req.params.id);
  if (!chapter) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  const parsed = z.object({ content: z.string().min(1), note: z.string().max(120).optional() }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_input', message: '正文不能为空' });
    return;
  }
  const content = parsed.data.content;
  const qc = runQc(content);
  const metrics = analyzeProse(content);
  exec(
    `UPDATE chapters SET content = ?, word_count = ?, qc_json = ?, metrics_json = ?, human_edited = 1, updated_at = ?
     WHERE id = ?`,
    content, qc.wordCount, JSON.stringify(qc), JSON.stringify(metrics), now(), chapter.id,
  );
  addVersion(chapter.id, 'human', content, parsed.data.note ?? '人工保存');
  logEvent(req.user!.id, 'chapter_saved', { chapterId: chapter.id, wordCount: qc.wordCount });
  res.json({ ok: true, wordCount: qc.wordCount, qc, metrics });
});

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
  const qc = runQc(version.content);
  exec(
    'UPDATE chapters SET content = ?, word_count = ?, qc_json = ?, metrics_json = ?, human_edited = 1, updated_at = ? WHERE id = ?',
    version.content, qc.wordCount, JSON.stringify(qc), JSON.stringify(analyzeProse(version.content)), now(), chapter.id,
  );
  addVersion(chapter.id, 'rollback', version.content, `回滚到 v${parsed.data.versionNo}`);
  logEvent(req.user!.id, 'chapter_rolled_back', { chapterId: chapter.id, versionNo: parsed.data.versionNo });
  res.json({ ok: true, content: version.content });
});

/** 局部重写：返回预览文本，不直接落库（作者确认后再 PATCH 保存）。 */
chaptersRouter.post('/:id/rewrite', asyncHandler(async (req, res) => {
  const chapter = ownChapter(req.user!.id, req.params.id);
  if (!chapter) {
    res.status(404).json({ error: 'not_found' });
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

  const result = await callLlm({
    userId: req.user!.id,
    apiKey: apiKeyFor(req.user!.id),
    temperature: 0.7,
    maxTokens: 2048,
    prompt: buildLocalRewritePrompt({
      bookTitle: '本书', chapterIndex: chapter.chapter_index, before, selection, after, instruction, targetWords: target,
    }),
    mock: () => selection,
  });

  logEvent(req.user!.id, 'chapter_local_rewrite', { chapterId: chapter.id, mock: result.mock });
  res.json({ text: result.content.trim(), mock: result.mock });
}));

chaptersRouter.post('/:id/approve', (req, res) => {
  const chapter = ownChapter(req.user!.id, req.params.id);
  if (!chapter) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  exec("UPDATE chapters SET status = 'approved', updated_at = ? WHERE id = ?", now(), chapter.id);
  logEvent(req.user!.id, 'chapter_approved', { chapterId: chapter.id });
  res.json({ ok: true, status: 'approved' });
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
