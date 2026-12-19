import { mapLegacyGenre } from '@novel/engine';
import type { BookDetail, WritingProfile, WritingProfileOptions, WritingProfileSelection } from './types';

/**
 * Writing Profile Engine 的前端共享工具：题材映射、画像默认值、维度标签解析。
 *
 * 之前这些逻辑在 NewBook.tsx / WritingProfilePanel.tsx / WritingProfileFields.tsx 里各写一份，
 * 且「题材中文 → 一级题材 id」的正则已经出现不一致（女频）——统一到这里作为唯一事实源。
 */

/** 结尾钩子强度：后端接受 none/light/strong，前端补齐展示文案。 */
export const HOOK_INTENSITY_OPTIONS = [
  { id: 'none', label: '自然收束', hint: '不强行留钩子，适合言情与现实题材' },
  { id: 'light', label: '轻钩子', hint: '只在关键节点留悬念，默认推荐' },
  { id: 'strong', label: '强钩子', hint: '每章用新信息或外部事件制造悬念' },
] as const;

export type HookIntensityId = (typeof HOOK_INTENSITY_OPTIONS)[number]['id'];

/** 题材标签（books.genre 的中文文本）→ 一级题材 id。直接委托引擎的 mapLegacyGenre（唯一事实源）。 */
export function guessPrimaryGenre(genre: string): string {
  return mapLegacyGenre(genre);
}

/** 一级题材 → 推荐题材标签（反向映射，仅在题材为空时预填，不覆盖用户已填的自定义题材）。 */
export const PRIMARY_GENRE_TAG: Record<string, string> = {
  urban: '都市世情',
  romance: '女频·甜宠',
  ancient_romance: '女频·宅斗',
  fantasy: '玄幻·升级流',
  mystery: '悬疑·推理',
  sci_fi: '科幻·末世',
  historical: '历史·权谋',
  real_life: '年代·奋斗',
  game: '游戏·竞技',
  system: '都市校园·系统流',
};

export function genreTagForPrimary(primary: string): string | undefined {
  return PRIMARY_GENRE_TAG[primary];
}

/** 创作画像的推荐初始值：source=recommended 表示「跟随题材标签自动推导」。 */
export const RECOMMENDED_PROFILE: WritingProfileSelection = {
  primary: 'urban',
  subgenre: 'workplace',
  pov: 'third_person_limited',
  voice: 'conversational',
  pacing: 'fast',
  storyDrive: 'career',
  hookIntensity: 'light',
  source: 'recommended',
};

function selectionFromProfile(profile: WritingProfile): WritingProfileSelection {
  return {
    primary: profile.genre.primary,
    subgenre: profile.genre.subgenre,
    platform: profile.market.platform,
    pov: profile.narrative.pov,
    voice: profile.narrative.voice,
    pacing: profile.narrative.pacing,
    storyDrive: profile.storyEngine.primaryDrive,
    hookIntensity: profile.ending.hookIntensity,
    source: 'recommended',
  };
}

/** 书籍详情 → 画像选择（新建页回填 / 详情页编辑共用）。legacy 书用服务端给的推荐画像填满所有维度。 */
export function profileSelectionFromBook(book: BookDetail): WritingProfileSelection {
  const profile = book.writingProfile;
  if (profile) {
    return {
      ...selectionFromProfile(profile),
      platform: book.platform,
      source: book.writingProfileSource === 'recommended' ? 'recommended' : 'user',
    };
  }
  if (book.writingProfileRecommendation) {
    return { ...selectionFromProfile(book.writingProfileRecommendation), platform: book.platform };
  }
  return {
    primary: guessPrimaryGenre(book.genre),
    platform: book.platform,
    pov: 'third_person_limited',
    source: 'recommended',
  };
}

/**
 * 切换一级题材时补齐该题材的默认细分/风格/节奏/驱动力/钩子。
 * source=user 表示用户显式选择；source=recommended 表示跟随题材标签推导。
 */
export function applyPrimary(
  options: WritingProfileOptions | null | undefined,
  base: WritingProfileSelection,
  primary: string,
  source: 'user' | 'recommended',
): WritingProfileSelection {
  const option = options?.genres.find((item) => item.id === primary);
  return {
    ...base,
    primary,
    subgenre: option?.subgenres[0]?.id ?? 'general',
    voice: option?.defaultVoice ?? base.voice,
    pacing: option?.defaultPacing ?? base.pacing,
    storyDrive: option?.defaultDrive ?? base.storyDrive,
    hookIntensity: option?.defaultHookIntensity ?? base.hookIntensity,
    source,
  };
}

/** 细分题材选项：一级题材没有细分时回退「通用」。 */
export interface SubgenreOption {
  id: string;
  label: string;
  description: string;
}

export function subgenreOptionsFor(options: WritingProfileOptions, primary: string): SubgenreOption[] {
  const genre = options.genres.find((item) => item.id === primary);
  if (genre?.subgenres.length) return genre.subgenres;
  return [{ id: 'general', label: '通用', description: '不细分，按一级题材的通用写法推进' }];
}

/** 解析画像各维度的展示标签与说明，供摘要卡片与编辑器复用。 */
export interface ProfileSelectionDescription {
  genreLabel: string;
  genreDescription: string;
  subgenreLabel: string;
  subgenreDescription: string;
  povLabel: string;
  povHint: string;
  voiceLabel: string;
  voiceHint: string;
  pacingLabel: string;
  pacingHint: string;
  driveLabel: string;
  driveHint: string;
  hookLabel: string;
  hookHint: string;
}

export function describeProfileSelection(
  options: WritingProfileOptions,
  selection: WritingProfileSelection,
): ProfileSelectionDescription {
  const genre = options.genres.find((item) => item.id === selection.primary);
  const subgenre = subgenreOptionsFor(options, selection.primary)
    .find((item) => item.id === selection.subgenre)
    ?? subgenreOptionsFor(options, selection.primary)[0];
  const pov = options.povs.find((item) => item.id === selection.pov) ?? options.povs[0];
  const voice = options.voices.find((item) => item.id === selection.voice) ?? options.voices[0];
  const pacing = options.pacings.find((item) => item.id === selection.pacing) ?? options.pacings[0];
  const drive = options.storyDrives.find((item) => item.id === selection.storyDrive) ?? options.storyDrives[0];
  const hook = HOOK_INTENSITY_OPTIONS.find((item) => item.id === selection.hookIntensity) ?? HOOK_INTENSITY_OPTIONS[1];
  return {
    genreLabel: genre?.label ?? selection.primary,
    genreDescription: genre?.description ?? '',
    subgenreLabel: subgenre.label,
    subgenreDescription: subgenre.description,
    povLabel: pov.label,
    povHint: pov.hint,
    voiceLabel: voice.label,
    voiceHint: voice.hint,
    pacingLabel: pacing.label,
    pacingHint: pacing.hint,
    driveLabel: drive.label,
    driveHint: drive.hint,
    hookLabel: hook.label,
    hookHint: hook.hint,
  };
}
