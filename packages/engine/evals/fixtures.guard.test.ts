/**
 * 黄金集夹具守卫：夹具是"真实章节回归"的全部依据。
 * 删掉 .txt 后 run-eval.ts 仍会遍历 0 个文件并打印"通过"（已加 guard），这里再加一道单测，
 * 防止有人把夹具删了而 CI 仍然只跑 vitest 变绿。
 */
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const fixtureDir = fileURLToPath(new URL('./fixtures', import.meta.url));

describe('黄金集夹具', () => {
  it('至少有一个真实章节夹具，且 expected.json 与 .txt 一一对应', () => {
    const files = readdirSync(fixtureDir).filter((name) => name.endsWith('.txt')).sort();
    const expected = JSON.parse(readFileSync(`${fixtureDir}/expected.json`, 'utf8')) as Record<string, unknown>;
    expect(files.length).toBeGreaterThan(0);
    expect(Object.keys(expected).sort()).toEqual(files);
  });
});
