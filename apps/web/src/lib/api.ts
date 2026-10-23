import type {
  BookDetail, BookSummary, ChapterDetail, Canon, Job, MetricsResponse, Notification, User, VersionItem,
} from './types';

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(`/api${path}`, {
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', ...(options.headers ?? {}) },
    ...options,
  });
  const isJson = response.headers.get('content-type')?.includes('application/json');
  const payload = isJson ? await response.json() : await response.text();
  if (!response.ok) {
    const message = typeof payload === 'object' && payload ? (payload.message ?? payload.error) : '请求失败';
    throw new ApiError(response.status, String(message));
  }
  return payload as T;
}

export const api = {
  me: () => request<User>('/auth/me'),
  login: (email: string, password: string) =>
    request<User>('/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) }),
  register: (email: string, password: string, name: string, phone: string) =>
    request<User>('/auth/register', { method: 'POST', body: JSON.stringify({ email, password, name, phone }) }),
  logout: () => request<{ ok: boolean }>('/auth/logout', { method: 'POST' }),

  saveKey: (key: string) => request<{ keyMasked: string }>('/credentials', { method: 'PUT', body: JSON.stringify({ key }) }),
  testKey: () => request<{ ok: boolean; latencyMs: number }>('/credentials/test', { method: 'POST' }),
  revokeKey: () => request<{ ok: boolean }>('/credentials', { method: 'DELETE' }),

  books: () => request<BookSummary[]>('/books'),
  book: (id: string) => request<BookDetail>(`/books/${id}`),
  createBook: (input: Record<string, unknown>) =>
    request<{ id: string }>('/books', { method: 'POST', body: JSON.stringify(input) }),
  planBook: (id: string) => request<{ canon: Canon; totalVolumes: number; mock: boolean }>(`/books/${id}/plan`, { method: 'POST' }),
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

  chapter: (id: string) => request<ChapterDetail>(`/chapters/${id}`),
  // updatedAt 是乐观锁基线：不传表示强制覆盖，传了但服务端已变化会返回 409
  saveChapter: (id: string, content: string, note?: string, updatedAt?: string) =>
    request<{ ok: boolean; wordCount: number; updatedAt: string; summaryStale: boolean }>(`/chapters/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ content, note, updatedAt }),
    }),
  refreshSummary: (id: string) =>
    request<{ ok: boolean; summary: string; summaryStale: boolean }>(`/chapters/${id}/summary`, { method: 'POST' }),
  versions: (id: string) => request<VersionItem[]>(`/chapters/${id}/versions`),
  version: (id: string, no: number) =>
    request<{ version_no: number; content: string }>(`/chapters/${id}/versions/${no}`),
  rollback: (id: string, versionNo: number) =>
    request<{ ok: boolean; content: string; updatedAt: string; summaryStale: boolean }>(`/chapters/${id}/rollback`, {
      method: 'POST',
      body: JSON.stringify({ versionNo }),
    }),
  rewrite: (id: string, selection: string, instruction: string) =>
    request<{ text: string; mock: boolean }>(`/chapters/${id}/rewrite`, { method: 'POST', body: JSON.stringify({ selection, instruction }) }),
  approve: (id: string) => request<{ ok: boolean }>(`/chapters/${id}/approve`, { method: 'POST' }),
  feedback: (id: string, verdict: 'useful' | 'useless', reason = '') =>
    request<{ ok: boolean }>(`/chapters/${id}/feedback`, { method: 'POST', body: JSON.stringify({ verdict, reason }) }),

  job: (id: string) => request<Job>(`/jobs/${id}`),
  notifications: () => request<Notification[]>('/me/notifications'),
  readNotifications: () => request<{ ok: boolean }>('/me/notifications/read', { method: 'POST' }),

  // 公开接口：落地页留资，不需要登录；重复邮箱返回 duplicated 而不是报错
  createLead: (input: { email: string; company?: string; name?: string }) =>
    request<{ ok: boolean; duplicated?: boolean }>('/leads', { method: 'POST', body: JSON.stringify(input) }),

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
  forgotPassword: (email: string) =>
    request<{ ok: boolean }>('/auth/forgot-password', { method: 'POST', body: JSON.stringify({ email }) }),
  resetPassword: (token: string, password: string) =>
    request<{ ok: boolean }>('/auth/reset-password', { method: 'POST', body: JSON.stringify({ token, password }) }),
  deleteAccount: (password: string) =>
    request<{ ok: boolean }>('/me', { method: 'DELETE', body: JSON.stringify({ password }) }),
};

/** 全量数据导出是浏览器下载，不能走 fetch 解析，直接给浏览器跳转地址。 */
export const accountExportUrl = '/api/me/export';

export const exportUrl = (bookId: string) => `/api/books/${bookId}/export`;
