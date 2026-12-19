/**
 * Prompt Assembler：把结构化创作画像组装成受控的提示词块。
 *
 * 设计：
 *   - 只负责“画像是怎么变成提示词”的确定性组装，不调用模型；
 *   - 段落按优先级排序，做空段过滤、去重、字符预算与最终哈希；
 *   - 旧书没有画像时完全不调用本模块，保持原有 Prompt 逐字不变。
 */
import { createHash } from 'node:crypto';
import type { WritingProfile } from './writing-profile';
import { PROMPT_ASSEMBLER_VERSION } from './writing-profile';
import { findPrimaryGenre } from './profiles/genres';
import { findSubgenre } from './profiles/subgenres';
import { findStyleProfile } from './profiles/styles';
import { findPacingProfile } from './profiles/pacing';
import { findPovProfile } from './profiles/pov';
import { findNarrativeEngine } from './profiles/narrative-engines';

export const PROFILE_BLOCK_MAX_CHARS = 5200;

export interface AssembledPromptSection {
  id: 'genre' | 'subgenre' | 'pov' | 'voice' | 'pacing' | 'storyEngine' | 'ending' | 'market';
  title: string;
  priority: number;
  text: string;
}

export interface AssembleProfileOptions {
  /** 只组装对当前用途最重要的段落；默认全部 */
  maxChars?: number;
  /** 只保留指定段（例如 canon 阶段只需要题材/引擎） */
  include?: Array<AssembledPromptSection['id']>;
}

const SECTION_ORDER: Array<AssembledPromptSection['id']> = [
  'genre', 'subgenre', 'pov', 'voice', 'pacing', 'storyEngine', 'ending', 'market',
];

function section(
  id: AssembledPromptSection['id'],
  title: string,
  priority: number,
  lines: string[],
): AssembledPromptSection {
  return { id, title, priority, text: lines.filter(Boolean).join('\n') };
}

export function assembleWritingProfileSections(profile: WritingProfile): AssembledPromptSection[] {
  const primary = findPrimaryGenre(profile.genre.primary);
  const subgenre = findSubgenre(profile.genre.primary, profile.genre.subgenre);
  const pov = findPovProfile(profile.narrative.pov);
  const voice = findStyleProfile(profile.narrative.voice);
  const pacing = findPacingProfile(profile.narrative.pacing);
  const engine = findNarrativeEngine(profile.storyEngine.primaryDrive);

  const sections: AssembledPromptSection[] = [
    section('genre', '题材策略', 100, [
      `【创作画像·题材】${primary?.label ?? profile.genre.primary} / ${subgenre?.label ?? profile.genre.subgenre}`,
      primary?.chapterGuidance ? `- 题材要求：${primary.chapterGuidance}` : '',
      primary?.blueprintGuidance ? `- 卷规划：${primary.blueprintGuidance}` : '',
      `- 世界观机制：${profile.worldMechanism}`,
      `- 冲突来源：${profile.storyEngine.conflictSources.join('；')}`,
    ]),
    section('subgenre', '细分题材策略', 95, [
      subgenre ? `【细分题材·${subgenre.label}】` : '',
      subgenre?.chapterGuidance ? `- 创作方式：${subgenre.chapterGuidance}` : '',
      subgenre?.blueprintGuidance ? `- 卷节奏：${subgenre.blueprintGuidance}` : '',
      subgenre?.coreConflict ? `- 核心矛盾：${subgenre.coreConflict}` : '',
      subgenre?.readerExpectation ? `- 读者期待：${subgenre.readerExpectation}` : '',
      subgenre?.endingGuidance ? `- 结尾：${subgenre.endingGuidance}` : '',
    ]),
    section('pov', '叙事视角', 90, [
      pov ? `【叙事视角·${pov.label}】` : '',
      pov ? `- 叙述人称：${pov.pronoun}；聚焦：${pov.focalization}` : '',
      ...(pov?.constraints ?? []).map((line) => `- ${line}`),
    ]),
    section('voice', '语言风格', 85, [
      voice ? `【语言风格·${voice.label}】` : '',
      voice ? `- 语言特征：${voice.languageFeatures}` : '',
      voice ? `- 句式：${voice.sentencePattern}` : '',
      voice ? `- 描写密度：${voice.descriptionDensity}；对话密度：${voice.dialogueDensity}` : '',
      voice ? `- 心理与情绪：${voice.psychology} ${voice.emotion}` : '',
      voice ? `- 避免：${voice.avoid.join('；')}` : '',
      voice ? `- 正例：${voice.positiveExample}` : '',
      voice ? `- 反例：${voice.negativeExample}` : '',
    ]),
    section('pacing', '叙事节奏', 80, [
      pacing ? `【叙事节奏·${pacing.label}】` : '',
      pacing ? `- 场景长度：${pacing.sceneLength}` : '',
      pacing ? `- 冲突频率：${pacing.conflictFrequency}` : '',
      pacing ? `- 信息释放：${pacing.infoRelease}` : '',
      pacing ? `- 关系推进：${pacing.relationshipSpeed}` : '',
      pacing ? `- 章节推进：${pacing.chapterProgression}` : '',
      pacing ? `- 结尾提示：${pacing.endingHint}` : '',
    ]),
    section('storyEngine', '故事驱动力', 75, [
      engine ? `【故事驱动力·${engine.label}】${engine.primaryDrive}` : '',
      engine ? `- 读者期待：${engine.readerExpectations.join('；')}` : '',
      engine ? `- 冲突来源：${profile.storyEngine.conflictSources.join('；')}` : '',
      engine ? `- 回报机制：${profile.storyEngine.rewardMechanisms.join('；')}` : '',
      engine ? `- 推进规则：${profile.storyEngine.progressionRules.join('；')}` : '',
    ]),
    section('ending', '结尾策略', 70, [
      `【结尾策略】优先：${profile.ending.preferredTypes.join('、')}；钩子强度：${profile.ending.hookIntensity}`,
      `- 自然收束：${profile.ending.allowNaturalEnding ? '允许' : '不强制'}；疑问句结尾：${profile.ending.allowQuestionEnding ? '允许' : '禁止'}；省略号结尾：${profile.ending.allowEllipsisEnding ? '允许' : '谨慎/禁止'}；外部设备钩子：${profile.ending.allowNewDeviceHook ? '允许' : '禁止'}`,
      engine ? `- 驱动力结尾提示：${engine.endingHint}` : '',
    ]),
    section('market', '商业定位', 60, [
      `【商业定位】平台：${profile.market.platform}；目标读者：${profile.market.targetAudience}`,
      `- 核心卖点：${profile.market.coreSellingPoints.join('；')}`,
      `- 读者期待：${profile.market.readerExpectations.join('；')}`,
      `- 画像版本：${profile.profileVersion}`,
    ]),
  ];
  return sections.filter((item) => item.text.trim().length > 0);
}

function normalizeForDedupe(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** 组装成最终画像块：按优先级保留、段内去重、超预算时丢弃低优先级段。 */
export function assembleWritingProfileBlock(
  profile: WritingProfile,
  options: AssembleProfileOptions = {},
): string {
  const maxChars = options.maxChars ?? PROFILE_BLOCK_MAX_CHARS;
  const include = options.include ? new Set(options.include) : null;
  const sections = assembleWritingProfileSections(profile)
    .filter((item) => !include || include.has(item.id))
    .sort((a, b) => b.priority - a.priority || SECTION_ORDER.indexOf(a.id) - SECTION_ORDER.indexOf(b.id));

  const seen = new Set<string>();
  const kept: string[] = [];
  let used = 0;
  for (const item of sections) {
    // 按行去重，避免题材/引擎/节奏块重复同一句规则
    const lines = item.text.split('\n').map(normalizeForDedupe).filter((line) => {
      if (!line || seen.has(line)) return false;
      seen.add(line);
      return true;
    });
    if (!lines.length) continue;
    const text = lines.join('\n');
    if (used + text.length + 2 > maxChars) {
      // 预算不足时跳过低优先级整段，不截断半句话导致模型误解
      continue;
    }
    kept.push(text);
    used += text.length + 2;
  }
  return kept.join('\n\n');
}

export function promptWithProfileHash(basePrompt: string, profile: WritingProfile | null | undefined): string {
  const payload = profile
    ? `${PROMPT_ASSEMBLER_VERSION}\n${basePrompt}\n${assembleWritingProfileBlock(profile)}`
    : `${PROMPT_ASSEMBLER_VERSION}\n${basePrompt}`;
  return createHash('sha256').update(payload, 'utf8').digest('hex');
}
