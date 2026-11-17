import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import type { Job } from '../lib/types';

const POLL_INTERVAL_MS = 3000;

/**
 * 订阅任务进度（SSE），任务结束或组件卸载时自动断开。
 * SSE 断线（代理超时、休眠唤醒）后改为每 3 秒轮询 GET /jobs/:id，避免页面永远停在「生成中」。
 */
export function useJobStream(jobId: string | null): Job | null {
  const [job, setJob] = useState<Job | null>(null);

  useEffect(() => {
    setJob(null);
    if (!jobId) return;

    let closed = false;
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    const source = new EventSource(`/api/jobs/${jobId}/events`, { withCredentials: true });

    const finish = () => {
      closed = true;
      source.close();
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
    };

    const stopIfDone = (snapshot: Job) => {
      if (snapshot.status === 'succeeded' || snapshot.status === 'failed' || snapshot.status === 'cancelled') finish();
    };

    const startPolling = () => {
      if (closed || pollTimer) return;
      const poll = async () => {
        try {
          const snapshot = await api.job(jobId);
          if (closed) return;
          setJob(snapshot);
          stopIfDone(snapshot);
        } catch {
          // 网络抖动继续重试；任务终态时下一轮会自然停止
        }
      };
      void poll();
      pollTimer = setInterval(() => { void poll(); }, POLL_INTERVAL_MS);
    };

    source.onmessage = (event) => {
      try {
        const payload = JSON.parse(event.data) as Job;
        setJob(payload);
        stopIfDone(payload);
      } catch {
        /* 忽略心跳与非 JSON 帧 */
      }
    };
    // onerror 也包含服务端正常收尾后的连接关闭，统一转轮询，代价很低
    source.onerror = () => {
      source.close();
      startPolling();
    };

    return finish;
  }, [jobId]);

  return job;
}
