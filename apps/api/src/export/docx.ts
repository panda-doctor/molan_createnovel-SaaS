import {
  AlignmentType, Document, Footer, HeadingLevel, Packer, PageBreak, PageNumber,
  Paragraph, TableOfContents, TextRun,
} from 'docx';
import type { ExportBundle } from './book-export';

/**
 * DOCX 导出：
 * - 封面（书名/题材/字数/AI 声明）→ 目录域 → 章节 Heading 1 + 正文
 * - 页脚页码 + AI 标识；核心属性写入标题/主题/关键词/说明，作为隐式标识
 * - 目录使用 TableOfContents，Heading 1 带 outlineLevel，Word/WPS 打开后可更新域
 */

const FONT_BODY = 'SimSun';
const FONT_TITLE = 'SimHei';

function paragraphOf(text: string): Paragraph {
  return new Paragraph({
    spacing: { after: 120, line: 360 },
    indent: { firstLine: 480 },
    children: [new TextRun({ text, font: FONT_BODY, size: 22 })],
  });
}

function chapterParagraphs(content: string): Paragraph[] {
  return content
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map(paragraphOf);
}

export function buildDocx(bundle: ExportBundle): Document {
  const { book, chapters, disclosure } = bundle;
  const totalWords = chapters.reduce((sum, chapter) => sum + chapter.content.length, 0);

  const cover = [
    new Paragraph({ spacing: { before: 1600 }, alignment: AlignmentType.CENTER, children: [] }),
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { after: 240 },
      children: [new TextRun({ text: book.title, bold: true, font: FONT_TITLE, size: 56 })],
    }),
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { after: 120 },
      children: [new TextRun({ text: book.genre, font: FONT_BODY, size: 26, color: '555555' })],
    }),
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { after: 360 },
      children: [new TextRun({
        text: `${book.total_chapters} 章计划 · 约 ${Math.round(totalWords / 1000)} 千字`,
        font: FONT_BODY, size: 22, color: '777777',
      })],
    }),
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { before: 1200 },
      children: [new TextRun({ text: disclosure.explicit, font: FONT_BODY, size: 18, color: '666666' })],
    }),
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { before: 120 },
      children: [new TextRun({ text: `标识版本：${disclosure.version}`, font: FONT_BODY, size: 16, color: '999999' })],
    }),
    new Paragraph({ children: [new PageBreak()] }),
  ];

  const toc = [
    new Paragraph({
      heading: HeadingLevel.HEADING_1,
      children: [new TextRun({ text: '目录', font: FONT_TITLE })],
    }),
    new TableOfContents('目录', { hyperlink: true, headingStyleRange: '1-1' }),
    new Paragraph({ children: [new PageBreak()] }),
  ];

  const body: Paragraph[] = [];
  for (const chapter of chapters) {
    body.push(new Paragraph({
      heading: HeadingLevel.HEADING_1,
      pageBreakBefore: true,
      children: [new TextRun({
        text: `第${chapter.chapter_index}章 ${chapter.title.replace(/^第\d+章\s*/, '')}`,
        font: FONT_TITLE,
      })],
    }));
    body.push(...chapterParagraphs(chapter.content));
  }

  return new Document({
    creator: '墨阑',
    title: book.title,
    subject: 'AI 辅助生成作品',
    // 核心属性即隐式标识：平台解析文件时也能读到声明与版本
    description: `${disclosure.explicit} 标识版本：${disclosure.version}；生成时间：${disclosure.generatedAt}`,
    keywords: disclosure.machine,
    styles: {
      default: { document: { run: { font: FONT_BODY, size: 22 } } },
      paragraphStyles: [
        {
          id: 'Heading1',
          name: 'Heading 1',
          basedOn: 'Normal',
          next: 'Normal',
          quickFormat: true,
          run: { size: 36, bold: true, font: FONT_TITLE, color: '1F2A26' },
          paragraph: { spacing: { before: 360, after: 240 }, outlineLevel: 0 },
        },
      ],
    },
    sections: [{
      properties: {
        page: {
          size: { width: 11906, height: 16838 },
          margin: { top: 1440, right: 1440, bottom: 1440, left: 1440 },
        },
      },
      footers: {
        default: new Footer({
          children: [new Paragraph({
            alignment: AlignmentType.CENTER,
            children: [
              new TextRun({ text: 'AI 辅助生成 · 墨阑 ｜ ', font: FONT_BODY, size: 16, color: '999999' }),
              new TextRun({ children: [PageNumber.CURRENT], font: FONT_BODY, size: 16, color: '999999' }),
            ],
          })],
        }),
      },
      children: [...cover, ...toc, ...body],
    }],
  });
}

export async function renderDocx(bundle: ExportBundle): Promise<Buffer> {
  return Packer.toBuffer(buildDocx(bundle));
}
