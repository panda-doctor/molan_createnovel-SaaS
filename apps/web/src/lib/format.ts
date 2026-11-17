import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';
import type { ChapterStatus, Platform } from './types';

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

export function formatWords(value: number): string {
  if (!value) return '0';
  if (value >= 10000) return `${(value / 10000).toFixed(1)} 万`;
  return value.toLocaleString('zh-CN');
}

export function formatNumber(value: number): string {
  return value.toLocaleString('zh-CN');
}

/** 微元 → 人民币；金额很小时保留 4 位，避免整列都是 ¥0.00 */
export function formatMoney(micros: number): string {
  const yuan = (micros ?? 0) / 1_000_000;
  if (yuan === 0) return '¥0';
  return yuan < 0.01 ? `¥${yuan.toFixed(4)}` : `¥${yuan.toFixed(2)}`;
}

export function timeAgo(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  if (Number.isNaN(diff)) return '';
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days} 天前`;
  return new Date(iso).toLocaleDateString('zh-CN');
}

export const PLATFORM_LABEL: Record<Platform, string> = {
  fanqie: '番茄小说',
  qimao: '七猫小说',
  qidian: '起点中文网',
  generic: '通用',
};

export function statusMeta(status: ChapterStatus | string): {
  label: string;
  chip: string;
  dot: string;
} {
  switch (status) {
    case 'generated':
      return { label: '已生成', chip: 'border-moss/25 bg-moss/10 text-moss', dot: 'bg-moss' };
    case 'needs_review':
      return { label: '待复审', chip: 'border-clay/30 bg-clay/10 text-clay', dot: 'bg-clay' };
    case 'approved':
      return { label: '已通过', chip: 'border-teal-600/25 bg-teal-600/10 text-teal-700', dot: 'bg-teal-600' };
    case 'failed':
      return { label: '失败', chip: 'border-brick/25 bg-brick/10 text-brick', dot: 'bg-brick' };
    default:
      return { label: '待生成', chip: 'border-ink/15 bg-ink/5 text-ink-soft', dot: 'bg-ink/25' };
  }
}

export const JOB_STATUS_LABEL: Record<string, string> = {
  queued: '排队中',
  running: '生成中',
  succeeded: '已完成',
  failed: '失败',
  cancelled: '已取消',
};

export function percent(value: number, total: number): number {
  if (!total) return 0;
  return Math.min(100, Math.round((value / total) * 100));
}

/** 书架封面配色。按书 id 稳定取色：切换排序/搜索时同一本书不会变色。 */
const COVER_GRADIENTS = [
  'from-[#1B4B5A] via-[#2A6B7C] to-[#3E8C9E]',
  'from-[#2E3A32] via-[#3F5A47] to-[#6B8A6E]',
  'from-[#4A3428] via-[#6E4B33] to-[#A9773F]',
  'from-[#2C2F45] via-[#444A6B] to-[#6E759E]',
] as const;

export function coverGradient(seed: string): string {
  let hash = 0;
  for (let index = 0; index < seed.length; index += 1) {
    hash = (hash * 31 + seed.charCodeAt(index)) >>> 0;
  }
  return COVER_GRADIENTS[hash % COVER_GRADIENTS.length];
}
