import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * 设定卡编辑 / 人工补齐集成测试。
 *
 * 覆盖两条路径：
 *  1. 已建卡后的普通编辑（只改 canon_json，不重建卷结构）；
 *  2. 模型产出不合格后的人工补齐（canon 草稿 → PATCH → 一并完成 planning→ready 迁移）。
 * 不调用模型：草稿用 salvageCanonDraft 直接写入，等价于 canon 任务在校验失败时的落库效果。
 */

const tempDir = mkdtempSync(join(tmpdir(), 'molan-canon-edit-'));
process.env.DATABASE_PATH = join(tempDir, 'novel.db');
process.env.NODE_ENV = 'test';

const { createApp } = await import('./app');
const { __resetRateLimit } = await import('./rate-limit');
const { exec, one } = await import('./db');
const { salvageCanonDraft } = await import('./canon');

let server: Server;
let baseUrl = '';
let cookie = '';

interface CallResult {
  status: number;
  body: any;
}

async function call(path: string, init: RequestInit = {}): Promise<CallResult> {
  const response = await fetch(`${baseUrl}/api${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(cookie ? { Cookie: cookie } : {}),
      ...(init.headers ?? {}),
    },
  });
  const setCookie = response.headers.getSetCookie?.() ?? [];
  if (setCookie.length > 0) cookie = setCookie[0].split(';')[0];
  const type = response.headers.get('content-type') ?? '';
  const body = type.includes('application/json') ? await response.json() : await response.text();
  return { status: response.status, body };
}

/** 结构完整的设定卡：世界观 + 主线 + 2 名主角 + 3 条铁律（服务端四条门槛全过） */
function validCanon(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    worldview: { era_and_region: { era: '2010 年代', region: '南方省会', society: '普通工薪家庭' } },
    main_line: { overall_goal: '查清校园兼职渠道背后的产业链' },
    protagonist_team: [
      { id: 'C01', role: '主角', name: '陈默', personality: '嘴硬心软', growth_arc: ['被动卷入', '主动承担'] },
      { id: 'C02', role: '重要同伴', name: '温柚', personality: '隐忍清醒', growth_arc: ['独自硬扛', '学会求助'] },
    ],
    invariant_rules: ['能力的代价必须写清', '同名实体全书唯一', '不得提前泄底'],
    ...overrides,
  };
}

/** 直接建一本未生成设定卡的草稿书（status=planning、canon_json 为空），等价于模型失败后的状态 */
async function createDraftBook(title: string): Promise<string> {
  const created = await call('/books', {
    method: 'POST',
    body: JSON.stringify({
      title,
      genre: '都市校园·系统流',
      platform: 'fanqie',
      topic: '一个关于校园兼职渠道的悬疑故事，用来说明题材与主线冲突',
      totalChapters: 20,
      volumeSize: 5,
      wordsPerChapter: 2000,
    }),
  });
  expect(created.status).toBe(201);
  return created.body.id as string;
}

function bookRow(id: string): { status: string; canon_json: string | null; canon_draft_json: string | null; volumes_json: string | null } {
  return one(
    'SELECT status, canon_json, canon_draft_json, volumes_json FROM books WHERE id = ?', id,
  )!;
}

beforeAll(async () => {
  const app = createApp();
  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  baseUrl = `http://127.0.0.1:${port}`;

  const registered = await call('/auth/register', {
    method: 'POST',
    body: JSON.stringify({
      email: 'canon-edit@example.com',
      password: 'password1234',
      name: '设定卡测试',
      phone: '13911110006',
    }),
  });
  expect(registered.status).toBe(201);
  // 本文件要建多本草稿书（试用档只有 1 本额度），切到工作室档；
  // 建书上限本身由 plan-limits 用例覆盖，这里测的是设定卡编辑。
  exec("UPDATE users SET plan = 'studio', trial_ends_at = NULL WHERE email = ?", 'canon-edit@example.com');
  __resetRateLimit();
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  try {
    rmSync(tempDir, { recursive: true, force: true });
  } catch {
    /* Windows 上偶发文件占用，忽略即可 */
  }
});

describe('人工补齐模型产出不合格的设定卡', () => {
  it('草稿保留后可读回，且不改变「设定卡未建立」的判据', async () => {
    const bookId = await createDraftBook('补齐路径测试书');
    const partial = validCanon({ protagonist_team: [{ id: 'C01', role: '主角', name: '陈默' }] });
    salvageCanonDraft(bookId, partial);

    const row = bookRow(bookId);
    expect(row.canon_json).toBeNull();
    expect(row.status).toBe('planning');
    expect(JSON.parse(row.canon_draft_json!).protagonist_team).toHaveLength(1);

    const detail = await call(`/books/${bookId}`);
    expect(detail.status).toBe(200);
    expect(detail.body.canon).toBeNull();
    expect(detail.body.canonDraft.protagonist_team).toHaveLength(1);
  });

  it('补齐到 2 人后保存：一并完成 planning→ready 与卷结构写入', async () => {
    const bookId = await createDraftBook('补齐成功测试书');
    salvageCanonDraft(bookId, validCanon({ protagonist_team: [{ id: 'C01', role: '主角', name: '陈默' }] }));

    const saved = await call(`/books/${bookId}/canon`, {
      method: 'PATCH',
      body: JSON.stringify({ canon: validCanon() }),
    });
    expect(saved.status).toBe(200);
    expect(saved.body.ok).toBe(true);

    const row = bookRow(bookId);
    expect(row.status).toBe('ready');
    expect(row.canon_draft_json).toBeNull();
    const volumes = JSON.parse(row.volumes_json!) as { volumes: unknown[] };
    expect(volumes.volumes.length).toBeGreaterThan(0);

    // 补齐后 canonDraft 不再返回，前端不会再显示「手动补齐」
    const detail = await call(`/books/${bookId}`);
    expect(detail.body.canon).not.toBeNull();
    expect(detail.body.canonDraft).toBeNull();
  });

  it('仍然只有 1 名主角时拒绝保存，且书保持草稿态', async () => {
    const bookId = await createDraftBook('补齐失败测试书');
    salvageCanonDraft(bookId, validCanon({ protagonist_team: [{ id: 'C01', role: '主角', name: '陈默' }] }));

    const rejected = await call(`/books/${bookId}/canon`, {
      method: 'PATCH',
      body: JSON.stringify({ canon: validCanon({ protagonist_team: [{ id: 'C01', role: '主角', name: '陈默' }] }) }),
    });
    expect(rejected.status).toBe(422);
    expect(rejected.body.error).toBe('canon_invalid');
    expect(String(rejected.body.message)).toContain('主角团至少 2 人');

    const row = bookRow(bookId);
    expect(row.status).toBe('planning');
    expect(row.canon_json).toBeNull();
    // 草稿仍在，作者可以继续补
    expect(row.canon_draft_json).not.toBeNull();
  });

  it('铁律不足 3 条同样被拒', async () => {
    const bookId = await createDraftBook('铁律不足测试书');
    const rejected = await call(`/books/${bookId}/canon`, {
      method: 'PATCH',
      body: JSON.stringify({ canon: validCanon({ invariant_rules: ['只有一条'] }) }),
    });
    expect(rejected.status).toBe(422);
    expect(String(rejected.body.message)).toContain('铁律至少 3 条');
  });
});

describe('设定卡建立后的普通编辑', () => {
  it('只改 canon_json，不重建卷结构、不改变状态', async () => {
    const bookId = await createDraftBook('普通编辑测试书');
    const first = await call(`/books/${bookId}/canon`, {
      method: 'PATCH',
      body: JSON.stringify({ canon: validCanon() }),
    });
    expect(first.status).toBe(200);
    const volumesBefore = bookRow(bookId).volumes_json;

    const edited = await call(`/books/${bookId}/canon`, {
      method: 'PATCH',
      body: JSON.stringify({
        canon: validCanon({
          protagonist_team: [
            { id: 'C01', role: '主角', name: '陈默', personality: '改过的性格' },
            { id: 'C02', role: '重要同伴', name: '温柚' },
            { id: 'C03', role: '同伴', name: '新加的人物' },
          ],
        }),
      }),
    });
    expect(edited.status).toBe(200);

    const row = bookRow(bookId);
    expect(row.status).toBe('ready');
    // 卷结构不由设定卡编辑重建
    expect(row.volumes_json).toBe(volumesBefore);
    expect(JSON.parse(row.canon_json!).protagonist_team).toHaveLength(3);
  });
});