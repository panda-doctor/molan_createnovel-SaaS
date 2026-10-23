export type Platform = 'fanqie' | 'qimao' | 'qidian' | 'generic';
export type ChapterStatus = 'planned' | 'generated' | 'needs_review' | 'approved';

export interface User {
  id: string;
  email: string;
  name: string;
  plan: 'trial' | 'creator' | 'studio';
  bookCount?: number;
  emailVerified?: boolean;
  hasKey: boolean;
  keyMasked: string | null;
  keyUpdatedAt: string | null;
  usage: { calls: number; outputChars: number };
}

export interface BookSummary {
  id: string;
  title: string;
  genre: string;
  platform: Platform;
  status: string;
  totalChapters: number;
  volumeSize: number;
  wordsPerChapter: number;
  chapterCount: number;
  needsReview: number;
  wordTotal: number;
  updatedAt: string;
}

export interface CanonCharacter {
  id: string;
  role: string;
  name: string;
  personality?: string;
  speech_style?: string;
  deep_motivation?: string;
  appearance_signature?: string;
}

export interface Canon {
  worldview?: {
    era_and_region?: Record<string, string>;
    core_rules?: Array<{ rule: string; applicable_to?: string }>;
    power_system?: Record<string, string>;
    scenes?: Array<{ id: string; name: string; function?: string }>;
    social_networks?: Array<{ org: string; stance?: string }>;
    tone?: Record<string, string>;
  };
  protagonist_team?: CanonCharacter[];
  antagonist_profiles?: Array<CanonCharacter & { mask_identity?: string; vulnerability?: string }>;
  main_line?: { overall_goal?: string; stages?: Array<{ volume_range: number[]; stage_goal: string }> };
  invariant_rules?: string[];
  behavior_principles?: string[];
}

export interface VolumeItem {
  volumeIndex: number;
  title: string;
  theme: string;
  plannedChapters: number;
  status: string;
}

export interface ChapterItem {
  id: string;
  chapterIndex: number;
  volumeIndex: number;
  title: string;
  status: ChapterStatus;
  wordCount: number;
  rounds: number;
  updatedAt: string;
}

export interface BookDetail {
  id: string;
  title: string;
  genre: string;
  platform: Platform;
  topic: string;
  coreSetting: string;
  status: string;
  totalChapters: number;
  volumeSize: number;
  wordsPerChapter: number;
  canon: Canon | null;
  volumes: VolumeItem[];
  chapters: ChapterItem[];
  progress: { chapters: number; needsReview: number; words: number };
  updatedAt: string;
}

export interface QcDetail {
  type: 'AI词' | '禁意象' | '引号外我';
  word: string;
  count: number;
  samples: string[];
}

export interface QcReport {
  wordCount: number;
  issues: string[];
  hard: boolean;
  details: QcDetail[];
  aiCount: number;
  imageCount: number;
  outsideQuoteCount: number;
}

export interface ReviewIssue {
  severity: 'P0' | 'P1' | 'P2';
  location?: string;
  problem?: string;
  suggestion?: string;
}

export interface ReviewReport {
  verdict?: string;
  dimensions?: Record<string, number>;
  issues?: ReviewIssue[];
  overall?: string;
  rounds?: number;
}

export interface ProseMetrics {
  wordCount: number;
  paragraphCount: number;
  sentenceCount: number;
  avgSentenceLength: number;
  avgParagraphLength: number;
  dialogueRatio: number;
  aiHits: number;
  aiHitsPerThousand: number;
  openingHook: boolean;
  endingHook: boolean;
  innerMonologueHits: number;
  appearanceHits: number;
}

export interface ChapterDetail {
  id: string;
  bookId: string;
  volumeIndex: number;
  chapterIndex: number;
  title: string;
  content: string;
  wordCount: number;
  summary: string;
  status: ChapterStatus;
  rounds: number;
  humanEdited: boolean;
  qc: QcReport | null;
  review: ReviewReport | null;
  metrics: ProseMetrics | null;
  updatedAt: string;
}

export interface VersionItem {
  version_no: number;
  source: string;
  word_count: number;
  note: string;
  created_at: string;
}

export interface Job {
  id: string;
  bookId: string;
  volumeIndex: number;
  status: 'queued' | 'running' | 'succeeded' | 'failed';
  total: number;
  completed: number;
  failed: number;
  stage: string;
  message: string;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MetricsResponse {
  summary: {
    chapters: number;
    avgWordCount: number;
    avgSentenceLength: number;
    avgParagraphLength: number;
    avgDialogueRatio: number;
    aiHitsPerChapter: number;
    openingHookRate: number;
    endingHookRate: number;
  };
  chapters: Array<ProseMetrics & { chapterIndex: number; title: string; status: ChapterStatus }>;
}

export interface Notification {
  id: string;
  kind: string;
  title: string;
  body: string;
  read: number;
  created_at: string;
}
