import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * 防漂移：`db.ts` 建的表 与 `scripts/db-verify.mjs` 的期望清单必须完全一致。
 *
 * 背景（2026-10-27 发现）：`db:verify` 期望 13 张表，实际 22 张，遗漏 9 张真实业务表
 * （orders / billing_events / moderation_logs / generation_logs 等，以及当时刚加的
 * prompt_segments、volume_summaries、character_states、prompt_eval_runs）。
 * 校验脚本对缺失表视而不见，等于"部署后的安全网"有 9 个洞。
 *
 * 这个测试把两个文件绑在一起：以后任何人加表忘了同步清单，CI 立刻变红。
 */

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));

function tablesFromDbSource(): string[] {
  const source = readFileSync(join(repoRoot, 'apps/api/src/db.ts'), 'utf8');
  return [...source.matchAll(/CREATE TABLE IF NOT EXISTS (\w+)/g)].map((match) => match[1]);
}

function tablesFromVerifyScript(): string[] {
  const source = readFileSync(join(repoRoot, 'scripts/db-verify.mjs'), 'utf8');
  const block = source.match(/const TABLES = \[([\s\S]*?)\]/);
  expect(block, 'db-verify.mjs 里找不到 TABLES 数组').toBeTruthy();
  return [...block![1].matchAll(/'([a-z_]+)'/g)].map((match) => match[1]);
}

describe('db:verify 的期望表清单与真实结构一致', () => {
  it('两边集合完全相同（多一张或少一张都算漂移）', () => {
    const real = tablesFromDbSource();
    const expected = tablesFromVerifyScript();

    expect(real.length).toBeGreaterThan(15);
    // db.ts 自身不应重复建表
    expect(new Set(real).size).toBe(real.length);

    const missing = real.filter((table) => !expected.includes(table));
    const extra = expected.filter((table) => !real.includes(table));
    expect(missing, `db:verify 缺少这些表：${missing.join(', ')}`).toEqual([]);
    expect(extra, `db:verify 多出这些不存在的表：${extra.join(', ')}`).toEqual([]);
  });
});