import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

/**
 * 后台用户管理（阶段 2）集成测试：真实 Express 实例 + 独立 SQLite 库 + 手工 Cookie。
 * 覆盖边界而非 CRUD：手机号 PII 只对 user:read:pii 可见（响应字段与搜索条件两侧）；客服改方案必须 403；
 * 写操作与审计同事务；停用后不能登录，但既有会话按本期口径不立即失效。
 */

const tempDir = mkdtempSync(join(tmpdir(), 'molan-admin-users-'));
process.env.DATABASE_PATH = join(tempDir, 'novel.db');
process.env.NODE_ENV = 'test';
process.env.ADMIN_LOGIN_RATE_MAX = '100';

const { createApp } = await import('../app');
const { __resetRateLimit } = await import('../rate-limit');
const { exec, now, one } = await import('../db');
const { hashPassword } = await import('../crypto');

let server: Server;
let baseUrl = '';

const ADMIN_PASSWORD = 'correct-horse-battery';
const USER_PASSWORD = 'user-password-123';
const ALICE_PHONE = '13800000001';
// 只出现在「筛选侧泄露」用例里的手机号：种子数据不包含它，命中与否只取决于新增的那条记录
const PII_SEARCH_PHONE = '13800138000';
const ROLES = ['ops', 'support', 'finance'] as const;
// 只算两次 scrypt：同一密码复用同一个 hash，避免 beforeEach 里 8 次派生拖慢整个文件
const ADMIN_HASH = hashPassword(ADMIN_PASSWORD);
const USER_HASH = hashPassword(USER_PASSWORD);

interface UserItem {
  id: string;
  email: string;
  name: string;
  plan: string;
  status: string;
  phone?: string | null;
  trialEndsAt: string | null;
  createdAt: string;
  books: number;
  chapters: number;
  words: number;
}

interface ListBody { items: UserItem[]; total: number; page: number; pageSize: number }
type DetailBody = UserItem & { orders: Array<{ id: string; plan: string; amountCents: number; status: string; createdAt: string }> };
interface Body { error?: string; message?: string; ok?: boolean; plan?: string; status?: string }
interface ApiResult<T> { status: number; body: T; setCookie: string }

async function call<T>(
  method: string,
  path: string,
  options: { cookie?: string; body?: unknown } = {},
): Promise<ApiResult<T>> {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(options.cookie ? { Cookie: options.cookie } : {}) },
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });
  const setCookie = response.headers.getSetCookie?.()[0] ?? '';
  return { status: response.status, body: (await response.json()) as T, setCookie };
}

const cookieOf = (setCookie: string): string => setCookie.split(';')[0] ?? '';

async function loginAdmin(role: string): Promise<string> {
  const result = await call<Body>('POST', '/api/admin/auth/login', {
    body: { email: `${role}@molan.app`, password: ADMIN_PASSWORD },
  });
  return cookieOf(result.setCookie);
}

const SEED_USERS = [
  { id: 'u-alice', email: 'alice@example.com', name: '张Alice', plan: 'trial', status: 'active', phone: ALICE_PHONE, createdAt: '2026-01-05T00:00:00.000Z' },
  { id: 'u-bob', email: 'bob@example.com', name: '李Bob', plan: 'creator', status: 'disabled', phone: '13800000002', createdAt: '2026-01-04T00:00:00.000Z' },
  { id: 'u-carol', email: 'carol@example.com', name: '王Carol', plan: 'studio', status: 'active', phone: null, createdAt: '2026-01-03T00:00:00.000Z' },
  { id: 'u-dave', email: 'dave@example.com', name: '赵Dave', plan: 'trial', status: 'active', phone: '13800000004', createdAt: '2026-01-02T00:00:00.000Z' },
  { id: 'u-erin', email: 'erin@example.com', name: '钱Erin', plan: 'creator', status: 'active', phone: '13800000005', createdAt: '2026-01-01T00:00:00.000Z' },
] as const;

// alice：2 本书 3 章 600 字；carol：1 本书 2 章 30 字。c-1 的正文用来断言"接口不返回正文"。
const SEED_BOOKS = [['b-alice-1', 'u-alice'], ['b-alice-2', 'u-alice'], ['b-carol-1', 'u-carol']] as const;
const SEED_CHAPTERS = [
  ['c-1', 'b-alice-1', 1, 100, '绝密正文片段'],
  ['c-2', 'b-alice-1', 2, 200, ''],
  ['c-3', 'b-alice-2', 3, 300, ''],
  ['c-4', 'b-carol-1', 1, 10, ''],
  ['c-5', 'b-carol-1', 2, 20, ''],
] as const;

function seedData(): void {
  __resetRateLimit();
  exec('DELETE FROM admin_audit_logs');
  exec('DELETE FROM admin_users');
  exec('DELETE FROM users');

  for (const role of ROLES) {
    exec(
      `INSERT INTO admin_users (id, email, name, password_hash, role, status, session_epoch, last_login_at, created_at)
       VALUES (?, ?, ?, ?, ?, 'active', 0, NULL, ?)`,
      `adm-${role}`, `${role}@molan.app`, role, ADMIN_HASH, role, now(),
    );
  }
  for (const user of SEED_USERS) {
    exec(
      `INSERT INTO users (id, email, name, password_hash, plan, status, phone, trial_ends_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
      user.id, user.email, user.name, USER_HASH, user.plan, user.status, user.phone, user.createdAt,
    );
  }
  const createdAt = now();
  for (const [id, userId] of SEED_BOOKS) {
    exec(
      `INSERT INTO books (id, user_id, title, genre, platform, topic, total_chapters, volume_size, words_per_chapter, created_at, updated_at)
       VALUES (?, ?, '测试书', '都市', '起点', '测试', 10, 3, 2000, ?, ?)`,
      id, userId, createdAt, createdAt,
    );
  }
  for (const [id, bookId, index, words, content] of SEED_CHAPTERS) {
    exec(
      `INSERT INTO chapters (id, book_id, volume_index, chapter_index, title, content, word_count, created_at, updated_at)
       VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?)`,
      id, bookId, index, `第${index}章`, content, words, createdAt, createdAt,
    );
  }
  // alice 的 6 笔订单：详情只返回最近 5 笔（部分唯一索引只允许 1 笔 created）
  for (let index = 1; index <= 6; index += 1) {
    exec(
      `INSERT INTO orders (id, user_id, plan, period_months, amount_cents, out_trade_no, status, created_at, updated_at)
       VALUES (?, 'u-alice', 'creator', 1, ?, ?, ?, ?, ?)`,
      `o-${index}`, 1000 * index, `trade-${index}`, index === 6 ? 'created' : 'paid',
      `2026-02-0${index}T00:00:00.000Z`, now(),
    );
  }
}

beforeAll(async () => {
  server = createApp().listen(0);
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const address = server.address();
  baseUrl = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
});

beforeEach(seedData);

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  try {
    rmSync(tempDir, { recursive: true, force: true });
  } catch {
    /* Windows 偶发占用 */
  }
});

describe('列表与详情', () => {
  it('默认按注册时间倒序，带分页外壳与书/章/字统计', async () => {
    const { status, body } = await call<ListBody>('GET', '/api/admin/users', { cookie: await loginAdmin('ops') });
    expect(status).toBe(200);
    expect(body).toMatchObject({ total: 5, page: 1, pageSize: 20 });
    expect(body.items.map((item) => item.id)).toEqual(['u-alice', 'u-bob', 'u-carol', 'u-dave', 'u-erin']);
    expect(body.items[0]).toMatchObject({ books: 2, chapters: 3, words: 600, plan: 'trial', status: 'active' });
  });

  it('分页、方案/状态筛选、字数排序与 q 搜索都生效', async () => {
    const cookie = await loginAdmin('ops');
    const page2 = await call<ListBody>('GET', '/api/admin/users?page=2&pageSize=2', { cookie });
    expect(page2.body).toMatchObject({ total: 5, page: 2, pageSize: 2 });
    expect(page2.body.items.map((item) => item.id)).toEqual(['u-carol', 'u-dave']);

    const creators = await call<ListBody>('GET', '/api/admin/users?plan=creator', { cookie });
    expect(creators.body.items.map((item) => item.id)).toEqual(['u-bob', 'u-erin']);

    const active = await call<ListBody>('GET', '/api/admin/users?status=active', { cookie });
    expect(active.body.total).toBe(4);

    const byWords = await call<ListBody>('GET', '/api/admin/users?sort=words', { cookie });
    expect(byWords.body.items.slice(0, 2).map((item) => item.id)).toEqual(['u-alice', 'u-carol']);

    const search = await call<ListBody>('GET', `/api/admin/users?q=${encodeURIComponent('张')}`, { cookie });
    expect(search.body.items.map((item) => item.id)).toEqual(['u-alice']);
  });

  it('详情返回最近 5 笔订单，且绝不包含章节正文', async () => {
    const cookie = await loginAdmin('ops');
    const { status, body } = await call<DetailBody>('GET', '/api/admin/users/u-alice', { cookie });
    expect(status).toBe(200);
    expect(body).toMatchObject({ id: 'u-alice', books: 2, chapters: 3, words: 600 });
    expect(body.orders).toHaveLength(5);
    expect(body.orders[0]).toMatchObject({ id: 'o-6', plan: 'creator', amountCents: 6000, status: 'created' });
    expect(body.orders[0].createdAt).toBe('2026-02-06T00:00:00.000Z');
    expect(JSON.stringify(body)).not.toContain('绝密正文片段');

    expect((await call('GET', '/api/admin/users/u-nobody', { cookie })).status).toBe(404);
  });

  it('超级账号不进入用户管理，也不能被查看/编辑/删除/补额度', async () => {
    const cookie = await loginAdmin('ops');
    exec(
      `INSERT INTO users
        (id, email, name, password_hash, plan, status, phone, trial_ends_at, account_kind, unlimited, created_at)
       VALUES ('u-super', 'super@molan.app', '超级账号', ?, 'studio', 'active', NULL, NULL, 'super', 1, ?)`,
      USER_HASH, now(),
    );

    const list = await call<ListBody>('GET', '/api/admin/users', { cookie });
    expect(list.body.total).toBe(SEED_USERS.length);
    expect(list.body.items.some((item) => item.id === 'u-super')).toBe(false);

    const search = await call<ListBody>('GET', `/api/admin/users?q=${encodeURIComponent('super@molan.app')}`, { cookie });
    expect(search.body.total).toBe(0);

    expect((await call('GET', '/api/admin/users/u-super', { cookie })).status).toBe(404);
    expect((await call('PATCH', '/api/admin/users/u-super', {
      cookie, body: { plan: 'studio', reason: '隔离测试' },
    })).status).toBe(404);
    expect((await call('DELETE', '/api/admin/users/u-super', {
      cookie, body: { confirmEmail: 'super@molan.app', reason: '隔离测试' },
    })).status).toBe(404);
    expect((await call('POST', '/api/admin/users/u-super/quota-grants', {
      cookie, body: { bookId: 'b-alice-1', chapters: 1, reason: '隔离测试' },
    })).status).toBe(404);

    const dashboard = await call<{ totals: { users: number } }>('GET', '/api/admin/dashboard', { cookie });
    expect(dashboard.body.totals.users).toBe(SEED_USERS.length);
  });
});

describe('手机号 PII', () => {
  it('财务能看列表与详情，但响应里不存在 phone 字段', async () => {
    const cookie = await loginAdmin('finance');
    const list = await call<ListBody>('GET', '/api/admin/users', { cookie });
    expect(list.status).toBe(200);
    const alice = list.body.items.find((item) => item.id === 'u-alice')!;
    expect('phone' in alice).toBe(false);
    expect(JSON.stringify(list.body)).not.toContain(ALICE_PHONE);

    const detail = await call<DetailBody>('GET', '/api/admin/users/u-alice', { cookie });
    expect('phone' in detail.body).toBe(false);
  });

  it('运营有 user:read:pii：phone 原样返回，未绑定时为 null', async () => {
    const body = (await call<ListBody>('GET', '/api/admin/users', { cookie: await loginAdmin('ops') })).body;
    expect(body.items.find((item) => item.id === 'u-alice')?.phone).toBe(ALICE_PHONE);
    expect(body.items.find((item) => item.id === 'u-carol')?.phone).toBeNull();
  });

  it('没有 user:read:pii 的角色不能用手机号搜到用户（筛选侧不得泄露）', async () => {
    // 两个用户：一个用手机号能被命中，一个不能。种子数据里不存在 13800138000，
    // 所以任何命中都只可能来自 u-pii-hit；u-pii-miss 用来证明库非空、查询本身是有效的。
    const insertUser = (id: string, email: string, name: string, phone: string | null, createdAt: string): void => {
      exec(
        `INSERT INTO users (id, email, name, password_hash, plan, status, phone, trial_ends_at, created_at)
         VALUES (?, ?, ?, ?, 'trial', 'active', ?, NULL, ?)`,
        id, email, name, USER_HASH, phone, createdAt,
      );
    };
    insertUser('u-pii-hit', 'pii-hit@example.com', '手机号命中', PII_SEARCH_PHONE, '2026-01-06T00:00:00.000Z');
    insertUser('u-pii-miss', 'pii-miss@example.com', '手机号不命中', null, '2026-01-07T00:00:00.000Z');

    const byPhone = `/api/admin/users?q=${PII_SEARCH_PHONE}`;

    const finance = await call<ListBody>('GET', byPhone, { cookie: await loginAdmin('finance') });
    expect(finance.status).toBe(200);
    expect(
      finance.body.total,
      '筛选侧泄露：finance 没有 user:read:pii，phone 字段虽被省略，q 却仍在匹配 u.phone——'
        + '手机号必须从无 PII 权限者的搜索条件里剔除，否则"字段不可见"只是假象，仍可拿手机号反查账号。',
    ).toBe(0);
    expect(finance.body.items).toEqual([]);

    // 对照组：同一角色用非 PII 关键字仍能搜到该用户，说明 finance 的搜索链路本身是通的。
    const byEmail = await call<ListBody>(
      'GET', `/api/admin/users?q=${encodeURIComponent('pii-hit@example.com')}`, { cookie: await loginAdmin('finance') },
    );
    expect(byEmail.body.items.map((item) => item.id)).toEqual(['u-pii-hit']);

    const ops = await call<ListBody>('GET', byPhone, { cookie: await loginAdmin('ops') });
    expect(ops.status).toBe(200);
    expect(
      ops.body.total,
      'ops 拥有 user:read:pii，手机号本应参与 q 搜索；这里为 0 说明搜索分支或种子数据写错了。',
    ).toBeGreaterThanOrEqual(1);
    expect(ops.body.items.map((item) => item.id)).toContain('u-pii-hit');
  });
});

describe('创建 / 编辑 / 删除', () => {
  it('运营创建用户：201、列表可见、审计不含密码与完整手机号', async () => {
    const cookie = await loginAdmin('ops');
    const created = await call<UserItem & { phone?: string | null }>('POST', '/api/admin/users', {
      cookie,
      body: {
        email: 'new-user@example.com',
        name: '新作者',
        phone: '13800138001',
        password: 'new-password-123',
        plan: 'creator',
        status: 'active',
        reason: '运营代建测试账号',
      },
    });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      email: 'new-user@example.com',
      name: '新作者',
      phone: '13800138001',
      plan: 'creator',
      status: 'active',
      books: 0,
      chapters: 0,
      words: 0,
    });

    const list = await call<ListBody>('GET', '/api/admin/users?q=new-user%40example.com', { cookie });
    expect(list.body.items.map((item) => item.email)).toContain('new-user@example.com');

    const audit = one<{ action: string; before_json: string | null; after_json: string; reason: string }>(
      "SELECT action, before_json, after_json, reason FROM admin_audit_logs WHERE action = 'user.create'",
    );
    expect(audit).toMatchObject({ action: 'user.create', before_json: 'null', reason: '运营代建测试账号' });
    expect(audit?.after_json).not.toContain('new-password-123');
    expect(audit?.after_json).not.toContain('13800138001');
    expect(audit?.after_json).toContain('***8001');
  });

  it('重复邮箱/手机号 409，非法参数 400，客服无写权限 403', async () => {
    const cookie = await loginAdmin('ops');
    const base = {
      name: '重复用户',
      password: 'new-password-123',
      plan: 'trial',
      status: 'active',
      reason: '重复账号测试',
    };
    const duplicateEmail = await call<Body>('POST', '/api/admin/users', {
      cookie,
      body: { ...base, email: 'alice@example.com', phone: '13800138002' },
    });
    expect(duplicateEmail.status).toBe(409);
    expect(duplicateEmail.body.error).toBe('email_taken');

    const duplicatePhone = await call<Body>('POST', '/api/admin/users', {
      cookie,
      body: { ...base, email: 'another@example.com', phone: ALICE_PHONE },
    });
    expect(duplicatePhone.status).toBe(409);
    expect(duplicatePhone.body.error).toBe('phone_taken');

    for (const body of [
      { ...base, email: 'bad-email', phone: '13800138002' },
      { ...base, email: 'short@example.com', phone: '13800138002', password: '1234567' },
      { ...base, email: 'no-reason@example.com', phone: '13800138002', reason: 'x' },
      { ...base, email: 'extra@example.com', phone: '13800138002', extra: true },
    ]) {
      expect((await call('POST', '/api/admin/users', { cookie, body })).status).toBe(400);
    }

    const support = await call<Body>('POST', '/api/admin/users', {
      cookie: await loginAdmin('support'),
      body: { ...base, email: 'support-created@example.com', phone: '13800138003' },
    });
    expect(support.status).toBe(403);
    expect(one<{ n: number }>("SELECT COUNT(*) AS n FROM users WHERE email = 'support-created@example.com'")?.n).toBe(0);
  });

  it('运营编辑资料：姓名/手机号落库，审计只保留掩码，方案与状态不受影响', async () => {
    const cookie = await loginAdmin('ops');
    const updated = await call<Body>('PATCH', '/api/admin/users/u-dave', {
      cookie,
      body: { name: '赵Dave（已更正）', phone: '13800009999', reason: '用户申请更正资料' },
    });
    expect(updated.status).toBe(200);
    expect(updated.body).toMatchObject({
      ok: true,
      name: '赵Dave（已更正）',
      plan: 'trial',
      status: 'active',
    });

    const row = one<{ name: string; phone: string; plan: string }>(
      'SELECT name, phone, plan FROM users WHERE id = ?', 'u-dave',
    );
    expect(row).toMatchObject({ name: '赵Dave（已更正）', phone: '13800009999', plan: 'trial' });

    const audit = one<{ before_json: string; after_json: string }>(
      "SELECT before_json, after_json FROM admin_audit_logs WHERE action = 'user.profile.change'",
    );
    expect(audit?.before_json).not.toContain('13800000004');
    expect(audit?.after_json).not.toContain('13800009999');
    expect(audit?.after_json).toContain('***9999');
    expect(one<{ n: number }>("SELECT COUNT(*) AS n FROM admin_audit_logs WHERE action = 'user.plan.change'")?.n).toBe(0);
  });

  it('删除用户：邮箱确认不一致 400，有订单 409，成功后级联清理并写审计', async () => {
    const cookie = await loginAdmin('ops');
    const mismatch = await call<Body>('DELETE', '/api/admin/users/u-bob', {
      cookie,
      body: { confirmEmail: 'wrong@example.com', reason: '清理测试账号' },
    });
    expect(mismatch.status).toBe(400);
    expect(mismatch.body.error).toBe('email_mismatch');

    const withOrders = await call<Body>('DELETE', '/api/admin/users/u-alice', {
      cookie,
      body: { confirmEmail: 'alice@example.com', reason: '清理测试账号' },
    });
    expect(withOrders.status).toBe(409);
    expect(withOrders.body.error).toBe('user_has_orders');
    expect(one<{ id: string }>('SELECT id FROM users WHERE id = ?', 'u-alice')?.id).toBe('u-alice');

    exec(
      `INSERT INTO notifications (id, user_id, kind, title, body, read, created_at)
       VALUES ('n-bob', 'u-bob', 'job', '测试通知', '', 0, ?)`,
      now(),
    );
    exec(
      `INSERT INTO llm_calls (id, user_id, model, created_at) VALUES ('llm-bob', 'u-bob', 'mock', ?)`,
      now(),
    );
    exec(
      `INSERT INTO feedback (id, user_id, chapter_id, verdict, created_at)
       VALUES ('fb-bob', 'u-bob', 'c-1', 'useful', ?)`,
      now(),
    );

    const deleted = await call<Body>('DELETE', '/api/admin/users/u-bob', {
      cookie,
      body: { confirmEmail: 'bob@example.com', reason: '清理测试账号' },
    });
    expect(deleted.status).toBe(200);
    expect(deleted.body).toMatchObject({ ok: true, id: 'u-bob' });
    expect(one<{ id: string }>('SELECT id FROM users WHERE id = ?', 'u-bob')).toBeUndefined();
    expect(one<{ n: number }>("SELECT COUNT(*) AS n FROM notifications WHERE user_id = 'u-bob'")?.n).toBe(0);
    expect(one<{ n: number }>("SELECT COUNT(*) AS n FROM llm_calls WHERE user_id = 'u-bob'")?.n).toBe(0);
    expect(one<{ n: number }>("SELECT COUNT(*) AS n FROM feedback WHERE user_id = 'u-bob'")?.n).toBe(0);

    const audit = one<{ action: string; target_id: string; before_json: string; reason: string }>(
      "SELECT action, target_id, before_json, reason FROM admin_audit_logs WHERE action = 'user.delete'",
    );
    expect(audit).toMatchObject({ action: 'user.delete', target_id: 'u-bob', reason: '清理测试账号' });
    expect(JSON.parse(audit?.before_json ?? 'null')).toMatchObject({ email: 'bob@example.com', status: 'disabled' });
  });
});

describe('改方案 / 改状态', () => {
  it('客服没有 user:write：改方案 403，不落库也不写审计', async () => {
    const result = await call<Body>('PATCH', '/api/admin/users/u-bob', {
      cookie: await loginAdmin('support'),
      body: { plan: 'studio', reason: '客户要求升级方案' },
    });
    expect(result.status).toBe(403);
    expect(result.body.error).toBe('forbidden');
    expect(one<{ plan: string }>('SELECT plan FROM users WHERE id = ?', 'u-bob')?.plan).toBe('creator');
    // 登录本身会写 admin.login.success，这里只看用户管理类审计
    expect(one<{ n: number }>("SELECT COUNT(*) AS n FROM admin_audit_logs WHERE action LIKE 'user.%'")?.n).toBe(0);
  });

  it('运营改方案：plan 落库，审计 before/after 只含 plan', async () => {
    const result = await call<Body>('PATCH', '/api/admin/users/u-alice', {
      cookie: await loginAdmin('ops'),
      body: { plan: 'creator', reason: '线下付款已到账，手动开通创作者' },
    });
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ ok: true, plan: 'creator', status: 'active' });
    expect(one<{ plan: string }>('SELECT plan FROM users WHERE id = ?', 'u-alice')?.plan).toBe('creator');

    const audit = one<{ target_id: string; admin_email: string; before_json: string; after_json: string }>(
      "SELECT target_id, admin_email, before_json, after_json FROM admin_audit_logs WHERE action = 'user.plan.change'",
    );
    expect(audit).toMatchObject({ target_id: 'u-alice', admin_email: 'ops@molan.app' });
    expect(JSON.parse(audit?.before_json ?? 'null')).toEqual({ plan: 'trial' });
    expect(JSON.parse(audit?.after_json ?? 'null')).toEqual({ plan: 'creator' });
  });

  it('缺 reason / 理由过短 / 方案非法 / 多余字段返回 400，目标不存在返回 404', async () => {
    const cookie = await loginAdmin('ops');
    const patch = (body: unknown) => call<Body>('PATCH', '/api/admin/users/u-alice', { cookie, body });
    for (const body of [
      { plan: 'creator' },
      { plan: 'creator', reason: 'x' },
      { plan: 'enterprise', reason: '想升级企业版' },
      { plan: 'creator', reason: '正常理由', extra: 1 },
    ]) {
      expect((await patch(body)).status).toBe(400);
    }
    // 提交与现状相同的值属于幂等：200，但不会写审计
    expect((await patch({ status: 'active', reason: '重复提交相同状态' })).status).toBe(200);

    const ghost = await call<Body>('PATCH', '/api/admin/users/u-nobody', {
      cookie, body: { plan: 'studio', reason: '客服补开工作室' },
    });
    expect(ghost.status).toBe(404);
    expect(one<{ n: number }>("SELECT COUNT(*) AS n FROM admin_audit_logs WHERE action LIKE 'user.%'")?.n).toBe(0);
  });

  it('停用后不能再登录，且已登录会话立即失效', async () => {
    const login = await call<Body>('POST', '/api/auth/login', {
      body: { email: 'alice@example.com', password: USER_PASSWORD },
    });
    expect(login.status).toBe(200);
    const userCookie = cookieOf(login.setCookie);

    const disabled = await call<Body>('PATCH', '/api/admin/users/u-alice', {
      cookie: await loginAdmin('ops'),
      body: { status: 'disabled', reason: '用户申请停用账号' },
    });
    expect(disabled).toMatchObject({ status: 200, body: { ok: true, status: 'disabled' } });

    const relogin = await call<Body>('POST', '/api/auth/login', {
      body: { email: 'alice@example.com', password: USER_PASSWORD },
    });
    expect(relogin.status).toBe(403);
    expect(relogin.body).toMatchObject({ error: 'account_disabled', message: '账号已停用，请联系客服' });

    // 停用即吊销：后台改状态会自增 session_epoch，旧 Cookie 立即 401（不再等 14 天过期）
    expect((await call('GET', '/api/auth/me', { cookie: userCookie })).status).toBe(401);

    const audit = one<{ before_json: string; after_json: string }>(
      "SELECT before_json, after_json FROM admin_audit_logs WHERE action = 'user.status.change'",
    );
    expect(JSON.parse(audit?.before_json ?? 'null')).toEqual({ status: 'active' });
    expect(JSON.parse(audit?.after_json ?? 'null')).toEqual({ status: 'disabled' });
  });
});