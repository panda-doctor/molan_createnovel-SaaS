import { findPrimaryGenre, PRIMARY_GENRES } from './profiles/genres';
import { findSubgenre, subgenresFor } from './profiles/subgenres';
import { findStyleProfile } from './profiles/styles';
import { findPacingProfile } from './profiles/pacing';
import { findPovProfile } from './profiles/pov';
import { findNarrativeEngine } from './profiles/narrative-engines';
import {
  POV_IDS, STORY_DRIVE_IDS, VOICE_IDS, PACING_IDS, WORLD_MECHANISMS,
  type WritingProfile,
} from './writing-profile';

export interface ProfileValidationResult {
  ok: boolean;
  issues: string[];
}

export function validateWritingProfile(profile: unknown): ProfileValidationResult {
  const issues: string[] = [];
  if (!profile || typeof profile !== 'object' || Array.isArray(profile)) {
    return { ok: false, issues: ['创作画像必须是对象'] };
  }
  const p = profile as Partial<WritingProfile>;
  if (p.schemaVersion !== 1) issues.push('schemaVersion 必须为 1');
  const primaryId = p.genre?.primary ?? '';
  const primary = findPrimaryGenre(primaryId);
  if (!primary) issues.push(`未知一级题材：${primaryId || '空'}`);
  if (p.genre && !p.genre.subgenre) issues.push('缺少二级题材');
  if (primary && p.genre?.subgenre && p.genre.subgenre !== 'general' && !findSubgenre(primaryId, p.genre.subgenre)) {
    issues.push(`二级题材 ${p.genre.subgenre} 不属于一级题材 ${primaryId}`);
  }
  if (!p.worldMechanism || !WORLD_MECHANISMS.includes(p.worldMechanism)) {
    issues.push('worldMechanism 非法');
  }
  if (!p.narrative?.pov || !POV_IDS.includes(p.narrative.pov)) issues.push('叙事视角非法');
  if (!p.narrative?.voice || !VOICE_IDS.includes(p.narrative.voice)) issues.push('语言风格非法');
  if (!p.narrative?.pacing || !PACING_IDS.includes(p.narrative.pacing)) issues.push('叙事节奏非法');
  if (!p.storyEngine?.primaryDrive || !STORY_DRIVE_IDS.includes(p.storyEngine.primaryDrive)) {
    issues.push('故事驱动力非法');
  }
  if (!Array.isArray(p.market?.readerExpectations) || p.market.readerExpectations.length === 0) {
    issues.push('缺少读者期待');
  }
  if (!p.ending || !Array.isArray(p.ending.preferredTypes) || p.ending.preferredTypes.length === 0) {
    issues.push('缺少结尾策略');
  }
  if (p.narrative?.pov && findPovProfile(p.narrative.pov) == null) issues.push('未知 POV 配置');
  if (p.narrative?.voice && findStyleProfile(p.narrative.voice) == null) issues.push('未知风格配置');
  if (p.narrative?.pacing && findPacingProfile(p.narrative.pacing) == null) issues.push('未知节奏配置');
  if (p.storyEngine?.primaryDrive && findNarrativeEngine(p.storyEngine.primaryDrive) == null) {
    issues.push('未知故事引擎配置');
  }
  return { ok: issues.length === 0, issues };
}

export function availableWritingProfileOptions() {
  return {
    schemaVersion: 1,
    profileVersion: '1.0.0',
    genres: PRIMARY_GENRES.map((genre) => ({
      id: genre.id,
      label: genre.label,
      description: genre.description,
      defaultVoice: genre.defaultVoice,
      defaultPacing: genre.defaultPacing,
      defaultDrive: genre.defaultDrive,
      defaultHookIntensity: genre.defaultHookIntensity,
      worldMechanism: genre.worldMechanism,
      subgenres: subgenresFor(genre.id).map((item) => ({
        id: item.id,
        label: item.label,
        description: item.description,
      })),
    })),
    povs: POV_IDS.map((id) => {
      const def = findPovProfile(id)!;
      return { id, label: def.label, hint: def.hint };
    }),
    voices: VOICE_IDS.map((id) => {
      const def = findStyleProfile(id)!;
      return { id, label: def.label, hint: def.hint };
    }),
    pacings: PACING_IDS.map((id) => {
      const def = findPacingProfile(id)!;
      return { id, label: def.label, hint: def.hint };
    }),
    storyDrives: STORY_DRIVE_IDS.map((id) => {
      const def = findNarrativeEngine(id)!;
      return { id, label: def.label, hint: def.primaryDrive };
    }),
  };
}
