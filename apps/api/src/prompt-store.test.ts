import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_CANON_REQUIREMENTS, DEFAULT_CANON_SKELETON, DEFAULT_REVIEW_ROLE, DEFAULT_REVIEW_STRUCT, PLATFORM_BLOCKS, STYLE_PRESETS, buildCanonPrompt, resolveStyleBlock } from '@novel/engine';

/** 一个合法的设定卡输入（用于验证"覆盖是否真的进入提示词"） */
const CANON_INPUT = {
  topic: '测试题材：校园兼职渠道背后的产业链',
  genre: '都市校园·系统流',
  platform: 'fanqie',
  coreSetting: '积分系统，能力有明确代价',
  totalChapters: 20,
  volumeSize: 5,
  wordsPerChapter: 2000,
};

/**
 * 提示词段解析层测试。
 *
 * 两条安全不变量是这里的重点：
 *   S1（零覆盖 ⇒ 与改造前一致）：无覆盖时各取用函数必须返回代码默认值，
 *      因此构建器走的是与 golden 基线完全相同的那条分支。
 *   S2（有覆盖但坏了 ⇒ 失败并告警，绝不静默回落）：解密失败或哈希不一致必须抛错。
 */

const tempDir = mkdtempSync(join(tmpdir(), 'molan-prompt-store-'));
process.env.DATABASE_PATH = join(tempDir, 'novel.db');
process.env.NODE_ENV = 'test';

const store = await import('./prompt-store');
const { exec, one } = await import('./db');

function clearSegments(): void {
  exec('DELETE FROM prompt_segments');
  store.invalidatePromptCache();
}

beforeEach(() => {
  clearSegments();
});

afterAll(() => {
  try {
    rmSync(tempDir, { recursive: true, force: true });
  } catch {
    /* Windows 上偶发文件占用，忽略即可 */
  }
});

describe('S1：零覆盖时与改造前逐字一致', () => {
  it('没有任何覆盖时 promptOverrides() 返回空对象（构建器走代码默认分支）', () => {
    expect(store.promptOverrides()).toEqual({});
  });

  it('文风块：无覆盖时等于代码默认；未知预设仍回落默认预设', () => {
    const punchy = STYLE_PRESETS.find((preset) => preset.id === 'punchy')!;
    expect(store.styleBlockFor('punchy')).toBe(punchy.block);
    expect(store.styleBlockFor('punchy')).toBe(resolveStyleBlock('punchy'));
    expect(store.styleBlockFor('不存在的预设')).toBe(resolveStyleBlock('不存在的预设'));
    expect(store.styleBlockFor(null)).toBe(STYLE_PRESETS[0].block);
  });

  it('平台块：无覆盖时等于代码默认；未知平台回落 generic', () => {
    expect(store.platformBlockFor('fanqie')).toBe(PLATFORM_BLOCKS.fanqie);
    expect(store.platformBlockFor('不存在的平台')).toBe(PLATFORM_BLOCKS.generic);
  });

  it('审稿人身份与输出结构：无覆盖时等于代码常量', () => {
    expect(store.reviewRoleText()).toBe(DEFAULT_REVIEW_ROLE);
    expect(store.reviewStructText()).toBe(DEFAULT_REVIEW_STRUCT);
  });
});

describe('白名单（S3：质量口径不可覆盖）', () => {
  it('白名单外的 key 读取与写入都被拒绝', () => {
    expect(() => store.dbOverride('qc.aiBannedWords')).toThrow(store.PromptSegmentError);
    expect(() => store.saveSegment('qc.aiBannedWords', '想改质量门')).toThrow(store.PromptSegmentError);
    expect(store.isOverridable('qc.aiBannedWords')).toBe(false);
    expect(store.isOverridable('canon.skeleton')).toBe(true);
  });

  it('白名单覆盖设定卡与蓝图的核心文本段，且不含质量口径', () => {
    const keys = store.segmentKeys();
    expect(keys).toContain('canon.skeleton');
    expect(keys).toContain('canon.requirements');
    expect(keys).toContain('blueprint.requirements');
    expect(keys).toContain('summary.spec');
    expect(keys).toContain('style.default');
    expect(keys).toContain('platform.fanqie');
    // 质量口径绝对不在可覆盖集合里
    expect(keys.some((key) => key.startsWith('qc.'))).toBe(false);
  });
});

describe('写入、读取与回滚', () => {
  it('写入后可读出，版本自增，旧版本自动失活', () => {
    const first = store.saveSegment('canon.skeleton', '骨架 v1 {{totalVolumes}}', { actor: 'tester', note: '第一次' });
    expect(first.version).toBe(1);
    expect(store.dbOverride('canon.skeleton')).toContain('骨架 v1');

    const second = store.saveSegment('canon.skeleton', '骨架 v2', { actor: 'tester' });
    expect(second.version).toBe(2);
    expect(store.dbOverride('canon.skeleton')).toBe('骨架 v2');
    expect(one<{ n: number }>('SELECT COUNT(*) AS n FROM prompt_segments WHERE key = ? AND is_active = 1', 'canon.skeleton')?.n).toBe(1);
    expect(one<{ n: number }>('SELECT COUNT(*) AS n FROM prompt_segments WHERE key = ?', 'canon.skeleton')?.n).toBe(2);
  });

  it('回滚到历史版本后取到的是旧内容，且版本表不被改写', () => {
    store.saveSegment('blueprint.requirements', '要求 v1', { actor: 'tester' });
    store.saveSegment('blueprint.requirements', '要求 v2', { actor: 'tester' });
    store.activateSegment('blueprint.requirements', 1, 'tester');

    expect(store.dbOverride('blueprint.requirements')).toBe('要求 v1');
    expect(store.segmentBody('blueprint.requirements', 2)).toBe('要求 v2');
  });

  it('promptOverrides() 只返回被覆盖的字段', () => {
    store.saveSegment('canon.requirements', '只覆盖这一项', { actor: 'tester' });
    const overrides = store.promptOverrides();
    expect(overrides.canonRequirements).toBe('只覆盖这一项');
    expect(overrides.canonSkeleton).toBeUndefined();
    expect(overrides.blueprintRequirements).toBeUndefined();
    expect(overrides.summarySpec).toBeUndefined();
  });

  it('内容校验：空内容、未知占位符、超长都被拒绝', () => {
    expect(() => store.saveSegment('canon.skeleton', '   ')).toThrow(/内容为空/);
    expect(() => store.saveSegment('canon.skeleton', '带个错占位符 {{totalVolume}}')).toThrow(/未知占位符/);
    expect(() => store.saveSegment('canon.skeleton', 'x'.repeat(20_001))).toThrow(/超过上限/);
    // 已知占位符允许
    expect(() => store.saveSegment('canon.requirements', '覆盖 {{totalVolumes}} 与 {{characterRoles}}')).not.toThrow();
  });
});

describe('S2：覆盖损坏时失败，绝不静默回落', () => {
  it('密文被改坏 ⇒ 解密失败并抛 PromptSegmentError', () => {
    store.saveSegment('canon.skeleton', '正常内容', { actor: 'tester' });
    exec('UPDATE prompt_segments SET body_cipher = ? WHERE key = ?', 'not-a-valid-cipher', 'canon.skeleton');
    store.invalidatePromptCache();

    expect(() => store.dbOverride('canon.skeleton')).toThrow(store.PromptSegmentError);
    expect(() => store.dbOverride('canon.skeleton')).toThrow(/解密失败/);
  });

  it('哈希与实际内容不一致 ⇒ 校验失败并抛错（防篡改）', () => {
    store.saveSegment('canon.skeleton', '正常内容', { actor: 'tester' });
    exec('UPDATE prompt_segments SET body_sha256 = ? WHERE key = ?', 'deadbeef', 'canon.skeleton');
    store.invalidatePromptCache();

    expect(() => store.dbOverride('canon.skeleton')).toThrow(/校验失败/);
  });

  it('风格块同样受 S2 保护：坏覆盖不得回落到默认文风', () => {
    store.saveSegment('style.punchy', '被改坏的文风块', { actor: 'tester' });
    exec('UPDATE prompt_segments SET body_sha256 = ? WHERE key = ?', 'deadbeef', 'style.punchy');
    store.invalidatePromptCache();

    expect(() => store.styleBlockFor('punchy')).toThrow(store.PromptSegmentError);
  });

  it('verify 能报出坏段，且不影响正常段', () => {
    store.saveSegment('canon.skeleton', '正常段', { actor: 'tester' });
    store.saveSegment('summary.spec', '待破坏段', { actor: 'tester' });
    exec('UPDATE prompt_segments SET body_cipher = ? WHERE key = ?', 'broken', 'summary.spec');
    store.invalidatePromptCache();

    const results = store.verifySegments('tester');
    const broken = results.filter((item) => !item.ok);
    expect(broken).toHaveLength(1);
    expect(broken[0].key).toBe('summary.spec');
    expect(results.find((item) => item.key === 'canon.skeleton')?.ok).toBe(true);
  });
});

describe('解析结果进入提示词（端到端接线）', () => {
  it('写入覆盖后，构建出的提示词使用覆盖内容；未覆盖的段仍用默认', () => {
    const before = buildCanonPrompt({ ...CANON_INPUT, overrides: store.promptOverrides() });
    expect(before).toContain(DEFAULT_CANON_REQUIREMENTS.slice(0, 20));

    store.saveSegment('canon.requirements', '1. 只保留这一条要求，覆盖用。', { actor: 'tester' });
    const after = buildCanonPrompt({ ...CANON_INPUT, overrides: store.promptOverrides() });
    expect(after).toContain('1. 只保留这一条要求，覆盖用。');
    expect(after).not.toContain(DEFAULT_CANON_REQUIREMENTS.slice(0, 20));
    // 骨架没有被覆盖，仍然是默认的那段
    expect(after).toContain(DEFAULT_CANON_SKELETON.slice(0, 18));
  });

  it('覆盖文风块后，styleBlockFor 返回覆盖文本', () => {
    const original = store.styleBlockFor('punchy');
    store.saveSegment('style.punchy', '【风格基准·覆盖版】只写短句。', { actor: 'tester' });
    const overridden = store.styleBlockFor('punchy');
    expect(overridden).toBe('【风格基准·覆盖版】只写短句。');
    expect(overridden).not.toBe(original);

    store.activateSegment('style.punchy', 1, 'tester');
    store.saveSegment('style.punchy', original, { actor: 'tester' });
    expect(store.styleBlockFor('punchy')).toBe(original);
  });
});

describe('追溯快照（S7）', () => {
  it('无覆盖时指纹恒定，加入覆盖后变化，同配置可复现', () => {
    const empty = store.segmentSnapshot();
    expect(empty.versions).toEqual({});
    expect(store.segmentSnapshot().hash).toBe(empty.hash);

    store.saveSegment('canon.skeleton', '快照用骨架', { actor: 'tester' });
    const withOverride = store.segmentSnapshot();
    expect(Object.keys(withOverride.versions)).toEqual(['canon.skeleton']);
    expect(withOverride.versions['canon.skeleton'].version).toBe(1);
    expect(withOverride.hash).not.toBe(empty.hash);

    // 同一份配置两次取快照必须一致（否则无法作为分组依据）
    expect(store.segmentSnapshot().hash).toBe(withOverride.hash);
  });
});

describe('全局提示词段防护', () => {
  it('拒绝具体故事专名与写死的系统流结构', () => {
    expect(() => store.saveSegment('canon.skeleton', '能力的代价：许星使用系统技能必须消耗情商点'))
      .toThrow(/具体故事专名/);
    expect(() => store.saveSegment('canon.skeleton', '{"worldview":{"power_system":{"acquire":"积分"}}}'))
      .toThrow(/力量体系/);
  });
});

describe('审计', () => {
  it('写入与回滚都会落 events 审计行', () => {
    const saved = store.saveSegment('canon.skeleton', '审计测试', { actor: 'ops' });
    store.auditSegmentChange('ops', 'saved', { key: 'canon.skeleton', version: saved.version });
    store.activateSegment('canon.skeleton', saved.version, 'ops');
    store.auditSegmentChange('ops', 'activated', { key: 'canon.skeleton', version: saved.version });

    const names = one<{ n: number }>(
      "SELECT COUNT(*) AS n FROM events WHERE name IN ('prompt_segment_saved','prompt_segment_activated')",
    )?.n;
    expect(names).toBe(2);
  });
});