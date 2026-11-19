/**
 * 章节节拍：把“每章都要有悬念”改成“每章先决定关系变化与结尾落点”。
 *
 * 模型缺的不是“悬念技巧”，而是章节级计划：这一章谁和谁的关系从哪到哪、
 * 冲突强度多少、结尾用什么具体动作/物件收住、是否允许钩子。
 * 这份结构化计划由卷蓝图一次生成，代码负责校验分布，避免同一结尾反复出现。
 */

export type EndingMode = 'action' | 'object' | 'decision' | 'emotion' | 'reveal' | 'quiet';
export type HookKind = 'information' | 'threat' | 'decision' | 'reversal';

export const ENDING_MODES: EndingMode[] = ['action', 'object', 'decision', 'emotion', 'reveal', 'quiet'];
export const HOOK_KINDS: HookKind[] = ['information', 'threat', 'decision', 'reversal'];

export const ENDING_MODE_LABEL: Record<EndingMode, string> = {
  action: '动作',
  object: '物件',
  decision: '日常决定',
  emotion: '情绪',
  reveal: '揭示',
  quiet: '静场',
};

export interface ChapterBeat {
  task: string;
  relationship_change: {
    characters: string[];
    from: string;
    to: string;
  };
  /** 本章出场人物；缺省时用 relationship_change.characters（旧节拍兼容） */
  characters?: string[];
  /** 本章埋下/回收的线索、道具、信息；缺省表示未记录 */
  clues?: string[];
  /** 本章主要场景/地点/事件片段；缺省表示未记录 */
  scenes?: string[];
  conflict_level: 0 | 1 | 2 | 3 | 4;
  ending: {
    mode: EndingMode;
    note: string;
  };
  hook: null | {
    intensity: 1 | 2;
    kind: HookKind;
    note: string;
    tied_to: string;
  };
}

export interface BeatSheetResult {
  beats: Record<string, ChapterBeat>;
  missing: number[];
  /** 缺章/核心字段不可用，必须重试 */
  hardIssues: string[];
  /** 分布/可选字段问题，可自动修复后落库 */
  softIssues: string[];
  /** 兼容旧调用：hard + soft */
  issues: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function integer(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) ? value : null;
}

function parseBeat(index: number, raw: Record<string, unknown>): { beat: ChapterBeat | null; issues: string[] } {
  const issues: string[] = [];
  const prefix = `第${index}章`;
  const task = text(raw.task);
  if (task.length < 4 || task.length > 120) issues.push(`${prefix}task 长度需为 4–120 字`);

  const rel = isRecord(raw.relationship_change) ? raw.relationship_change : null;
  const characters = rel && Array.isArray(rel.characters)
    ? rel.characters.map(text).filter(Boolean)
    : [];
  const from = text(rel?.from);
  const to = text(rel?.to);
  if (characters.length < 2) issues.push(`${prefix}关系变化至少需要 2 个当事人`);
  if (characters.some((name) => name.length > 20)) issues.push(`${prefix}人物名过长`);
  if (from.length < 2 || from.length > 80 || to.length < 2 || to.length > 80) {
    issues.push(`${prefix}关系变化必须写清 from→to（各 2–80 字）`);
  }

  const cast = Array.isArray(raw.characters)
    ? raw.characters.map(text).filter((name) => name && name.length <= 20).slice(0, 6)
    : [];
  // characters 是可选字段：格式不对就丢弃，不因为辅助信息阻止整章落库
  const validCast = cast.length >= 2 && cast.length <= 6 ? cast : [];

  const clues = Array.isArray(raw.clues)
    ? raw.clues.map(text).filter((clue) => clue.length >= 2 && clue.length <= 30).slice(0, 5)
    : [];
  const scenes = Array.isArray(raw.scenes)
    ? raw.scenes.map(text).filter((scene) => scene.length >= 2 && scene.length <= 40).slice(0, 3)
    : [];

  const conflict = integer(raw.conflict_level);
  if (conflict === null || conflict < 0 || conflict > 4) {
    issues.push(`${prefix}conflict_level 必须是 0–4 的整数`);
  }

  const ending = isRecord(raw.ending) ? raw.ending : null;
  const mode = text(ending?.mode) as EndingMode;
  const note = text(ending?.note);
  if (!ENDING_MODES.includes(mode)) issues.push(`${prefix}ending.mode 非法`);
  if (note.length < 6 || note.length > 120) issues.push(`${prefix}ending.note 必须是具体落点（6–120 字）`);
  if (/[?？]/.test(note)) issues.push(`${prefix}ending.note 不允许疑问句`);

  let hook: ChapterBeat['hook'] = null;
  if (raw.hook !== null && raw.hook !== undefined) {
    if (isRecord(raw.hook)) {
      const intensity = integer(raw.hook.intensity);
      const kind = text(raw.hook.kind) as HookKind;
      const hookNote = text(raw.hook.note);
      const tiedTo = text(raw.hook.tied_to);
      // hook 是可选诊断字段：字段不全时丢弃，不拖垮整章计划
      if (
        (intensity === 1 || intensity === 2)
        && HOOK_KINDS.includes(kind)
        && hookNote.length >= 2 && hookNote.length <= 120
        && tiedTo.length >= 2 && tiedTo.length <= 120
      ) {
        hook = { intensity, kind, note: hookNote, tied_to: tiedTo };
      }
    }
  }

  if (issues.length || conflict === null || !ENDING_MODES.includes(mode)) {
    return { beat: null, issues };
  }
  return {
    beat: {
      task,
      relationship_change: { characters, from, to },
      ...(validCast.length ? { characters: validCast } : {}),
      ...(clues.length ? { clues } : {}),
      ...(scenes.length ? { scenes } : {}),
      conflict_level: conflict as ChapterBeat['conflict_level'],
      ending: { mode, note },
      hook,
    },
    issues,
  };
}

/**
 * 解析并校验整卷节拍。真实模型必须全部通过；演示模式可走字符串，不调用这里。
 */
export function parseBeatSheet(
  raw: unknown, start: number, count: number,
): BeatSheetResult {
  const source = isRecord(raw) ? raw : {};
  const beats: Record<string, ChapterBeat> = {};
  const missing: number[] = [];
  const hardIssues: string[] = [];
  const softIssues: string[] = [];

  for (let index = start; index < start + count; index += 1) {
    const item = source[String(index)];
    if (!isRecord(item)) {
      missing.push(index);
      hardIssues.push(`第${index}章缺少结构化节拍`);
      continue;
    }
    const parsed = parseBeat(index, item);
    hardIssues.push(...parsed.issues);
    if (parsed.beat) beats[String(index)] = parsed.beat;
  }

  // 分布校验：只在章节齐全时检查，避免缺章时产生噪声
  const ordered = Object.keys(beats).map(Number).sort((a, b) => a - b);
  if (ordered.length === count) {
    const low = ordered.filter((index) => beats[String(index)].conflict_level <= 2).length;
    if (low < Math.ceil(count / 3)) {
      softIssues.push(`低冲突日常章不足：至少需要 ${Math.ceil(count / 3)} 章 conflict_level ≤ 2`);
    }

    const strong = ordered.filter((index) => beats[String(index)].hook?.intensity === 2);
    const maxStrong = Math.ceil(count / 4) + 1;
    if (strong.length > maxStrong) {
      softIssues.push(`强钩子过多：最多 ${maxStrong} 个，当前 ${strong.length} 个`);
    }
    for (let i = 1; i < strong.length; i += 1) {
      if (strong[i] === strong[i - 1] + 1) {
        softIssues.push(`强钩子不能在相邻章节连续出现（第${strong[i - 1]}、${strong[i]}章）`);
      }
      const prev = beats[String(strong[i - 1])].hook;
      const next = beats[String(strong[i])].hook;
      if (prev && next && prev.kind === next.kind) {
        softIssues.push(`相邻强钩子不能使用同一种类型（第${strong[i - 1]}、${strong[i]}章）`);
      }
    }

    const highStart = start + Math.floor(count * 0.75);
    for (const index of ordered) {
      const beat = beats[String(index)];
      if (beat.conflict_level === 4 && index < highStart) {
        softIssues.push(`第${index}章冲突强度 4 出现得过早，应放在本卷后 25% 或卷末`);
      }
      if (beat.hook?.intensity === 2) {
        if (beat.conflict_level < 3) softIssues.push(`第${index}章强钩子要求 conflict_level ≥ 3`);
        const tied = beat.hook.tied_to;
        if (!beat.relationship_change.characters.some((name) => tied.includes(name))) {
          softIssues.push(`第${index}章 hook.tied_to 没有绑定本章关系变化中的人物`);
        }
      }
      if (beat.hook?.intensity === 1 && beat.conflict_level < 2) {
        softIssues.push(`第${index}章轻钩子要求 conflict_level ≥ 2`);
      }
    }

    for (let i = 1; i < ordered.length; i += 1) {
      const prev = beats[String(ordered[i - 1])];
      const next = beats[String(ordered[i])];
      if (prev.ending.mode === next.ending.mode) {
        softIssues.push(`第${ordered[i - 1]}、${ordered[i]}章结尾方式连续相同（${ENDING_MODE_LABEL[next.ending.mode]}）`);
      }
    }
    const modes = new Set(ordered.map((index) => beats[String(index)].ending.mode));
    if (count >= 5 && modes.size < 3) {
      softIssues.push('整卷至少需要 3 种不同的结尾方式');
    }
  }

  return { beats, missing, hardIssues, softIssues, issues: [...hardIssues, ...softIssues] };
}

/**
 * 对“分布类”软问题做确定性修复；缺章/核心字段错误不会进入这里。
 * 修复目标是让接近可用的整卷计划落库，而不是因为钩子超额整卷作废。
 */
export function repairBeatSheet(
  beats: Record<string, ChapterBeat>, start: number, count: number,
): Record<string, ChapterBeat> {
  const result: Record<string, ChapterBeat> = Object.fromEntries(
    Object.entries(beats).map(([key, beat]) => [key, {
      ...beat,
      characters: beat.characters ? [...beat.characters] : undefined,
      clues: beat.clues ? [...beat.clues] : undefined,
      scenes: beat.scenes ? [...beat.scenes] : undefined,
      relationship_change: { ...beat.relationship_change, characters: [...beat.relationship_change.characters] },
      ending: { ...beat.ending },
      hook: beat.hook ? { ...beat.hook } : null,
    }]),
  );
  const ordered = Object.keys(result).map(Number).sort((a, b) => a - b);
  const highStart = start + Math.floor(count * 0.75);
  const maxStrong = Math.ceil(count / 4) + 1;
  let strongCount = 0;
  let lastStrong = false;
  let previousMode: EndingMode | null = null;

  for (const index of ordered) {
    const beat = result[String(index)];
    if (beat.conflict_level === 4 && index < highStart) {
      beat.conflict_level = 3;
    }

    if (beat.hook) {
      const tied = beat.hook.tied_to;
      if (!beat.relationship_change.characters.some((name) => tied.includes(name))) {
        beat.hook.tied_to = beat.relationship_change.characters[0];
      }
      if (beat.hook.intensity === 2) {
        if (beat.conflict_level < 3 || lastStrong || strongCount >= maxStrong) {
          beat.hook = null;
        } else {
          strongCount += 1;
        }
      } else if (beat.hook.intensity === 1 && beat.conflict_level < 2) {
        beat.hook = null;
      }
    }
    lastStrong = beat.hook?.intensity === 2;

    if (previousMode && beat.ending.mode === previousMode) {
      const next = ENDING_MODES.find((mode) => mode !== previousMode && mode !== 'reveal');
      if (next) beat.ending.mode = next;
    }
    previousMode = beat.ending.mode;
  }

  return result;
}

/** 供 UI/`chapter_plan` 使用的可读任务串；真正生成时仍读结构化 beats。 */
export function chapterPlanFromBeats(beats: Record<string, ChapterBeat>): Record<string, string> {
  const plan: Record<string, string> = {};
  for (const key of Object.keys(beats).map(Number).sort((a, b) => a - b)) {
    const beat = beats[String(key)];
    const relation = beat.relationship_change.characters.join('、');
    const hook = beat.hook ? `｜钩子：${beat.hook.note}` : '';
    plan[String(key)] = `${beat.task}｜关系：${relation}（${beat.relationship_change.from}→${beat.relationship_change.to}）｜结尾：${beat.ending.note}${hook}`;
  }
  return plan;
}

/** 注入正文提示词的硬约束块。 */
export function beatPromptBlock(beat: ChapterBeat): string {
  const relation = `${beat.relationship_change.characters.join('、')}（${beat.relationship_change.from}→${beat.relationship_change.to}）`;
  const hook = beat.hook
    ? `强度 ${beat.hook.intensity}·${beat.hook.kind}；${beat.hook.note}；必须绑定本章关系变化：${beat.hook.tied_to}；只允许一个，不得追加第二个。`
    : '无。禁止疑问句、省略号、短信/电话/微信、新人物、新线索、突然/忽然/这时的新事件、凝视/停顿/沉默收尾。';
  return [
    '【本章节拍（硬约束）】',
    `- 任务：${beat.task}`,
    `- 关系变化：${relation}（本章必须写出这个变化）`,
    beat.characters?.length ? `- 本章人物：${beat.characters.join('、')}` : '',
    beat.clues?.length ? `- 本章线索：${beat.clues.join('、')}` : '',
    beat.scenes?.length ? `- 本章场景：${beat.scenes.join('、')}` : '',
    `- 冲突强度：${beat.conflict_level}/4（不得写成更高等级）`,
    `- 结尾方式：${ENDING_MODE_LABEL[beat.ending.mode]}`,
    `- 结尾落点：${beat.ending.note}`,
    `- 悬念：${hook}`,
  ].filter(Boolean).join('\n');
}
