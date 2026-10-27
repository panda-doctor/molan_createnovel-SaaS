export type ModerationScene = 'book_input' | 'canon_output' | 'chapter_output' | 'rewrite_output' | 'prompt_override';

export type ModerationDecision = 'pass' | 'review' | 'block';

export interface ModerationVerdict {
  decision: ModerationDecision;
  categories: string[];
  provider: string;
  latencyMs: number;
  /** 外部审核不可用、仅关键词兜底时为 true */
  degraded: boolean;
}

export interface ModerationProvider {
  name: string;
  check(input: { text: string; scene: ModerationScene; userId: string }): Promise<ModerationVerdict>;
}
