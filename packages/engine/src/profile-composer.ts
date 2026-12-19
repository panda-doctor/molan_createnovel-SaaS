import type { HookIntensity, PacingId, PovId, StoryDriveId, VoiceId, WritingProfile } from './writing-profile';

export interface WritingProfilePatch {
  primary?: string;
  subgenre?: string;
  platform?: string;
  pov?: PovId;
  voice?: VoiceId;
  pacing?: PacingId;
  storyDrive?: StoryDriveId;
  hookIntensity?: HookIntensity;
  targetAudience?: string;
  coreSellingPoints?: string[];
}

/** 纯合并：只覆盖 patch 中明确给出的字段，返回新对象。 */
export function composeWritingProfile(base: WritingProfile, patch: WritingProfilePatch): WritingProfile {
  return {
    ...base,
    schemaVersion: base.schemaVersion,
    genre: {
      primary: patch.primary?.trim() || base.genre.primary,
      subgenre: patch.subgenre?.trim() || base.genre.subgenre,
    },
    market: {
      ...base.market,
      platform: patch.platform?.trim() || base.market.platform,
      targetAudience: patch.targetAudience?.trim() || base.market.targetAudience,
      coreSellingPoints: patch.coreSellingPoints?.length ? [...patch.coreSellingPoints] : [...base.market.coreSellingPoints],
      readerExpectations: [...base.market.readerExpectations],
    },
    narrative: {
      ...base.narrative,
      pov: patch.pov ?? base.narrative.pov,
      voice: patch.voice ?? base.narrative.voice,
      pacing: patch.pacing ?? base.narrative.pacing,
    },
    storyEngine: {
      ...base.storyEngine,
      primaryDrive: patch.storyDrive ?? base.storyEngine.primaryDrive,
      conflictSources: [...base.storyEngine.conflictSources],
      rewardMechanisms: [...base.storyEngine.rewardMechanisms],
      progressionRules: [...base.storyEngine.progressionRules],
    },
    ending: {
      ...base.ending,
      preferredTypes: [...base.ending.preferredTypes],
      hookIntensity: patch.hookIntensity ?? base.ending.hookIntensity,
    },
    profileVersion: base.profileVersion,
  };
}
