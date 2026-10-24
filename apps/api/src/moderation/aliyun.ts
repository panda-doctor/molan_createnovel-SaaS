import { createHash, createHmac, randomUUID } from 'node:crypto';
import { config } from '../config';
import type { ModerationDecision, ModerationProvider, ModerationVerdict } from './types';

/**
 * 阿里云内容安全 2.0（TextModeration）适配器。
 * 使用 ACS3-HMAC-SHA256 签名；未配置 AccessKey 时 provider 不启用，由关键词兜底。
 */

const ACTION = 'TextModeration';
const VERSION = '2022-03-02';

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function hmacHex(key: string, value: string): string {
  return createHmac('sha256', key).update(value, 'utf8').digest('hex');
}

function canonicalQuery(params: Record<string, string>): string {
  return Object.keys(params)
    .sort()
    .map((key) => `${encodeURIComponent(key)}=${encodeURIComponent(params[key])}`)
    .join('&');
}

/** 把阿里云返回的标签映射成统一决策：高危阻断，营销/辱骂转人工。 */
export function decideByLabels(labels: string[]): ModerationDecision {
  const normalized = labels.map((label) => label.toLowerCase());
  const block = ['porn', 'sexual', 'sexy', 'political', 'terror', 'violence', 'contraband', 'weapon', 'drug'];
  const review = ['abuse', 'ad', 'spam', 'inappropriate', 'profanity'];
  if (normalized.some((label) => block.some((needle) => label.includes(needle)))) return 'block';
  if (normalized.some((label) => review.some((needle) => label.includes(needle)))) return 'review';
  return 'pass';
}

function labelsOf(payload: Record<string, unknown>): string[] {
  const data = (payload.Data ?? {}) as Record<string, unknown>;
  const labels: string[] = [];

  const result = data.Result;
  if (Array.isArray(result)) {
    for (const item of result) {
      const label = (item as Record<string, unknown>)?.Label;
      if (typeof label === 'string') labels.push(label);
    }
  }

  // 旧版接口把标签放在 JSON 字符串里
  if (typeof data.Labels === 'string') {
    try {
      const parsed = JSON.parse(data.Labels) as unknown;
      if (Array.isArray(parsed)) labels.push(...parsed.map(String));
    } catch {
      labels.push(...data.Labels.split(',').map((item) => item.trim()).filter(Boolean));
    }
  }

  return labels;
}

export function aliyunConfigured(): boolean {
  return Boolean(config.aliyunAccessKeyId && config.aliyunAccessKeySecret);
}

export const aliyunModerationProvider: ModerationProvider = {
  name: 'aliyun',
  async check({ text }): Promise<ModerationVerdict> {
    const started = Date.now();
    const host = `green-cip.${config.aliyunModerationRegion}.aliyuncs.com`;
    const body = JSON.stringify({
      Service: 'comment_detection',
      ServiceParameters: JSON.stringify({ content: text.slice(0, 10_000) }),
    });
    const contentHash = sha256Hex(body);
    const date = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
    const nonce = randomUUID();

    const headers: Record<string, string> = {
      'content-type': 'application/json',
      host,
      'x-acs-action': ACTION,
      'x-acs-content-sha256': contentHash,
      'x-acs-date': date,
      'x-acs-signature-nonce': nonce,
      'x-acs-version': VERSION,
    };
    const signedHeaders = Object.keys(headers).sort().join(';');
    const canonicalHeaders = Object.keys(headers)
      .sort()
      .map((key) => `${key}:${headers[key].trim()}`)
      .join('\n');
    const canonicalRequest = [
      'POST',
      '/',
      canonicalQuery({}),
      canonicalHeaders,
      signedHeaders,
      contentHash,
    ].join('\n');

    const stringToSign = `ACS3-HMAC-SHA256\n${sha256Hex(canonicalRequest)}`;
    const signature = hmacHex(config.aliyunAccessKeySecret, stringToSign);
    headers.authorization = `ACS3-HMAC-SHA256 Credential=${config.aliyunAccessKeyId},Signature=${signature},SignedHeaders=${signedHeaders}`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), config.moderationTimeoutMs);
    try {
      const response = await fetch(`https://${host}/`, {
        method: 'POST',
        headers,
        body,
        signal: controller.signal,
      });
      const raw = await response.text();
      if (!response.ok) {
        throw new Error(`Aliyun moderation ${response.status}: ${raw.slice(0, 160)}`);
      }
      const payload = JSON.parse(raw) as Record<string, unknown>;
      const labels = labelsOf(payload);
      return {
        decision: decideByLabels(labels),
        categories: labels,
        provider: 'aliyun',
        latencyMs: Date.now() - started,
        degraded: false,
      };
    } finally {
      clearTimeout(timer);
    }
  },
};
