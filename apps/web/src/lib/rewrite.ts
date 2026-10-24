export interface TextSelection {
  start: number;
  end: number;
  text: string;
}

/**
 * 把改写结果安全地替换回正文：
 * 1. 原选区仍然匹配时原位替换；
 * 2. 正文已变但选区文字仍在时，选离原位置最近的一处；
 * 3. 找不到选区则返回 null，由调用方提示重新选择，绝不盲插。
 */
export function replaceSelection(
  content: string,
  selection: TextSelection,
  replacement: string,
): string | null {
  if (!selection.text) return null;

  if (content.slice(selection.start, selection.end) === selection.text) {
    return content.slice(0, selection.start) + replacement + content.slice(selection.end);
  }

  let index = content.indexOf(selection.text);
  if (index < 0) return null;

  let bestIndex = index;
  let bestDistance = Math.abs(index - selection.start);
  while (index >= 0) {
    const distance = Math.abs(index - selection.start);
    if (distance < bestDistance) {
      bestDistance = distance;
      bestIndex = index;
    }
    index = content.indexOf(selection.text, index + 1);
  }

  return content.slice(0, bestIndex) + replacement + content.slice(bestIndex + selection.text.length);
}