import { describe, expect, it } from 'vitest';
import { isChapterGenerating, shouldHydrateAfterJob, shouldShowJobError } from './chapterGeneration';

const job = { jobId: 'j1', chapterId: 'ch-2', chapterIndex: 2 };

describe('章节重生成任务归属', () => {
  it('只有任务所属章节显示生成中', () => {
    expect(isChapterGenerating(job, 'ch-2')).toBe(true);
    expect(isChapterGenerating(job, 'ch-1')).toBe(false);
    expect(isChapterGenerating(null, 'ch-2')).toBe(false);
  });

  it('切换章节后不刷新当前章节', () => {
    expect(shouldHydrateAfterJob(job, 'ch-2')).toBe(true);
    expect(shouldHydrateAfterJob(job, 'ch-1')).toBe(false);
  });

  it('错误只显示在实际失败章节', () => {
    expect(shouldShowJobError(job, 'ch-2')).toBe(true);
    expect(shouldShowJobError(job, 'ch-1')).toBe(false);
  });
});
