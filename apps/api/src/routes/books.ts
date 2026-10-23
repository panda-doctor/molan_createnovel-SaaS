import { Router } from 'express';
import { z } from 'zod';
import { aggregateMetrics, analyzeProse, buildCanonPrompt, PLATFORM_BLOCKS } from '@novel/engine';
import { exec, logEvent, many, now, one, parseJson, uid } from '../db';
import { requireAuth } from '../auth';
import { apiKeyFor, enqueueChapter, enqueueVolume } from '../generation';
import { callLlm, extractJson } from '../llm';
import { mockCanon } from '../mock';
import { asyncHandler } from '../http';
import { limitsFor, planOf, trialBlock, trialState } from '../plans';
import { quotaFor } from '../quotas';

export const booksRouter = Router();
booksRouter.use(requireAuth);

interface BookRow {
  id: string; user_id: string; title: string; genre: string; platform: string; topic: string;
  core_setting: string; status: string; total_chapters: number; volume_size: number;
  words_per_chapter: number; canon_json: string | null; volumes_json: string | null;
  exported_at: string | null;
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
  // 试用到期后不允许再建书（已有书籍仍可阅读/改稿/导出）
  const blocked = trialBlock(req.user!);
  if (blocked) {
    res.status(403).json(blocked);
    return;
  }
  const limits = limitsFor(req.user!.plan);
  const owned = one<{ n: number }>('SELECT COUNT(*) AS n FROM books WHERE user_id = ?', req.user!.id)?.n ?? 0;
  if (owned >= limits.books) {
    res.status(403).json({
      error: 'plan_limit',
      message: `当前方案最多创建 ${limits.books} 本书，升级后可继续新建`,
    });
    return;
  }

  const volumeSize = Math.min(input.volumeSize, limits.volumeSize);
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
    'SELECT volume_index, title, theme, cliffhanger, chapter_plan, status FROM volumes WHERE book_id = ? ORDER BY volume_index ASC',
    book.id,
  );
  const progress = progressOf(book.id);
  const limits = limitsFor(req.user!.plan);
  const quota = quotaFor(req.user!.id, book.id, req.user!.plan);
  const trial = trialState(req.user!);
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
    volumes: volumes.map((volume) => {
      const chapterPlan = parseJson<Record<string, string>>(String(volume.chapter_plan ?? '{}'), {});
      return {
        volumeIndex: volume.volume_index,
        title: volume.title,
        theme: volume.theme,
        cliffhanger: volume.cliffhanger,
        plannedChapters: Object.keys(chapterPlan).length,
        // 明细返回给前端编辑蓝图用；之前只给数量，导致设定偏了无法修正
        chapterPlan,
        status: volume.status,
      };
    }),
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
    quota: {
      plan: planOf(req.user!.plan),
      trialEndsAt: trial.endsAt,
      trialDaysLeft: trial.daysLeft,
      trialExpired: trial.expired,
      dailyLimit: quota.limit,
      generatedToday: quota.used,
      remainingToday: quota.remaining,
      exportedAt: book.exported_at,
      // 整卷/下一章入口是否可用；到期后仅保留阅读、改稿、导出
      canGenerate: !trial.expired && (quota.remaining === null || quota.remaining > 0),
      // 免费版导出 TXT 后不再允许重生成；creator/studio 不受此限
      freeRegenerateAllowed: !trial.expired
        && (limits.freeRegeneratePerChapter == null || !book.exported_at),
    },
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

/**
 * 编辑设定卡：整体替换 canon，只影响后续生成，不回溯改写已生成章节。
 * 校验口径与 POST /:id/plan 保持一致，避免把结构不完整的 canon 写进库。
 */
booksRouter.patch('/:id/canon', (req, res) => {
  const book = ownBook(req.user!.id, req.params.id);
  if (!book) {
    res.status(404).json({ error: 'not_found', message: '书籍不存在' });
    return;
  }
  const parsed = z.object({ canon: z.record(z.string(), z.unknown()) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_input', message: 'canon 必须是对象' });
    return;
  }

  const canon = parsed.data.canon;
  const heroes = Array.isArray(canon.protagonist_team) ? canon.protagonist_team : [];
  const rules = Array.isArray(canon.invariant_rules) ? canon.invariant_rules : [];
  if (!canon.worldview || !canon.main_line || heroes.length < 2 || rules.length < 3) {
    res.status(422).json({
      error: 'canon_invalid',
      message: '设定卡结构不完整（需要世界观/主线/至少 2 名主角/至少 3 条铁律）',
    });
    return;
  }

  exec('UPDATE books SET canon_json = ?, updated_at = ? WHERE id = ?', JSON.stringify(canon), now(), book.id);
  logEvent(req.user!.id, 'canon_updated', { bookId: book.id });
  res.json({ ok: true, canon });
});

/**
 * 编辑卷蓝图：章号必须落在本卷范围内。
 * 已生成章节不会因蓝图修改而重写，只影响尚未生成的章节。
 */
booksRouter.patch('/:id/volumes/:volumeIndex', (req, res) => {
  const book = ownBook(req.user!.id, req.params.id);
  if (!book) {
    res.status(404).json({ error: 'not_found', message: '书籍不存在' });
    return;
  }
  const volumeIndex = Number(req.params.volumeIndex);
  if (!Number.isInteger(volumeIndex) || volumeIndex < 1) {
    res.status(400).json({ error: 'invalid_input', message: '卷号不合法' });
    return;
  }

  const volume = one<{ id: string; title: string; theme: string; cliffhanger: string; chapter_plan: string }>(
    'SELECT id, title, theme, cliffhanger, chapter_plan FROM volumes WHERE book_id = ? AND volume_index = ?',
    book.id, volumeIndex,
  );
  if (!volume) {
    res.status(404).json({ error: 'not_found', message: '该卷尚无蓝图，请先生成该卷' });
    return;
  }

  const parsed = z.object({
    title: z.string().min(1).max(40).optional(),
    theme: z.string().max(200).optional(),
    cliffhanger: z.string().max(300).optional(),
    chapterPlan: z.record(z.string(), z.string().max(500)).optional(),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_input', message: parsed.error.issues[0].message });
    return;
  }

  const start = (volumeIndex - 1) * book.volume_size + 1;
  const end = Math.min(volumeIndex * book.volume_size, book.total_chapters);
  if (parsed.data.chapterPlan) {
    for (const key of Object.keys(parsed.data.chapterPlan)) {
      const chapterNo = Number(key);
      if (!Number.isInteger(chapterNo) || chapterNo < start || chapterNo > end) {
        res.status(400).json({
          error: 'invalid_input',
          message: `章号 ${key} 超出本卷第 ${start}-${end} 章范围`,
        });
        return;
      }
    }
  }

  const nextTitle = parsed.data.title ?? volume.title;
  const nextTheme = parsed.data.theme ?? volume.theme;
  const nextCliffhanger = parsed.data.cliffhanger ?? volume.cliffhanger;
  const nextPlan = parsed.data.chapterPlan ? JSON.stringify(parsed.data.chapterPlan) : volume.chapter_plan;

  exec(
    'UPDATE volumes SET title = ?, theme = ?, cliffhanger = ?, chapter_plan = ? WHERE id = ?',
    nextTitle, nextTheme, nextCliffhanger, nextPlan, volume.id,
  );
  exec('UPDATE books SET updated_at = ? WHERE id = ?', now(), book.id);
  logEvent(req.user!.id, 'volume_plan_updated', { bookId: book.id, volumeIndex });
  res.json({
    ok: true,
    volume: {
      volumeIndex,
      title: nextTitle,
      theme: nextTheme,
      cliffhanger: nextCliffhanger,
      chapterPlan: parseJson<Record<string, string>>(nextPlan, {}),
    },
  });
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
  // 试用到期后不再消耗模型生成设定卡；已有设定仍可编辑
  const blocked = trialBlock(req.user!);
  if (blocked) {
    res.status(403).json(blocked);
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

/** 整卷生成：免费版不走这里（改为 generate-next），创作者按当日剩余额度截断。 */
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
  const blocked = trialBlock(req.user!);
  if (blocked) {
    res.status(403).json(blocked);
    return;
  }
  if (planOf(req.user!.plan) === 'trial') {
    res.status(403).json({
      error: 'plan_requires_chapter',
      message: '免费版每天生成 1 章，请使用「生成下一章」',
    });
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

  const start = (parsed.data.volumeIndex - 1) * book.volume_size + 1;
  const end = Math.min(parsed.data.volumeIndex * book.volume_size, book.total_chapters);
  const existing = new Set(
    many<{ chapter_index: number }>(
      'SELECT chapter_index FROM chapters WHERE book_id = ? AND chapter_index BETWEEN ? AND ?',
      book.id, start, end,
    ).map((row) => row.chapter_index),
  );
  const pending: number[] = [];
  for (let index = start; index <= end; index += 1) {
    if (!existing.has(index)) pending.push(index);
  }
  if (!pending.length) {
    res.status(409).json({ error: 'already_generated', message: '本卷章节已全部生成' });
    return;
  }

  const quota = quotaFor(req.user!.id, book.id, req.user!.plan);
  if (quota.remaining !== null && quota.remaining <= 0) {
    res.status(403).json({
      error: 'daily_limit',
      message: `今日生成额度已用完（${quota.limit} 章/天），明天再来或升级方案`,
    });
    return;
  }
  const granted = quota.remaining === null ? pending : pending.slice(0, quota.remaining);
  const jobId = enqueueVolume(req.user!.id, book.id, parsed.data.volumeIndex, granted);
  logEvent(req.user!.id, 'generation_started', {
    bookId: book.id, volumeIndex: parsed.data.volumeIndex, requested: pending.length, granted: granted.length,
  });
  res.status(202).json({
    jobId,
    plannedChapters: granted.length,
    truncated: granted.length < pending.length,
    remainingToday: quota.remaining === null ? null : Math.max(0, quota.remaining - granted.length),
  });
});

/** 免费版专用：只生成「下一章」，每天 1 章；创作者/工作室也可用来逐章补写。 */
booksRouter.post('/:id/generate-next', (req, res) => {
  const book = ownBook(req.user!.id, req.params.id);
  if (!book) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  if (!book.canon_json) {
    res.status(409).json({ error: 'canon_missing', message: '请先生成设定卡' });
    return;
  }
  const blocked = trialBlock(req.user!);
  if (blocked) {
    res.status(403).json(blocked);
    return;
  }

  const existing = new Set(
    many<{ chapter_index: number }>('SELECT chapter_index FROM chapters WHERE book_id = ?', book.id)
      .map((row) => row.chapter_index),
  );
  let nextChapter: number | null = null;
  for (let index = 1; index <= book.total_chapters; index += 1) {
    if (!existing.has(index)) {
      nextChapter = index;
      break;
    }
  }
  if (nextChapter === null) {
    res.status(409).json({ error: 'all_generated', message: '全书章节已全部生成' });
    return;
  }

  const quota = quotaFor(req.user!.id, book.id, req.user!.plan);
  if (quota.remaining !== null && quota.remaining <= 0) {
    res.status(403).json({
      error: 'daily_limit',
      message: quota.limit === 1
        ? '免费版每天只能生成 1 章，明天再来'
        : `今日生成额度已用完（${quota.limit} 章/天）`,
    });
    return;
  }

  const volumeIndex = Math.ceil(nextChapter / book.volume_size);
  const jobId = enqueueChapter(req.user!.id, book.id, volumeIndex, nextChapter, 'new');
  logEvent(req.user!.id, 'chapter_generation_started', { bookId: book.id, chapterIndex: nextChapter, jobId });
  res.status(202).json({
    jobId,
    chapterIndex: nextChapter,
    remainingToday: quota.remaining === null ? null : Math.max(0, quota.remaining - 1),
  });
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

  // 首次导出留痕：免费版导出后不再允许「免费重生成」
  if (!book.exported_at) {
    const exportedAt = now();
    exec('UPDATE books SET exported_at = ? WHERE id = ?', exportedAt, book.id);
    logEvent(req.user!.id, 'book_exported', { bookId: book.id, chapters: chapters.length, exportedAt });
  }

  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(book.title)}.txt"`);
  res.send(text);
});
