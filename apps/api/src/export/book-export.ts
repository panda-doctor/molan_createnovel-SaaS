import { buildAiDisclosure, exportFooter, exportHeader, modelSummary, type AiDisclosure } from '../ai-label';
import { many, one, parseJson } from '../db';

/**
 * 导出数据装配：TXT 与 DOCX 共用同一份书籍/章节/标识，
 * 避免两种格式的声明、人物表与章节顺序出现漂移。
 */

export interface ExportBookRow {
  id: string;
  user_id: string;
  title: string;
  genre: string;
  platform: string;
  topic: string;
  total_chapters: number;
  words_per_chapter: number;
  canon_json: string | null;
  updated_at: string;
  exported_at: string | null;
}

export interface ExportChapterRow {
  chapter_index: number;
  title: string;
  content: string;
  ai_model: string | null;
}

export interface ExportHero {
  name?: string;
  role?: string;
  personality?: string;
}

export interface ExportBundle {
  book: ExportBookRow;
  chapters: ExportChapterRow[];
  heroes: ExportHero[];
  disclosure: AiDisclosure;
  totalChars: number;
}

/** 超过约 300 万字拒绝导出，避免单次请求把内存打满。 */
export const MAX_EXPORT_CHARS = 3_000_000;

export function loadExportBundle(userId: string, bookId: string): ExportBundle | null {
  const book = one<ExportBookRow>(
    'SELECT * FROM books WHERE id = ? AND user_id = ?', bookId, userId,
  );
  if (!book) return null;

  const chapters = many<ExportChapterRow>(
    `SELECT chapter_index, title, content, ai_model FROM chapters
     WHERE book_id = ? AND content <> '' ORDER BY chapter_index ASC`,
    book.id,
  );
  const canon = parseJson<Record<string, unknown>>(book.canon_json, {});
  const heroes = (canon.protagonist_team as ExportHero[] | undefined) ?? [];
  const disclosure = buildAiDisclosure({
    model: modelSummary(chapters.map((chapter) => chapter.ai_model)),
    generatedAt: book.updated_at,
  });

  return {
    book,
    chapters,
    heroes,
    disclosure,
    totalChars: chapters.reduce((sum, chapter) => sum + chapter.content.length, 0),
  };
}

/** TXT 与既有格式保持兼容，只在文首/文末追加合规标识。 */
export function renderTxt(bundle: ExportBundle): string {
  const { book, chapters, heroes, disclosure } = bundle;
  const head = [
    ...exportHeader(disclosure),
    `《${book.title}》`,
    `题材：${book.genre} ｜ 平台：${book.platform} ｜ 计划：${book.total_chapters} 章 / 每章约 ${book.words_per_chapter} 字`,
    '',
    '【简介】',
    book.topic,
    '',
    '【主要人物】',
    ...heroes.map((hero) => `- ${hero.name}（${hero.role}）：${hero.personality}`),
    '',
    `共导出 ${chapters.length} 章`,
    '',
  ].join('\n');
  const body = chapters
    .map((chapter) => `\n\n第${chapter.chapter_index}章 ${chapter.title.replace(/^第\d+章\s*/, '')}\n\n${chapter.content}`)
    .join('');
  return `${head}${body}\n${exportFooter(disclosure).join('\n')}`;
}
