/**
 * 端到端冒烟：登录 → 书架 → 章节保存/版本/回滚 → 导出 → 卷生成 → 幂等重触发 → SSE。
 * 用法：node scripts/smoke.mjs（需 API 已启动，默认 http://localhost:8787）
 */
const BASE = process.env.BASE_URL ?? 'http://localhost:8787';
let cookie = '';
const results = [];

const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` · ${detail}` : ''}`);
  if (!ok) process.exitCode = 1;
};

async function call(path, options = {}) {
  const response = await fetch(`${BASE}/api${path}`, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...(options.headers ?? {}) },
  });
  const setCookie = response.headers.getSetCookie?.() ?? [];
  if (setCookie.length) cookie = setCookie[0].split(';')[0];
  const type = response.headers.get('content-type') ?? '';
  const body = type.includes('application/json') ? await response.json() : await response.text();
  return { status: response.status, body };
}

const login = await call('/auth/login', {
  method: 'POST',
  body: JSON.stringify({ email: 'demo@molan.app', password: 'demo1234' }),
});
check('登录', login.status === 200, login.body.name);

const me = await call('/auth/me');
check('会话与 Key 状态', me.status === 200 && me.body.hasKey === false, '演示模式');

const books = await call('/books');
check('书架', books.status === 200 && books.body.length > 0, `${books.body.length} 本`);
const bookId = books.body[0].id;

const detail = await call(`/books/${bookId}`);
check('书籍详情', detail.status === 200 && detail.body.chapters.length >= 5, `${detail.body.chapters.length} 章`);

const target = detail.body.chapters.find((chapter) => chapter.chapterIndex === 6) ?? detail.body.chapters[0];
const chapter = await call(`/chapters/${target.id}`);
check('章节读取', chapter.status === 200 && chapter.body.content.length > 500);

const edited = `${chapter.body.content}\n\n【人工补写】他停下脚步，回头看了一眼楼道。`;
const saved = await call(`/chapters/${target.id}`, { method: 'PATCH', body: JSON.stringify({ content: edited, note: '冒烟测试补写' }) });
check('人工保存', saved.status === 200, `${saved.body.wordCount} 字`);

const versions = await call(`/chapters/${target.id}/versions`);
check('版本链', versions.status === 200 && versions.body.length >= 2, `${versions.body.length} 个版本`);

const rollback = await call(`/chapters/${target.id}/rollback`, { method: 'POST', body: JSON.stringify({ versionNo: 1 }) });
check('回滚', rollback.status === 200 && rollback.body.content.length > 500);

const exported = await call(`/books/${bookId}/export`);
check('导出 TXT', exported.status === 200 && String(exported.body).includes('第1章'), `${String(exported.body).length} 字符`);

// 选一个尚未生成过的卷，保证脚本可重复执行
const totalVolumes = Math.ceil(detail.body.totalChapters / detail.body.volumeSize);
const usedVolumes = new Set(detail.body.chapters.map((chapter) => chapter.volumeIndex));
const targetVolume = Array.from({ length: totalVolumes }, (_, i) => i + 1).find((v) => !usedVolumes.has(v)) ?? 1;

const job = await call(`/books/${bookId}/generate`, { method: 'POST', body: JSON.stringify({ volumeIndex: targetVolume }) });
check(`触发第 ${targetVolume} 卷`, job.status === 202 && Boolean(job.body.jobId));

let snapshot = null;
for (let i = 0; i < 40; i += 1) {
  const poll = await call(`/jobs/${job.body.jobId}`);
  snapshot = poll.body;
  if (snapshot.status === 'succeeded' || snapshot.status === 'failed') break;
  await new Promise((resolve) => setTimeout(resolve, 500));
}
check('卷任务完成', snapshot?.status === 'succeeded' && snapshot.completed === snapshot.total && snapshot.failed === 0, `${snapshot?.completed}/${snapshot?.total} failed=${snapshot?.failed}`);

const again = await call(`/books/${bookId}/generate`, { method: 'POST', body: JSON.stringify({ volumeIndex: targetVolume }) });
let againJob = await call(`/jobs/${again.body.jobId}`);
// 上一轮若被当日额度截断，本次触发会补齐剩余章节：等到终态再断言「不重复写入章节」
for (let i = 0; i < 40 && againJob.body.status !== 'succeeded' && againJob.body.status !== 'failed'; i += 1) {
  await new Promise((resolve) => setTimeout(resolve, 500));
  againJob = await call(`/jobs/${again.body.jobId}`);
}
const chapterIndexes = (await call(`/books/${bookId}`)).body.chapters.map((item) => item.chapterIndex);
check('重复触发不产生重复章节', againJob.body.status === 'succeeded' && chapterIndexes.length === new Set(chapterIndexes).size, `共 ${chapterIndexes.length} 章`);

const badJson = await fetch(`${BASE}/api/books`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Cookie: cookie },
  body: '{"title":',
});
check('非法 JSON 返回 4xx', badJson.status === 400, String(badJson.status));

const controller = new AbortController();
const stream = await fetch(`${BASE}/api/jobs/${job.body.jobId}/events`, { headers: { Cookie: cookie }, signal: controller.signal });
const reader = stream.body.getReader();
const chunk = await reader.read();
controller.abort();
check('SSE 首帧', stream.status === 200 && new TextDecoder().decode(chunk.value).includes('data:'), 'text/event-stream');

console.log(`\n${results.filter((item) => item.ok).length}/${results.length} 通过`);
