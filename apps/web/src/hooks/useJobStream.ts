import { useEffect, useState } from 'react';
import type { Job } from '../lib/types';

/** 订阅卷级任务进度（SSE），任务结束或组件卸载时自动断开。 */
export function useJobStream(jobId: string | null): Job | null {
  const [job, setJob] = useState<Job | null>(null);

  useEffect(() => {
    if (!jobId) {
      setJob(null);
      return;
    }
    const source = new EventSource(`/api/jobs/${jobId}/events`, { withCredentials: true });
    source.onmessage = (event) => {
      try {
        const payload = JSON.parse(event.data) as Job;
        setJob(payload);
        if (payload.status === 'succeeded' || payload.status === 'failed') source.close();
      } catch {
        /* 忽略心跳与非 JSON 帧 */
      }
    };
    source.onerror = () => source.close();
    return () => source.close();
  }, [jobId]);

  return job;
}
