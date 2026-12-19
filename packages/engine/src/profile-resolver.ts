import { genreProfileFor } from './genre-profile';
import { findPrimaryGenre, PRIMARY_GENRES } from './profiles/genres';
import { defaultSubgenreFor, findSubgenre, subgenresFor } from './profiles/subgenres';
import { findStyleProfile } from './profiles/styles';
import { findPacingProfile } from './profiles/pacing';
import { findPovProfile } from './profiles/pov';
import { findNarrativeEngine } from './profiles/narrative-engines';
import { validateWritingProfile } from './profile-validator';
import {
  normalizeProfileSelection, PROFILE_RESOLVER_VERSION, WRITING_PROFILE_SCHEMA_VERSION, WRITING_PROFILE_VERSION,
  type PacingId, type PovId, type StoryDriveId, type VoiceId, type WorldMechanism,
  type WritingProfile, type WritingProfileSelection,
} from './writing-profile';

export interface ResolveWritingProfileInput {
  /** 建书表单里的题材文本（兼容旧输入） */
  genre?: string | null;
  topic?: string | null;
  platform?: string | null;
  selection?: WritingProfileSelection | null;
}

export const RESOLVER_VERSION = PROFILE_RESOLVER_VERSION;

/**
 * 旧题材文本（books.genre）→ 一级题材 id。
 * 前端 `guessPrimaryGenre` 直接调用本函数（唯一事实源），不要另写一份正则。
 * 顺序敏感：更具体的词先判（系统→科幻→幻想→悬疑→古言→历史→言情→游戏→现实）。
 */
export function mapLegacyGenre(genre: string | null | undefined): string {
  const text = String(genre ?? '').trim();
  if (!text) return 'urban';
  if (/系统流|签到|任务面板|金手指/.test(text)) return 'system';
  if (/科幻|星际|末世|赛博|机甲/.test(text)) return 'sci_fi';
  if (/玄幻|奇幻|仙侠|修真|修仙|武侠|异能|魔法|无限流|副本/.test(text)) return 'fantasy';
  if (/悬疑|推理|刑侦|探案|惊悚|诡秘|克苏鲁/.test(text)) return 'mystery';
  if (/古代|古言|宫斗|宅斗/.test(text)) return 'ancient_romance';
  if (/历史|军事|战争|权谋/.test(text)) return 'historical';
  if (/言情|女频|甜宠|暗恋|追妻|虐恋|婚恋/.test(text)) return 'romance';
  if (/游戏|电竞|竞技/.test(text)) return 'game';
  if (/现实|家庭|生活|成长/.test(text)) return 'real_life';
  return 'urban';
}

function worldMechanismFor(primaryId: string, legacyGenre: string | null | undefined, topic: string | null | undefined): WorldMechanism {
  const genreDef = findPrimaryGenre(primaryId);
  const defMechanism = genreDef?.worldMechanism ?? 'realistic';
  const signal = genreProfileFor(legacyGenre ?? primaryId, topic ?? '').engine;
  // 取"更宽"的并集：任一为 system 则 system；任一为 speculative 则 speculative。
  // 原来一级题材默认值（game/mystery 等=realistic）会压过 legacy 文本的 speculative 信号
  // （游戏·竞技 / 克苏鲁·诡秘 / 无限流·副本），造成画像与 genreProfileFor 互相矛盾。
  if (defMechanism === 'system' || signal === 'system') return 'system';
  if (defMechanism === 'speculative' || signal === 'speculative') return 'speculative';
  return 'realistic';
}

/**
 * 解析创作画像：确定性、无副作用；同一输入重复调用返回同一结果。
 * 优先级：用户明确选择 → 二级题材默认 → 一级题材默认 → 通用默认。
 */
export function resolveWritingProfile(input: ResolveWritingProfileInput): WritingProfile {
  const selection = input.selection ?? null;
  const primaryId = selection?.primary && findPrimaryGenre(selection.primary)
    ? selection.primary
    : mapLegacyGenre(input.genre);
  const primary = findPrimaryGenre(primaryId) ?? PRIMARY_GENRES[0];
  const subgenre = (selection?.subgenre && findSubgenre(primary.id, selection.subgenre))
    ? findSubgenre(primary.id, selection.subgenre)!
    : defaultSubgenreFor(primary.id);
  const worldMechanism = worldMechanismFor(primary.id, input.genre, input.topic);

  const voiceId: VoiceId = (selection?.voice && findStyleProfile(selection.voice) ? selection.voice : undefined)
    ?? subgenre?.voice
    ?? primary.defaultVoice;
  const pacingId: PacingId = (selection?.pacing && findPacingProfile(selection.pacing) ? selection.pacing : undefined)
    ?? subgenre?.pacing
    ?? primary.defaultPacing;
  const driveId: StoryDriveId = (selection?.storyDrive && findNarrativeEngine(selection.storyDrive) ? selection.storyDrive : undefined)
    ?? subgenre?.drive
    ?? primary.defaultDrive;
  const povId: PovId = (selection?.pov && findPovProfile(selection.pov) ? selection.pov : undefined)
    ?? 'third_person_limited';
  const pov = findPovProfile(povId)!;
  const voice = findStyleProfile(voiceId)!;
  const pacing = findPacingProfile(pacingId)!;
  const engine = findNarrativeEngine(driveId)!;

  const hookIntensity = selection?.hookIntensity ?? primary.defaultHookIntensity;
  const natural = hookIntensity === 'none' || primary.id === 'romance' || primary.id === 'real_life' || primary.id === 'ancient_romance';
  const endingTypes = subgenre?.endingTypes?.length ? subgenre.endingTypes : primary.endingTypes;

  const profile: WritingProfile = {
    schemaVersion: WRITING_PROFILE_SCHEMA_VERSION,
    genre: {
      primary: primary.id,
      subgenre: subgenre?.id ?? 'general',
    },
    worldMechanism,
    market: {
      platform: selection?.platform?.trim() || input.platform?.trim() || 'generic',
      targetAudience: selection?.targetAudience?.trim() || primary.targetAudience,
      coreSellingPoints: selection?.coreSellingPoints?.length ? [...selection.coreSellingPoints] : [...primary.coreSellingPoints],
      readerExpectations: [
        ...primary.readerExpectations.slice(0, 2),
        engine.readerExpectations[0],
        ...(subgenre ? [subgenre.readerExpectation] : []),
      ].filter(Boolean).slice(0, 5),
    },
    narrative: {
      pov: pov.id,
      focalization: pov.focalization,
      voice: voice.id,
      tone: `${primary.label}·${voice.label}`,
      pacing: pacing.id,
      dialogueDensity: voice.dialogueDensity,
      descriptionDensity: voice.descriptionDensity,
    },
    storyEngine: {
      primaryDrive: engine.id,
      conflictSources: [...engine.conflictSources, ...(subgenre ? [subgenre.coreConflict] : [])].slice(0, 5),
      rewardMechanisms: [...engine.rewardMechanisms, ...(subgenre ? [subgenre.rewardMechanism] : [])].slice(0, 5),
      progressionRules: [...engine.progressionRules].slice(0, 5),
    },
    ending: {
      preferredTypes: [...endingTypes].slice(0, 4),
      hookIntensity,
      allowNaturalEnding: natural,
      allowQuestionEnding: false,
      allowEllipsisEnding: natural && primary.id === 'romance',
      allowNewDeviceHook: !natural && hookIntensity === 'strong',
    },
    profileVersion: '1.0.0',
  };
  const check = validateWritingProfile(profile);
  if (!check.ok) throw new Error(`创作画像解析失败：${check.issues.join('；')}`);
  return profile;
}

/** 基于旧书已有字段推荐一个画像；仅用于用户主动切换，不自动写回旧书。 */
export function recommendWritingProfile(input: { genre?: string | null; topic?: string | null; platform?: string | null }): WritingProfile {
  const primary = mapLegacyGenre(input.genre);
  return resolveWritingProfile({ ...input, selection: { primary, platform: input.platform ?? undefined, source: 'recommended' } });
}

export interface UpdateWritingProfileContext {
  /** 书的原始题材文本（legacy），用于 worldMechanism 的题材信号判定 */
  genre?: string | null;
  topic?: string | null;
}

/**
 * 更新已有画像，用于 `PATCH /books/:id/profile`。
 *
 * 关键：**不是**在旧画像上浅合并。用户改了 primary/subgenre 后，worldMechanism、tone、
 * 书名后的结尾策略、冲突来源、读者期待等都是「按题材派生」的字段，必须重新解析，
 * 否则会出现「题材=玄幻·仙侠 / 世界观机制=realistic / 语气=现代都市」的自相矛盾。
 *
 * 合并规则：
 *   - 本次显式给出的选择（primary/subgenre/pov/voice/pacing/storyDrive/hookIntensity/platform）优先；
 *   - 没给出的选择项沿用当前画像的值（用户没改就不该被重置）；
 *   - targetAudience / coreSellingPoints 这类来自题材默认值的字段：primary 未变才沿用，
 *     primary 变了就交给 resolver 按新题材重算；
 *   - 其余派生字段一律由 resolver 重算。
 */
export function updateWritingProfile(
  base: WritingProfile,
  selection: WritingProfileSelection,
  context: UpdateWritingProfileContext = {},
): WritingProfile {
  const primaryChanged = selection.primary !== base.genre.primary;
  const merged: WritingProfileSelection = {
    primary: selection.primary,
    subgenre: selection.subgenre ?? base.genre.subgenre,
    platform: selection.platform ?? base.market.platform,
    pov: selection.pov ?? base.narrative.pov,
    voice: selection.voice ?? base.narrative.voice,
    pacing: selection.pacing ?? base.narrative.pacing,
    storyDrive: selection.storyDrive ?? base.storyEngine.primaryDrive,
    hookIntensity: selection.hookIntensity ?? base.ending.hookIntensity,
    ...(selection.targetAudience !== undefined
      ? { targetAudience: selection.targetAudience }
      : primaryChanged ? {} : { targetAudience: base.market.targetAudience }),
    ...(selection.coreSellingPoints !== undefined
      ? { coreSellingPoints: selection.coreSellingPoints }
      : primaryChanged ? {} : { coreSellingPoints: base.market.coreSellingPoints }),
    ...(selection.source ? { source: selection.source } : {}),
  };
  const profile = resolveWritingProfile({
    genre: context.genre ?? base.genre.primary,
    topic: context.topic ?? null,
    selection: merged,
  });
  const check = validateWritingProfile(profile);
  if (!check.ok) throw new Error(`创作画像不合法：${check.issues.join('；')}`);
  return profile;
}

/** 便捷入口：仅接收未知 JSON，归一化后解析；无效选择返回 null。 */
export function resolveSelectionOrNull(input: unknown, fallback: { genre?: string | null; topic?: string | null; platform?: string | null } = {}): WritingProfile | null {
  const selection = normalizeProfileSelection(input);
  if (!selection) return null;
  return resolveWritingProfile({ ...fallback, selection });
}

export { RESOLVER_VERSION as resolverVersion };
export const WRITING_PROFILE_DEFINITIONS = { genres: PRIMARY_GENRES } as const;
