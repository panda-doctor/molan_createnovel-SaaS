import { describe, expect, it } from 'vitest';
import {
  assembleWritingProfileBlock, assembleWritingProfileSections, availableWritingProfileOptions,
  buildChapterPrompt, hashWritingProfile, inspectEnding, resolveWritingProfile, runQc,
  updateWritingProfile, validateWritingProfile, type WritingProfileSelection,
} from './index';

describe('Writing Profile Engine', () => {
  it('四类代表题材解析出不同创作画像且结构合法', () => {
    const cases: Array<[WritingProfileSelection, string]> = [
      [{ primary: 'romance', subgenre: 'sweet_romance' }, 'realistic'],
      [{ primary: 'mystery', subgenre: 'detective' }, 'realistic'],
      [{ primary: 'fantasy', subgenre: 'xianxia' }, 'speculative'],
      [{ primary: 'urban', subgenre: 'workplace' }, 'realistic'],
    ];
    for (const [selection, mechanism] of cases) {
      const profile = resolveWritingProfile({ genre: selection.primary, topic: selection.primary, selection });
      expect(validateWritingProfile(profile).ok).toBe(true);
      expect(profile.genre.primary).toBe(selection.primary);
      expect(profile.genre.subgenre).toBe(selection.subgenre);
      expect(profile.worldMechanism).toBe(mechanism);
      expect(profile.profileVersion).toBe('1.0.0');
    }
  });

  it('同一输入重复解析结果与哈希稳定', () => {
    const selection = { primary: 'romance', subgenre: 'sweet_romance', voice: 'delicate' as const };
    const a = resolveWritingProfile({ genre: '现代言情', topic: '甜宠', selection });
    const b = resolveWritingProfile({ genre: '现代言情', topic: '甜宠', selection });
    expect(hashWritingProfile(a)).toBe(hashWritingProfile(b));
    expect(a.narrative.voice).toBe('delicate');
    expect(a.narrative.pacing).toBe('emotional_progression');
    expect(a.storyEngine.primaryDrive).toBe('romance');
    expect(a.ending.allowNaturalEnding).toBe(true);
  });

  it('非法组合会被校验拦截，更新画像只覆盖指定字段', () => {
    const profile = resolveWritingProfile({
      genre: '悬疑', topic: '探案', selection: { primary: 'mystery', subgenre: 'detective' },
    });
    const invalid = { ...profile, genre: { primary: 'romance', subgenre: 'detective' } };
    expect(validateWritingProfile(invalid).ok).toBe(false);
    const next = updateWritingProfile(profile, { primary: 'mystery', subgenre: 'detective', voice: 'minimal' });
    expect(next.narrative.voice).toBe('minimal');
    expect(next.genre.subgenre).toBe('detective');
    expect(next.storyEngine.primaryDrive).toBe(profile.storyEngine.primaryDrive);
  });

  it('Prompt Assembler 按画像组装、去重并受字符预算约束', () => {
    const romance = resolveWritingProfile({
      genre: '现代言情', topic: '甜宠',
      selection: { primary: 'romance', subgenre: 'sweet_romance', voice: 'delicate' },
    });
    const mystery = resolveWritingProfile({
      genre: '悬疑', topic: '探案',
      selection: { primary: 'mystery', subgenre: 'detective', voice: 'restrained' },
    });
    const sections = assembleWritingProfileSections(romance);
    expect(sections.map((item) => item.id)).toContain('genre');
    expect(sections.map((item) => item.id)).toContain('voice');
    expect(sections.map((item) => item.id)).toContain('pacing');
    const romanceBlock = assembleWritingProfileBlock(romance);
    const mysteryBlock = assembleWritingProfileBlock(mystery);
    expect(romanceBlock).toContain('现代言情');
    expect(mysteryBlock).toContain('悬疑推理');
    expect(romanceBlock).not.toBe(mysteryBlock);
    const tiny = assembleWritingProfileBlock(romance, { maxChars: 120 });
    expect(tiny.length).toBeLessThanOrEqual(140);
  });

  it('画像块注入正文提示词，但不传画像时旧提示词结构不变', () => {
    const profile = resolveWritingProfile({
      genre: '现代言情', topic: '甜宠', selection: { primary: 'romance', subgenre: 'sweet_romance' },
    });
    const baseInput = {
      bookTitle: '测试书', chapterIndex: 2, canonText: '{}', castText: '[]', prevSummaries: '无',
      outlineText: '测试', redlineText: '- 测试', targetWords: { min: 1800, max: 2800 },
    };
    const legacy = buildChapterPrompt(baseInput);
    const withProfile = buildChapterPrompt({
      ...baseInput, writingProfileBlock: assembleWritingProfileBlock(profile),
    });
    expect(withProfile).toContain('【创作画像·题材】');
    expect(legacy).not.toContain('【创作画像·题材】');
    expect(withProfile.length).toBeGreaterThan(legacy.length);
  });

  it('第一人称画像允许引号外“我”，旧默认仍判 hard', () => {
    const text = '我推开门。' + '他看着我，没有说话。'.repeat(20);
    const legacy = runQc(text);
    expect(legacy.hard).toBe(true);
    expect(legacy.issues.some((issue) => issue.includes('引号外我'))).toBe(true);
    const firstPerson = runQc(text, { allowFirstPerson: true });
    expect(firstPerson.issues.some((issue) => issue.includes('引号外我'))).toBe(false);
  });

  it('结尾检查可按画像放宽问句/省略号，跨章复写硬门仍保留', () => {
    const question = '他到底是谁？';
    expect(inspectEnding(question, null).some((issue) => issue.code === 'question')).toBe(true);
    expect(inspectEnding(question, null, [], { allowQuestionEnding: true }).some((issue) => issue.code === 'question')).toBe(false);
    const repeated = '陈默把传单对折两次塞进外套口袋然后转身走进雨里没有回头';
    const dup = inspectEnding(repeated, null, [repeated], { allowQuestionEnding: true, allowEllipsisEnding: true });
    expect(dup.some((issue) => issue.code === 'duplicate_tail')).toBe(true);
  });

  it('选项接口覆盖首批 10 个一级题材与 8 种风格', () => {
    const options = availableWritingProfileOptions();
    expect(options.genres.length).toBe(10);
    expect(options.voices.length).toBe(8);
    expect(options.pacings.length).toBe(6);
    expect(options.povs.length).toBe(4);
    expect(options.storyDrives.length).toBe(7);
    expect(options.genres.find((genre) => genre.id === 'romance')?.subgenres.length).toBeGreaterThanOrEqual(5);
  });
});
