import { Router } from 'express';
import { z } from 'zod';
import { aggregateMetrics, analyzeProse, buildCanonPrompt, PLATFORM_BLOCKS } from '@novel/engine';
import { exec, logEvent, many, now, one, parseJson, uid } from '../db';
import { requireAuth } from '../auth';
import { apiKeyFor, enqueueVolume } from '../generation';
import { callLlm, extractJson } from '../llm';
import { mockCanon } from '../mock';
import { asyncHandler } from '../http';

export const booksRouter = Router();
booksRouter.use(requireAuth);

interface BookRow {
  id: string; user_id: string; title: string; genre: string; platform: string; topic: string;
  core_setting: string; status: string; total_chapters: number; volume_size: number;
  words_per_chapter: number; canon_json: string | null; volumes_json: string | null;
  created_at: string; updated_at: string;
}

const createSchema = z.object({
  title: z.string().min(1).max(40),
  genre: z.string().min(1).max(24),
  platform: z.enum(['fanqie', 'qimao', 'qidian', 'generic']),
  topic: z.string().min(8).max(400),
  coreSetting: z.string().max(600).default(''),
  totalChapters: z.number().int().min(5).max(600).default(60),
  volumeSize: z.number().int().min(3).max(30).default(5),
  wordsPerChapter: z.number().int().min(1800).max(2600).default(2200),
});

/** 方案限额：trial 只能 1 本、每卷最多 3 章；creator 3 本、每卷 5 章；studio 不限。 */
const PLAN_LIMITS: Record<string, { books: number; chaptersPerVolume: number }> = {
  trial: { books: 1, chaptersPerVolume: 3 },
  creator: { books: 3, chaptersPerVolume: 30 },
  studio: { books: 99, chaptersPerVolume: 30 },
};

function ownBook(userId: string, bookId: string): BookRow | undefined {
  return one<BookRow>('SELECT * FROM books WHERE id = ? AND user_id = ?', bookId, userId);
}

function progressOf(bookId: string): { chapters: number; needsReview: number; words: number } {
  const row = one<{ chapters: number; needsReview: number; words: number }>(
    `SELECT COUNT(*) AS chapters,
            COALESCE(SUM(CASE WHEN status = 'needs_review' THEN 1 ELSE 0 END), 0) AS needsReview,
            COALESCE(SUM(word_count), 0) AS words
     FROM chapters WHERE book_id = ?`,
    bookId,
  );
  return { chapters: row?.chapters ?? 0, needsReview: row?.needsReview ?? 0, words: row?.words ?? 0 };
}

booksRouter.get('/', (req, res) => {
  const rows = many<BookRow>('SELECT * FROM books WHERE user_id = ? ORDER BY updated_at DESC', req.user!.id);
  res.json(rows.map((book) => {
    const progress = progressOf(book.id);
    return {
      id: book.id,
      title: book.title,
      genre: book.genre,
      platform: book.platform,
      status: book.status,
      totalChapters: book.total_chapters,
      volumeSize: book.volume_size,
      wordsPerChapter: book.words_per_chapter,
      chapterCount: progress.chapters,
      needsReview: progress.needsReview,
      wordTotal: progress.words,
      updatedAt: book.updated_at,
    };
  }));
});

booksRouter.post('/', (req, res) => {
  const parsed = createSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_input', message: parsed.error.issues[0].message });
    return;
  }
  const input = parsed.data;
  const plan = req.user!.plan ?? 'trial';
  const limits = PLAN_LIMITS[plan] ?? PLAN_LIMITS.trial;
  const owned = one<{ n: number }>('SELECT COUNT(*) AS n FROM books WHERE user_id = ?', req.user!.id)?.n ?? 0;
  if (owned >= limits.books) {
    res.status(403).json({
      error: 'plan_limit',
      message: `当前方案最多创建 ${limits.books} 本书，升级后可继续新建`,
    });
    return;
  }

  const volumeSize = Math.min(input.volumeSize, limits.chaptersPerVolume);
  const id = uid();
  exec(
    `INSERT INTO books (id, user_id, title, genre, platform, topic, core_setting, status,
      total_chapters, volume_size, words_per_chapter, canon_json, volumes_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'planning', ?, ?, ?, NULL, NULL, ?, ?)`,
    id, req.user!.id, input.title, input.genre, input.platform, input.topic, input.coreSetting,
    input.totalChapters, volumeSize, input.wordsPerChapter, now(), now(),
  );
  logEvent(req.user!.id, 'book_created', { bookId: id, genre: input.genre, platform: input.platform });
  res.status(201).json({ id, status: 'planning' });
});

booksRouter.get('/:id', (req, res) => {
  const book = ownBook(req.user!.id, req.params.id);
  if (!book) {
    res.status(404).json({ error: 'not_found', message: '书籍不存在' });
    return;
  }
  const chapters = many<Record<string, unknown>>(
    `SELECT id, chapter_index, volume_index, title, status, word_count, rounds, updated_at
     FROM chapters WHERE book_id = ? ORDER BY chapter_index ASC`, book.id,
  );
  const volumes = many<Record<string, unknown>>(
    'SELECT volume_index, title, theme, chapter_plan, status FROM volumes WHERE book_id = ? ORDER BY volume_index ASC',
    book.id,
  );
  const progress = progressOf(book.id);
  res.json({
    id: book.id,
    title: book.title,
    genre: book.genre,
    platform: book.platform,
    topic: book.topic,
    coreSetting: book.core_setting,
    status: book.status,
    totalChapters: book.total_chapters,
    volumeSize: book.volume_size,
    wordsPerChapter: book.words_per_chapter,
    canon: parseJson<Record<string, unknown> | null>(book.canon_json, null),
    volumes: volumes.map((volume) => ({
      volumeIndex: volume.volume_index,
      title: volume.title,
      theme: volume.theme,
      plannedChapters: Object.keys(parseJson<Record<string, string>>(String(volume.chapter_plan ?? '{}'), {})).length,
      status: volume.status,
    })),
    chapters: chapters.map((chapter) => ({
      id: chapter.id,
      chapterIndex: chapter.chapter_index,
      volumeIndex: chapter.volume_index,
      title: chapter.title,
      status: chapter.status,
      wordCount: chapter.word_count,
      rounds: chapter.rounds,
      updatedAt: chapter.updated_at,
    })),
    progress,
    updatedAt: book.updated_at,
  });
});

booksRouter.patch('/:id', (req, res) => {
  const book = ownBook(req.user!.id, req.params.id);
  if (!book) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  const parsed = z.object({ title: z.string().min(1).max(40).optional() }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_input' });
    return;
  }
  if (parsed.data.title) {
    exec('UPDATE books SET title = ?, updated_at = ? WHERE id = ?', parsed.data.title, now(), book.id);
  }
  res.json({ ok: true });
});

booksRouter.delete('/:id', (req, res) => {
  const book = ownBook(req.user!.id, req.params.id);
  if (!book) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  exec('DELETE FROM books WHERE id = ?', book.id);
  res.json({ ok: true });
});

/** 建立 canon：最长 3 分钟（真实模型），前端以步骤态展示。 */
booksRouter.post('/:id/plan', asyncHandler(async (req, res) => {
  const book = ownBook(req.user!.id, req.params.id);
  if (!book) {
    res.status(404).json({ error: 'not_found' });
    return;
  }

  const prompt = buildCanonPrompt({
    topic: book.topic,
    genre: book.genre,
    platform: PLATFORM_BLOCKS[book.platform] ? book.platform : 'generic',
    coreSetting: book.core_setting,
    totalChapters: book.total_chapters,
    volumeSize: book.volume_size,
    wordsPerChapter: book.words_per_chapter,
  });

  const result = await callLlm({
    userId: req.user!.id,
    apiKey: apiKeyFor(req.user!.id),
    prompt,
    json: true,
    temperature: 0.5,
    maxTokens: 8192,
    timeoutMs: 180_000,
    mock: () => JSON.stringify(mockCanon(book.topic)),
  });

  const canon = extractJson<Record<string, unknown>>(result.content);
  const heroes = (canon?.protagonist_team as unknown[] | undefined) ?? [];
  const rules = (canon?.invariant_rules as unknown[] | undefined) ?? [];
  if (!canon?.worldview || !canon?.main_line || heroes.length < 2 || rules.length < 3) {
    res.status(422).json({ error: 'canon_invalid', message: '设定卡结构不完整（需要世界观/主线/至少 2 名主角/至少 3 条铁律），请重试' });
    return;
  }

  const totalVolumes = Math.ceil(book.total_chapters / book.volume_size);
  const volumes = { volumes: Array.from({ length: totalVolumes }, (_, i) => ({
    volume_index: i + 1,
    title: `第${i + 1}卷`,
    chapter_plan: {},
  })) };

  exec(
    "UPDATE books SET canon_json = ?, volumes_json = ?, status = 'ready', updated_at = ? WHERE id = ?",
    JSON.stringify(canon), JSON.stringify(volumes), now(), book.id,
  );
  logEvent(req.user!.id, 'canon_ready', { bookId: book.id, mock: result.mock, volumes: totalVolumes });
  res.json({ canon, totalVolumes, mock: result.mock });
}));

booksRouter.post('/:id/generate', (req, res) => {
  const book = ownBook(req.user!.id, req.params.id);
  if (!book) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  if (!book.canon_json) {
    res.status(409).json({ error: 'canon_missing', message: '请先生成设定卡' });
    return;
  }
  const parsed = z.object({ volumeIndex: z.number().int().min(1) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_input', message: 'volumeIndex 必填' });
    return;
  }
  const totalVolumes = Math.ceil(book.total_chapters / book.volume_size);
  if (parsed.data.volumeIndex > totalVolumes) {
    res.status(400).json({ error: 'invalid_input', message: `卷号超出范围（共 ${totalVolumes} 卷）` });
    return;
  }
  const jobId = enqueueVolume(req.user!.id, book.id, parsed.data.volumeIndex);
  logEvent(req.user!.id, 'generation_started', { bookId: book.id, volumeIndex: parsed.data.volumeIndex });
  res.status(202).json({ jobId });
});

booksRouter.get('/:id/metrics', (req, res) => {
  const book = ownBook(req.user!.id, req.params.id);
  if (!book) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  const rows = many<{ chapter_index: number; title: string; metrics_json: string | null; status: string }>(
    'SELECT chapter_index, title, metrics_json, status FROM chapters WHERE book_id = ? ORDER BY chapter_index ASC', book.id,
  );
  const items = rows.map((row) => {
    const metrics = parseJson<ReturnType<typeof analyzeProse> | null>(row.metrics_json, null) ?? analyzeProse('');
    return { ...metrics, chapterIndex: row.chapter_index, title: row.title, status: row.status };
  });
  res.json({ summary: aggregateMetrics(items), chapters: items });
});

booksRouter.get('/:id/export', (req, res) => {
  const book = ownBook(req.user!.id, req.params.id);
  if (!book) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  const chapters = many<{ chapter_index: number; title: string; content: string }>(
    "SELECT chapter_index, title, content FROM chapters WHERE book_id = ? AND content <> '' ORDER BY chapter_index ASC", book.id,
  );
  const canon = parseJson<Record<string, unknown>>(book.canon_json, {});
  const heroes = (canon.protagonist_team as Array<Record<string, unknown>> | undefined) ?? [];
  const head = [
    `《${book.title}》`,
    `题材：${book.genre} ｜ 平台：${book.platform} ｜ 计划：${book.total_chapters} 章 / 每章约 ${book.words_per_chapter} 字`,
    '',
    '【简介】',
    book.topic,
    '',
    '【主要人物】',
    ...heroes.map((hero) => `- ${hero.name}（${hero.role}）：${hero.personality}`),
    '',
    `共导出 ${chapters.length} 章`,
    '',
  ].join('\n');
  const body = chapters.map((chapter) => `\n\n第${chapter.chapter_index}章 ${chapter.title.replace(/^第\d+章\s*/, '')}\n\n${chapter.content}`).join('');
  const text = `${head}${body}`;

  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(book.title)}.txt"`);
  res.send(text);
});
