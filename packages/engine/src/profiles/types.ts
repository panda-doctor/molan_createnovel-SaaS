/**
 * Writing Profile Engine 基础类型。
 *
 * 定位：位于现有生成链路与提示词构造函数之间的结构化创作策略层。
 * 原则：类型化枚举 + 受控文本；不是自由文本 Prompt，不替代现有 prompt_segments。
 */

export type WorldMechanism = 'realistic' | 'speculative' | 'system';

export type PovId =
  | 'first_person'
  | 'third_person_limited'
  | 'third_person_omniscient'
  | 'multiple_pov';

export type VoiceId =
  | 'minimal'
  | 'delicate'
  | 'conversational'
  | 'restrained'
  | 'lyrical'
  | 'intense'
  | 'cinematic'
  | 'humorous';

export type PacingId =
  | 'fast'
  | 'slow_burn'
  | 'suspense_driven'
  | 'emotional_progression'
  | 'growth_driven'
  | 'ensemble';

export type StoryDriveId =
  | 'mystery'
  | 'romance'
  | 'revenge'
  | 'growth'
  | 'survival'
  | 'career'
  | 'power';

export type HookIntensity = 'none' | 'light' | 'strong';

export interface WritingProfile {
  schemaVersion: number;
  genre: {
    primary: string;
    subgenre: string;
  };
  worldMechanism: WorldMechanism;
  market: {
    platform: string;
    targetAudience: string;
    coreSellingPoints: string[];
    readerExpectations: string[];
  };
  narrative: {
    pov: PovId;
    focalization: string;
    voice: VoiceId;
    tone: string;
    pacing: PacingId;
    dialogueDensity: string;
    descriptionDensity: string;
  };
  storyEngine: {
    primaryDrive: StoryDriveId;
    conflictSources: string[];
    rewardMechanisms: string[];
    progressionRules: string[];
  };
  ending: {
    preferredTypes: string[];
    hookIntensity: HookIntensity;
    allowNaturalEnding: boolean;
    /** 是否允许疑问句收尾（默认否；第一人称/特定题材可开启） */
    allowQuestionEnding: boolean;
    /** 是否允许省略号收尾（默认否；允许自然收束的题材可开启） */
    allowEllipsisEnding: boolean;
    /** 是否允许用短信/电话/新人物等外部设备制造结尾钩子 */
    allowNewDeviceHook: boolean;
  };
  profileVersion: string;
}

export interface WritingProfileSelection {
  primary: string;
  subgenre?: string;
  platform?: string;
  pov?: PovId;
  voice?: VoiceId;
  pacing?: PacingId;
  storyDrive?: StoryDriveId;
  hookIntensity?: HookIntensity;
  targetAudience?: string;
  coreSellingPoints?: string[];
  /** 画像来源：用户选择或系统推荐 */
  source?: 'user' | 'recommended';
}

export interface WritingProfileVersionSnapshot {
  schemaVersion: number;
  profileVersion: string;
  profileHash: string;
  genreVersion: string;
  subgenreVersion: string;
  styleVersion: string;
  pacingVersion: string;
  resolverVersion: string;
  assemblerVersion: string;
}

export interface PrimaryGenreDefinition {
  id: string;
  label: string;
  description: string;
  defaultVoice: VoiceId;
  defaultPacing: PacingId;
  defaultDrive: StoryDriveId;
  defaultHookIntensity: HookIntensity;
  worldMechanism: WorldMechanism;
  targetAudience: string;
  coreSellingPoints: string[];
  readerExpectations: string[];
  canonGuidance: string;
  blueprintGuidance: string;
  chapterGuidance: string;
  endingTypes: string[];
}

export interface SubgenreDefinition {
  id: string;
  primary: string;
  label: string;
  description: string;
  drive: StoryDriveId;
  voice?: VoiceId;
  pacing?: PacingId;
  coreConflict: string;
  readerExpectation: string;
  chapterProgression: string;
  rewardMechanism: string;
  endingTypes: string[];
  canonGuidance: string;
  blueprintGuidance: string;
  chapterGuidance: string;
  endingGuidance: string;
}

export interface StyleDefinition {
  id: VoiceId;
  label: string;
  hint: string;
  languageFeatures: string;
  sentencePattern: string;
  descriptionDensity: string;
  dialogueDensity: string;
  psychology: string;
  emotion: string;
  scenarios: string[];
  avoid: string[];
  positiveExample: string;
  negativeExample: string;
}

export interface PacingDefinition {
  id: PacingId;
  label: string;
  hint: string;
  sceneLength: string;
  conflictFrequency: string;
  infoRelease: string;
  relationshipSpeed: string;
  chapterProgression: string;
  endingHint: string;
}

export interface PovDefinition {
  id: PovId;
  label: string;
  hint: string;
  pronoun: string;
  constraints: string[];
  allowFirstPerson: boolean;
  focalization: string;
}

export interface NarrativeEngineDefinition {
  id: StoryDriveId;
  label: string;
  primaryDrive: string;
  readerExpectations: string[];
  conflictSources: string[];
  rewardMechanisms: string[];
  progressionRules: string[];
  endingHint: string;
}
