import { config } from './config';

/**
 * 结构化日志（JSON Lines）。生产可替换为 pino + OpenTelemetry。
 * 硬性要求：任何路径都不得把 API Key、密码、Cookie、完整 prompt 打进日志。
 */
const REDACTED_KEYS = ['key', 'apikey', 'authorization', 'password', 'secret', 'cookie', 'cipher'];

function redact(meta: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(meta)) {
    if (REDACTED_KEYS.some((needle) => k.toLowerCase().includes(needle))) {
      out[k] = '[redacted]';
    } else if (typeof v === 'string' && v.length > 300) {
      out[k] = `${v.slice(0, 300)}…`;
    } else {
      out[k] = v;
    }
  }
  return out;
}

function write(level: string, event: string, meta: Record<string, unknown> = {}): void {
  const line = JSON.stringify({
    ts: new Date().toISOString(),
    level,
    event,
    service: 'molan-api',
    env: config.nodeEnv,
    release: config.release,
    ...redact(meta),
  });
  if (level === 'error') console.error(line);
  else console.log(line);
}

export const logger = {
  info: (event: string, meta?: Record<string, unknown>) => write('info', event, meta),
  warn: (event: string, meta?: Record<string, unknown>) => write('warn', event, meta),
  error: (event: string, meta?: Record<string, unknown>) => write('error', event, meta),
};
