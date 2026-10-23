import { config } from './config';
import { logger } from './logger';

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
}

/**
 * 邮件通道。
 *
 * 当前只内置 console 通道：本地开发把完整链接打到 stdout，便于走通验证流程。
 * 生产必须接入真实 SMTP/API 服务（见 docs/manual-tasks.md），届时在此新增分支，
 * 调用方（verify_email / reset_password）无需改动。
 *
 * 安全约束：生产环境即使误配为 console，也不能把正文（含令牌）写进日志。
 */
export async function sendMail(message: MailMessage): Promise<boolean> {
  const transport = (process.env.MAIL_TRANSPORT ?? 'console').toLowerCase();

  if (transport === 'console') {
    if (config.isProd) {
      logger.warn('mail_transport_console_in_prod', { subject: message.subject });
      return false;
    }
    console.log(`\n[mail] to=${message.to} subject=${message.subject}\n${message.text}\n`);
    return true;
  }

  logger.warn('mail_transport_unsupported', { transport });
  return false;
}
