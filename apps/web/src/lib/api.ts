import type {
  BillingOrder, BillingPlansResponse, BookDetail, BookMemory, BookSummary, BookUsage, ChapterDetail,
  CreateBookResult, Job, LlmProvider, MeUsage, MetricsResponse, Notification, PaidPlanId, PlanBookResult,
  ProviderModelsResponse, StoryCheckResponse, StoryGraphLayout, StoryGraphResponse, User, VersionItem,
  WritingProfile, WritingProfileOptions, WritingProfileSelection,
  CommercialReview, SubmissionRecord, ProfileHistoryItem,
} from './types';

export class ApiError extends Error {
  status: number;
  /** 服务端错误码，如 canon_ready / canon_running / plan_limit */
  code?: string;
  /** 字段级校验错误，用于行内定位 */
  fields?: Array<{ path: string; message: string }>;

  constructor(status: number, message: string, code?: string, fields?: Array<{ path: string; message: string }>) {
    super(message);
    this.status = status;
    this.code = code;
    this.fields = fields;
  }
}

/**
 * 统一的错误文案：HTTP 错误用服务端 message，其余（网络/未知）用中文兜底。
 * 避免把 "Failed to fetch" 这类英文原文直接渲染给作者。
 */
export function errorText(caught: unknown, fallback: string): string {
  if (caught instanceof ApiError && caught.message) return caught.message;
  return fallback;
}

/** 请求超时：断网或休眠唤醒后不让页面无限停在加载态。长任务可单独覆盖。 */
const REQUEST_TIMEOUT_MS = 20_000;
const BLUEPRINT_TIMEOUT_MS = 420_000;
const PLAN_TIMEOUT_MS = 300_000;
const LONG_RUN_TIMEOUT_MS = 180_000;

interface RequestOptions extends RequestInit {
  /** 覆盖本次请求的超时；蓝图等同步长任务需要更长时间 */
  timeoutMs?: number;
}

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { timeoutMs = REQUEST_TIMEOUT_MS, ...init } = options;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      credentials: 'include',
      headers: { 'Content-Type': 'application/json', ...(init.headers ?? {}) },
      ...init,
      signal: init.signal ?? controller.signal,
    });
  } catch (caught) {
    // 网络层失败统一成 ApiError(status=0)，调用方的三态与文案不用各自特判
    const aborted = (caught as Error)?.name === 'AbortError';
    throw new ApiError(0, aborted ? '请求超时，请检查网络后重试' : '网络连接失败，请检查网络后重试');
  } finally {
    clearTimeout(timer);
  }
  const isJson = response.headers.get('content-type')?.includes('application/json');
  const payload = isJson ? await response.json() : await response.text();
  if (!response.ok) {
    const body = typeof payload === 'object' && payload
      ? payload as { message?: string; error?: string; fields?: Array<{ path: string; message: string }> }
      : null;
    throw new ApiError(
      response.status,
      String(body?.message ?? body?.error ?? '请求失败'),
      body?.error,
      body?.fields,
    );
  }
  return payload as T;
}

export const api = {
  me: () => request<User>('/auth/me'),
  meUsage: () => request<MeUsage>('/me/usage'),
  bookUsage: (id: string) => request<BookUsage>(`/books/${id}/usage`),
  storyGraph: (id: string) => request<StoryGraphResponse>(`/books/${id}/story-graph`),
  saveStoryGraph: (id: string, graph: StoryGraphLayout) =>
    request<{ ok: boolean; graph: StoryGraphLayout }>(`/books/${id}/story-graph`, {
      method: 'PUT',
      body: JSON.stringify(graph),
    }),
  checkStoryGraph: (id: string, volumeIndex?: number) =>
    request<StoryCheckResponse>(`/books/${id}/story-graph/check`, {
      method: 'POST',
      body: JSON.stringify(volumeIndex ? { volumeIndex } : {}),
      timeoutMs: LONG_RUN_TIMEOUT_MS,
    }),
  regenerateBlueprint: (bookId: string, volumeIndex: number) =>
    request<{ ok: boolean; volume: { blueprintSource: string; chapterPlan: Record<string, string> } }>(
      `/books/${bookId}/volumes/${volumeIndex}/blueprint`,
      { method: 'POST', timeoutMs: BLUEPRINT_TIMEOUT_MS },
    ),
  login: (email: string, password: string) =>
    request<User>('/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) }),
  register: (email: string, password: string, name: string, phone: string, termsAccepted = true) =>
    request<User>('/auth/register', {
      method: 'POST',
      body: JSON.stringify({ email, password, name, phone, termsAccepted }),
    }),
  logout: () => request<{ ok: boolean }>('/auth/logout', { method: 'POST' }),

  saveKey: (input: { key?: string; provider?: string; model?: string }) =>
    request<{ keyMasked: string; provider: string; model: string; keyRotated: boolean }>(
      '/credentials',
      { method: 'PUT', body: JSON.stringify(input) },
    ),
  providers: () => request<{ providers: LlmProvider[] }>('/credentials/providers'),
  providerModels: (input: { provider?: string; key?: string }) =>
    request<ProviderModelsResponse>('/credentials/models', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  testKey: () => request<{ ok: boolean; latencyMs: number; provider: string; providerLabel: string; model: string }>(
    '/credentials/test', { method: 'POST' },
  ),
  revokeKey: () => request<{ ok: boolean }>('/credentials', { method: 'DELETE' }),

  books: () => request<BookSummary[]>('/books'),
  book: (id: string) => request<BookDetail>(`/books/${id}`),
  profileOptions: () => request<WritingProfileOptions>('/profiles/options'),
  updateBookProfile: (id: string, writingProfile: WritingProfileSelection) =>
    request<{
      ok: boolean;
      writingProfile: WritingProfile;
      writingProfileVersion: string;
      writingProfileHash: string;
      writingProfileSource: string;
    }>(`/books/${id}/profile`, {
      method: 'PATCH',
      body: JSON.stringify({ writingProfile }),
    }),
  profileHistory: (id: string) =>
    request<{ items: ProfileHistoryItem[] }>(`/books/${id}/profile-history`),
  commercialReviews: (id: string) =>
    request<{ items: CommercialReview[] }>(`/books/${id}/commercial-reviews`),
  createCommercialReview: (id: string, reviewScope: 'opening' = 'opening') =>
    request<CommercialReview & { ok?: boolean }>(`/books/${id}/commercial-reviews`, {
      method: 'POST',
      body: JSON.stringify({ reviewScope }),
      // 后端 callLlm 的 timeoutMs 是 120s，前端用默认 20s 会先超时；给足余量。
      timeoutMs: 180_000,
    }),
  submissions: (id: string) =>
    request<{ items: SubmissionRecord[] }>(`/books/${id}/submissions`),
  createSubmission: (id: string, payload: {
    platform: string; reviewStatus?: string; contractStatus?: string;
    editorScore?: number | null; rejectReason?: string; submittedAt?: string; signedAt?: string;
  }) =>
    request<{ ok: boolean; id: string }>(`/books/${id}/submissions`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateSubmission: (id: string, submissionId: string, payload: {
    platform?: string; reviewStatus?: string; contractStatus?: string;
    editorScore?: number | null; rejectReason?: string; submittedAt?: string; signedAt?: string;
  }) =>
    request<{ ok: boolean; id: string }>(`/books/${id}/submissions/${submissionId}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  createBook: (input: Record<string, unknown>) =>
    request<CreateBookResult>('/books', { method: 'POST', body: JSON.stringify(input) }),
  // 异步：只入队并返回任务 ID，前端订阅 /jobs/:id/events（断线自动轮询兜底）
  planBook: (id: string) => request<PlanBookResult>(`/books/${id}/plan`, { method: 'POST', timeoutMs: PLAN_TIMEOUT_MS }),
  // canon 生成前允许回改建书字段；生成后后端只接受 title
  updateBook: (id: string, input: Record<string, unknown>) =>
    request<{ ok: boolean; book: Record<string, unknown> }>(`/books/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    }),
  generate: (id: string, volumeIndex: number) =>
    request<{ jobId: string; plannedChapters: number; truncated: boolean; remainingToday: number | null }>(
      `/books/${id}/generate`,
      { method: 'POST', body: JSON.stringify({ volumeIndex }) },
    ),
  // 免费版逐章生成：每次只生成「下一章」，受每日额度约束
  generateNext: (id: string) =>
    request<{ jobId: string; chapterIndex: number; remainingToday: number | null }>(
      `/books/${id}/generate-next`,
      { method: 'POST' },
    ),
  deleteBook: (id: string) => request<{ ok: boolean }>(`/books/${id}`, { method: 'DELETE' }),
  metrics: (id: string) => request<MetricsResponse>(`/books/${id}/metrics`),
  bookMemory: (id: string) => request<BookMemory>(`/books/${id}/memory`),

  chapter: (id: string) => request<ChapterDetail>(`/chapters/${id}`),
  // updatedAt 是乐观锁基线：不传表示强制覆盖，传了但服务端已变化会返回 409
  saveChapter: (id: string, content: string, note?: string, updatedAt?: string) =>
    request<{
      ok: boolean;
      wordCount: number;
      updatedAt: string;
      summaryStale: boolean;
      qc: ChapterDetail['qc'];
      metrics: ChapterDetail['metrics'];
    }>(`/chapters/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ content, note, updatedAt }),
    }),
  refreshSummary: (id: string) =>
    request<{ ok: boolean; summary: string; summaryStale: boolean }>(`/chapters/${id}/summary`, { method: 'POST' }),
  /** 人工编辑摘要：带 updatedAt 基线做乐观锁，冲突返回 409。 */
  updateSummary: (id: string, summary: string, updatedAt?: string) =>
    request<{ ok: boolean; summary: string; summaryStale: boolean; updatedAt: string }>(`/chapters/${id}/summary`, {
      method: 'PATCH',
      body: JSON.stringify({ summary, ...(updatedAt ? { updatedAt } : {}) }),
    }),
  versions: (id: string) => request<VersionItem[]>(`/chapters/${id}/versions`),
  version: (id: string, no: number) =>
    request<{ version_no: number; content: string }>(`/chapters/${id}/versions/${no}`),
  rollback: (id: string, versionNo: number) =>
    request<{ ok: boolean; content: string; updatedAt: string; summaryStale: boolean }>(`/chapters/${id}/rollback`, {
      method: 'POST',
      body: JSON.stringify({ versionNo }),
    }),
  rewrite: (id: string, selection: string, instruction: string) =>
    request<{ text: string; mock: boolean }>(`/chapters/${id}/rewrite`, { method: 'POST', body: JSON.stringify({ selection, instruction }), timeoutMs: LONG_RUN_TIMEOUT_MS }),
  approve: (id: string) => request<{ ok: boolean }>(`/chapters/${id}/approve`, { method: 'POST' }),
  rejectChapter: (id: string, reason: string) =>
    request<{ ok: boolean; status: 'needs_review'; reviewNote: string }>(`/chapters/${id}/reject`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),
  feedback: (id: string, verdict: 'useful' | 'useless', reason = '') =>
    request<{ ok: boolean }>(`/chapters/${id}/feedback`, { method: 'POST', body: JSON.stringify({ verdict, reason }) }),

  job: (id: string) => request<Job>(`/jobs/${id}`),
  cancelJob: (id: string) => request<{ ok: boolean; status: string }>(`/jobs/${id}/cancel`, { method: 'POST' }),
  jobs: (bookId: string) => request<Job[]>(`/jobs?bookId=${encodeURIComponent(bookId)}`),
  notifications: () => request<Notification[]>('/me/notifications'),
  readNotifications: () => request<{ ok: boolean }>('/me/notifications/read', { method: 'POST' }),
  readNotification: (id: string) =>
    request<{ ok: boolean }>(`/me/notifications/${id}/read`, { method: 'POST' }),

  // 章节运维：删除与单章重新生成（重新生成是异步任务，用 jobId 轮询或 SSE）
  deleteChapter: (id: string) => request<{ ok: boolean }>(`/chapters/${id}`, { method: 'DELETE' }),
  regenerateChapter: (id: string) => request<{ jobId: string }>(`/chapters/${id}/regenerate`, { method: 'POST' }),

  // 设定卡与卷蓝图编辑：只影响后续生成，不回溯改写已生成章节
  updateCanon: (bookId: string, canon: Record<string, unknown>) =>
    request<{ ok: boolean; canon: Record<string, unknown> }>(`/books/${bookId}/canon`, {
      method: 'PATCH',
      body: JSON.stringify({ canon }),
    }),
  updateVolumePlan: (
    bookId: string,
    volumeIndex: number,
    input: { title?: string; theme?: string; cliffhanger?: string; chapterPlan?: Record<string, string> },
  ) => request<{ ok: boolean }>(`/books/${bookId}/volumes/${volumeIndex}`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  }),

  // 账号生命周期：邮箱验证、密码重置、数据导出与注销
  verifyEmail: (token: string) =>
    request<{ ok: boolean }>('/auth/verify-email', { method: 'POST', body: JSON.stringify({ token }) }),
  resendVerification: () =>
    request<{ ok: boolean; alreadyVerified?: boolean }>('/me/verification-email', { method: 'POST' }),
  updatePreferences: (input: { emailNotifyJobs: boolean }) =>
    request<{ ok: boolean; emailNotifyJobs: boolean }>('/me/preferences', {
      method: 'PATCH',
      body: JSON.stringify(input),
    }),
  forgotPassword: (email: string) =>
    request<{ ok: boolean }>('/auth/forgot-password', { method: 'POST', body: JSON.stringify({ email }) }),
  resetPassword: (token: string, password: string) =>
    request<{ ok: boolean }>('/auth/reset-password', { method: 'POST', body: JSON.stringify({ token, password }) }),
  deleteAccount: (password: string) =>
    request<{ ok: boolean }>('/me', { method: 'DELETE', body: JSON.stringify({ password }) }),
  acceptTerms: () => request<{ ok: boolean; termsAcceptedAt: string }>('/me/accept-terms', { method: 'POST' }),

  // 订阅与支付：金额由服务端价目表决定，前端只提交方案与月数
  billingPlans: () => request<BillingPlansResponse>('/billing/plans'),
  billingOrders: () => request<BillingOrder[]>('/billing/orders'),
  billingOrder: (id: string) => request<BillingOrder>(`/billing/orders/${id}`),
  createBillingOrder: (plan: PaidPlanId, months: number) =>
    request<{ order: BillingOrder }>('/billing/orders', {
      method: 'POST',
      body: JSON.stringify({ plan, months }),
    }),
  /** 仅本地/测试环境可用；生产环境返回 404 */
  mockPayOrder: (id: string) =>
    request<{ ok: boolean; already: boolean; planExpiresAt: string | null }>(`/billing/orders/${id}/mock-pay`, {
      method: 'POST',
    }),
};

/** 全量数据导出是浏览器下载，不能走 fetch 解析，直接给浏览器跳转地址。 */
export const accountExportUrl = '/api/me/export';

export const exportUrl = (bookId: string, format: 'txt' | 'docx' = 'txt') =>
  `/api/books/${bookId}/export?format=${format}`;

/**
 * 导出走 fetch 而不是直接跳转：服务端 413/429 返回 JSON，
 * 裸链会把错误 JSON 当成文件打开，用户看不到可读提示。
 */
export async function downloadBookExport(
  bookId: string,
  format: 'txt' | 'docx',
  fallbackTitle: string,
): Promise<void> {
  const response = await fetch(exportUrl(bookId, format), { credentials: 'include' });
  if (!response.ok) {
    let message = '导出失败，请稍后重试';
    try {
      const payload = await response.json() as { message?: string; error?: string };
      message = payload.message ?? payload.error ?? message;
    } catch {
      // 非 JSON 错误时保留通用文案
    }
    throw new ApiError(response.status, message);
  }
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${(fallbackTitle || 'novel').replace(/[\\/:*?"<>|]/g, '_')}.${format}`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  // 延迟释放，避免部分浏览器在下载启动前失效
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * 批量导出（工作室档）：多本打包成一个 zip。
 * 与单本导出同样是 fetch 而不是裸链——403（非工作室档）与 413（超出体积）返回 JSON，
 * 裸链会把错误 JSON 当成文件下载，用户看不到可读提示。
 */
export async function downloadBooksBatch(
  format: 'txt' | 'docx',
  bookIds?: string[],
): Promise<void> {
  const response = await fetch('/api/books/export-batch', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(bookIds && bookIds.length > 0 ? { format, bookIds } : { format }),
  });
  if (!response.ok) {
    let message = '批量导出失败，请稍后重试';
    try {
      const payload = await response.json() as { message?: string; error?: string };
      message = payload.message ?? payload.error ?? message;
    } catch {
      // 非 JSON 错误时保留通用文案
    }
    throw new ApiError(response.status, message);
  }
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = '墨阑-批量导出.zip';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
