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

/**
 * 每章注入名单：前 2 位固定进每一章；第 3 位每 3 章换成 1 名反派，
 * 其余章取第 3 位主角团成员。与既有行为一致，只是入参先按定位排序。
 */
export function pickCast<T extends { role?: unknown }>(
  team: readonly T[],
  villains: readonly T[],
  chapterIndex: number,
): T[] {
  const heroes = orderCast(team);
  const third = chapterIndex % 3 === 0 ? villains.slice(0, 1) : heroes.slice(2, 3);
  // 与历史实现一致地过滤掉 canon 里可能出现的空项
  return [...heroes.slice(0, 2), ...third].filter(Boolean) as T[];
}