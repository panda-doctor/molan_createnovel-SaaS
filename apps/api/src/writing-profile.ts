/**
 * 服务端 Writing Profile 适配层。
 *
 * 所有画像解析/哈希/提示词块组装都复用 `@novel/engine`，本文件只负责：
 *   - 读取数据库中的画像快照（书籍/任务）；
 *   - 写画像变更日志；
 *   - 为生成/评测提供稳定的状态映射。
 */
import {
  assembleWritingProfileBlock, endingPolicyForWritingProfile, hashWritingProfile, profileVersionSnapshot,
  normalizeProfileSelection, parseStoredWritingProfile, qcOptionsForWritingProfile,
  resolveWritingProfile, type EndingCheckOptions, type QcOptions, type WritingProfile,
  type WritingProfileSelection,
} from '@novel/engine';
import { exec, one, uid } from './db';
import { config } from './config';

export interface ProfileBearingRow {
  writing_profile_json?: string | null;
  writing_profile_hash?: string | null;
}

export function profileFromRow(row: ProfileBearingRow | null | undefined): WritingProfile | null {
  if (!row || config.writingProfileEngine === 'off') return null;
  return parseStoredWritingProfile(row.writing_profile_json ?? null);
}

export function profileSnapshotForBook(bookId: string): { json: string; hash: string } | null {
  if (config.writingProfileEngine === 'off') return null;
  const row = one<{ writing_profile_json: string | null; writing_profile_hash: string | null }>(
    'SELECT writing_profile_json, writing_profile_hash FROM books WHERE id = ?', bookId,
  );
  const profile = parseStoredWritingProfile(row?.writing_profile_json ?? null);
  if (!profile) return null;
  return { json: JSON.stringify(profile), hash: row?.writing_profile_hash || hashWritingProfile(profile) };
}

export function profileBlockFor(profile: WritingProfile | null | undefined): string | undefined {
  if (!profile) return undefined;
  const block = assembleWritingProfileBlock(profile);
  return block || undefined;
}

export function qcOptionsFor(profile: WritingProfile | null | undefined): QcOptions | undefined {
  return qcOptionsForWritingProfile(profile);
}

export function endingOptionsFor(profile: WritingProfile | null | undefined): EndingCheckOptions | undefined {
  return endingPolicyForWritingProfile(profile);
}

export function povConstraintFor(profile: WritingProfile | null | undefined): string | undefined {
  if (!profile) return undefined;
  return profile.narrative.pov === 'first_person' ? '第一人称' : '第三人称';
}

export function selectionFromUnknown(input: unknown): WritingProfileSelection | null {
  return normalizeProfileSelection(input);
}

export function resolveNewProfile(input: {
  genre?: string | null;
  topic?: string | null;
  platform?: string | null;
  selection?: WritingProfileSelection | null;
}): WritingProfile | null {
  if (!input.selection) return null;
  return resolveWritingProfile(input);
}

export function profileTracking(profile: WritingProfile | null | undefined): {
  json: string | null;
  hash: string | null;
  version: string | null;
  genreVersion: string | null;
  styleVersion: string | null;
  pacingVersion: string | null;
  assemblerVersion: string | null;
} {
  if (!profile) {
    return {
      json: null, hash: null, version: null,
      genreVersion: null, styleVersion: null, pacingVersion: null, assemblerVersion: null,
    };
  }
  const snapshot = profileVersionSnapshot(profile);
  return {
    json: JSON.stringify(profile),
    hash: snapshot.profileHash,
    version: snapshot.profileVersion,
    genreVersion: snapshot.genreVersion,
    styleVersion: snapshot.styleVersion,
    pacingVersion: snapshot.pacingVersion,
    assemblerVersion: snapshot.assemblerVersion,
  };
}

export function logProfileChange(input: {
  bookId: string;
  action: string;
  before: WritingProfile | null;
  after: WritingProfile | null;
  actor: string;
  note?: string;
}): void {
  exec(
    `INSERT INTO profile_change_logs (id, book_id, action, before_json, after_json, actor, note, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    uid(), input.bookId, input.action,
    input.before ? JSON.stringify(input.before) : null,
    input.after ? JSON.stringify(input.after) : null,
    input.actor, input.note ?? '', new Date().toISOString(),
  );
}
