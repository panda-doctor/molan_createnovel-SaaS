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
  register: (email: string, password: string, name: string) =>
    request<User>('/auth/register', { method: 'POST', body: JSON.stringify({ email, password, name }) }),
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
    request<{ jobId: string }>(`/books/${id}/generate`, { method: 'POST', body: JSON.stringify({ volumeIndex }) }),
  deleteBook: (id: string) => request<{ ok: boolean }>(`/books/${id}`, { method: 'DELETE' }),
  metrics: (id: string) => request<MetricsResponse>(`/books/${id}/metrics`),

  chapter: (id: string) => request<ChapterDetail>(`/chapters/${id}`),
  saveChapter: (id: string, content: string, note?: string) =>
    request<{ ok: boolean; wordCount: number }>(`/chapters/${id}`, { method: 'PATCH', body: JSON.stringify({ content, note }) }),
  versions: (id: string) => request<VersionItem[]>(`/chapters/${id}/versions`),
  version: (id: string, no: number) =>
    request<{ version_no: number; content: string }>(`/chapters/${id}/versions/${no}`),
  rollback: (id: string, versionNo: number) =>
    request<{ ok: boolean; content: string }>(`/chapters/${id}/rollback`, { method: 'POST', body: JSON.stringify({ versionNo }) }),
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
};

export const exportUrl = (bookId: string) => `/api/books/${bookId}/export`;
