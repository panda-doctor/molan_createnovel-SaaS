import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));

const DEFAULT_SESSION_SECRET = 'dev-session-secret-change-me-0123456789';
const DEFAULT_MASTER_KEY = '6f1c2d3e4a5b6c7d8e9f0a1b2c3d4e5f60718293a4b5c6d7e8f9012345678abc';
const MIN_SECRET_LENGTH = 32;

export const config = {
  port: Number(process.env.PORT ?? 8787),
  webOrigin: process.env.WEB_ORIGIN ?? 'http://localhost:5173',
  /** 管理后台来源（生产必配）。开发期走 Vite 代理，不需要它。 */
  adminOrigin: process.env.ADMIN_ORIGIN ?? '',
  sessionSecret: process.env.SESSION_SECRET ?? DEFAULT_SESSION_SECRET,
  masterKey: process.env.MASTER_KEY ?? DEFAULT_MASTER_KEY,
  dbPath: process.env.DATABASE_PATH ?? join(repoRoot, '.data', 'novel.db'),
  deepseekBaseUrl: process.env.DEEPSEEK_BASE_URL ?? 'https://api.deepseek.com',
  isProd: process.env.NODE_ENV === 'production',
  /** canon 默认走异步任务；设为 0 可回退到同步生成 */
  canonAsync: process.env.CANON_ASYNC !== '0',
  /**
   * Writing Profile Engine 灰度开关：
   *   off = 所有书回退 legacy（旧 Prompt 逐字不变）；
   *   new_books = 新书/主动切换的书使用画像（默认）；
   *   all = 读取所有已存画像（与 new_books 行为接近，保留给后续迁移）。
   */
  writingProfileEngine: (() => {
    const raw = (process.env.WRITING_PROFILE_ENGINE ?? 'new_books').trim().toLowerCase();
    return raw === 'off' || raw === 'all' ? raw : 'new_books';
  })() as 'off' | 'new_books' | 'all',
  /**
   * 同时运行的任务数上限（1-8，默认 2）。
   * 改造前是「入队即执行、无上限」，工作室档 6 本书会同时跑 6 个卷任务，
   * 共用同一把 DeepSeek Key 很容易撞上自己的限流。
   */
  maxConcurrentJobs: Number(process.env.MAX_CONCURRENT_JOBS ?? 2),
  /**
   * running 任务超时阈值：超过该时长没有 updated_at 更新即判定卡死（默认 30 分钟）。
   * 必须大于单章最长耗时（LLM 5 分钟超时 × 重试/重写），否则会误杀正常长章。
   */
  jobRunningTimeoutMs: Number(process.env.JOB_RUNNING_TIMEOUT_MS ?? 30 * 60 * 1000) || 30 * 60 * 1000,
  /**
   * 单次 LLM 输出的全局上限（token）。实际值 = min(调用点预算, 厂商上限, 本值)；
   * 截断/空输出时预算升级也不会超过它。厂商上限在 `llm-providers.ts` 维护。
   */
  llmMaxOutputTokens: Number(process.env.LLM_MAX_OUTPUT_TOKENS ?? 16384) || 16384,
  /**
   * DeepSeek 思考模式：off=生成时自动关闭（默认，避免思维链耗尽输出预算）；
   * on=保留思考，仅建议质量实验使用。
   */
  llmThinking: (process.env.LLM_THINKING ?? 'off').trim().toLowerCase() === 'on' ? 'on' as const : 'off' as const,
  /** 草稿清理首日建议只观察不删除：DRAFT_CLEANUP_DRY_RUN=1 */
  draftCleanupDryRun: process.env.DRAFT_CLEANUP_DRY_RUN === '1' || process.env.DRAFT_CLEANUP_DRY_RUN === 'true',
  /** 内容审核：aliyun（需 AccessKey）| keyword | off */
  moderationProvider: (process.env.MODERATION_PROVIDER ?? 'keyword').toLowerCase(),
  moderationTimeoutMs: Number(process.env.MODERATION_TIMEOUT_MS ?? 1500),
  aliyunAccessKeyId: process.env.ALIYUN_ACCESS_KEY_ID ?? '',
  aliyunAccessKeySecret: process.env.ALIYUN_ACCESS_KEY_SECRET ?? '',
  aliyunModerationRegion: process.env.ALIYUN_MODERATION_REGION ?? 'cn-shanghai',
  /** 生成内容标识里记录的模型名 */
  llmModel: process.env.DEEPSEEK_MODEL ?? 'deepseek-chat',
  /** 可观测性：未配置 DSN 时全部降级为 no-op */
  sentryDsn: process.env.SENTRY_DSN ?? '',
  sentryTracesSampleRate: Number(process.env.SENTRY_TRACES_SAMPLE_RATE ?? 0.1),
  release: process.env.SENTRY_RELEASE ?? process.env.APP_RELEASE ?? 'dev',
  nodeEnv: process.env.NODE_ENV ?? 'development',
  /** 邮件：console | memory | smtp */
  mailTransport: (process.env.MAIL_TRANSPORT ?? 'console').toLowerCase(),
  mailHost: process.env.MAIL_HOST ?? '',
  mailPort: Number(process.env.MAIL_PORT ?? 587),
  mailSecure: process.env.MAIL_SECURE === '1' || process.env.MAIL_SECURE === 'true',
  mailUser: process.env.MAIL_USER ?? '',
  mailPass: process.env.MAIL_PASS ?? '',
  mailFrom: process.env.MAIL_FROM ?? '墨阑 <no-reply@molan.local>',
  /** 微信支付 API v3（Native）；未配置时下单返回 503，后台手动开通兜底 */
  wechatAppId: process.env.WECHAT_APP_ID ?? '',
  wechatMchId: process.env.WECHAT_MCH_ID ?? '',
  wechatApiV3Key: process.env.WECHAT_API_V3_KEY ?? '',
  wechatMchSerialNo: process.env.WECHAT_MCH_SERIAL_NO ?? '',
  wechatMchPrivateKey: process.env.WECHAT_MCH_PRIVATE_KEY ?? '',
  wechatPlatformPublicKey: process.env.WECHAT_PLATFORM_PUBLIC_KEY ?? '',
  wechatNotifyUrl: process.env.WECHAT_NOTIFY_URL ?? '',
  /** 仅本地/测试：允许 mock 支付直接履约 */
  paymentMock: process.env.PAYMENT_MOCK === '1' && process.env.NODE_ENV !== 'production',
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
