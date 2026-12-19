export type Platform = 'fanqie' | 'qimao' | 'qidian' | 'generic';
export type ChapterStatus = 'planned' | 'generated' | 'needs_review' | 'approved';

export interface User {
  id: string;
  email: string;
  name: string;
  plan: 'trial' | 'creator' | 'studio';
  phone?: string | null;
  /** 内部账号：绕过方案/额度限制；UI 隐藏升级入口并显示“无限制” */
  unlimited?: boolean;
  /** 账号域：customer=普通客户；super=内部超级账号（不进入后台用户管理） */
  accountKind?: 'customer' | 'super';
  /** trial 到期时间；creator/studio 为 null */
  trialEndsAt?: string | null;
  trialDaysLeft?: number | null;
  trialExpired?: boolean;
  /** 付费方案到期时间；trial 为 null */
  planExpiresAt?: string | null;
  bookCount?: number;
  /** 方案额度：新建页据此计算有效每卷章数 */
  limits?: { books: number; volumeSize: number; chaptersPerDay: number | null };
  emailVerified?: boolean;
  /** 同意当前协议的时间；历史账号为 null，可在合规页补签 */
  termsAcceptedAt?: string | null;
  /** 当前 AI 标识版本，由服务端返回，避免前端硬编码 */
  aiLabelVersion?: string;
  /** 当前内容审核通道：keyword / aliyun / off */
  moderationProvider?: string;
  moderationConfigured?: boolean;
  /** 任务完成邮件开关（默认开启） */
  emailNotifyJobs?: boolean;
  hasKey: boolean;
  keyMasked: string | null;
  /** 当前绑定的厂商；旧数据可缺省 */
  keyProvider?: string | null;
  keyProviderLabel?: string | null;
  keyModel?: string | null;
  keyUpdatedAt: string | null;
  usage: { calls: number; outputChars: number };
}

/** P1-A 用量与费用（费用为估算值，单位：微元；1 元 = 1,000,000） */
export interface UsageTotals {
  calls: number;
  promptTokens: number;
  completionTokens: number;
  costMicros: number;
  estimatedCalls: number;
  unpricedCalls: number;
  legacyCalls: number;
}

export interface UsageByModel extends UsageTotals {
  provider: string | null;
  model: string;
}

export interface UsageByBook extends UsageTotals {
  bookId: string;
  title: string;
}

export interface UsageByChapter extends UsageTotals {
  chapterIndex: number | null;
}

export interface MeUsage {
  from: string;
  to: string;
  pricingVersion: number;
  note: string;
  totals: UsageTotals;
  byModel: UsageByModel[];
  byBook: UsageByBook[];
}

export interface BookUsage {
  bookId: string;
  from: string;
  to: string;
  pricingVersion: number;
  note: string;
  totals: UsageTotals;
  byChapter: UsageByChapter[];
  byModel: UsageByModel[];
}

/** 服务端预置的 LLM 厂商目录（只读，前端不允许提交 Base URL） */
export interface LlmProvider {
  id: string;
  label: string;
  address: string;
  docsUrl: string;
  keyPrefix: string;
  keyPlaceholder: string;
  defaultModel: string;
  suggestedModels: string[];
}

export interface ProviderModel {
  id: string;
}

export interface ProviderModelsResponse {
  ok: true;
  provider: string;
  providerLabel: string;
  models: ProviderModel[];
  recommended: string;
}

/** 付费方案标识；金额一律由服务端价目表返回，前端只负责展示 */
export type PaidPlanId = 'creator' | 'studio';

export interface BillingPlanPeriod {
  months: number;
  amountCents: number;
  label: string;
}

export interface BillingPlan {
  id: PaidPlanId;
  name: string;
  tagline: string;
  monthlyCents: number;
  features: string[];
  periods: BillingPlanPeriod[];
}

export interface BillingPlansResponse {
  plans: BillingPlan[];
  currentPlan: string;
  planExpiresAt: string | null;
  wechatConfigured: boolean;
  /** 本地/测试环境允许模拟支付，生产恒为 false */
  mock: boolean;
}

export type BillingOrderStatus = 'created' | 'paid' | 'fulfilled' | 'cancelled' | 'expired';

export interface BillingOrder {
  id: string;
  plan: PaidPlanId;
  planName: string;
  months: number;
  amountCents: number;
  status: BillingOrderStatus | string;
  /** 微信 Native 二维码链接；mock 模式下为 mock:// 占位 */
  codeUrl: string | null;
  expiresAt: string | null;
  paidAt: string | null;
  createdAt: string;
}

/** 书籍维度的当日额度与到期状态，由 GET /books/:id 返回 */
export interface BookQuota {
  plan: 'trial' | 'creator' | 'studio';
  trialEndsAt: string | null;
  trialDaysLeft: number | null;
  trialExpired: boolean;
  /** null 表示不限 */
  dailyLimit: number | null;
  generatedToday: number;
  remainingToday: number | null;
  exportedAt: string | null;
  canGenerate: boolean;
  /** 免费版导出 TXT 后为 false */
  freeRegenerateAllowed: boolean;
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
  /** 成长弧线：起点 / 转折 / 终点，提示词与演示数据都产出该字段 */
  growth_arc?: string[];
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
  /** 本次生成时随机注入的人设取向，仅用于展示与追溯 */
  orientation?: string;
}

export interface VolumeItem {
  volumeIndex: number;
  title: string;
  theme: string;
  cliffhanger?: string;
  plannedChapters: number;
  /** 逐章任务，键为章号；后端 GET /books/:id 返回明细供蓝图编辑 */
  chapterPlan?: Record<string, string>;
  status: string;
  /** 蓝图来源：llm | demo | manual | fallback | unknown */
  blueprintSource?: string;
  /** 最近一次蓝图生成失败原因（旧计划仍保留） */
  blueprintError?: string | null;
}

export interface ChapterItem {
  id: string;
  chapterIndex: number;
  volumeIndex: number;
  title: string;
  status: ChapterStatus;
  wordCount: number;
  rounds: number;
  aiGenerated?: boolean;
  aiLabelVersion?: string | null;
  aiModel?: string | null;
  updatedAt: string;
}

export type StoryEdgeType = 'causal' | 'time' | 'foreshadow' | 'subplot';
export type StoryHookKind = 'information' | 'threat' | 'decision' | 'reversal';

export interface StoryHook {
  intensity: 1 | 2;
  kind: StoryHookKind;
  note: string;
  tied_to: string;
}

export interface StoryRelationship {
  characters: string[];
  from: string;
  to: string;
}

/** 故事进度画布节点；没有 chapter_beats 的旧卷只有 task/status。 */
export interface StoryNode {
  chapterIndex: number;
  chapterId: string | null;
  volumeIndex: number;
  title: string;
  status: ChapterStatus;
  wordCount: number;
  task: string;
  goal: string;
  endingMode: string | null;
  endingNote: string | null;
  relationship: StoryRelationship | null;
  characters: string[];
  clues: string[];
  scenes: string[];
  hook: StoryHook | null;
  conflictLevel: number | null;
  structured: boolean;
  hasChapter: boolean;
  updatedAt: string | null;
}

export interface StoryEdge {
  id: string;
  source: number;
  target: number;
  type: StoryEdgeType;
  label?: string;
}

export interface StoryGraphLayout {
  version: 1;
  positions: Record<string, { x: number; y: number }>;
  edges: StoryEdge[];
}

export interface StoryGraphResponse {
  book: { id: string; title: string; totalChapters: number; volumeSize: number; updatedAt: string };
  volumes: Array<{ volumeIndex: number; title: string; theme: string; plannedChapters: number }>;
  nodes: StoryNode[];
  graph: StoryGraphLayout;
  stats: { total: number; generated: number; needsReview: number; approved: number; planned: number; words: number };
}

export interface StoryCheckIssue {
  severity: 'P0' | 'P1' | 'P2';
  chapter: number | null;
  type: 'causal' | 'character' | 'clue' | 'hook' | 'pacing';
  problem: string;
  suggestion: string;
}

export interface StoryCheckResponse {
  ok: true;
  aiAvailable: boolean;
  score: number;
  summary: string;
  issues: StoryCheckIssue[];
}

/** AI 标识：导出、页面与 API 共用同一版本化文案 */
export interface AiDisclosure {
  version: string;
  model: string;
  generatedAt: string;
  explicit: string;
  machine: string;
}

/** 机器可读的任务失败码：前端据此给出可操作提示，而不是展示上游报文 */
export type JobErrorCode =
  | 'llm_auth'
  | 'llm_rate_limit'
  | 'llm_timeout'
  | 'llm_upstream'
  | 'llm_empty'
  | 'llm_budget'
  | 'llm_truncated'
  | 'llm_blocked'
  | 'llm_cancelled'
  | 'llm_unknown'
  | 'canon_invalid'
  | 'book_missing'
  | 'canon_ready'
  | 'interrupted'
  | 'moderation_blocked'
  | 'blueprint_failed'
  | 'blueprint_incomplete'
  | 'volume_has_chapters'
  | 'cancelled';

export interface CanonJobView {
  id: string;
  type: 'canon';
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';
  stage: string;
  message: string;
  errorCode: JobErrorCode | null;
  updatedAt: string;
}

/** 建书幂等返回：reused=true 表示命中同一 clientToken 的既有书 */
export interface CreateBookResult {
  id: string;
  status: string;
  reused: boolean;
}

export interface PlanBookResult {
  jobId: string;
  reused: boolean;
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
  /** 文风预设 id（见 lib/stylePresets.ts） */
  stylePreset: string;
  /** Writing Profile Engine 画像；null 表示旧书 legacy */
  writingProfile?: WritingProfile | null;
  /** 无画像的老书由服务端给出的推荐画像（与 resolver 默认一致），用于编辑弹窗预填 */
  writingProfileRecommendation?: WritingProfile | null;
  writingProfileVersion?: string | null;
  writingProfileHash?: string | null;
  writingProfileSource?: string | null;
  /** 书级策略：记忆窗口 / 群像配比 / 审稿尺度（服务端始终返回补齐后的完整对象） */
  policies: BookPolicies;
  canon: Canon | null;
  /** 模型产出但不合格、被保留下来供人工修补的半成品（canon_json 仍为空时才有值） */
  canonDraft: Canon | null;
  /** 最近一次设定卡任务：刷新后据此恢复运行中/失败状态 */
  canonJob: CanonJobView | null;
  /** AI 标识：页面与导出共用 */
  aiDisclosure?: AiDisclosure;
  volumes: VolumeItem[];
  chapters: ChapterItem[];
  progress: { chapters: number; needsReview: number; words: number };
  quota: BookQuota;
  updatedAt: string;
}

export interface BookPolicies {
  memory: {
    /** 注入最近几章摘要；0 = 不注入 */
    recentChapters: number;
  };
  cast: {
    /** 每章固定注入的主角团人数 1-6 */
    always: number;
    /** 轮换席位 0-4 */
    rotate: number;
    /** 每隔几章把轮换位换成反派；0 = 从不注入反派 */
    rotateVillainEvery: number;
  };
  review: {
    /** 审稿尺度 id（见 lib/reviewTones.ts） */
    tone: string;
  };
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
  /** 本次 QC 是否按第一人称画像放宽了「引号外我」硬门 */
  allowFirstPerson?: boolean;
}

export interface ReviewIssue {
  severity: 'P0' | 'P1' | 'P2';
  location?: string;
  problem?: string;
  suggestion?: string;
}

export interface GenreReviewDimensionResult {
  key: string;
  score: number;
  weight: number;
  reason: string;
}

export interface GenreReviewIssueResult {
  category: string;
  severity: 'P0' | 'P1' | 'P2';
  description: string;
  suggestion: string;
}

export interface GenreReviewResult {
  genreMatchScore: number;
  styleConsistencyScore: number;
  narrativeScore: number;
  readerEngagementScore: number;
  dimensions: GenreReviewDimensionResult[];
  genreIssues: GenreReviewIssueResult[];
}

export interface ReviewReport {
  verdict?: string;
  dimensions?: Record<string, number>;
  issues?: ReviewIssue[];
  overall?: string;
  rounds?: number;
  genreReview?: GenreReviewResult | null;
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
  /** 正文改过但摘要尚未重算完成；true 时后续生成可能读到旧记忆 */
  summaryStale: boolean;
  status: ChapterStatus;
  rounds: number;
  humanEdited: boolean;
  aiGenerated?: boolean;
  aiLabelVersion?: string | null;
  aiModel?: string | null;
  qc: QcReport | null;
  review: ReviewReport | null;
  /** 本章生成时固定的创作画像快照；旧书/legacy 为 null */
  writingProfile?: WritingProfile | null;
  metrics: ProseMetrics | null;
  /** 人工打回原因；空字符串表示没有待处理意见 */
  reviewNote: string;
  /** 生成追溯：本章提示词段指纹（无覆盖时为固定值） */
  promptHash?: string | null;
  /** 本章生效的提示词段覆盖：key → { version, sha256 } */
  promptVersions?: Record<string, { version: number; sha256: string }> | null;
  /** 本章实际注入了哪些记忆（不含正文，无隐私面） */
  memory?: ChapterMemory | null;
  updatedAt: string;
}

/** 记忆注入痕迹：由生成侧写入，供作者查看"这章参考了什么" */
export interface ChapterMemory {
  volumeSummaries: number;
  recentChapters: number;
  characterStates?: number;
  chars: {
    canon: number;
    cast: number;
    previous: number;
    volumeSummaries: number;
    characterStates?: number;
    outline: number;
    redline: number;
  };
}

export interface VersionItem {
  version_no: number;
  source: string;
  word_count: number;
  note: string;
  created_at: string;
}

export interface JobFailure {
  chapterIndex: number | null;
  message: string;
  at: string;
  /** 机器可读失败分类，用于展示可操作提示 */
  code?: string | null;
}

export interface Job {
  id: string;
  bookId: string;
  /** canon / volume / chapter */
  type: string;
  volumeIndex: number;
  chapterIndex?: number | null;
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';
  total: number;
  completed: number;
  failed: number;
  stage: string;
  message: string;
  error: string | null;
  errorCode: JobErrorCode | null;
  /** 失败章节明细：哪一章、什么原因 */
  failures: JobFailure[];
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
  /** 站内跳转地址；只接受 /app/ 开头 */
  link?: string | null;
  read: number;
  created_at: string;
}

/** 全书记忆总览（GET /books/:id/memory）：只含摘要相关字段，不含正文。 */
export interface BookMemoryChapter {
  id: string;
  chapterIndex: number;
  volumeIndex: number;
  title: string;
  summary: string;
  summaryStale: boolean;
  updatedAt: string;
}

export interface BookMemory {
  bookId: string;
  title: string;
  totalChapters: number;
  volumeSize: number;
  totals: { chapters: number; stale: number; empty: number };
  chapters: BookMemoryChapter[];
}

/** Writing Profile Engine 前端镜像类型（与 packages/engine/src/writing-profile.ts 对齐）。 */
export interface WritingProfile {
  schemaVersion: number;
  genre: { primary: string; subgenre: string };
  worldMechanism: 'realistic' | 'speculative' | 'system';
  market: {
    platform: string;
    targetAudience: string;
    coreSellingPoints: string[];
    readerExpectations: string[];
  };
  narrative: {
    pov: string;
    focalization: string;
    voice: string;
    tone: string;
    pacing: string;
    dialogueDensity: string;
    descriptionDensity: string;
  };
  storyEngine: {
    primaryDrive: string;
    conflictSources: string[];
    rewardMechanisms: string[];
    progressionRules: string[];
  };
  ending: {
    preferredTypes: string[];
    hookIntensity: string;
    allowNaturalEnding: boolean;
    allowQuestionEnding: boolean;
    allowEllipsisEnding: boolean;
    allowNewDeviceHook: boolean;
  };
  profileVersion: string;
}

export interface WritingProfileSelection {
  primary: string;
  subgenre?: string;
  platform?: string;
  pov?: string;
  voice?: string;
  pacing?: string;
  storyDrive?: string;
  hookIntensity?: string;
  targetAudience?: string;
  coreSellingPoints?: string[];
  source?: 'user' | 'recommended';
}

export interface WritingProfileOptions {
  schemaVersion: number;
  profileVersion: string;
  genres: Array<{
    id: string;
    label: string;
    description: string;
    defaultVoice: string;
    defaultPacing: string;
    defaultDrive: string;
    defaultHookIntensity: string;
    worldMechanism: string;
    subgenres: Array<{ id: string; label: string; description: string }>;
  }>;
  povs: Array<{ id: string; label: string; hint: string }>;
  voices: Array<{ id: string; label: string; hint: string }>;
  pacings: Array<{ id: string; label: string; hint: string }>;
  storyDrives: Array<{ id: string; label: string; hint: string }>;
}

export interface CommercialReview {
  id: string;
  reviewType: string;
  reviewScope: string;
  rubricVersion: string;
  score: number;
  summary?: string;
  scores: Record<string, number>;
  issues: Array<{ dimension?: string; severity: string; problem?: string; suggestion?: string }>;
  model?: string | null;
  createdAt: string;
}

export interface SubmissionRecord {
  id: string;
  bookId: string;
  platform: string;
  submittedAt: string | null;
  reviewStatus: 'pending' | 'reviewing' | 'rejected' | 'signed';
  editorScore: number | null;
  rejectReason: string | null;
  signedAt: string | null;
  contractStatus: 'none' | 'reviewing' | 'signed';
  createdAt: string;
  updatedAt: string;
}

export interface ProfileHistoryItem {
  id: string;
  action: string;
  before: WritingProfile | null;
  after: WritingProfile | null;
  actor: string;
  note: string;
  createdAt: string;
}
