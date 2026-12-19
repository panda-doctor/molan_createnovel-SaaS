import { Router } from 'express';
import { z } from 'zod';
import {
  aggregateMetrics, analyzeProse, buildCanonPrompt, genreProfileFor, HOOK_INTENSITIES,
  normalizeProfileSelection, PACING_IDS, PLATFORM_BLOCKS, POV_IDS, randomOrientation, recommendWritingProfile,
  resolveWritingProfile, STORY_DRIVE_IDS, stylePresetIds, updateWritingProfile,
  validateWritingProfile, VOICE_IDS, type WritingProfile, type WritingProfileSelection,
} from '@novel/engine';
import { exec, logEvent, many, now, one, parseJson, transaction, uid } from '../db';
import { requireAuth } from '../auth';
import { apiKeyFor, BlueprintError, enqueueChapter, enqueueVolume, isPlaceholderBlueprintPlan, regenerateVolumeBlueprint } from '../generation';
import { buildVolumes, enqueueCanon, latestCanonJob, salvageCanonDraft, validateCanon } from '../canon';
import { assertContentAllowed, isModerationBlocked } from '../moderation';
import { buildAiDisclosure, modelSummary } from '../ai-label';
import { MAX_EXPORT_CHARS, loadExportBundle, renderTxt } from '../export/book-export';
import { renderDocx } from '../export/docx';
import { createZip, safeFileName, type ZipEntry } from '../export/zip';
import { acquireExportSlot, releaseExportSlot } from '../export/slots';
import { bookUsage, parseUsageRange, USAGE_PRICING } from '../usage';

/** 批量导出一次最多几本（工作室档上限 6 本，留出余量） */
const MAX_BATCH_BOOKS = 10;
import { callLlm, extractJson } from '../llm';
import { config } from '../config';
import { mockCanon } from '../mock';
import { asyncHandler } from '../http';
import { promptOverrides } from '../prompt-store';
import { MAX_RECENT_CHAPTERS, normalizeBookPolicies, reviewToneIds } from '../book-policies';
import { isUnlimited, limitsForUser, planOf, trialBlock, trialState } from '../plans';
import { quotaFor } from '../quotas';
import { rateLimit } from '../rate-limit';
import { logProfileChange, profileBlockFor, profileFromRow, profileTracking } from '../writing-profile';

export const booksRouter = Router();
booksRouter.use(requireAuth);

interface BookRow {
  id: string; user_id: string; title: string; genre: string; platform: string; topic: string;
  core_setting: string; status: string; total_chapters: number; volume_size: number;
  words_per_chapter: number; canon_json: string | null; canon_draft_json: string | null;
  style_preset: string | null;
  policies_json: string | null;
  volumes_json: string | null;
  exported_at: string | null;
  writing_profile_json?: string | null;
  writing_profile_version?: string | null;
  writing_profile_hash?: string | null;
  writing_profile_source?: string | null;
  created_at: string; updated_at: string;
}

const PLATFORMS = ['fanqie', 'qimao', 'qidian', 'generic'] as const;

/** 文风预设必须来自 engine 的预设表，避免拼错 id 后静默回落到默认文风。 */
const stylePresetSchema = z.string().refine((value) => stylePresetIds().includes(value), '文风预设不存在');

/**
 * 书级策略。用 strict() 拒绝未知字段：拼错字段名却静默不生效，比直接报错更难排查。
 * 范围与 normalizeBookPolicies 的夹紧区间一致。
 */
const policiesSchema = z.object({
  memory: z.object({
    recentChapters: z.number().int().min(0).max(MAX_RECENT_CHAPTERS).optional(),
  }).strict().optional(),
  cast: z.object({
    always: z.number().int().min(1).max(6).optional(),
    rotate: z.number().int().min(0).max(4).optional(),
    rotateVillainEvery: z.number().int().min(0).max(20).optional(),
  }).strict().optional(),
  review: z.object({
    // 审稿尺度只能选预设：让用户写自由文本等于绕开质量引导层
    tone: z.enum(reviewToneIds() as [string, ...string[]]).optional(),
  }).strict().optional(),
}).strict();

const writingProfileSelectionSchema = z.object({
  primary: z.string().trim().min(1).max(40),
  subgenre: z.string().trim().max(60).optional(),
  platform: z.string().trim().max(30).optional(),
  pov: z.enum(POV_IDS as [string, ...string[]]).optional(),
  voice: z.enum(VOICE_IDS as [string, ...string[]]).optional(),
  pacing: z.enum(PACING_IDS as [string, ...string[]]).optional(),
  storyDrive: z.enum(STORY_DRIVE_IDS as [string, ...string[]]).optional(),
  hookIntensity: z.enum(HOOK_INTENSITIES as [string, ...string[]]).optional(),
  targetAudience: z.string().trim().max(200).optional(),
  coreSellingPoints: z.array(z.string().trim().max(100)).max(8).optional(),
  source: z.enum(['user', 'recommended']).optional(),
}).strict();

const createSchema = z.object({
  title: z.string().min(1).max(40),
  genre: z.string().min(1).max(24),
  platform: z.enum(PLATFORMS),
  topic: z.string().min(8).max(400),
  coreSetting: z.string().max(600).default(''),
  totalChapters: z.number().int().min(5).max(1000).default(60),
  volumeSize: z.number().int().min(3).max(30).default(5),
  wordsPerChapter: z.number().int().min(1800).max(2600).default(2200),
  /** 文风预设；不计入 settingsKeys，设定卡生成后仍可改（只影响后续章节） */
  stylePreset: stylePresetSchema.default('default'),
  /** 书级策略（记忆窗口 / 群像配比）；不传等于全部取默认值 */
  policies: policiesSchema.optional(),
  /** Writing Profile 选择；不传 = legacy（旧行为），不影响旧客户端 */
  writingProfile: writingProfileSelectionSchema.optional(),
  /** 建书幂等键：同一 token 重试只返回同一本书 */
  clientToken: z.string().min(8).max(64).optional(),
});

/** 设定卡生成前允许回改的建书字段；canon 之后只允许改书名。 */
const updateSchema = z.object({
  title: z.string().min(1).max(40).optional(),
  genre: z.string().min(1).max(24).optional(),
  platform: z.enum(PLATFORMS).optional(),
  topic: z.string().min(8).max(400).optional(),
  coreSetting: z.string().max(600).optional(),
  totalChapters: z.number().int().min(5).max(1000).optional(),
  volumeSize: z.number().int().min(3).max(30).optional(),
  wordsPerChapter: z.number().int().min(1800).max(2600).optional(),
  stylePreset: stylePresetSchema.optional(),
  /** 策略只影响后续章节，因此不计入 settingsKeys：设定卡生成后仍可调整 */
  policies: policiesSchema.optional(),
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

booksRouter.post('/', asyncHandler(async (req, res) => {
  const parsed = createSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_input', message: parsed.error.issues[0].message });
    return;
  }
  const input = parsed.data;

  // 建书输入先过内容审核：高危直接拒绝，避免把风险设定带进后续生成
  try {
    await assertContentAllowed({
      text: [input.title, input.genre, input.topic, input.coreSetting].join('\n'),
      scene: 'book_input',
      userId: req.user!.id,
    });
  } catch (error) {
    if (isModerationBlocked(error)) {
      res.status(422).json({ error: 'content_rejected', message: (error as Error).message });
      return;
    }
    throw error;
  }
  const clientToken = input.clientToken?.trim() || null;

  // 幂等：同一 token 必须是同一份建书输入。若 token 被旧草稿复用、字段却变了，
  // 不能静默返回旧书（否则新书会“继承”上一本的 canon / 题材）。
  const respondReused = (book: BookRow): void => {
    const samePayload = book.title === input.title
      && book.genre === input.genre
      && book.topic === input.topic
      && (book.core_setting ?? '') === (input.coreSetting ?? '');
    if (!samePayload) {
      res.status(409).json({
        error: 'client_token_conflict',
        message: '该草稿已用于另一本书，请重新新建（不要沿用旧草稿）',
      });
      return;
    }
    res.json({ id: book.id, status: book.status, reused: true });
  };
  if (clientToken) {
    const existing = one<BookRow>('SELECT * FROM books WHERE user_id = ? AND client_token = ?', req.user!.id, clientToken);
    if (existing) {
      respondReused(existing);
      return;
    }
  }

  // 试用到期后不允许再建书（已有书籍仍可阅读/改稿/导出）
  const blocked = trialBlock(req.user!);
  if (blocked) {
    res.status(403).json(blocked);
    return;
  }
  const limits = limitsForUser(req.user!);
  const owned = one<{ n: number }>('SELECT COUNT(*) AS n FROM books WHERE user_id = ?', req.user!.id)?.n ?? 0;
  if (owned >= limits.books) {
    res.status(403).json({
      error: 'plan_limit',
      message: `当前方案最多创建 ${limits.books} 本书，升级后可继续新建`,
    });
    return;
  }

  let writingProfile: WritingProfile | null = null;
  if (input.writingProfile && config.writingProfileEngine !== 'off') {
    const selection = normalizeProfileSelection(input.writingProfile);
    if (!selection) {
      res.status(400).json({ error: 'invalid_input', message: '创作画像选择不合法' });
      return;
    }
    try {
      writingProfile = resolveWritingProfile({
        genre: input.genre,
        topic: input.topic,
        platform: input.platform,
        selection,
      });
    } catch (error) {
      res.status(400).json({ error: 'invalid_profile', message: (error as Error).message });
      return;
    }
  }
  const profileFields = profileTracking(writingProfile);

  const volumeSize = Math.min(input.volumeSize, limits.volumeSize);
  const id = uid();
  const createdAt = now();
  try {
    exec(
      `INSERT INTO books (id, user_id, title, genre, platform, topic, core_setting, status,
        total_chapters, volume_size, words_per_chapter, style_preset, policies_json,
        writing_profile_json, writing_profile_version, writing_profile_hash, writing_profile_source,
        canon_json, volumes_json, client_token, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'planning', ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?)`,
      id, req.user!.id, input.title, input.genre, input.platform, input.topic, input.coreSetting,
      input.totalChapters, volumeSize, input.wordsPerChapter, input.stylePreset,
      input.policies ? JSON.stringify(normalizeBookPolicies(input.policies)) : null,
      profileFields.json, profileFields.version, profileFields.hash,
      writingProfile ? (input.writingProfile?.source ?? 'user') : 'legacy',
      clientToken, createdAt, createdAt,
    );
  } catch (error) {
    // 并发重复提交：唯一索引拦下第二条，返回已经创建的那本
    if (clientToken) {
      const existing = one<BookRow>('SELECT * FROM books WHERE user_id = ? AND client_token = ?', req.user!.id, clientToken);
      if (existing) {
        respondReused(existing);
        return;
      }
    }
    throw error;
  }
  logEvent(req.user!.id, 'book_created', {
    bookId: id, genre: input.genre, platform: input.platform, idempotent: Boolean(clientToken),
    writingProfile: writingProfile ? writingProfile.genre.primary : 'legacy',
  });
  if (writingProfile) {
    logProfileChange({
      bookId: id, action: 'create', before: null, after: writingProfile,
      actor: req.user!.id, note: input.writingProfile?.source === 'recommended' ? '系统推荐画像' : '用户选择画像',
    });
  }
  res.status(201).json({ id, status: 'planning', reused: false });
}));

booksRouter.get('/:id', (req, res) => {
  const book = ownBook(req.user!.id, req.params.id);
  if (!book) {
    res.status(404).json({ error: 'not_found', message: '书籍不存在' });
    return;
  }
  const chapters = many<Record<string, unknown>>(
    `SELECT id, chapter_index, volume_index, title, status, word_count, rounds, updated_at,
            ai_generated, ai_label_version, ai_model
     FROM chapters WHERE book_id = ? ORDER BY chapter_index ASC`, book.id,
  );
  const volumes = many<Record<string, unknown>>(
    `SELECT volume_index, title, theme, cliffhanger, chapter_plan, status,
            blueprint_source, blueprint_error
       FROM volumes WHERE book_id = ? ORDER BY volume_index ASC`,
    book.id,
  );
  const progress = progressOf(book.id);
  const limits = limitsForUser(req.user!);
  const quota = quotaFor(req.user!.id, book.id, req.user!.plan, isUnlimited(req.user!));
  const trial = trialState(req.user!);
  const currentWritingProfile = profileFromRow(book);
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
    stylePreset: book.style_preset ?? 'default',
    // 始终返回完整策略（缺失字段用默认值补齐），前端不需要再判空
    policies: normalizeBookPolicies(parseJson(book.policies_json, null)),
    // Writing Profile：老书为 null（legacy），新书返回解析后的画像与版本/哈希
    writingProfile: currentWritingProfile,
    writingProfileVersion: book.writing_profile_version ?? null,
    writingProfileHash: book.writing_profile_hash ?? null,
    writingProfileSource: book.writing_profile_source ?? (book.writing_profile_json ? 'user' : 'legacy'),
    // 老书没有画像时给前端一份与后端 resolver 默认完全一致的推荐画像（编辑弹窗预填用，
    // 避免前端各自回退到 options 首项 → 显示值 ≠ 实际默认）。
    writingProfileRecommendation: !currentWritingProfile && config.writingProfileEngine !== 'off'
      ? recommendWritingProfile({ genre: book.genre, topic: book.topic, platform: book.platform })
      : null,
    canon: parseJson<Record<string, unknown> | null>(book.canon_json, null),
    // 结构不合格但被保留的半成品：仅在设定卡尚未建立时返回，供前端「补齐人物」预填
    canonDraft: book.canon_json
      ? null
      : parseJson<Record<string, unknown> | null>(book.canon_draft_json, null),
    // 最近一次设定卡任务：刷新页面后据此恢复「排队中/生成中/失败」
    canonJob: latestCanonJob(book.id),
    volumes: volumes.map((volume) => {
      const chapterPlan = parseJson<Record<string, string>>(String(volume.chapter_plan ?? '{}'), {});
      const storedSource = String(volume.blueprint_source ?? 'unknown');
      // 历史数据没有来源标记：用占位文案特征识别，提示作者可重新生成
      const blueprintSource = storedSource === 'unknown' && isPlaceholderBlueprintPlan(chapterPlan)
        ? 'fallback'
        : storedSource;
      return {
        volumeIndex: volume.volume_index,
        title: volume.title,
        theme: volume.theme,
        cliffhanger: volume.cliffhanger,
        plannedChapters: Object.keys(chapterPlan).length,
        // 明细返回给前端编辑蓝图用；之前只给数量，导致设定偏了无法修正
        chapterPlan,
        status: volume.status,
        blueprintSource,
        blueprintError: (volume.blueprint_error as string | null) ?? null,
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
      aiGenerated: Boolean(chapter.ai_generated),
      aiLabelVersion: chapter.ai_label_version ?? null,
      aiModel: chapter.ai_model ?? null,
      updatedAt: chapter.updated_at,
    })),
    // 合规标识：前端展示与导出共用同一套文案/版本
    aiDisclosure: buildAiDisclosure({
      model: modelSummary(chapters.map((chapter) => chapter.ai_model as string | null)),
      generatedAt: book.updated_at,
    }),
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

/**
 * 回退编辑：
 * - canon 生成前（无 canon 且无运行中的 canon 任务）允许改全部建书字段；
 * - canon 生成后只允许改书名，其余字段会影响已生成的正文一致性。
 */
booksRouter.patch('/:id', asyncHandler(async (req, res) => {
  const book = ownBook(req.user!.id, req.params.id);
  if (!book) {
    res.status(404).json({ error: 'not_found', message: '书籍不存在' });
    return;
  }
  const parsed = updateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: 'invalid_input',
      message: parsed.error.issues[0].message,
      fields: parsed.error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
    });
    return;
  }
  const patch = parsed.data;
  const settingsKeys = ['genre', 'platform', 'topic', 'coreSetting', 'totalChapters', 'volumeSize', 'wordsPerChapter'] as const;
  const touchesSettings = settingsKeys.some((key) => patch[key] !== undefined);

  const activeCanonJob = one<{ id: string }>(
    "SELECT id FROM jobs WHERE book_id = ? AND type = 'canon' AND status IN ('queued','running')",
    book.id,
  );
  if (touchesSettings) {
    if (activeCanonJob) {
      res.status(409).json({ error: 'canon_running', message: '设定卡正在生成，请等待完成后再修改' });
      return;
    }
    if (book.canon_json) {
      res.status(409).json({ error: 'canon_locked', message: '设定卡已生成，只能修改书名' });
      return;
    }
  }

  // 修改后的建书信息也要过审核（canon 前的设定会直接影响后续生成）
  try {
    await assertContentAllowed({
      text: [
        patch.title ?? book.title,
        patch.genre ?? book.genre,
        patch.topic ?? book.topic,
        patch.coreSetting ?? book.core_setting,
      ].join('\n'),
      scene: 'book_input',
      userId: req.user!.id,
    });
  } catch (error) {
    if (isModerationBlocked(error)) {
      res.status(422).json({ error: 'content_rejected', message: (error as Error).message });
      return;
    }
    throw error;
  }

  const limits = limitsForUser(req.user!);
  const nextVolumeSize = patch.volumeSize === undefined
    ? book.volume_size
    : Math.min(patch.volumeSize, limits.volumeSize);

  exec(
    `UPDATE books SET title = ?, genre = ?, platform = ?, topic = ?, core_setting = ?,
      total_chapters = ?, volume_size = ?, words_per_chapter = ?, style_preset = ?, policies_json = ?, updated_at = ? WHERE id = ?`,
    patch.title ?? book.title,
    patch.genre ?? book.genre,
    patch.platform ?? book.platform,
    patch.topic ?? book.topic,
    patch.coreSetting ?? book.core_setting,
    patch.totalChapters ?? book.total_chapters,
    nextVolumeSize,
    patch.wordsPerChapter ?? book.words_per_chapter,
    patch.stylePreset ?? book.style_preset ?? 'default',
    patch.policies ? JSON.stringify(normalizeBookPolicies(patch.policies)) : (book.policies_json ?? null),
    now(),
    book.id,
  );
  logEvent(req.user!.id, 'book_updated', { bookId: book.id, fields: Object.keys(patch) });
  res.json({
    ok: true,
    book: {
      id: book.id,
      title: patch.title ?? book.title,
      genre: patch.genre ?? book.genre,
      platform: patch.platform ?? book.platform,
      topic: patch.topic ?? book.topic,
      coreSetting: patch.coreSetting ?? book.core_setting,
      totalChapters: patch.totalChapters ?? book.total_chapters,
      volumeSize: nextVolumeSize,
      wordsPerChapter: patch.wordsPerChapter ?? book.words_per_chapter,
    },
  });
}));

booksRouter.patch('/:id/profile', asyncHandler(async (req, res) => {
  if (config.writingProfileEngine === 'off') {
    res.status(403).json({ error: 'writing_profile_disabled', message: '创作画像引擎当前已关闭' });
    return;
  }
  const parsed = z.object({ writingProfile: writingProfileSelectionSchema }).safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_input', message: parsed.error.issues[0].message });
    return;
  }
  const book = ownBook(req.user!.id, req.params.id);
  if (!book) {
    res.status(404).json({ error: 'not_found', message: '书籍不存在' });
    return;
  }
  const selection = normalizeProfileSelection(parsed.data.writingProfile);
  if (!selection) {
    res.status(400).json({ error: 'invalid_input', message: '创作画像选择不合法' });
    return;
  }
  const current = profileFromRow(book);
  let next: WritingProfile;
  try {
    next = current
      ? updateWritingProfile(current, selection, { genre: book.genre, topic: book.topic })
      : resolveWritingProfile({
        genre: book.genre, topic: book.topic, platform: book.platform, selection,
      });
  } catch (error) {
    res.status(400).json({ error: 'invalid_profile', message: (error as Error).message });
    return;
  }
  const check = validateWritingProfile(next);
  if (!check.ok) {
    res.status(400).json({ error: 'invalid_profile', message: check.issues.join('；') });
    return;
  }
  const fields = profileTracking(next);
  const source = parsed.data.writingProfile.source ?? 'user';
  transaction(() => {
    exec(
      `UPDATE books SET writing_profile_json = ?, writing_profile_version = ?, writing_profile_hash = ?,
        writing_profile_source = ?, updated_at = ? WHERE id = ?`,
      fields.json, fields.version, fields.hash, source, now(), book.id,
    );
    logProfileChange({
      bookId: book.id,
      action: current ? 'update' : 'adopt',
      before: current,
      after: next,
      actor: req.user!.id,
      note: '画像修改只影响后续任务，已生成章节保持不变',
    });
  });
  logEvent(req.user!.id, 'book_profile_updated', {
    bookId: book.id, primary: next.genre.primary, subgenre: next.genre.subgenre,
    voice: next.narrative.voice, pacing: next.narrative.pacing, pov: next.narrative.pov,
  });
  res.json({
    ok: true,
    writingProfile: next,
    writingProfileVersion: next.profileVersion,
    writingProfileHash: fields.hash,
    writingProfileSource: source,
  });
}));

/**
 * 编辑设定卡：整体替换 canon，只影响后续生成，不回溯改写已生成章节。
 * 校验口径与 POST /:id/plan 保持一致，避免把结构不完整的 canon 写进库。
 */
booksRouter.patch('/:id/canon', asyncHandler(async (req, res) => {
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
  // 复用 canon.ts#validateCanon：与生成路径同一口径，并且能列出具体差哪几项
  const validation = validateCanon(canon, genreProfileFor(book.genre, book.topic));
  if (!validation.ok) {
    res.status(422).json({
      error: 'canon_invalid',
      message: `设定卡结构不完整（${validation.issues.join('、')}）`,
    });
    return;
  }

  try {
    await assertContentAllowed({
      text: JSON.stringify(canon),
      scene: 'canon_output',
      userId: req.user!.id,
    });
  } catch (error) {
    if (isModerationBlocked(error)) {
      res.status(422).json({ error: 'content_rejected', message: (error as Error).message });
      return;
    }
    throw error;
  }

  // 设定卡尚未建立 ⇒ 这条是「模型产出不合格后的人工补齐」路径。
  // 必须一并完成 canon 任务本该做的状态迁移（volumes_json + status），
  // 否则书会卡在 planning，后续建卷与生成都会受影响。
  if (!book.canon_json) {
    const volumes = buildVolumes(book.total_chapters, book.volume_size);
    exec(
      "UPDATE books SET canon_json = ?, volumes_json = ?, canon_draft_json = NULL, status = 'ready', updated_at = ? WHERE id = ?",
      JSON.stringify(canon), JSON.stringify(volumes), now(), book.id,
    );
    logEvent(req.user!.id, 'canon_ready', {
      bookId: book.id, volumes: volumes.volumes.length, manual: true,
    });
  } else {
    exec('UPDATE books SET canon_json = ?, updated_at = ? WHERE id = ?', JSON.stringify(canon), now(), book.id);
    logEvent(req.user!.id, 'canon_updated', { bookId: book.id });
  }
  res.json({ ok: true, canon });
}));

/**
 * 编辑卷蓝图：章号必须落在本卷范围内。
 * 已生成章节不会因蓝图修改而重写，只影响尚未生成的章节。
 */
booksRouter.patch('/:id/volumes/:volumeIndex', asyncHandler(async (req, res) => {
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

  const totalVolumes = Math.ceil(book.total_chapters / book.volume_size);
  if (volumeIndex > totalVolumes) {
    res.status(400).json({ error: 'invalid_input', message: `卷号超出范围（共 ${totalVolumes} 卷）` });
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

  // 允许在首次生成前创建空蓝图，避免只能先生成正文再校对结构
  let volume = one<{ id: string; title: string; theme: string; cliffhanger: string; chapter_plan: string; chapter_beats: string | null }>(
    'SELECT id, title, theme, cliffhanger, chapter_plan, chapter_beats FROM volumes WHERE book_id = ? AND volume_index = ?',
    book.id, volumeIndex,
  );
  if (!volume) {
    exec(
      `INSERT INTO volumes (id, book_id, volume_index, title, theme, cliffhanger, chapter_plan, chapter_beats, status, blueprint_source)
       VALUES (?, ?, ?, ?, ?, ?, '{}', NULL, 'planned', 'manual')`,
      uid(), book.id, volumeIndex,
      parsed.data.title ?? `第 ${volumeIndex} 卷`,
      parsed.data.theme ?? '',
      parsed.data.cliffhanger ?? '',
    );
    volume = one<{ id: string; title: string; theme: string; cliffhanger: string; chapter_plan: string; chapter_beats: string | null }>(
      'SELECT id, title, theme, cliffhanger, chapter_plan, chapter_beats FROM volumes WHERE book_id = ? AND volume_index = ?',
      book.id, volumeIndex,
    )!;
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
  const manualPlan = parsed.data.chapterPlan !== undefined;
  const nextPlan = manualPlan ? JSON.stringify(parsed.data.chapterPlan) : volume.chapter_plan;
  // 手动改任务串后，旧的自动节拍可能已经对应不上：清空，让生成走 fallback
  const nextBeats = manualPlan ? null : volume.chapter_beats;

  try {
    await assertContentAllowed({
      text: [nextTitle, nextTheme, nextCliffhanger, nextPlan].join('\n'),
      scene: 'book_input',
      userId: req.user!.id,
    });
  } catch (error) {
    if (isModerationBlocked(error)) {
      res.status(422).json({ error: 'content_rejected', message: (error as Error).message });
      return;
    }
    throw error;
  }

  exec(
    `UPDATE volumes SET title = ?, theme = ?, cliffhanger = ?, chapter_plan = ?, chapter_beats = ?,
            blueprint_source = 'manual', blueprint_error = NULL WHERE id = ?`,
    nextTitle, nextTheme, nextCliffhanger, nextPlan, nextBeats, volume.id,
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
}));

/**
 * 重新生成卷蓝图（P2）。
 * 仅允许「本卷还没有章节」时执行：已有正文再改蓝图会让正文与细纲错位。
 * 同步调用一次模型（180s 超时）；失败保留旧计划，返回可读错误码。
 */
booksRouter.post('/:id/volumes/:volumeIndex/blueprint', rateLimit({ windowMs: 60_000, max: 5 }), asyncHandler(async (req, res) => {
  const book = ownBook(req.user!.id, req.params.id);
  if (!book) {
    res.status(404).json({ error: 'not_found', message: '书籍不存在' });
    return;
  }
  if (!book.canon_json) {
    res.status(409).json({ error: 'canon_missing', message: '请先生成设定卡' });
    return;
  }
  const volumeIndex = Number(req.params.volumeIndex);
  if (!Number.isInteger(volumeIndex) || volumeIndex < 1) {
    res.status(400).json({ error: 'invalid_input', message: '卷号不合法' });
    return;
  }
  const totalVolumes = Math.ceil(book.total_chapters / book.volume_size);
  if (volumeIndex > totalVolumes) {
    res.status(400).json({ error: 'invalid_input', message: `卷号超出范围（共 ${totalVolumes} 卷）` });
    return;
  }

  const start = (volumeIndex - 1) * book.volume_size + 1;
  const end = Math.min(volumeIndex * book.volume_size, book.total_chapters);
  const used = one<{ id: string }>(
    'SELECT id FROM chapters WHERE book_id = ? AND chapter_index BETWEEN ? AND ? LIMIT 1',
    book.id, start, end,
  );
  if (used) {
    res.status(409).json({
      error: 'volume_has_chapters',
      message: '本卷已有正文，不能重新生成蓝图（会与已生成章节错位）',
    });
    return;
  }

  try {
    const volume = await regenerateVolumeBlueprint(req.user!.id, book.id, volumeIndex);
    logEvent(req.user!.id, 'volume_blueprint_regenerated', {
      bookId: book.id, volumeIndex, source: volume.blueprintSource,
    });
    res.json({ ok: true, volume });
  } catch (error) {
    const code = (error as { code?: string }).code ?? '';
    if (error instanceof BlueprintError || code.startsWith('llm_')) {
      res.status(422).json({ error: code, message: (error as Error).message });
      return;
    }
    throw error;
  }
}));

booksRouter.delete('/:id', (req, res) => {
  const book = ownBook(req.user!.id, req.params.id);
  if (!book) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  exec('DELETE FROM books WHERE id = ?', book.id);
  res.json({ ok: true });
});

/**
 * 建立 canon。
 * 默认异步：只入队并立即返回 202，前端订阅任务进度；
 * `?sync=1` 或 CANON_ASYNC=0 时保留旧的同步 200 行为，供回滚使用。
 */
booksRouter.post('/:id/plan', asyncHandler(async (req, res) => {
  const book = ownBook(req.user!.id, req.params.id);
  if (!book) {
    res.status(404).json({ error: 'not_found', message: '书籍不存在' });
    return;
  }
  // 试用到期后不再消耗模型生成设定卡；已有设定仍可编辑
  const blocked = trialBlock(req.user!);
  if (blocked) {
    res.status(403).json(blocked);
    return;
  }

  const asyncMode = config.canonAsync && req.query.sync !== '1';
  if (asyncMode) {
    if (book.canon_json) {
      res.status(409).json({ error: 'canon_ready', message: '设定卡已存在，无需重复生成' });
      return;
    }
    try {
      const { jobId, reused } = enqueueCanon(req.user!.id, book.id);
      logEvent(req.user!.id, 'canon_job_started', { bookId: book.id, jobId, reused });
      res.status(202).json({ jobId, reused });
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === 'canon_ready') {
        res.status(409).json({ error: 'canon_ready', message: (error as Error).message });
        return;
      }
      if (code === 'book_missing') {
        res.status(404).json({ error: 'not_found', message: '书籍不存在' });
        return;
      }
      throw error;
    }
    return;
  }

  // 同步生成路径同样注入人设取向，与异步任务保持一致
  const orientation = randomOrientation();
  const profile = genreProfileFor(book.genre, book.topic);
  const prompt = buildCanonPrompt({
    topic: book.topic,
    genre: book.genre,
    platform: PLATFORM_BLOCKS[book.platform] ? book.platform : 'generic',
    coreSetting: book.core_setting,
    totalChapters: book.total_chapters,
    volumeSize: book.volume_size,
    wordsPerChapter: book.words_per_chapter,
    orientation,
    writingProfileBlock: profileBlockFor(profileFromRow(book)),
    overrides: promptOverrides(),
  });

  const result = await callLlm({
    userId: req.user!.id,
    apiKey: apiKeyFor(req.user!.id),
    prompt,
    json: true,
    temperature: 0.5,
    maxTokens: 8192,
    timeoutMs: 180_000,
    mock: () => JSON.stringify(mockCanon(book.topic, book.genre)),
  });

  const canon = extractJson<Record<string, unknown>>(result.content);
  if (canon && typeof canon === 'object') canon.orientation = orientation;
  const validation = validateCanon(canon, profile);
  if (!validation.ok) {
    // 与异步路径一致：保留半成品供人工补齐，而不是让作者只能重掷模型
    salvageCanonDraft(book.id, canon);
    res.status(422).json({
      error: 'canon_invalid',
      message: `设定卡结构不完整（${validation.issues.join('、')}），可手动补齐后保存，或重试`,
    });
    return;
  }

  try {
    await assertContentAllowed({
      text: JSON.stringify(canon),
      scene: 'canon_output',
      userId: req.user!.id,
    });
  } catch (error) {
    if (isModerationBlocked(error)) {
      res.status(422).json({ error: 'content_rejected', message: (error as Error).message });
      return;
    }
    throw error;
  }

  const totalVolumes = Math.ceil(book.total_chapters / book.volume_size);
  const volumes = { volumes: Array.from({ length: totalVolumes }, (_, i) => ({
    volume_index: i + 1,
    title: `第${i + 1}卷`,
    chapter_plan: {},
  })) };

  exec(
    "UPDATE books SET canon_json = ?, volumes_json = ?, canon_draft_json = NULL, status = 'ready', updated_at = ? WHERE id = ?",
    JSON.stringify(canon), JSON.stringify(volumes), now(), book.id,
  );
  logEvent(req.user!.id, 'canon_ready', { bookId: book.id, mock: result.mock, volumes: totalVolumes, async: false });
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
  if (!isUnlimited(req.user!) && planOf(req.user!.plan) === 'trial') {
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

  const quota = quotaFor(req.user!.id, book.id, req.user!.plan, isUnlimited(req.user!));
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

  const quota = quotaFor(req.user!.id, book.id, req.user!.plan, isUnlimited(req.user!));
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

/**
 * 单本用量与费用（P1-A）：按章 + 按模型聚合。
 * 费用为估算值（微元），未知模型只给 token 不给钱；历史行 token 为 NULL 时标 legacyCalls。
 */
booksRouter.get('/:id/usage', asyncHandler(async (req, res) => {
  const book = ownBook(req.user!.id, req.params.id);
  if (!book) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  const range = parseUsageRange(req.query.from, req.query.to);
  res.json({ ...bookUsage(req.user!.id, book.id, range), ...USAGE_PRICING });
}));

/**
 * 全书记忆总览：一次性给出所有章节的摘要与 stale 状态，供作者发现「某章摘要漂了」再点进工作台修正。
 * 只回摘要相关字段，**不回正文** —— 600 章的书响应仍只有百 KB 级。
 */
booksRouter.get('/:id/memory', (req, res) => {
  const book = ownBook(req.user!.id, req.params.id);
  if (!book) {
    res.status(404).json({ error: 'not_found', message: '书籍不存在' });
    return;
  }
  const rows = many<{
    id: string; chapter_index: number; volume_index: number; title: string;
    summary: string; summary_stale: number; updated_at: string;
  }>(
    `SELECT id, chapter_index, volume_index, title, summary, summary_stale, updated_at
     FROM chapters WHERE book_id = ? ORDER BY chapter_index ASC`,
    book.id,
  );
  const chapters = rows.map((row) => ({
    id: row.id,
    chapterIndex: row.chapter_index,
    volumeIndex: row.volume_index,
    title: row.title,
    summary: row.summary,
    summaryStale: Boolean(row.summary_stale),
    updatedAt: row.updated_at,
  }));
  res.json({
    bookId: book.id,
    title: book.title,
    totalChapters: book.total_chapters,
    volumeSize: book.volume_size,
    totals: {
      chapters: chapters.length,
      stale: chapters.filter((item) => item.summaryStale).length,
      empty: chapters.filter((item) => !item.summary.trim()).length,
    },
    chapters,
  });
});

/**
 * 批量导出（工作室档功能，售卖文案已承诺）。
 * 打包成 zip 的多个文档；一次最多 10 本、本批正文合计不超过 MAX_EXPORT_CHARS。
 * 逐本串行渲染：DOCX 生成是 CPU 密集的，并行会同时占用多份内存。
 */
booksRouter.post('/export-batch', asyncHandler(async (req, res) => {
  if (!isUnlimited(req.user!) && planOf(req.user!.plan) !== 'studio') {
    res.status(403).json({
      error: 'plan_required',
      message: '批量导出为工作室档功能，升级后可一次导出多本书',
    });
    return;
  }

  const format = req.body?.format === 'docx' ? 'docx' : 'txt';
  const requested = Array.isArray(req.body?.bookIds) ? (req.body.bookIds as unknown[]).map(String) : null;
  const rows = many<{ id: string; title: string }>(
    `SELECT id, title FROM books WHERE user_id = ?${requested ? ` AND id IN (${requested.map(() => '?').join(',')})` : ''}
     ORDER BY created_at ASC`,
    req.user!.id, ...(requested ?? []),
  );
  if (!rows.length) {
    res.status(404).json({ error: 'not_found', message: '没有可导出的书籍' });
    return;
  }
  if (rows.length > MAX_BATCH_BOOKS) {
    res.status(413).json({ error: 'batch_too_large', message: `一次最多导出 ${MAX_BATCH_BOOKS} 本` });
    return;
  }

  const needsSlot = format === 'docx';
  if (needsSlot && !acquireExportSlot(req.user!.id)) {
    res.status(429).json({ error: 'export_busy', message: '导出任务较多，请稍后重试' });
    return;
  }

  try {
    const entries: ZipEntry[] = [];
    let totalChars = 0;
    for (const row of rows) {
      const bundle = loadExportBundle(req.user!.id, row.id);
      if (!bundle) continue;
      totalChars += bundle.totalChars;
      if (totalChars > MAX_EXPORT_CHARS) {
        res.status(413).json({
          error: 'export_too_large',
          message: '本批正文合计超过 300 万字，请减少书目或改用单本导出',
        });
        return;
      }
      const base = safeFileName(bundle.book.title, 'book');
      entries.push(format === 'docx'
        ? { name: `${base}.docx`, data: Buffer.from(await renderDocx(bundle)) }
        : { name: `${base}.txt`, data: Buffer.from(renderTxt(bundle), 'utf8') });
    }
    if (!entries.length) {
      res.status(404).json({ error: 'not_found' });
      return;
    }

    const zip = createZip(entries);
    logEvent(req.user!.id, 'books_exported_batch', { count: entries.length, format, chars: totalChars });
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="molan-books.zip"; filename*=UTF-8''${encodeURIComponent('墨阑-批量导出.zip')}`,
    );
    res.send(zip);
  } finally {
    if (needsSlot) releaseExportSlot(req.user!.id);
  }
}));

// DOCX 导出并发保护：全局 2、单用户 1；单本与批量共用同一闸门（export/slots.ts）
booksRouter.get('/:id/export', asyncHandler(async (req, res) => {
  const format = req.query.format === 'docx' ? 'docx' : 'txt';
  const bundle = loadExportBundle(req.user!.id, req.params.id);
  if (!bundle) {
    res.status(404).json({ error: 'not_found' });
    return;
  }

  const { book, chapters, disclosure } = bundle;
  const userId = req.user!.id;
  // 300 万字上限对所有格式生效：TXT 也要先在内存里拼完整正文，没有豁免理由
  if (bundle.totalChars > MAX_EXPORT_CHARS) {
    res.status(413).json({
      error: 'export_too_large',
      message: '正文超过 300 万字，暂不支持单次导出，请拆分或分批导出',
    });
    return;
  }
  const needsSlot = format === 'docx';
  if (needsSlot && !acquireExportSlot(userId)) {
    res.status(429).json({ error: 'export_busy', message: '导出任务较多，请稍后重试' });
    return;
  }

  // 首次导出留痕必须发生在渲染成功之后：渲染失败不能锁死免费版的重生成
  const markExported = (): void => {
    if (book.exported_at) return;
    const exportedAt = now();
    exec('UPDATE books SET exported_at = ? WHERE id = ?', exportedAt, book.id);
    logEvent(userId, 'book_exported', {
      bookId: book.id,
      chapters: chapters.length,
      exportedAt,
      format,
      aiLabelVersion: disclosure.version,
    });
  };

  try {
    res.setHeader('X-AIGC-Label', encodeURIComponent(disclosure.explicit));
    res.setHeader('X-AIGC-Model', encodeURIComponent(disclosure.model));
    res.setHeader('X-AIGC-Label-Version', disclosure.version);

    if (format === 'docx') {
      const buffer = await renderDocx(bundle);
      markExported();
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
      res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(book.title)}.docx"`);
      res.send(buffer);
      return;
    }

    const text = renderTxt(bundle);
    markExported();
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(book.title)}.txt"`);
    res.send(text);
  } finally {
    if (needsSlot) releaseExportSlot(userId);
  }
}));
