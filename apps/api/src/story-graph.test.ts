import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const tempDir = mkdtempSync(join(tmpdir(), 'molan-story-graph-'));
process.env.DATABASE_PATH = join(tempDir, 'novel.db');
process.env.NODE_ENV = 'test';

const { createApp } = await import('./app');
const { exec } = await import('./db');
const { __resetRateLimit } = await import('./rate-limit');

let server: Server;
let baseUrl = '';
let cookie = '';
let bookId = '';

interface Result<T> { status: number; body: T }

async function request<T>(path: string, init: RequestInit = {}): Promise<Result<T>> {
  const response = await fetch(`${baseUrl}/api${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(cookie ? { Cookie: cookie } : {}),
      ...(init.headers ?? {}),
    },
  });
  if (response.headers.getSetCookie?.()[0]) {
    cookie = response.headers.getSetCookie()[0].split(';')[0];
  }
  return { status: response.status, body: (await response.json()) as T };
}

function seedBook(userId: string): void {
  const now = '2026-01-01T00:00:00.000Z';
  bookId = 'book-story-graph';
  exec(
    `INSERT INTO books (id, user_id, title, genre, platform, topic, core_setting, status,
       total_chapters, volume_size, words_per_chapter, created_at, updated_at)
     VALUES (?, ?, '图谱测试', '都市', 'fanqie', '一个测试故事', '', 'ready', 4, 2, 2000, ?, ?)`,
    bookId, userId, now, now,
  );
  const beats = {
    1: {
      task: '陈默发现账本', relationship_change: { characters: ['陈默', '林小夏'], from: '试探', to: '并肩' },
      characters: ['陈默', '林小夏'], clues: ['旧账本'], conflict_level: 1,
      ending: { mode: 'action', note: '他把账本塞进书包' }, hook: null,
    },
    2: {
      task: '两人核对收据', relationship_change: { characters: ['陈默', '温柚'], from: '求助', to: '信任' },
      characters: ['陈默', '温柚'], clues: ['未盖章合同'], conflict_level: 2,
      ending: { mode: 'object', note: '合同压在水杯下面' },
      hook: { intensity: 1, kind: 'information', note: '背面多出一行编号', tied_to: '陈默相信温柚' },
    },
    3: {
      task: '旧实验楼对峙', relationship_change: { characters: ['陈默', '林小夏'], from: '并肩', to: '不再隐瞒' },
      characters: ['陈默', '林小夏'], clues: ['备份钥匙'], conflict_level: 4,
      ending: { mode: 'reveal', note: '她放下备份钥匙' },
      hook: { intensity: 2, kind: 'threat', note: '楼下脚步声', tied_to: '林小夏不再隐瞒' },
    },
    4: {
      task: '收束账本线', relationship_change: { characters: ['陈默', '温柚'], from: '信任', to: '共同承担' },
      characters: ['陈默', '温柚'], clues: [], conflict_level: 2,
      ending: { mode: 'decision', note: '两人一起去后勤处' }, hook: null,
    },
  };
  exec(
    `INSERT INTO volumes (id, book_id, volume_index, title, theme, cliffhanger, chapter_plan, chapter_beats, status, blueprint_source)
     VALUES ('v-1', ?, 1, '第1卷', '调查', '', ?, ?, 'planned', 'llm')`,
    bookId, JSON.stringify({ 1: '发现账本', 2: '核对收据', 3: '对峙', 4: '收束' }), JSON.stringify(beats),
  );
  exec(
    `INSERT INTO chapters (id, book_id, volume_index, chapter_index, title, status, word_count, created_at, updated_at)
     VALUES ('ch-1', ?, 1, 1, '旧同桌的暗示', 'generated', 2500, ?, ?),
            ('ch-2', ?, 1, 2, '合同下面的字', 'needs_review', 2200, ?, ?)`,
    bookId, now, now, bookId, now, now,
  );
}

beforeAll(async () => {
  server = createApp().listen(0);
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const address = server.address();
  baseUrl = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
  const registered = await request<{ id: string }>('/auth/register', {
    method: 'POST',
    body: JSON.stringify({ email: 'story-graph@molan.test', password: 'test-password-123', phone: '13900000041' }),
  });
  expect(registered.status).toBe(201);
  seedBook(registered.body.id);
});

beforeEach(() => {
  __resetRateLimit();
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  try {
    rmSync(tempDir, { recursive: true, force: true });
  } catch {
    /* Windows 偶发占用 */
  }
});

describe('故事进度图谱', () => {
  it('返回全部规划节点、状态统计与旧卷回退', async () => {
    const result = await request<{
      nodes: Array<{ chapterIndex: number; task: string; structured: boolean; clues: string[]; chapterId: string | null }>;
      stats: { total: number; generated: number; needsReview: number };
      volumes: unknown[];
    }>(`/books/${bookId}/story-graph`);
    expect(result.status).toBe(200);
    expect(result.body.nodes).toHaveLength(4);
    expect(result.body.nodes[0].task).toBe('陈默发现账本');
    expect(result.body.nodes[0].clues).toContain('旧账本');
    expect(result.body.nodes[0].chapterId).toBe('ch-1');
    expect(result.body.stats.generated).toBe(1);
    expect(result.body.stats.needsReview).toBe(1);
    expect(result.body.volumes).toHaveLength(1);
  });

  it('保存位置与四种连线，拒绝自连/重复/越界', async () => {
    const save = await request<{ ok: boolean; graph: { positions: Record<string, { x: number; y: number }>; edges: Array<{ type: string }> } }>(
      `/books/${bookId}/story-graph`,
      {
        method: 'PUT',
        body: JSON.stringify({
          version: 1,
          positions: { '1': { x: 12, y: 24 } },
          edges: [
            { source: 1, target: 2, type: 'causal' },
            { source: 1, target: 3, type: 'foreshadow' },
          ],
        }),
      },
    );
    expect(save.status).toBe(200);
    expect(save.body.graph.positions['1']).toEqual({ x: 12, y: 24 });
    expect(save.body.graph.edges).toHaveLength(2);

    const self = await request<{ error: string }>(`/books/${bookId}/story-graph`, {
      method: 'PUT',
      body: JSON.stringify({ positions: {}, edges: [{ source: 1, target: 1, type: 'causal' }] }),
    });
    expect(self.status).toBe(400);

    const duplicate = await request<{ error: string }>(`/books/${bookId}/story-graph`, {
      method: 'PUT',
      body: JSON.stringify({
        positions: {},
        edges: [
          { source: 1, target: 2, type: 'causal' },
          { source: 1, target: 2, type: 'causal' },
        ],
      }),
    });
    expect(duplicate.status).toBe(400);

    const outOfRange = await request<{ error: string }>(`/books/${bookId}/story-graph`, {
      method: 'PUT',
      body: JSON.stringify({ positions: { '99': { x: 1, y: 2 } }, edges: [] }),
    });
    expect(outOfRange.status).toBe(400);
  });

  it('结构检查在无 Key 时返回确定性结果，且不改图谱', async () => {
    const checked = await request<{ aiAvailable: boolean; issues: unknown[]; score: number }>(
      `/books/${bookId}/story-graph/check`,
      { method: 'POST', body: JSON.stringify({ volumeIndex: 1 }) },
    );
    expect(checked.status).toBe(200);
    expect(checked.body.aiAvailable).toBe(false);
    expect(Array.isArray(checked.body.issues)).toBe(true);
    expect(typeof checked.body.score).toBe('number');

    const graph = await request<{ graph: { positions: Record<string, unknown> } }>(`/books/${bookId}/story-graph`);
    expect(Object.keys(graph.body.graph.positions)).toEqual(['1']);
  });
});
