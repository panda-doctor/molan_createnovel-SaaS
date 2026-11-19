/** 章节重生成任务的归属：jobId 本身不能说明它属于哪一章。 */
export interface ChapterGenerationState {
  jobId: string;
  chapterId: string;
  chapterIndex: number;
}

export function isChapterGenerating(
  state: ChapterGenerationState | null,
  chapterId: string | undefined,
): boolean {
  return Boolean(state && chapterId && state.chapterId === chapterId);
}

export function shouldHydrateAfterJob(
  state: ChapterGenerationState | null,
  currentChapterId: string | undefined,
): boolean {
  return Boolean(state && currentChapterId && state.chapterId === currentChapterId);
}

export function shouldShowJobError(
  state: ChapterGenerationState | null,
  currentChapterId: string | undefined,
): boolean {
  return shouldHydrateAfterJob(state, currentChapterId);
}

/** 刷新/重新进入章节页时，从最近的 jobs 里恢复当前章节仍在跑的任务。 */
export function findActiveChapterJob<T extends {
  id: string;
  type: string;
  chapterIndex?: number | null;
  status: string;
}>(
  jobs: T[],
  chapterIndex: number,
): T | null {
  return jobs.find((job) => (
    job.type === 'chapter'
    && job.chapterIndex === chapterIndex
    && (job.status === 'queued' || job.status === 'running')
  )) ?? null;
}
