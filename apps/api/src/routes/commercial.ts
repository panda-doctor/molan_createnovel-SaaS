import { Router } from 'express';
import { z } from 'zod';
import { buildCommercialReviewPrompt, COMMERCIAL_RUBRIC_VERSION, parseCommercialReview } from '@novel/engine';
import { exec, many, now, one, uid } from '../db';
import { requireAuth } from '../auth';
import { asyncHandler } from '../http';
import { apiKeyFor } from '../api-key';
import { callLlm } from '../llm';
import { LLM_BUDGETS } from '../llm-budgets';
import { assertContentAllowed, isModerationBlocked } from '../moderation';
import { profileBlockFor, profileFromRow } from '../writing-profile';
import { rateLimit } from '../rate-limit';

export const commercialRouter = Router();
commercialRouter.use(requireAuth);

interface BookRow {
  id: string; title: string; genre: string; topic: string; canon_json: string | null;
  writing_profile_json?: string | null;
}

function ownBook(userId: string, bookId: string): BookRow | undefined {
  return one<BookRow>(
    'SELECT id, title, genre, topic, canon_json, writing_profile_json FROM books WHERE id = ? AND user_id = ?',
    bookId, userId,
  );
}

const submissionCreateSchema = z.object({
  platform: z.string().trim().max(60).default(''),
  submittedAt: z.string().datetime().optional(),
  reviewStatus: z.enum(['pending', 'reviewing', 'rejected', 'signed']).default('pending'),
  editorScore: z.number().min(0).max(100).nullable().optional(),
  rejectReason: z.string().trim().max(500).optional(),
  signedAt: z.string().datetime().optional(),
  contractStatus: z.enum(['none', 'reviewing', 'signed']).default('none'),
}).strict();

const submissionUpdateSchema = z.object({
  reviewStatus: z.enum(['pending', 'reviewing', 'rejected', 'signed']).optional(),
  editorScore: z.number().min(0).max(100).nullable().optional(),
  rejectReason: z.string().trim().max(500).optional(),
  signedAt: z.string().datetime().optional(),
  contractStatus: z.enum(['none', 'reviewing', 'signed']).optional(),
  platform: z.string().trim().max(60).optional(),
}).strict();

function parseJsonValue(value: string | null): unknown {
  if (!value) return null;
  try { return JSON.parse(value); } catch { return null; }
}

commercialRouter.get('/:id/profile-history', (req, res) => {
  const book = ownBook(req.user!.id, req.params.id);
  if (!book) {
    res.status(404).json({ error: 'not_found', message: '书籍不存在' });
    return;
  }
  const rows = many<{
    id: string; action: string; before_json: string | null; after_json: string | null;
    actor: string; note: string; created_at: string;
  }>(
    `SELECT id, action, before_json, after_json, actor, note, created_at
       FROM profile_change_logs WHERE book_id = ? ORDER BY created_at DESC LIMIT 30`,
    book.id,
  );
  res.json({
    items: rows.map((row) => ({
      id: row.id,
      action: row.action,
      before: parseJsonValue(row.before_json),
      after: parseJsonValue(row.after_json),
      actor: row.actor,
      note: row.note,
      createdAt: row.created_at,
    })),
  });
});

commercialRouter.get('/:id/commercial-reviews', (req, res) => {
  const book = ownBook(req.user!.id, req.params.id);
  if (!book) {
    res.status(404).json({ error: 'not_found', message: '书籍不存在' });
    return;
  }
  const rows = many<{
    id: string; review_type: string; review_scope: string; rubric_version: string;
    score_json: string; issues_json: string; model: string | null; created_at: string;
  }>(
    `SELECT id, review_type, review_scope, rubric_version, score_json, issues_json, model, created_at
       FROM commercial_reviews WHERE book_id = ? ORDER BY created_at DESC LIMIT 20`,
    book.id,
  );
  res.json({
    items: rows.map((row) => {
      const raw = parseJsonValue(row.score_json) as { score?: number; summary?: string; scores?: Record<string, number> } | Record<string, number> | null;
      const nested = raw && typeof raw === 'object' && 'scores' in (raw as Record<string, unknown>)
        ? raw as { score?: number; summary?: string; scores?: Record<string, number> }
        : { score: (raw as { score?: number } | null)?.score ?? 0, summary: (raw as { summary?: string } | null)?.summary ?? '', scores: (raw ?? {}) as Record<string, number> };
      return {
        id: row.id,
        reviewType: row.review_type,
        reviewScope: row.review_scope,
        rubricVersion: row.rubric_version,
        score: nested.score ?? 0,
        summary: nested.summary ?? '',
        scores: nested.scores ?? {},
        issues: parseJsonValue(row.issues_json),
        model: row.model,
        createdAt: row.created_at,
      };
    }),
  });
});

/** 前 3–5 章商业质量评价：按需触发，失败不影响章节正文。 */
commercialRouter.post('/:id/commercial-reviews', rateLimit({ windowMs: 60_000, max: 3 }), asyncHandler(async (req, res) => {
  const book = ownBook(req.user!.id, req.params.id);
  if (!book) {
    res.status(404).json({ error: 'not_found', message: '书籍不存在' });
    return;
  }
  const chapters = many<{ chapter_index: number; title: string; content: string }>(
    `SELECT chapter_index, title, content FROM chapters
      WHERE book_id = ? ORDER BY chapter_index ASC LIMIT 5`,
    book.id,
  );
  if (!chapters.length) {
    res.status(409).json({ error: 'no_chapters', message: '至少生成一章后再做商业质量评价' });
    return;
  }
  // 目前只有「开篇前 5 章」这一种范围是真正按 scope 取数的；volume/book 曾经被接受但忽略，
  // 属于假选项 —— 先收窄为 opening，等有明确的产品定义与预算控制后再放开。
  const parsedInput = z.object({ reviewScope: z.enum(['opening']).default('opening') }).strict().safeParse(req.body ?? {});
  if (!parsedInput.success) {
    res.status(400).json({ error: 'invalid_input', message: parsedInput.error.issues[0].message });
    return;
  }
  const profile = profileFromRow(book);
  const profileBlock = profileBlockFor(profile);
  let result;
  try {
    result = await callLlm({
      userId: req.user!.id,
      apiKey: apiKeyFor(req.user!.id),
      prompt: buildCommercialReviewPrompt({
        bookTitle: book.title,
        genre: book.genre,
        profile,
        profileBlock,
        canonText: book.canon_json ?? '{}',
        chapters: chapters.map((chapter) => ({
          chapterIndex: chapter.chapter_index, title: chapter.title, content: chapter.content,
        })),
      }),
      temperature: 0.2,
      maxTokens: LLM_BUDGETS.storyCheck,
      json: true,
      timeoutMs: 120_000,
      mock: () => JSON.stringify({
        score: 72,
        summary: '演示模式：仅验证商业评价流程，不代表真实商业质量。',
        scores: {
          market_position: 72, opening_appeal: 72, core_setting: 72, protagonist: 72,
          narrative_quality: 72, commercial_potential: 72, reading_experience: 72,
        },
        issues: [],
      }),
    });
  } catch {
    res.status(502).json({ error: 'commercial_review_failed', message: '商业评价模型调用失败，请稍后重试' });
    return;
  }
  const review = parseCommercialReview(result.content);
  if (!review) {
    res.status(502).json({ error: 'commercial_review_invalid', message: '商业评价输出无法解析，请稍后重试' });
    return;
  }
  try {
    await assertContentAllowed({ text: review.summary, scene: 'rewrite_output', userId: req.user!.id });
  } catch (error) {
    if (isModerationBlocked(error)) {
      res.status(422).json({ error: 'content_rejected', message: (error as Error).message });
      return;
    }
    throw error;
  }
  const id = uid();
  const createdAt = now();
  exec(
    `INSERT INTO commercial_reviews (id, book_id, review_type, review_scope, rubric_version, score_json, issues_json, model, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, book.id, result.mock ? 'demo' : 'ai', parsedInput.data.reviewScope, COMMERCIAL_RUBRIC_VERSION,
    JSON.stringify({ score: review.score, summary: review.summary, scores: review.scores }),
    JSON.stringify(review.issues), result.model, createdAt,
  );
  res.status(201).json({
    id,
    reviewType: result.mock ? 'demo' : 'ai',
    reviewScope: parsedInput.data.reviewScope,
    rubricVersion: COMMERCIAL_RUBRIC_VERSION,
    score: review.score,
    summary: review.summary,
    scores: review.scores,
    issues: review.issues,
    model: result.model,
    createdAt,
  });
}));

commercialRouter.get('/:id/submissions', (req, res) => {
  const book = ownBook(req.user!.id, req.params.id);
  if (!book) {
    res.status(404).json({ error: 'not_found', message: '书籍不存在' });
    return;
  }
  const rows = many<Record<string, unknown>>(
    `SELECT id, book_id, platform, submitted_at, review_status, editor_score, reject_reason,
            signed_at, contract_status, created_at, updated_at
       FROM submission_records WHERE book_id = ? ORDER BY created_at DESC`,
    book.id,
  );
  res.json({
    items: rows.map((row) => ({
      id: row.id,
      bookId: row.book_id,
      platform: row.platform,
      submittedAt: row.submitted_at,
      reviewStatus: row.review_status,
      editorScore: row.editor_score,
      rejectReason: row.reject_reason,
      signedAt: row.signed_at,
      contractStatus: row.contract_status,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    })),
  });
});

commercialRouter.post('/:id/submissions', (req, res) => {
  const book = ownBook(req.user!.id, req.params.id);
  if (!book) {
    res.status(404).json({ error: 'not_found', message: '书籍不存在' });
    return;
  }
  const parsed = submissionCreateSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_input', message: parsed.error.issues[0].message });
    return;
  }
  const id = uid();
  const createdAt = now();
  const data = parsed.data;
  exec(
    `INSERT INTO submission_records
      (id, book_id, platform, submitted_at, review_status, editor_score, reject_reason, signed_at, contract_status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, book.id, data.platform, data.submittedAt ?? null, data.reviewStatus,
    data.editorScore ?? null, data.rejectReason ?? null, data.signedAt ?? null, data.contractStatus,
    createdAt, createdAt,
  );
  res.status(201).json({ ok: true, id });
});

commercialRouter.patch('/:id/submissions/:submissionId', (req, res) => {
  const book = ownBook(req.user!.id, req.params.id);
  if (!book) {
    res.status(404).json({ error: 'not_found', message: '书籍不存在' });
    return;
  }
  const parsed = submissionUpdateSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_input', message: parsed.error.issues[0].message });
    return;
  }
  const current = one<Record<string, unknown>>(
    'SELECT * FROM submission_records WHERE id = ? AND book_id = ?', req.params.submissionId, book.id,
  );
  if (!current) {
    res.status(404).json({ error: 'not_found', message: '投稿记录不存在' });
    return;
  }
  const data = parsed.data;
  const next = {
    platform: data.platform ?? current.platform,
    review_status: data.reviewStatus ?? current.review_status,
    editor_score: data.editorScore !== undefined ? data.editorScore : current.editor_score,
    reject_reason: data.rejectReason !== undefined ? data.rejectReason : current.reject_reason,
    signed_at: data.signedAt !== undefined ? data.signedAt : current.signed_at,
    contract_status: data.contractStatus ?? current.contract_status,
  };
  exec(
    `UPDATE submission_records
        SET platform = ?, review_status = ?, editor_score = ?, reject_reason = ?, signed_at = ?, contract_status = ?, updated_at = ?
      WHERE id = ?`,
    next.platform, next.review_status, next.editor_score, next.reject_reason, next.signed_at, next.contract_status,
    now(), current.id,
  );
  res.json({ ok: true, id: current.id });
});
