import type { Platform } from './types';

/** 与服务端 zod 口径一致的表单边界：前端只做提前提示，服务端仍是最终裁决。 */
export const BOOK_LIMITS = {
  title: { min: 1, max: 40 },
  genre: { min: 1, max: 24 },
  topic: { min: 8, max: 400 },
  coreSetting: { min: 0, max: 600 },
  totalChapters: { min: 5, max: 1000 },
  volumeSize: { min: 3, max: 30 },
  wordsPerChapter: { min: 1800, max: 2600 },
} as const;

export interface BookForm {
  title: string;
  genre: string;
  platform: Platform;
  topic: string;
  coreSetting: string;
  totalChapters: number;
  volumeSize: number;
  wordsPerChapter: number;
  /** 文风预设 id（取值来自 @novel/engine 的 STYLE_PRESETS；前端未依赖 engine，故为 string） */
  stylePreset: string;
}

export type BookFormErrors = Partial<Record<keyof BookForm, string>>;

export const DEFAULT_BOOK_FORM: BookForm = {
  title: '',
  // 不再默认系统流：题材必须由作者明确选择，避免“写什么类型都变系统文”
  genre: '',
  platform: 'fanqie',
  topic: '',
  coreSetting: '',
  totalChapters: 20,
  volumeSize: 5,
  wordsPerChapter: 2000,
  stylePreset: 'default',
};

export function clampNumber(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.round(value)));
}

/**
 * 方案允许的每卷章数：试用 3 章、创作者 18 章、工作室 30 章（来源 apps/api/src/plans.ts）。
 * 前端据此计算总卷数，避免展示「每卷五章」这类与服务端不一致的文案。
 */
export function effectiveVolumeSize(volumeSize: number, planLimit?: number | null): number {
  const limit = typeof planLimit === 'number' && planLimit > 0 ? planLimit : BOOK_LIMITS.volumeSize.max;
  return clampNumber(Math.min(volumeSize, limit), BOOK_LIMITS.volumeSize.min, limit);
}

export function totalVolumes(totalChapters: number, size: number): number {
  if (!Number.isFinite(totalChapters) || totalChapters <= 0) return 0;
  return Math.max(1, Math.ceil(totalChapters / Math.max(1, size)));
}

export function validateBookForm(form: BookForm): BookFormErrors {
  const errors: BookFormErrors = {};
  const title = form.title.trim();
  const genre = form.genre.trim();
  const topic = form.topic.trim();

  if (title.length < BOOK_LIMITS.title.min) errors.title = '请填写书名';
  else if (title.length > BOOK_LIMITS.title.max) errors.title = `书名最多 ${BOOK_LIMITS.title.max} 字`;

  if (!genre) errors.genre = '请填写题材';
  else if (genre.length > BOOK_LIMITS.genre.max) errors.genre = `题材最多 ${BOOK_LIMITS.genre.max} 字`;

  if (topic.length < BOOK_LIMITS.topic.min) errors.topic = `至少 ${BOOK_LIMITS.topic.min} 字，写清主角、冲突与代价`;
  else if (topic.length > BOOK_LIMITS.topic.max) errors.topic = `主题最多 ${BOOK_LIMITS.topic.max} 字`;

  if (form.coreSetting.length > BOOK_LIMITS.coreSetting.max) {
    errors.coreSetting = `核心设定最多 ${BOOK_LIMITS.coreSetting.max} 字`;
  }

  if (!Number.isInteger(form.totalChapters)
    || form.totalChapters < BOOK_LIMITS.totalChapters.min
    || form.totalChapters > BOOK_LIMITS.totalChapters.max) {
    errors.totalChapters = `总章数需在 ${BOOK_LIMITS.totalChapters.min}–${BOOK_LIMITS.totalChapters.max} 之间`;
  }

  if (!Number.isInteger(form.volumeSize)
    || form.volumeSize < BOOK_LIMITS.volumeSize.min
    || form.volumeSize > BOOK_LIMITS.volumeSize.max) {
    errors.volumeSize = `每卷章数需在 ${BOOK_LIMITS.volumeSize.min}–${BOOK_LIMITS.volumeSize.max} 之间`;
  }

  if (!Number.isInteger(form.wordsPerChapter)
    || form.wordsPerChapter < BOOK_LIMITS.wordsPerChapter.min
    || form.wordsPerChapter > BOOK_LIMITS.wordsPerChapter.max) {
    errors.wordsPerChapter = `每章字数需在 ${BOOK_LIMITS.wordsPerChapter.min}–${BOOK_LIMITS.wordsPerChapter.max} 之间`;
  }

  return errors;
}

export function hasBookFormErrors(errors: BookFormErrors): boolean {
  return Object.keys(errors).length > 0;
}
