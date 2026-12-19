/**
 * Writing Profile Engine 顶层类型与版本常量。
 *
 * 关键约束：
 *   - 画像是有版本的受控配置，不是自由文本 Prompt；
 *   - 旧书没有画像时保持 legacy，不强行套用新默认；
 *   - 画像哈希用于任务快照、章节回溯与评测归因。
 */
import { createHash } from 'node:crypto';
import type {
  HookIntensity, PacingId, PovId, StoryDriveId, VoiceId, WorldMechanism, WritingProfile,
  WritingProfileSelection, WritingProfileVersionSnapshot,
} from './profiles/types';

export * from './profiles/types';

export const WRITING_PROFILE_SCHEMA_VERSION = 1;
export const WRITING_PROFILE_VERSION = '1.0.0';
export const PROFILE_RESOLVER_VERSION = 'resolver-v1';
export const PROMPT_ASSEMBLER_VERSION = 'assembler-v1';

export const POV_IDS: readonly PovId[] = [
  'first_person', 'third_person_limited', 'third_person_omniscient', 'multiple_pov',
];
export const VOICE_IDS: readonly VoiceId[] = [
  'minimal', 'delicate', 'conversational', 'restrained', 'lyrical', 'intense', 'cinematic', 'humorous',
];
export const PACING_IDS: readonly PacingId[] = [
  'fast', 'slow_burn', 'suspense_driven', 'emotional_progression', 'growth_driven', 'ensemble',
];
export const STORY_DRIVE_IDS: readonly StoryDriveId[] = [
  'mystery', 'romance', 'revenge', 'growth', 'survival', 'career', 'power',
];
export const HOOK_INTENSITIES: readonly HookIntensity[] = ['none', 'light', 'strong'];
export const WORLD_MECHANISMS: readonly WorldMechanism[] = ['realistic', 'speculative', 'system'];

/** 稳定序列化：用于画像哈希；对象键按字典序输出，数组保持顺序。 */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`).join(',')}}`;
}

export function hashWritingProfile(profile: WritingProfile): string {
  return createHash('sha256').update(stableStringify(profile), 'utf8').digest('hex');
}

export function profileVersionSnapshot(profile: WritingProfile): WritingProfileVersionSnapshot {
  return {
    schemaVersion: profile.schemaVersion,
    profileVersion: profile.profileVersion,
    profileHash: hashWritingProfile(profile),
    genreVersion: profile.profileVersion,
    subgenreVersion: profile.profileVersion,
    styleVersion: profile.profileVersion,
    pacingVersion: profile.profileVersion,
    resolverVersion: PROFILE_RESOLVER_VERSION,
    assemblerVersion: PROMPT_ASSEMBLER_VERSION,
  };
}

export function normalizeProfileSelection(input: unknown): WritingProfileSelection | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const record = input as Record<string, unknown>;
  const primary = typeof record.primary === 'string' ? record.primary.trim() : '';
  if (!primary) return null;
  const pick = (key: string): string | undefined => (
    typeof record[key] === 'string' && String(record[key]).trim() ? String(record[key]).trim() : undefined
  );
  return {
    primary,
    ...(pick('subgenre') ? { subgenre: pick('subgenre') } : {}),
    ...(pick('platform') ? { platform: pick('platform') } : {}),
    ...(pick('pov') && (POV_IDS as readonly string[]).includes(pick('pov')!) ? { pov: pick('pov') as PovId } : {}),
    ...(pick('voice') && (VOICE_IDS as readonly string[]).includes(pick('voice')!) ? { voice: pick('voice') as VoiceId } : {}),
    ...(pick('pacing') && (PACING_IDS as readonly string[]).includes(pick('pacing')!) ? { pacing: pick('pacing') as PacingId } : {}),
    ...(pick('storyDrive') && (STORY_DRIVE_IDS as readonly string[]).includes(pick('storyDrive')!) ? { storyDrive: pick('storyDrive') as StoryDriveId } : {}),
    ...(pick('hookIntensity') && (HOOK_INTENSITIES as readonly string[]).includes(pick('hookIntensity')!) ? { hookIntensity: pick('hookIntensity') as HookIntensity } : {}),
    ...(pick('targetAudience') ? { targetAudience: pick('targetAudience') } : {}),
    ...(Array.isArray(record.coreSellingPoints)
      ? { coreSellingPoints: record.coreSellingPoints.filter((item): item is string => typeof item === 'string' && item.trim().length > 0).slice(0, 8) }
      : {}),
    ...(record.source === 'recommended' || record.source === 'user' ? { source: record.source } : {}),
  };
}

/** 供 API 层安全解析数据库 JSON：结构不完整时按 legacy 处理。 */
export function parseStoredWritingProfile(raw: unknown): WritingProfile | null {
  if (!raw) return null;
  let value: unknown = raw;
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const profile = value as Partial<WritingProfile>;
  if (profile.schemaVersion !== WRITING_PROFILE_SCHEMA_VERSION) return null;
  if (!profile.genre || typeof profile.genre.primary !== 'string') return null;
  if (!profile.narrative || !Array.isArray(profile.market?.readerExpectations)) return null;
  if (!profile.storyEngine || !profile.ending) return null;
  return profile as WritingProfile;
}

export function qcOptionsForWritingProfile(profile: WritingProfile | null | undefined): {
  allowFirstPerson: boolean;
} | undefined {
  if (!profile) return undefined;
  return { allowFirstPerson: profile.narrative.pov === 'first_person' };
}

export function endingPolicyForWritingProfile(profile: WritingProfile | null | undefined): {
  allowQuestionEnding: boolean;
  allowEllipsisEnding: boolean;
  allowNewDeviceHook: boolean;
} | undefined {
  if (!profile) return undefined;
  return {
    allowQuestionEnding: profile.ending.allowQuestionEnding,
    allowEllipsisEnding: profile.ending.allowEllipsisEnding,
    allowNewDeviceHook: profile.ending.allowNewDeviceHook,
  };
}
