/** 邮件模板：统一 HTML 与纯文本双版本，避免各调用点各写一套。 */

export interface RenderedMail {
  subject: string;
  text: string;
  html: string;
}

const BRAND = '墨阑';

function wrap(title: string, paragraphs: string[], cta?: { label: string; href: string }): string {
  const body = paragraphs.map((text) => `<p style="margin:0 0 14px;line-height:1.7;color:#3c4642;">${text}</p>`).join('');
  const button = cta
    ? `<p style="margin:22px 0;"><a href="${cta.href}" style="display:inline-block;background:#2a6b7c;color:#fff;text-decoration:none;padding:11px 20px;border-radius:10px;">${cta.label}</a></p>`
    : '';
  return `<!doctype html><html lang="zh-CN"><body style="margin:0;background:#f7f5f0;padding:28px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;">
  <div style="max-width:560px;margin:0 auto;background:#fff;border:1px solid #e6e1d8;border-radius:16px;padding:28px;">
    <p style="margin:0 0 18px;font-size:12px;letter-spacing:.12em;color:#8a938c;">${BRAND.toUpperCase()} · MOLAN</p>
    <h1 style="margin:0 0 18px;font-size:20px;color:#1f2a26;">${title}</h1>
    ${body}${button}
    <p style="margin-top:24px;padding-top:16px;border-top:1px solid #eee;font-size:11px;color:#9aa19b;">这是系统邮件，请勿直接回复。</p>
  </div>
</body></html>`;
}

export function verificationMail(link: string): RenderedMail {
  return {
    subject: '验证你的墨阑邮箱',
    text: `点击下面的链接完成邮箱验证（24 小时内有效）：\n${link}\n\n如果不是你本人操作，忽略这封邮件即可。`,
    html: wrap('验证你的邮箱', [
      '点击下方按钮完成验证，链接 24 小时内有效。',
      '如果不是你本人操作，忽略这封邮件即可，账号不会发生任何变化。',
    ], { label: '验证邮箱', href: link }),
  };
}

export function resetPasswordMail(link: string): RenderedMail {
  return {
    subject: '重置你的墨阑密码',
    text: `点击下面的链接设置新密码（1 小时内有效）：\n${link}\n\n如果不是你本人操作，忽略这封邮件即可，密码不会被修改。`,
    html: wrap('重置密码', [
      '点击下方按钮设置新密码，链接 1 小时内有效。',
      '如果不是你本人操作，忽略这封邮件即可，密码不会被修改。',
    ], { label: '设置新密码', href: link }),
  };
}

export function jobDoneMail(input: {
  bookTitle: string;
  volumeIndex?: number;
  chapterIndex?: number;
  failed?: number;
}): RenderedMail {
  const scope = input.chapterIndex
    ? `第 ${input.chapterIndex} 章`
    : input.volumeIndex
      ? `第 ${input.volumeIndex} 卷`
      : '本次任务';
  const failed = input.failed ? `，失败 ${input.failed} 章` : '';
  return {
    subject: `《${input.bookTitle}》${scope}生成完成`,
    text: `《${input.bookTitle}》${scope}已生成${failed}。登录工作台查看正文、审稿报告与版本链。`,
    html: wrap('生成完成', [
      `《${input.bookTitle}》${scope}已生成${failed}。`,
      '登录工作台查看正文、审稿报告与版本链；如需继续打磨，可以直接局部重写。',
    ]),
  };
}

export function paymentReceiptMail(input: {
  planName: string;
  amountCents: number;
  months: number;
  orderId: string;
  planExpiresAt: string;
}): RenderedMail {
  const amount = (input.amountCents / 100).toFixed(2);
  return {
    subject: `墨阑${input.planName}方案开通成功`,
    text: `订单 ${input.orderId} 已支付 ${amount} 元，开通 ${input.months} 个月，到期时间 ${input.planExpiresAt}。`,
    html: wrap('方案已开通', [
      `订单号：${input.orderId}`,
      `方案：${input.planName} · ${input.months} 个月`,
      `金额：¥${amount}`,
      `到期时间：${input.planExpiresAt}`,
    ]),
  };
}
