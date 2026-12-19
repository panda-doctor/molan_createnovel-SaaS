import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

/**
 * Writing Profile Engine 集成测试：
 * 建书画像落库 → 任务快照 → 章节画像追溯 → 老书 legacy 兼容 → 画像切换只影响后续。
 */
const tempDir = mkdtempSync(join(tmpdir(), 'molan-writing-profile-'));
process.env.DATABASE_PATH = join(tempDir, 'novel.db');
process.env.NODE_ENV = 'test';

const { createApp } = await import('./app');
const { __resetRateLimit } = await import('./rate-limit');
const { one } = await import('./db');

let server: Server;
let baseUrl = '';
let cookie = '';

interface Result { status: number; body: any }

async function call(path: string, init: RequestInit = {}, useCookie = cookie): Promise<Result> {
  const response = await fetch(`${baseUrl}/api${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(useCookie ? { Cookie: useCookie } : {}),
      ...(init.headers ?? {}),
    },
  });
  const setCookie = (response.headers.getSetCookie?.() ?? [])[0]?.split(';')[0] ?? '';
  if (setCookie) cookie = setCookie;
  const type = response.headers.get('content-type') ?? '';
  return {
    status: response.status,
    body: type.includes('application/json') ? await response.json() : await response.text(),
  };
}

async function waitJob(jobId: string, timeoutMs = 20_000): Promise<Record<string, any>> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const { body } = await call(`/jobs/${jobId}`);
    if (body.status === 'succeeded' || body.status === 'failed') return body;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`任务未结束：${jobId}`);
}

beforeAll(async () => {
  server = createApp().listen(0);
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  baseUrl = `http://127.0.0.1:${port}`;
});

beforeEach(() => {
  __resetRateLimit();
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  try {
    rmSync(tempDir, { recursive: true, force: true });
  } catch {
    /* Windows 临时库占用 */
  }
});

describe('Writing Profile Engine 集成', () => {
  it('画像建书、任务快照、章节追溯与画像切换', async () => {
    const registered = await call('/auth/register', {
      method: 'POST',
      body: JSON.stringify({ email: 'profile@molan.test', password: 'password123', phone: '13900002001' }),
    });
    expect(registered.status).toBe(201);

    const created = await call('/books', {
      method: 'POST',
      body: JSON.stringify({
        title: '画像测试书',
        genre: '现代言情·甜宠',
        platform: 'qimao',
        topic: '职场新人女主与冷面上司在合作中逐步建立信任与感情',
        totalChapters: 5,
        volumeSize: 3,
        wordsPerChapter: 2000,
        writingProfile: {
          primary: 'romance',
          subgenre: 'sweet_romance',
          pov: 'first_person',
          voice: 'delicate',
          pacing: 'emotional_progression',
          storyDrive: 'romance',
          source: 'user',
        },
      }),
    });
    expect(created.status).toBe(201);
    const bookId = created.body.id as string;

    const detail = await call(`/books/${bookId}`);
    expect(detail.status).toBe(200);
    expect(detail.body.writingProfile.genre).toMatchObject({ primary: 'romance', subgenre: 'sweet_romance' });
    expect(detail.body.writingProfile.narrative).toMatchObject({ pov: 'first_person', voice: 'delicate', pacing: 'emotional_progression' });
    expect(detail.body.writingProfileVersion).toBe('1.0.0');
    expect(detail.body.writingProfileHash).toMatch(/^[0-9a-f]{64}$/);
    expect(detail.body.writingProfileSource).toBe('user');

    // canon 同步生成（mock）→ 逐章生成，验证任务/章节快照字段
    const planned = await call(`/books/${bookId}/plan?sync=1`, { method: 'POST' });
    expect(planned.status).toBe(200);
    const generated = await call(`/books/${bookId}/generate-next`, { method: 'POST' });
    expect(generated.status).toBe(202);
    const jobId = generated.body.jobId as string;
    const finished = await waitJob(jobId);
    expect(finished.status).toBe('succeeded');

    const jobRow = one<{ writing_profile_json: string | null; writing_profile_hash: string | null }>(
      'SELECT writing_profile_json, writing_profile_hash FROM jobs WHERE id = ?', jobId,
    );
    const chapterRow = one<{
      writing_profile_json: string | null;
      writing_profile_hash: string | null;
      genre_profile_version: string | null;
      style_profile_version: string | null;
      pacing_profile_version: string | null;
      assembler_version: string | null;
      qc_json: string;
    }>(
      'SELECT writing_profile_json, writing_profile_hash, genre_profile_version, style_profile_version, pacing_profile_version, assembler_version, qc_json FROM chapters WHERE book_id = ?',
      bookId,
    );
    expect(jobRow?.writing_profile_json).toContain('sweet_romance');
    expect(chapterRow?.writing_profile_json).toContain('sweet_romance');
    expect(chapterRow?.writing_profile_hash).toBe(detail.body.writingProfileHash);
    expect(chapterRow?.genre_profile_version).toBe('1.0.0');
    expect(chapterRow?.assembler_version).toBe('assembler-v1');
    // 第一人称画像：mock 正文中的引号外“我”不应被 QC 记为硬伤
    expect(chapterRow?.qc_json ?? '').not.toContain('引号外我');

    // 切换画像：只更新书籍与变更日志，不回溯改写已生成章节
    const patched = await call(`/books/${bookId}/profile`, {
      method: 'PATCH',
      body: JSON.stringify({
        writingProfile: {
          primary: 'mystery',
          subgenre: 'detective',
          pov: 'third_person_limited',
          voice: 'restrained',
          pacing: 'suspense_driven',
          storyDrive: 'mystery',
          source: 'user',
        },
      }),
    });
    expect(patched.status).toBe(200);
    expect(patched.body.writingProfile.genre.primary).toBe('mystery');
    expect(patched.body.writingProfile.narrative.voice).toBe('restrained');
    const unchangedChapter = one<{ writing_profile_hash: string | null }>(
      'SELECT writing_profile_hash FROM chapters WHERE book_id = ?', bookId,
    );
    expect(unchangedChapter?.writing_profile_hash).toBe(detail.body.writingProfileHash);
    const logs = one<{ n: number }>('SELECT COUNT(*) AS n FROM profile_change_logs WHERE book_id = ?', bookId);
    expect(logs?.n).toBe(2);

    const updatedDetail = await call(`/books/${bookId}`);
    expect(updatedDetail.body.writingProfile.genre.primary).toBe('mystery');
    expect(updatedDetail.body.writingProfileHash).not.toBe(detail.body.writingProfileHash);

    // 章节画像快照不被书当前画像覆盖：GET /chapters/:id 必须返回生成时的 romance/first_person
    const chapterId = one<{ id: string }>(
      'SELECT id FROM chapters WHERE book_id = ? ORDER BY chapter_index LIMIT 1', bookId,
    )?.id;
    expect(chapterId).toBeTruthy();
    const chapterAfter = await call(`/chapters/${chapterId}`);
    expect(chapterAfter.status).toBe(200);
    expect(chapterAfter.body.writingProfile.genre.primary).toBe('romance');
    expect(chapterAfter.body.writingProfile.narrative.pov).toBe('first_person');
    expect(chapterAfter.body.qc.allowFirstPerson).toBe(true);
  });

  it('旧书不传画像时保持 legacy，不自动套用新默认', async () => {
    cookie = '';
    const registered = await call('/auth/register', {
      method: 'POST',
      body: JSON.stringify({ email: 'legacy@molan.test', password: 'password123', phone: '13900002002' }),
    });
    expect(registered.status).toBe(201);
    const created = await call('/books', {
      method: 'POST',
      body: JSON.stringify({
        title: '旧书兼容测试',
        genre: '都市',
        platform: 'fanqie',
        topic: '旧客户端不传画像时保持传统生成规则与提示词输出',
        totalChapters: 5,
        volumeSize: 3,
        wordsPerChapter: 2000,
      }),
    });
    expect(created.status).toBe(201);
    const detail = await call(`/books/${created.body.id}`);
    expect(detail.body.writingProfile).toBeNull();
    expect(detail.body.writingProfileSource).toBe('legacy');
    expect(detail.body.writingProfileHash).toBeNull();
    // 老书由服务端给一份"与 resolver 默认一致"的推荐画像，前端用它预填所有维度
    expect(detail.body.writingProfileRecommendation).toBeTruthy();
    expect(detail.body.writingProfileRecommendation.genre.primary).toBe('urban');
    expect(detail.body.writingProfileRecommendation.narrative.voice).toBeTruthy();
    expect(detail.body.writingProfileRecommendation.ending.hookIntensity).toBeTruthy();
  });

  it('画像选项接口返回分类、风格、节奏、视角与故事驱动力', async () => {
    const options = await call('/profiles/options');
    expect(options.status).toBe(200);
    expect(options.body.genres.length).toBe(10);
    expect(options.body.voices.length).toBe(8);
    expect(options.body.pacings.length).toBe(6);
    expect(options.body.povs.length).toBe(4);
    expect(options.body.storyDrives.length).toBe(7);
  });

  it('商业质量评价、投稿记录与画像变更历史接口', async () => {
    cookie = '';
    const registered = await call('/auth/register', {
      method: 'POST',
      body: JSON.stringify({ email: 'commercial@molan.test', password: 'password123', phone: '13900002003' }),
    });
    expect(registered.status).toBe(201);
    const created = await call('/books', {
      method: 'POST',
      body: JSON.stringify({
        title: '商业评价测试',
        genre: '都市',
        platform: 'fanqie',
        topic: '一个普通职员在职场利益冲突中逐步建立自己的职业底线',
        totalChapters: 5,
        volumeSize: 3,
        wordsPerChapter: 2000,
        writingProfile: { primary: 'urban', subgenre: 'workplace', source: 'user' },
      }),
    });
    expect(created.status).toBe(201);
    const bookId = created.body.id as string;
    const planned = await call(`/books/${bookId}/plan?sync=1`, { method: 'POST' });
    expect(planned.status).toBe(200);
    const generated = await call(`/books/${bookId}/generate-next`, { method: 'POST' });
    expect(generated.status).toBe(202);
    expect((await waitJob(generated.body.jobId)).status).toBe('succeeded');

    const review = await call(`/books/${bookId}/commercial-reviews`, { method: 'POST', body: JSON.stringify({ reviewScope: 'opening' }) });
    expect(review.status).toBe(201);
    expect(review.body.reviewType).toBe('demo');
    expect(review.body.rubricVersion).toBe('v1');
    expect(typeof review.body.score).toBe('number');
    const list = await call(`/books/${bookId}/commercial-reviews`);
    expect(list.body.items.length).toBe(1);
    // reviewScope 只有 opening 是真实现；volume/book 明确拒绝（不再静默只评前 5 章）
    const badScope = await call(`/books/${bookId}/commercial-reviews`, {
      method: 'POST', body: JSON.stringify({ reviewScope: 'book' }),
    });
    expect(badScope.status).toBe(400);

    const submission = await call(`/books/${bookId}/submissions`, {
      method: 'POST',
      body: JSON.stringify({ platform: '番茄小说', reviewStatus: 'reviewing', contractStatus: 'reviewing' }),
    });
    expect(submission.status).toBe(201);
    const submissionId = submission.body.id as string;
    const patched = await call(`/books/${bookId}/submissions/${submissionId}`, {
      method: 'PATCH',
      body: JSON.stringify({ reviewStatus: 'rejected', rejectReason: '开篇节奏偏慢', editorScore: 68 }),
    });
    expect(patched.status).toBe(200);
    const submissions = await call(`/books/${bookId}/submissions`);
    expect(submissions.body.items[0]).toMatchObject({ reviewStatus: 'rejected', rejectReason: '开篇节奏偏慢', editorScore: 68 });

    const history = await call(`/books/${bookId}/profile-history`);
    expect(history.status).toBe(200);
    expect(history.body.items.length).toBe(1);
    expect(history.body.items[0].after.genre.primary).toBe('urban');
  });
});
