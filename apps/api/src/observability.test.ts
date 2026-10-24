import { describe, expect, it } from 'vitest';
import { scrubEvent } from './observability';

/** Sentry 脱敏：请求体、Cookie、Header、prompt 与超长文本不得上报。 */
describe('scrubEvent', () => {
  it('剥离请求体、Cookie、Header 与 query', () => {
    const event = {
      request: {
        data: { topic: '完整正文' },
        cookies: { session: 'abc' },
        headers: { authorization: 'Bearer x' },
        query_string: 'token=abc',
        url: 'https://example.com/app',
      },
    };
    const result = scrubEvent(event) as typeof event;
    expect(result.request.data).toBeUndefined();
    expect(result.request.cookies).toBeUndefined();
    expect(result.request.headers).toBeUndefined();
    expect(result.request.query_string).toBeUndefined();
    expect(result.request.url).toContain('example.com');
  });

  it('extra 中的敏感字段与超长文本被处理', () => {
    const event = {
      extra: {
        prompt: '完整提示词',
        content: '章节正文',
        note: 'x'.repeat(900),
        count: 3,
      },
    };
    const result = scrubEvent(event) as typeof event;
    expect(result.extra.prompt).toBe('[redacted]');
    expect(result.extra.content).toBe('[redacted]');
    expect(String(result.extra.note).length).toBeLessThanOrEqual(201);
    expect(result.extra.count).toBe(3);
  });

  it('面包屑中的 prompt 与 token 被过滤', () => {
    const event = {
      breadcrumbs: [
        { message: 'click', data: { prompt: '秘密' } },
        { message: 'fetch', data: { url: '/api/books' } },
        { message: 'auth', data: { token: 'abc' } },
      ],
    };
    const result = scrubEvent(event) as typeof event;
    expect(result.breadcrumbs).toHaveLength(1);
    expect(result.breadcrumbs[0].message).toBe('fetch');
  });
});
