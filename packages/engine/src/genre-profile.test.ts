import { describe, expect, it } from 'vitest';
import {
  buildCanonPrompt, buildChapterPrompt,
  findSystemLeak, genreProfileFor, projectCanonForPrompt, type GenreProfile,
} from './index';

const base = {
  topic: '普通高中生陈默与三位少女的校园日常',
  genre: '女频·甜宠',
  platform: 'fanqie',
  coreSetting: '',
  totalChapters: 60,
  volumeSize: 20,
  wordsPerChapter: 2200,
};

describe('题材画像', () => {
  it('预设题材 → 现实/幻想/系统三类', () => {
    expect(genreProfileFor('女频·甜宠').engine).toBe('realistic');
    expect(genreProfileFor('都市世情').engine).toBe('realistic');
    expect(genreProfileFor('悬疑·推理').engine).toBe('realistic');
    expect(genreProfileFor('玄幻·升级流').engine).toBe('speculative');
    expect(genreProfileFor('科幻·末世').engine).toBe('speculative');
    expect(genreProfileFor('都市校园·系统流').engine).toBe('system');
  });

  it('genre 优先于 topic；自定义/空题材才看主题', () => {
    expect(genreProfileFor('女频·甜宠', '一个带系统金手指的故事').engine).toBe('realistic');
    expect(genreProfileFor('', '一个带系统面板的故事').engine).toBe('system');
    expect(genreProfileFor('', '一个关于校园乐队的故事').engine).toBe('realistic');
    expect(genreProfileFor('', '一个修仙故事').engine).toBe('speculative');
  });

  it('现实向 canon prompt 不含 power_system / 能力的代价', () => {
    const prompt = buildCanonPrompt(base);
    expect(prompt).toContain('【题材边界】现实向');
    expect(prompt).not.toContain('"power_system"');
    expect(prompt).not.toContain('能力的代价');
    expect(prompt).toContain('禁止系统、面板、金手指');
  });

  it('幻想向有力量体系，但明确不是游戏系统', () => {
    const prompt = buildCanonPrompt({ ...base, genre: '玄幻·升级流' });
    expect(prompt).toContain('"power_system"');
    expect(prompt).toContain('世界规则，不是游戏系统');
    expect(prompt).toContain('禁止系统面板、任务、属性面板');
  });

  it('系统流保留系统骨架', () => {
    const prompt = buildCanonPrompt({ ...base, genre: '都市校园·系统流' });
    expect(prompt).toContain('"power_system"');
    expect(prompt).toContain('系统流：允许系统面板');
    expect(prompt).toContain('能力的代价');
  });

  it('单章 prompt 传 genre 才注入题材边界', () => {
    const chapter = buildChapterPrompt({
      bookTitle: '测试书', chapterIndex: 1, genre: '女频·甜宠',
      canonText: '{}', castText: '[]', prevSummaries: '无', outlineText: '推进',
      redlineText: '无', targetWords: { min: 1800, max: 2600 },
    });
    expect(chapter).toContain('【题材边界】现实向');
    expect(buildChapterPrompt({
      bookTitle: '测试书', chapterIndex: 1,
      canonText: '{}', castText: '[]', prevSummaries: '无', outlineText: '推进',
      redlineText: '无', targetWords: { min: 1800, max: 2600 },
    })).not.toContain('【题材边界】');
  });
});

describe('canon 投影与泄漏检测', () => {
  const polluted = {
    worldview: {
      power_system: { acquire: '完成任务获得积分', redeem: '兑换', cost: '无', bottom_line: '无' },
      core_rules: [{ rule: '系统面板每天刷新任务' }, { rule: '所有事件遵循现实因果' }],
    },
    invariant_rules: ['系统存在不能被知晓', '绝不伤害他人', '尊重现实逻辑'],
    behavior_principles: ['不主动害人'],
  };

  it('现实向投影会删除力量体系并过滤系统规则', () => {
    const profile = genreProfileFor('女频·甜宠');
    const projected = projectCanonForPrompt(polluted, profile) as typeof polluted;
    expect(projected.worldview.power_system).toBeUndefined();
    expect(projected.worldview.core_rules).toHaveLength(1);
    expect(projected.invariant_rules).toEqual(['绝不伤害他人', '尊重现实逻辑']);
  });

  it('幻想向保留力量体系但过滤系统 UI 规则', () => {
    const profile: GenreProfile = genreProfileFor('玄幻·升级流');
    const projected = projectCanonForPrompt(polluted, profile) as typeof polluted;
    expect(JSON.stringify(projected.worldview.power_system)).not.toMatch(/积分|兑换|面板|任务/);
  });

  it('findSystemLeak 能定位污染文本', () => {
    expect(findSystemLeak(polluted)).toMatch(/积分|兑换|系统/);
    expect(findSystemLeak({ worldview: { core_rules: [{ rule: '普通校园日常' }] }, invariant_rules: ['不伤害'] })).toBeNull();
  });
});
