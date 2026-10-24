import nodemailer, { type Transporter } from 'nodemailer';
import { config } from './config';
import { logger } from './logger';

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

/**
 * 邮件通道：
 * - console：本地开发把链接打到 stdout（生产即使误配也不打印正文）；
 * - memory：测试与验收用，只存内存；
 * - smtp：真实 SMTP（连接池 + 超时），凭据只从环境变量读取。
 */
type TransportName = 'console' | 'memory' | 'smtp';

const memoryOutbox: MailMessage[] = [];
let transporter: Transporter | null = null;

function smtpTransport(): Transporter {
  if (!transporter) {
    transporter = nodemailer.createTransport({
      host: config.mailHost,
      port: config.mailPort,
      secure: config.mailSecure,
      auth: config.mailUser ? { user: config.mailUser, pass: config.mailPass } : undefined,
      pool: true,
      maxConnections: 3,
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 20_000,
    });
  }
  return transporter;
}

export function mailStatus(): { transport: string; configured: boolean } {
  const transport = config.mailTransport;
  if (transport === 'smtp') return { transport, configured: Boolean(config.mailHost && config.mailFrom) };
  return { transport, configured: transport === 'console' || transport === 'memory' };
}

export async function sendMail(message: MailMessage): Promise<boolean> {
  const transport = config.mailTransport as TransportName;

  if (transport === 'console') {
    if (config.isProd) {
      // 生产误配 console 时不能把含令牌的正文写进日志
      logger.warn('mail_transport_console_in_prod', { subject: message.subject });
      return false;
    }
    console.log(`\n[mail] to=${message.to} subject=${message.subject}\n${message.text}\n`);
    return true;
  }

  if (transport === 'memory') {
    memoryOutbox.push(message);
    return true;
  }

  if (transport === 'smtp') {
    if (!config.mailHost || !config.mailFrom) {
      logger.warn('mail_smtp_unconfigured', {});
      return false;
    }
    try {
      await smtpTransport().sendMail({
        from: config.mailFrom,
        to: message.to,
        subject: message.subject,
        text: message.text,
        html: message.html,
      });
      return true;
    } catch (error) {
      logger.warn('mail_send_failed', {
        to: message.to.replace(/(.{2}).*(@.*)/, '$1***$2'),
        message: (error as Error).message.slice(0, 200),
      });
      return false;
    }
  }

  logger.warn('mail_transport_unsupported', { transport });
  return false;
}

/** 测试辅助：读取/清空 memory 通道。 */
export function memoryMailbox(): MailMessage[] {
  return [...memoryOutbox];
}

export function clearMemoryMailbox(): void {
  memoryOutbox.length = 0;
}
