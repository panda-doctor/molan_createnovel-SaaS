import { EventEmitter } from 'node:events';
import {
  analyzeProse,
  buildBlueprintPrompt,
  buildChapterPrompt,
  buildP0Block,
  buildQcBlock,
  buildReviewPrompt,
  buildRewritePrompt,
  buildSummaryPrompt,
  decide,
  DEFAULT_REVIEW_ROLE,
  DEFAULT_REVIEW_STRUCT,
  formatIssues,
  parseReview,
  parseSummary,
  PLATFORM_BLOCKS,
  runQc,
  type QcReport,
  type ReviewReport,
} from '@novel/engine';
import { exec, many, now, one, parseJson, uid } from './db';
import { decryptSecret } from './crypto';
import { callLlm, extractJson } from './llm';
import { logger } from './logger';
import { composeChapter, mockBlueprint, mockCanon, mockReview, mockSummary } from './mock';

export const jobEvents = new EventEmitter();

interface BookRow {
  id: string; user_id: string; title: string; genre: string; platform: string; topic: string;
  core_setting: string; total_chapters: number; volume_size: number; words_per_chapter: number;
  canon_json: string | null; volumes_json: string | null;
}
interface VolumeRow { id: string; book_id: string; volume_index: number; title: string; theme: string; cliffhanger: string; chapter_plan: string; }

export function apiKeyFor(userId: string): string | undefined {
  const row = one<{ cipher: string; status: string }>('SELECT cipher, status FROM api_keys WHERE user_id = ?', userId);
  if (!row || row.status !== 'active') return undefined;
  try {
    return decryptSecret(row.cipher);
  } catch (error) {
    logger.error('api_key_decrypt_failed', { userId, message: (error as Error).message });
    return undefined;
  }
}

function canonSlim(canon: Record<string, unknown>): string {
  const worldview = (canon.worldview ?? {}) as Record<string, unknown>;
  return JSON.stringify({
    overall_goal: (canon.main_line as Record<string, unknown> | undefined)?.overall_goal ?? '',
    invariant_rules: canon.invariant_rules ?? [],
    behavior_principles: canon.behavior_principles ?? [],
    power_system: worldview.power_system ?? {},
    core_rules: worldview.core_rules ?? [],
    tone: worldview.tone ?? {},
  });
}

function castFor(canon: Record<string, unknown>, chapterIndex: number): string {
  const heroes = (canon.protagonist_team as Array<Record<string, unknown>> | undefined) ?? [];
  const villains = (canon.antagonist_profiles as Array<Record<string, unknown>> | undefined) ?? [];
  const picked = [...heroes.slice(0, 2), ...(chapterIndex % 3 === 0 ? villains.slice(0, 1) : heroes.slice(2, 3))]
    .filter(Boolean);
  return JSON.stringify(picked);
}

function redlineFor(canon: Record<string, unknown>): string {
  const rules = (canon.invariant_rules as string[] | undefined) ?? [];
  const principles = (canon.behavior_principles as string[] | undefined) ?? [];
  return [...rules, ...principles].map((line) => `- ${line}`).join('\n');
}

function ledgerFor(canon: Record<string, unknown>): string {
  const worldview = (canon.worldview ?? {}) as Record<string, unknown>;
  const power = (worldview.power_system ?? {}) as Record<string, string>;
  return [power.acquire, power.redeem, power.cost, power.bottom_line].filter(Boolean).join('；');
}

/** 取卷定义；若 chapter_plan 缺失或为占位，则现场生成蓝图并写回（对应旧流程 :97-160）。 */
export async function ensureVolume(userId: string, book: BookRow, volumeIndex: number): Promise<VolumeRow> {
  const existing = one<VolumeRow>('SELECT * FROM volumes WHERE book_id = ? AND volume_index = ?', book.id, volumeIndex);
  const volumes = parseJson<{ volumes?: Array<Record<string, unknown>> }>(book.volumes_json, {});
  const meta = (volumes.volumes ?? []).find((v) => Number(v.volume_index) === volumeIndex) ?? {};
  const planKeys = Object.keys((meta.chapter_plan as Record<string, unknown>) ?? {});

  if (existing && planKeys.length > 0 && existing.chapter_plan !== '{}') return existing;

  const start = (volumeIndex - 1) * book.volume_size + 1;
  const count = Math.min(book.volume_size, book.total_chapters - start + 1);
  const canon = parseJson<Record<string, unknown>>(book.canon_json, {});
  const mainLine = (canon.main_line ?? {}) as Record<string, unknown>;

  const prompt = buildBlueprintPrompt({
    bookTitle: book.title,
    volumeIndex,
    startChapter: start,
    endChapter: start + count - 1,
    chapterCount: count,
    mainLineGoal: String(mainLine.overall_goal ?? book.topic),
    stageText: JSON.stringify(mainLine.stages ?? []),
    ledgerText: ledgerFor(canon),
  });

  const result = await callLlm({
    userId,
    apiKey: apiKeyFor(userId),
    prompt,
    json: true,
    temperature: 0.4,
    maxTokens: 2200,
    mock: () => JSON.stringify(mockBlueprint(volumeIndex, start, count)),
  });

  const parsed = extractJson<{ title?: string; theme?: string; chapters?: Record<string, string>; volume_cliffhanger?: string }>(result.content);
  const chapterPlan = parsed?.chapters ?? mockBlueprint(volumeIndex, start, count).chapters;
  const title = parsed?.title ?? `第${volumeIndex}卷`;
  const theme = parsed?.theme ?? '';

  if (existing) {
    exec('UPDATE volumes SET title = ?, theme = ?, chapter_plan = ? WHERE id = ?', title, theme, JSON.stringify(chapterPlan), existing.id);
    return { ...existing, title, theme, chapter_plan: JSON.stringify(chapterPlan) };
  }

  const id = uid();
  exec(
    'INSERT INTO volumes (id, book_id, volume_index, title, theme, cliffhanger, chapter_plan, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    id, book.id, volumeIndex, title, theme, parsed?.volume_cliffhanger ?? '', JSON.stringify(chapterPlan), 'planned',
  );
  return one<VolumeRow>('SELECT * FROM volumes WHERE id = ?', id) as VolumeRow;
}

export function enqueueVolume(userId: string, bookId: string, volumeIndex: number): string {
  const active = one<{ id: string }>(
    "SELECT id FROM jobs WHERE book_id = ? AND volume_index = ? AND type = 'volume' AND status IN ('queued','running')",
    bookId, volumeIndex,
  );
  if (active) return active.id;

  const id = uid();
  exec(
    `INSERT INTO jobs (id, user_id, book_id, type, volume_index, status, total, completed, failed, stage, message, created_at, updated_at)
     VALUES (?, ?, ?, 'volume', ?, 'queued', 0, 0, 0, '排队中', '', ?, ?)`,
    id, userId, bookId, volumeIndex, now(), now(),
  );
  setImmediate(() => {
    void runVolumeJob(id).catch((error) => {
      logger.error('job_crashed', { jobId: id, message: (error as Error).message });
      failJob(id, (error as Error).message);
    });
  });
  return id;
}

function updateJob(id: string, patch: Record<string, string | number>): void {
  const keys = Object.keys(patch);
  const sets = keys.map((key) => `${key} = ?`).join(', ');
  exec(`UPDATE jobs SET ${sets}, updated_at = ? WHERE id = ?`, ...keys.map((k) => patch[k]), now(), id);
  const row = one<Record<string, unknown>>('SELECT * FROM jobs WHERE id = ?', id);
  jobEvents.emit(`job:${id}`, row);
}

function failJob(id: string, message: string): void {
  updateJob(id, { status: 'failed', error: message, stage: '失败' });
}

async function runVolumeJob(jobId: string): Promise<void> {
  const job = one<{ id: string; user_id: string; book_id: string; volume_index: number }>(
    'SELECT id, user_id, book_id, volume_index FROM jobs WHERE id = ?', jobId,
  );
  if (!job) return;

  const book = one<BookRow>('SELECT * FROM books WHERE id = ? AND user_id = ?', job.book_id, job.user_id);
  if (!book) {
    failJob(jobId, '书籍不存在');
    return;
  }

  updateJob(jobId, { status: 'running', stage: '准备卷蓝图' });
  const volume = await ensureVolume(job.user_id, book, job.volume_index);
  const plan = parseJson<Record<string, string>>(volume.chapter_plan, {});

  const start = (job.volume_index - 1) * book.volume_size + 1;
  const end = Math.min(job.volume_index * book.volume_size, book.total_chapters);
  const pending: number[] = [];
  for (let index = start; index <= end; index += 1) {
    const exists = one<{ id: string }>('SELECT id FROM chapters WHERE book_id = ? AND chapter_index = ?', book.id, index);
    if (!exists) pending.push(index);
  }

  updateJob(jobId, { total: pending.length, stage: pending.length ? '开始生成' : '本卷已存在' });
  if (!pending.length) {
    updateJob(jobId, { status: 'succeeded', stage: '完成', message: '本卷章节均已存在，已跳过' });
    return;
  }

  let completed = 0;
  let failed = 0;
  for (const chapterIndex of pending) {
    updateJob(jobId, { stage: `第 ${chapterIndex} 章 · 生成正文` });
    let saved = false;
    try {
      saved = await generateChapter(job.user_id, book, volume, chapterIndex, plan[String(chapterIndex)] ?? '', jobId);
    } catch (error) {
      logger.error('chapter_failed', { bookId: book.id, chapterIndex, message: (error as Error).message.slice(0, 160) });
    }
    completed += 1;
    if (!saved) failed += 1;
    updateJob(jobId, {
      completed,
      failed,
      stage: saved ? `第 ${chapterIndex} 章 · 完成` : `第 ${chapterIndex} 章 · 失败`,
    });
  }

  updateJob(jobId, { status: 'succeeded', stage: '完成', message: `本卷完成：${completed} 章` });
  exec(
    'INSERT INTO notifications (id, user_id, kind, title, body, read, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)',
    uid(), job.user_id, 'job', '本卷生成完成', `《${book.title}》第${job.volume_index}卷，共 ${completed} 章`, now(),
  );
}

/** 单章：细纲 → 正文 → QC → 审稿 → ≤2 轮重写 → 摘要 → 幂等落库。 */
async function generateChapter(
  userId: string, book: BookRow, volume: VolumeRow, chapterIndex: number, chapterTask: string, jobId: string,
): Promise<boolean> {
  const canon = parseJson<Record<string, unknown>>(book.canon_json, {});
  const wordsPerChapter = Math.min(Math.max(book.words_per_chapter, 1800), 2600);
  const targetWords = {
    min: Math.round(wordsPerChapter * 0.9),
    max: Math.round(wordsPerChapter * 1.1),
  };

  const prev = many<{ summary: string; chapter_index: number }>(
    'SELECT summary, chapter_index FROM chapters WHERE book_id = ? AND chapter_index < ? ORDER BY chapter_index DESC LIMIT 3',
    book.id, chapterIndex,
  ).reverse();
  const prevSummaries = prev.length
    ? prev.map((row) => `ch${row.chapter_index}：${row.summary}`).join('\n')
    : '无';

  const outlineText = `本卷主题：${volume.theme}\n本章任务：${chapterTask || '按主线推进，制造新的阻力'}`;
  const prompt = buildChapterPrompt({
    bookTitle: book.title,
    chapterIndex,
    chapterTask,
    volumeTheme: volume.theme,
    canonText: canonSlim(canon),
    castText: castFor(canon, chapterIndex),
    prevSummaries,
    outlineText,
    redlineText: redlineFor(canon),
    ledgerText: ledgerFor(canon),
    platformBlock: PLATFORM_BLOCKS[book.platform] ?? PLATFORM_BLOCKS.generic,
    targetWords,
  });

  const key = apiKeyFor(userId);
  const usedMock: boolean[] = [];
  const draft = await callLlm({
    userId, apiKey: key, prompt, temperature: 0.7, maxTokens: 8192, jobId, chapterIndex,
    mock: () => { usedMock[0] = true; return composeChapter(chapterIndex); },
  });

  let text = draft.content;
  let qc: QcReport = runQc(text);
  let report: ReviewReport | null = null;
  let rounds = 0;
  let pass = false;

  for (let round = 0; round <= 2; round += 1) {
    rounds = round + 1;
    const review = await callLlm({
      userId, apiKey: key, temperature: 0.3, maxTokens: 5000, json: true, jobId, chapterIndex,
      prompt: buildReviewPrompt({
        chapterIndex, chapterTitle: '', content: text, wordCount: qc.wordCount,
        chapterTask, volumeTheme: volume.theme,
        volDoneEvents: prevSummaries,
        outlineText, canonText: canonSlim(canon), castText: castFor(canon, chapterIndex),
        prevSummaries, redlineText: redlineFor(canon),
        roleText: DEFAULT_REVIEW_ROLE, structText: DEFAULT_REVIEW_STRUCT,
      }),
      mock: () => JSON.stringify(mockReview()),
    });

    report = parseReview(review.content);
    const verdict = decide(report, qc);
    pass = verdict.pass;
    if (pass || round === 2) break;

    updateJob(jobId, { stage: `第 ${chapterIndex} 章 · 重写 ${round + 1}` });
    const rewrite = await callLlm({
      userId, apiKey: key, temperature: 0.7, maxTokens: 8192, jobId, chapterIndex,
      prompt: buildRewritePrompt({
        chapterIndex, previousText: text, qcBlock: buildQcBlock(qc), p0Block: buildP0Block(report),
        reviewIssues: formatIssues(report, qc), outlineText, redlineText: redlineFor(canon), targetWords,
      }),
      mock: () => composeChapter(chapterIndex),
    });
    text = rewrite.content;
    qc = runQc(text);
  }

  const summaryResult = await callLlm({
    userId, apiKey: key, model: 'deepseek-chat', temperature: 0.3, maxTokens: 800, jobId, chapterIndex,
    prompt: buildSummaryPrompt(text),
    mock: () => mockSummary(text, chapterIndex),
  });

  const parsedSummary = parseSummary(summaryResult.content, `第${chapterIndex}章`);
  const status = pass ? 'generated' : 'needs_review';
  const metrics = analyzeProse(text);
  const chapterId = uid();
  exec(
    `INSERT INTO chapters (id, book_id, volume_index, chapter_index, title, content, word_count, summary, status,
      qc_json, review_json, metrics_json, rounds, human_edited, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
     ON CONFLICT (book_id, chapter_index) DO NOTHING`,
    chapterId, book.id, volume.volume_index, chapterIndex,
    `第${chapterIndex}章 ${parsedSummary.title}`,
    text, qc.wordCount, parsedSummary.summary, status,
    JSON.stringify(qc), JSON.stringify(report ?? {}), JSON.stringify(metrics), rounds, now(), now(),
  );

  const saved = one<{ id: string; created_at: string }>('SELECT id, created_at FROM chapters WHERE book_id = ? AND chapter_index = ?', book.id, chapterIndex);
  if (!saved) return false;

  // 首次落库才写 v1；重跑命中 ON CONFLICT 时保持既有版本链不变
  if (!one('SELECT id FROM chapter_versions WHERE chapter_id = ?', saved.id)) {
    exec(
      'INSERT INTO chapter_versions (id, chapter_id, version_no, source, content, word_count, note, created_at) VALUES (?, ?, 1, ?, ?, ?, ?, ?)',
      uid(), saved.id, usedMock[0] ? 'ai_demo' : 'ai', text, qc.wordCount,
      `AI 初稿 · ${rounds} 轮 · ${status}`, now(),
    );
  }
  return true;
}

/** 服务重启后清理"僵尸任务"：章节是否已落库才是唯一进度事实源。 */
export function recoverStaleJobs(): void {
  const stale = many<{ id: string }>("SELECT id FROM jobs WHERE status = 'running'");
  for (const job of stale) {
    exec("UPDATE jobs SET status = 'failed', error = ?, updated_at = ? WHERE id = ?", '服务重启中断，可重新触发（已生成章节会自动跳过）', now(), job.id);
  }
  if (stale.length) logger.warn('stale_jobs_recovered', { count: stale.length });
}

