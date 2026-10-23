import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));

const DEFAULT_SESSION_SECRET = 'dev-session-secret-change-me-0123456789';
const DEFAULT_MASTER_KEY = '6f1c2d3e4a5b6c7d8e9f0a1b2c3d4e5f60718293a4b5c6d7e8f9012345678abc';
const MIN_SECRET_LENGTH = 32;

export const config = {
  port: Number(process.env.PORT ?? 8787),
  webOrigin: process.env.WEB_ORIGIN ?? 'http://localhost:5173',
  sessionSecret: process.env.SESSION_SECRET ?? DEFAULT_SESSION_SECRET,
  masterKey: process.env.MASTER_KEY ?? DEFAULT_MASTER_KEY,
  dbPath: process.env.DATABASE_PATH ?? join(repoRoot, '.data', 'novel.db'),
  deepseekBaseUrl: process.env.DEEPSEEK_BASE_URL ?? 'https://api.deepseek.com',
  isProd: process.env.NODE_ENV === 'production',
};

/**
 * 生产环境启动守卫：内置默认密钥是公开可猜的，一旦忘记注入环境变量，
 * 会话签名与凭据加密都会静默降级为「人人可伪造」。故在监听端口前强制校验。
 */
export function assertSecureConfig(): void {
  if (!config.isProd) return;

  const problems: string[] = [];
  if (config.sessionSecret === DEFAULT_SESSION_SECRET) {
    problems.push('SESSION_SECRET 仍为内置默认值');
  } else if (config.sessionSecret.length < MIN_SECRET_LENGTH) {
    problems.push(`SESSION_SECRET 长度不足 ${MIN_SECRET_LENGTH} 字符`);
  }
  if (config.masterKey === DEFAULT_MASTER_KEY) {
    problems.push('MASTER_KEY 仍为内置默认值');
  } else if (config.masterKey.length < MIN_SECRET_LENGTH) {
    problems.push(`MASTER_KEY 长度不足 ${MIN_SECRET_LENGTH} 字符`);
  }
  if (problems.length === 0) return;

  console.error('[config] 生产环境配置不安全，已拒绝启动：');
  for (const problem of problems) console.error(`  - ${problem}`);
  console.error('  请通过环境变量注入 SESSION_SECRET 与 MASTER_KEY（均需 ≥ 32 字符，MASTER_KEY 建议 64 位 hex）。');
  process.exit(1);
}

export const SESSION_COOKIE = 'molan_sid';
export const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 14;
