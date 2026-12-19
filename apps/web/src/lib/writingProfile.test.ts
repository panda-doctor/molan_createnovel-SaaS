import { describe, expect, it } from 'vitest';
import type { BookDetail, WritingProfileOptions } from './types';
import {
  applyPrimary, describeProfileSelection, genreTagForPrimary, guessPrimaryGenre,
  profileSelectionFromBook, RECOMMENDED_PROFILE,
} from './writingProfile';

const options: WritingProfileOptions = {
  schemaVersion: 1,
  profileVersion: '1.0.0',
  genres: [
    {
      id: 'urban', label: '现代都市', description: '都市生活', defaultVoice: 'conversational',
      defaultPacing: 'fast', defaultDrive: 'career', defaultHookIntensity: 'light',
      worldMechanism: 'realistic',
      subgenres: [{ id: 'workplace', label: '职场', description: '职业逻辑与利益冲突' }],
    },
    {
      id: 'fantasy', label: '玄幻奇幻', description: '东方玄幻', defaultVoice: 'cinematic',
      defaultPacing: 'growth_driven', defaultDrive: 'growth', defaultHookIntensity: 'light',
      worldMechanism: 'speculative',
      subgenres: [{ id: 'xianxia', label: '仙侠', description: '修行宗门' }],
    },
  ],
  povs: [
    { id: 'first_person', label: '第一人称', hint: '主观体验' },
    { id: 'third_person_limited', label: '第三人称限制视角', hint: '跟随单人' },
  ],
  voices: [{ id: 'conversational', label: '自然口语', hint: '轻快' }],
  pacings: [{ id: 'fast', label: '快节奏', hint: '快速进入冲突' }],
  storyDrives: [{ id: 'career', label: '职业发展', hint: '解决现实职业问题' }],
};

describe('题材 → 一级题材映射', () => {
  it('覆盖主要题材关键词，且“女频”细分不误判', () => {
    expect(guessPrimaryGenre('都市校园·系统流')).toBe('system');
    expect(guessPrimaryGenre('玄幻·升级流')).toBe('fantasy');
    expect(guessPrimaryGenre('悬疑·推理')).toBe('mystery');
    expect(guessPrimaryGenre('女频·甜宠')).toBe('romance');
    expect(guessPrimaryGenre('女频·宅斗')).toBe('ancient_romance');
    expect(guessPrimaryGenre('历史·权谋')).toBe('historical');
    expect(guessPrimaryGenre('游戏·竞技')).toBe('game');
    expect(guessPrimaryGenre('家庭成长')).toBe('real_life');
    expect(guessPrimaryGenre('科幻·末世')).toBe('sci_fi');
    expect(guessPrimaryGenre('无限流·副本')).toBe('fantasy');
    expect(guessPrimaryGenre('')).toBe('urban');
  });

  it('反向映射给出预设题材标签', () => {
    expect(genreTagForPrimary('urban')).toBe('都市世情');
    expect(genreTagForPrimary('system')).toBe('都市校园·系统流');
  });
});

describe('画像选择解析', () => {
  it('切换一级题材时补全该题材默认值', () => {
    const next = applyPrimary(options, RECOMMENDED_PROFILE, 'fantasy', 'user');
    expect(next).toMatchObject({
      primary: 'fantasy',
      subgenre: 'xianxia',
      voice: 'cinematic',
      pacing: 'growth_driven',
      storyDrive: 'growth',
      source: 'user',
    });
  });

  it('选项为空时也安全降级，不抛错', () => {
    const next = applyPrimary(null, RECOMMENDED_PROFILE, 'fantasy', 'recommended');
    expect(next.primary).toBe('fantasy');
    expect(next.subgenre).toBe('general');
  });

  it('维度标签解析覆盖题材/细分/视角/风格/节奏/引擎', () => {
    const d = describeProfileSelection(options, RECOMMENDED_PROFILE);
    expect(d.genreLabel).toBe('现代都市');
    expect(d.subgenreLabel).toBe('职场');
    expect(d.povLabel).toBe('第三人称限制视角');
    expect(d.voiceLabel).toBe('自然口语');
    expect(d.pacingLabel).toBe('快节奏');
    expect(d.driveLabel).toBe('职业发展');
  });
});

describe('书籍详情 → 画像选择', () => {
  const base: BookDetail = {
    id: 'b1', title: '测试', genre: '玄幻·升级流', platform: 'fanqie', topic: '足够长的主题说明',
    coreSetting: '', status: 'ready', totalChapters: 20, volumeSize: 5, wordsPerChapter: 2000,
    stylePreset: 'default', writingProfile: null, policies: { memory: { recentChapters: 3 }, cast: { always: 3, rotate: 1, rotateVillainEvery: 0 }, review: { tone: 'standard' } },
    canon: null, canonDraft: null, canonJob: null, volumes: [], chapters: [],
    progress: { chapters: 0, needsReview: 0, words: 0 },
    quota: { plan: 'trial', trialEndsAt: null, trialDaysLeft: 14, trialExpired: false, dailyLimit: 1, generatedToday: 0, remainingToday: 1, exportedAt: null, canGenerate: true, freeRegenerateAllowed: true },
    updatedAt: new Date().toISOString(),
  };

  it('legacy 书按题材推导推荐画像', () => {
    const selection = profileSelectionFromBook(base);
    expect(selection.primary).toBe('fantasy');
    expect(selection.source).toBe('recommended');
    expect(selection.platform).toBe('fanqie');
  });

  it('有画像时按画像回填', () => {    const selection = profileSelectionFromBook({
      ...base,
      writingProfileSource: 'user',
      writingProfile: {
        schemaVersion: 1,
        genre: { primary: 'urban', subgenre: 'workplace' },
        worldMechanism: 'realistic',
        market: { platform: 'fanqie', targetAudience: '都市读者', coreSellingPoints: ['现实困境'], readerExpectations: ['冲突来自现实'] },
        narrative: { pov: 'third_person_limited', focalization: '单一主要人物', voice: 'conversational', tone: '现代都市·自然口语', pacing: 'fast', dialogueDensity: '高', descriptionDensity: '低到中' },
        storyEngine: { primaryDrive: 'career', conflictSources: ['利益冲突'], rewardMechanisms: ['问题解决'], progressionRules: ['行动受限'] },
        ending: { preferredTypes: ['决策结果'], hookIntensity: 'light', allowNaturalEnding: false, allowQuestionEnding: false, allowEllipsisEnding: false, allowNewDeviceHook: false },
        profileVersion: '1.0.0',
      },
    });
    expect(selection.primary).toBe('urban');
    expect(selection.subgenre).toBe('workplace');
    expect(selection.voice).toBe('conversational');
    expect(selection.source).toBe('user');
  });

  it('legacy 书有服务端推荐画像时，用它填满所有维度（不再只填 primary/pov）', () => {
    const recommendation = {
      schemaVersion: 1,
      genre: { primary: 'urban', subgenre: 'workplace' },
      worldMechanism: 'realistic' as const,
      market: { platform: 'fanqie', targetAudience: '都市读者', coreSellingPoints: ['现实困境'], readerExpectations: ['冲突来自现实'] },
      narrative: { pov: 'third_person_limited' as const, focalization: '单一主要人物', voice: 'conversational' as const, tone: '现代都市·自然口语', pacing: 'fast' as const, dialogueDensity: '高', descriptionDensity: '低到中' },
      storyEngine: { primaryDrive: 'career' as const, conflictSources: ['利益冲突'], rewardMechanisms: ['问题解决'], progressionRules: ['行动受限'] },
      ending: { preferredTypes: ['决策结果'], hookIntensity: 'light' as const, allowNaturalEnding: false, allowQuestionEnding: false, allowEllipsisEnding: false, allowNewDeviceHook: false },
      profileVersion: '1.0.0',
    };
    const selection = profileSelectionFromBook({ ...base, writingProfileRecommendation: recommendation });
    expect(selection).toMatchObject({
      primary: 'urban', subgenre: 'workplace', pov: 'third_person_limited',
      voice: 'conversational', pacing: 'fast', storyDrive: 'career', hookIntensity: 'light',
      source: 'recommended', platform: 'fanqie',
    });
  });
});
