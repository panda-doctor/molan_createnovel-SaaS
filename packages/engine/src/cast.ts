/**
 * 人物注入顺序：决定哪些角色进入每一章的提示词。
 *
 * 为什么需要排序：注入时固定取前 2 位（见 pickCast），作者如果把「路人」或「反派」
 * 排在人物列表前面，占掉的就是「每章必注入」的席位。因此注入前按定位排序：
 * 主角 → 配角 → 反派 → 路人；同一定位内保持作者给定的顺序（稳定排序）。
 *
 * 只影响注入顺序，不改写 canon 里存的数据 —— 编辑器里的人物顺序仍然是作者的排列。
 */

export const CHARACTER_ROLES = ['主角', '配角', '反派', '路人'] as const;

export type CharacterRole = (typeof CHARACTER_ROLES)[number];

/**
 * 排序权重。历史数据里存在「女主」「重要同伴」等写法，它们与「配角」同级
 * （按重要配角对待），不会因为不在词表里而被排到最后。
 */
export function roleRank(role: unknown): number {
  const value = typeof role === 'string' ? role.trim() : '';
  const index = (CHARACTER_ROLES as readonly string[]).indexOf(value);
  return index === -1 ? 1 : index;
}

/** 注入用排序：不改原数组；同权重保持原顺序（Array#sort 自 ES2019 起稳定）。 */
export function orderCast<T extends { role?: unknown }>(team: readonly T[]): T[] {
  return [...team].sort((a, b) => roleRank(a.role) - roleRank(b.role));
}

export interface CastPolicy {
  /** 每章固定注入的主角团人数（默认 2） */
  always: number;
  /** 轮换注入的席位数（默认 1；0 = 不轮换） */
  rotate: number;
  /** 每隔几章把轮换席位换成反派（默认 3；0 = 从不注入反派） */
  rotateVillainEvery: number;
}

/** 默认配比 = 改造前的硬编码行为，不配置的书行为完全不变。 */
export const DEFAULT_CAST_POLICY: CastPolicy = { always: 2, rotate: 1, rotateVillainEvery: 3 };

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(num)));
}

/** 逐字段回落默认值并夹紧到合法范围：脏数据不会让注入人数失控（预算与质量都靠它兜底）。 */
export function normalizeCastPolicy(input?: Partial<CastPolicy> | null): CastPolicy {
  return {
    always: clampInt(input?.always, 1, 6, DEFAULT_CAST_POLICY.always),
    rotate: clampInt(input?.rotate, 0, 4, DEFAULT_CAST_POLICY.rotate),
    rotateVillainEvery: clampInt(input?.rotateVillainEvery, 0, 20, DEFAULT_CAST_POLICY.rotateVillainEvery),
  };
}

/**
 * 每章注入名单：前 `always` 位主角团固定进每一章；轮换席位在「反派」与
 * 「后续主角团成员」之间交替，每 `rotateVillainEvery` 章取一次反派。
 * 默认配比与历史硬编码一致，只是入参先按定位排序。
 */
export function pickCast<T extends { role?: unknown }>(
  team: readonly T[],
  villains: readonly T[],
  chapterIndex: number,
  policy?: Partial<CastPolicy> | null,
): T[] {
  const heroes = orderCast(team);
  const { always, rotate, rotateVillainEvery } = normalizeCastPolicy(policy);
  const picked: T[] = heroes.slice(0, always);

  if (rotate > 0) {
    const useVillain = rotateVillainEvery > 0 && chapterIndex % rotateVillainEvery === 0;
    picked.push(...(useVillain ? villains.slice(0, rotate) : heroes.slice(always, always + rotate)));
  }
  // 与历史实现一致地过滤掉 canon 里可能出现的空项
  return picked.filter(Boolean) as T[];
}