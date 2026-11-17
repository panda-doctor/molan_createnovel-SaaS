import { Router } from 'express';
import { many, one, parseJson } from '../db';
import { requireAuth } from '../auth';
import { cancelJob, jobEvents } from '../generation';

export const jobsRouter = Router();
jobsRouter.use(requireAuth);

interface JobFailure {
  chapterIndex: number | null;
  message: string;
  at: string;
  /** 机器可读失败分类，前端据此给可操作提示 */
  code?: string | null;
}

interface JobRow {
  id: string; book_id: string; type: string; volume_index: number; chapter_index: number | null;
  status: string; total: number; completed: number; failed: number;
  stage: string; message: string; error: string | null; error_code: string | null; failures: string | null;
  created_at: string; updated_at: string;
}

function shape(job: JobRow) {
  return {
    id: job.id,
    bookId: job.book_id,
    // canon / volume / chapter：前端需要区分设定卡任务与正文任务
    type: job.type,
    volumeIndex: job.volume_index,
    chapterIndex: job.chapter_index,
    status: job.status,
    total: job.total,
    completed: job.completed,
    failed: job.failed,
    stage: job.stage,
    message: job.message,
    error: job.error,
    // 机器可读失败分类（llm_auth/llm_rate_limit/canon_invalid/interrupted...）
    errorCode: job.error_code,
    // 失败章节明细：让前端能直接指出"第 N 章为什么失败"
    failures: parseJson<JobFailure[]>(job.failures, []),
    createdAt: job.created_at,
    updatedAt: job.updated_at,
  };
}

jobsRouter.get('/', (req, res) => {
  const bookId = String(req.query.bookId ?? '');
  const rows = bookId
    ? many<JobRow>('SELECT * FROM jobs WHERE user_id = ? AND book_id = ? ORDER BY created_at DESC LIMIT 20', req.user!.id, bookId)
    : many<JobRow>('SELECT * FROM jobs WHERE user_id = ? ORDER BY created_at DESC LIMIT 20', req.user!.id);
  res.json(rows.map(shape));
});

jobsRouter.get('/:id', (req, res) => {
  const job = one<JobRow>('SELECT * FROM jobs WHERE id = ? AND user_id = ?', req.params.id, req.user!.id);
  if (!job) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  res.json(shape(job));
});

/**
 * 取消任务（P3）。
 * - 排队中：从队列移除，立即 cancelled，释放额度；
 * - 运行中：中断在飞请求，立即 cancelled；runner 检测到取消后退出。
 */
jobsRouter.post('/:id/cancel', (req, res) => {
  const outcome = cancelJob(req.params.id, req.user!.id);
  if (outcome === 'not_found') {
    res.status(404).json({ error: 'not_found', message: '任务不存在' });
    return;
  }
  if (outcome === 'finished') {
    res.status(409).json({ error: 'job_finished', message: '任务已结束，无法取消' });
    return;
  }
  res.status(202).json({ ok: true, status: 'cancelled' });
});

/** SSE 进度：先推当前快照，之后订阅内存事件；15s 心跳防代理断连。 */
jobsRouter.get('/:id/events', (req, res) => {
  const jobId = req.params.id;
  const job = one<JobRow>('SELECT * FROM jobs WHERE id = ? AND user_id = ?', jobId, req.user!.id);
  if (!job) {
    res.status(404).json({ error: 'not_found' });
    return;
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write(`data: ${JSON.stringify(shape(job))}\n\n`);

  const listener = (snapshot: JobRow) => {
    if (!snapshot) return;
    res.write(`data: ${JSON.stringify(shape(snapshot))}\n\n`);
    if (snapshot.status === 'succeeded' || snapshot.status === 'failed' || snapshot.status === 'cancelled') {
      setTimeout(() => res.end(), 200);
    }
  };
  jobEvents.on(`job:${jobId}`, listener);

  const heartbeat = setInterval(() => res.write(': ping\n\n'), 15_000);
  req.on('close', () => {
    clearInterval(heartbeat);
    jobEvents.off(`job:${jobId}`, listener);
  });
});
