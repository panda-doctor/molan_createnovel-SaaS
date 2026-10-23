export type DiffType = 'same' | 'del' | 'add';

export interface DiffOp {
  type: DiffType;
  text: string;
}

/** 段落级 LCS diff：左侧旧稿、右侧新稿，供并排对比使用。 */
export function diffParagraphs(before: string, after: string): { left: DiffOp[]; right: DiffOp[] } {
  const a = before.split('\n').map((line) => line.trim()).filter(Boolean);
  const b = after.split('\n').map((line) => line.trim()).filter(Boolean);

  // 行数过多时退化为整段对比，避免 DP 表过大
  if (a.length * b.length > 400_000) {
    return {
      left: a.map((text) => ({ type: 'del' as DiffType, text })),
      right: b.map((text) => ({ type: 'add' as DiffType, text })),
    };
  }

  const table: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }

  const left: DiffOp[] = [];
  const right: DiffOp[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      left.push({ type: 'same', text: a[i] });
      right.push({ type: 'same', text: b[j] });
      i += 1;
      j += 1;
    } else if (table[i + 1][j] >= table[i][j + 1]) {
      left.push({ type: 'del', text: a[i] });
      i += 1;
    } else {
      right.push({ type: 'add', text: b[j] });
      j += 1;
    }
  }
  while (i < a.length) left.push({ type: 'del', text: a[i++] });
  while (j < b.length) right.push({ type: 'add', text: b[j++] });

  return { left, right };
}

/** 统计改动量，用于"人工改了多少"的量化展示。 */
export function changeStats(before: string, after: string): { added: number; removed: number; ratio: number } {
  const { left, right } = diffParagraphs(before, after);
  const removed = left.filter((op) => op.type === 'del').length;
  const added = right.filter((op) => op.type === 'add').length;
  const base = Math.max(left.length, 1);
  return { added, removed, ratio: Math.round(((added + removed) / base) * 100) };
}
