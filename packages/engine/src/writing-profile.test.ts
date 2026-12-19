import { describe, expect, it } from 'vitest';
import {
  assembleWritingProfileBlock, assembleWritingProfileSections, availableWritingProfileOptions,
  effectiveGenreProfile, genreProfileFor, GENRE_DICTIONARY_VERSION, parseStoredWritingProfile,
  profileVersionSnapshot, PROMPT_ASSEMBLER_VERSION,
  buildChapterPrompt, hashWritingProfile, inspectEnding, mapLegacyGenre, resolveWritingProfile, runQc,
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

  it('有画像时不再注入旧「文风预设」块，legacy 仍保留', () => {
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
    expect(legacy).toContain('【风格基准】');
    expect(legacy).toContain('引号外禁止出现第一人称');
    expect(withProfile).not.toContain('【风格基准】');
    expect(withProfile).not.toContain('引号外禁止出现第一人称');
    expect(withProfile).toContain('【创作画像·题材】');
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

  it('改 primary 后派生字段按新题材重算，不再残留旧题材', () => {
    const base = resolveWritingProfile({
      genre: '都市世情', topic: '职场逆袭',
      selection: { primary: 'urban', subgenre: 'workplace' },
    });
    expect(base.worldMechanism).toBe('realistic');
    const next = updateWritingProfile(base, { primary: 'fantasy', subgenre: 'xianxia' }, {
      genre: '都市世情', topic: '职场逆袭',
    });
    expect(next.worldMechanism).toBe('speculative');
    expect(next.ending.preferredTypes).not.toEqual(base.ending.preferredTypes);
    expect(next.market.readerExpectations).not.toEqual(base.market.readerExpectations);
    expect(next.narrative.tone).not.toBe(base.narrative.tone);
    expect(next.storyEngine.conflictSources).not.toEqual(base.storyEngine.conflictSources);
    expect(validateWritingProfile(next).ok).toBe(true);
  });

  it('更新画像：未给出的选项沿用当前值；改 primary 不传 subgenre 回落新题材默认', () => {
    const base = resolveWritingProfile({
      genre: '悬疑', topic: '探案',
      selection: { primary: 'mystery', subgenre: 'detective', voice: 'minimal' },
    });
    const voice = base.narrative.voice;
    const same = updateWritingProfile(base, { primary: 'mystery', subgenre: 'detective' });
    expect(same.narrative.voice).toBe(voice);
    const switched = updateWritingProfile(base, { primary: 'fantasy' });
    expect(switched.genre.primary).toBe('fantasy');
    expect(switched.genre.subgenre).not.toBe('detective');
    expect(switched.narrative.voice).toBe(voice);
    expect(switched.worldMechanism).toBe('speculative');
  });

  it('对当前画像原样重放选择，结果幂等', () => {
    const base = resolveWritingProfile({
      genre: '玄幻', topic: '修仙', selection: { primary: 'fantasy', subgenre: 'xianxia' },
    });
    const replay: WritingProfileSelection = {
      primary: base.genre.primary,
      subgenre: base.genre.subgenre,
      platform: base.market.platform,
      pov: base.narrative.pov,
      voice: base.narrative.voice,
      pacing: base.narrative.pacing,
      storyDrive: base.storyEngine.primaryDrive,
      hookIntensity: base.ending.hookIntensity,
    };
    expect(updateWritingProfile(base, replay, { genre: '玄幻', topic: '修仙' })).toEqual(base);
  });

  it('画像 POV 进入提示词头部：第一人称不再自称第三人称有限视角', () => {
    const base = {
      bookTitle: '测试书', chapterIndex: 2, canonText: '{}', castText: '[]', prevSummaries: '无',
      outlineText: '测试', redlineText: '- 测试', targetWords: { min: 1800, max: 2800 },
    };
    const legacy = buildChapterPrompt(base);
    expect(legacy).toContain('第三人称有限视角');
    const first = buildChapterPrompt({ ...base, pov: 'first_person' });
    expect(first).toContain('第一人称');
    expect(first).not.toContain('第三人称有限视角');
    expect(buildChapterPrompt({ ...base, pov: 'third_person_omniscient' })).toContain('第三人称全知视角');
  });

  it('QC 报告记录本次是否放宽了引号外我', () => {
    const text = '我推开门。' + '他看着我，没有说话。'.repeat(20);
    expect(runQc(text).allowFirstPerson).toBe(false);
    expect(runQc(text, { allowFirstPerson: true }).allowFirstPerson).toBe(true);
  });

  it('旧题材文本映射：具体词优先，sci_fi 可达', () => {
    expect(mapLegacyGenre('都市校园·系统流')).toBe('system');
    expect(mapLegacyGenre('都市异能')).toBe('fantasy');
    expect(mapLegacyGenre('女频·甜宠')).toBe('romance');
    expect(mapLegacyGenre('都市世情')).toBe('urban');
    expect(mapLegacyGenre('玄幻')).toBe('fantasy');
    expect(mapLegacyGenre('古言')).toBe('ancient_romance');
    expect(mapLegacyGenre('历史·权谋')).toBe('historical');
    expect(mapLegacyGenre('古言·权谋')).toBe('ancient_romance');
    expect(mapLegacyGenre('科幻·末世')).toBe('sci_fi');
    expect(mapLegacyGenre('星际')).toBe('sci_fi');
    expect(mapLegacyGenre('无限流·副本')).toBe('fantasy');
    expect(mapLegacyGenre('克苏鲁·诡秘')).toBe('mystery');
    expect(mapLegacyGenre('游戏·竞技')).toBe('game');
    expect(mapLegacyGenre('')).toBe('urban');
  });

  it('worldMechanism 与 legacy genreProfileFor 取并集，不再相互矛盾', () => {
    expect(genreProfileFor('游戏·竞技', '职业联赛').engine).toBe('speculative');
    expect(resolveWritingProfile({
      genre: '游戏·竞技', topic: '职业联赛', selection: { primary: 'game' },
    }).worldMechanism).toBe('speculative');
    expect(resolveWritingProfile({
      genre: '都市世情', topic: '职场', selection: { primary: 'urban', subgenre: 'workplace' },
    }).worldMechanism).toBe('realistic');
    expect(resolveWritingProfile({
      genre: '都市校园·系统流', topic: '', selection: { primary: 'system' },
    }).worldMechanism).toBe('system');
  });

  it('有画像时不再注入旧【题材边界】，effectiveGenreProfile 以画像为准', () => {
    const profile = resolveWritingProfile({
      genre: '都市世情', topic: '职场', selection: { primary: 'fantasy', subgenre: 'xianxia' },
    });
    expect(effectiveGenreProfile('都市世情', '职场', profile).engine).toBe('speculative');
    expect(effectiveGenreProfile('都市世情', '职场', null).engine).toBe('realistic');
    const base = {
      bookTitle: 'x', chapterIndex: 2, canonText: '{}', castText: '[]', prevSummaries: '无', outlineText: 't',
      redlineText: '-', targetWords: { min: 1800, max: 2800 }, genre: '都市世情', topic: '职场',
    };
    const legacy = buildChapterPrompt(base);
    expect(legacy).toContain('【题材边界】');
    const withProfile = buildChapterPrompt({
      ...base, writingProfileBlock: '【创作画像·题材】题材策略',
      genreProfile: effectiveGenreProfile('都市世情', '职场', profile),
    });
    expect(withProfile).toContain('【创作画像·题材】');
    expect(withProfile).not.toContain('【题材边界】');
  });

  it('校验器补齐结构检查：非法 hookIntensity / 布尔 / 版本 / 空字段都拒绝', () => {
    const p = resolveWritingProfile({
      genre: '悬疑', topic: '探案', selection: { primary: 'mystery', subgenre: 'detective' },
    });
    expect(validateWritingProfile({ ...p, ending: { ...p.ending, hookIntensity: 'extreme' } }).ok).toBe(false);
    expect(validateWritingProfile({ ...p, ending: { ...p.ending, allowQuestionEnding: 'yes' as never } }).ok).toBe(false);
    expect(validateWritingProfile({ ...p, profileVersion: '' }).ok).toBe(false);
    expect(validateWritingProfile({ ...p, narrative: { ...p.narrative, tone: '' } }).ok).toBe(false);
    expect(parseStoredWritingProfile('{"schemaVersion":1,"genre":{"primary":"fantasy"}}')).toBeNull();
    expect(parseStoredWritingProfile(JSON.stringify(p))).not.toBeNull();
  });

  it('版本快照用字典版本常量，hash 带版本', () => {
    const p = resolveWritingProfile({
      genre: '玄幻', topic: '修仙', selection: { primary: 'fantasy', subgenre: 'xianxia' },
    });
    const snap = profileVersionSnapshot(p);
    expect(snap.genreVersion).toBe(GENRE_DICTIONARY_VERSION);
    expect(snap.assemblerVersion).toBe(PROMPT_ASSEMBLER_VERSION);
    expect(snap.profileHash).toBe(hashWritingProfile(p));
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
