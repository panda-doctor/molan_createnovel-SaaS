/**
 * 提示词段解析层（P0 旁路能力）。
 *
 * 职责边界：
 *   - **无覆盖时**返回代码默认值，与改造前逐字一致（安全不变量 S1，由 prompts.snapshot.test.ts 锁定）
 *   - **有覆盖但读不出来**（解密失败 / 哈希不一致）→ 抛 PromptSegmentError，**绝不静默回落**（S2）
 *   - **不在白名单的 key** 一律不可覆盖（S3）：质量口径（AI 词、字数、引号外我、禁意象）只存在于代码
 *
 * 覆盖文本加密存储（S5）：提示词是核心资产，而当前数据库与备份是明文同盘的，
 * 落库不加密等于把 IP 放进每一个快照。复用与用户 API Key 相同的信封加密。
 */
import {
  DEFAULT_BLUEPRINT_REQUIREMENTS, DEFAULT_CANON_REQUIREMENTS, DEFAULT_CANON_SKELETON,
  DEFAULT_REVIEW_ROLE, DEFAULT_REVIEW_STRUCT, DEFAULT_SUMMARY_SPEC, DEFAULT_REVIEW_TONE_ID,
  PLATFORM_BLOCKS, REVIEW_TONES, STYLE_PRESETS, resolveStyleBlock, reviewTone, validateSegmentText,
  type PromptOverrides,
} from '@novel/engine';
import { createHash } from 'node:crypto';
import { decryptSecret, encryptSecret } from './crypto';
import { logEvent, many, now, one, run, transaction, uid } from './db';
import { logger } from './logger';

/** 段数据损坏时的专用错误：任务层据此记为 prompt_segment_invalid 并失败，而不是继续生成。 */
export class PromptSegmentError extends Error {
  readonly code = 'prompt_segment_invalid';
  constructor(message: string) {
    super(message);
    this.name = 'PromptSegmentError';
  }
}

/** 全局提示词段里出现具体故事内容，会污染所有题材（当前系统流事故的教训）。 */
const STORY_SPECIFIC_TERMS = /许星|林小雨|苏雅|楚幼微|三位女主|共情过载|情商点/;
/** 力量体系由题材画像决定；全局段不允许写死系统流结构。 */
const SYSTEM_STRUCTURE_TERMS = /"power_system"|金手指|系统面板|签到|积分兑换/;

function storySpecificIssues(key: string, body: string): string[] {
  const issues: string[] = [];
  if (STORY_SPECIFIC_TERMS.test(body)) {
    issues.push('含具体故事专名/剧情词，不能作为全局提示词段');
  }
  if (key.startsWith('canon.') && SYSTEM_STRUCTURE_TERMS.test(body)) {
    issues.push('全局 canon 段不能写死力量体系/系统流字段；它应由题材画像按需生成');
  }
  return issues;
}

/**
 * 可覆盖段注册表：key → 代码默认值。
 * 新增可覆盖段 = 在这里加一行；这里没有的 key 无法被覆盖。
 */
const SEGMENT_DEFAULTS: Record<string, () => string> = {
  'canon.skeleton': () => DEFAULT_CANON_SKELETON,
  'canon.requirements': () => DEFAULT_CANON_REQUIREMENTS,
  'blueprint.requirements': () => DEFAULT_BLUEPRINT_REQUIREMENTS,
  'summary.spec': () => DEFAULT_SUMMARY_SPEC,
  'review.role': () => DEFAULT_REVIEW_ROLE,
  'review.struct': () => DEFAULT_REVIEW_STRUCT,
  // 审稿尺度：standard 沿用上面两个历史 key（不重命名，避免无谓改动），
  // 其余尺度各有一对独立 key，便于全局微调某个尺度而不影响其他尺度。
  ...Object.fromEntries(
    REVIEW_TONES.filter((tone) => tone.id !== DEFAULT_REVIEW_TONE_ID).flatMap((tone) => [
      [`review.role.${tone.id}`, () => tone.role],
      [`review.struct.${tone.id}`, () => tone.struct],
    ]),
  ),
  ...Object.fromEntries(STYLE_PRESETS.map((preset) => [`style.${preset.id}`, () => preset.block])),
  ...Object.fromEntries(
    // generic 的默认值是空串（"不指定平台"时本来就不注入该段），但它同样允许被覆盖：
    // 给"不指定"补一段通用口径是运营最常见的需求，不该为此发版。
    Object.entries(PLATFORM_BLOCKS).map(([id, block]) => [`platform.${id}`, () => block]),
  ),
};

export function segmentKeys(): string[] {
  return Object.keys(SEGMENT_DEFAULTS);
}

export function isOverridable(key: string): boolean {
  return key in SEGMENT_DEFAULTS;
}

export interface SegmentRow {
  key: string;
  version: number;
  chars: number;
  bodySha256: string;
  note: string;
  actor: string;
  isActive: boolean;
  createdAt: string;
}

interface StoredRow {
  key: string; version: number; body_cipher: string; body_sha256: string;
  chars: number; note: string; actor: string; is_active: number; created_at: string;
}

/** 读取并校验某一版本的明文；解密失败或哈希不一致即抛错（S2）。 */
function decode(row: StoredRow): string {
  let body: string;
  try {
    body = decryptSecret(row.body_cipher);
  } catch (error) {
    throw new PromptSegmentError(
      `提示词段 ${row.key} v${row.version} 解密失败（MASTER_KEY 是否与写入时一致？）：${(error as Error).message.slice(0, 120)}`,
    );
  }
  const sha = createHash('sha256').update(body, 'utf8').digest('hex');
  if (sha !== row.body_sha256) {
    throw new PromptSegmentError(`提示词段 ${row.key} v${row.version} 内容校验失败：明文哈希与落库哈希不一致`);
  }
  return body;
}

// 覆盖内容按 key 缓存 60 秒：生成时每章都要读，避免反复解密。
// 不做 HTTP 失效端点（不扩大攻击面），改段后由 TTL 或重启生效。
const CACHE_TTL_MS = 60_000;
let cache: { at: number; values: Map<string, string | null> } = { at: 0, values: new Map() };

export function invalidatePromptCache(): void {
  cache = { at: 0, values: new Map() };
}

/** 返回该 key 的激活覆盖明文；没有覆盖返回 null（正常状态，不是错误）。 */
export function dbOverride(key: string): string | null {
  if (!isOverridable(key)) {
    throw new PromptSegmentError(`提示词段 ${key} 不在可覆盖白名单内`);
  }
  if (Date.now() - cache.at > CACHE_TTL_MS) cache = { at: Date.now(), values: new Map() };
  if (cache.values.has(key)) return cache.values.get(key) ?? null;

  const row = one<StoredRow>(
    `SELECT key, version, body_cipher, body_sha256, chars, note, actor, is_active, created_at
     FROM prompt_segments WHERE key = ? AND is_active = 1`,
    key,
  );
  const body = row ? decode(row) : null;
  cache.values.set(key, body);
  return body;
}

/** 代码默认值（无覆盖时使用；也是 CLI 的 diff 基线）。 */
export function segmentDefault(key: string): string {
  const fallback = SEGMENT_DEFAULTS[key];
  if (!fallback) throw new PromptSegmentError(`提示词段 ${key} 不在可覆盖白名单内`);
  return fallback();
}

/** 设定卡与卷蓝图的可覆盖段：只返回真正被覆盖的字段，未覆盖的留给构建器用代码默认值。 */
export function promptOverrides(): PromptOverrides {
  const skeleton = dbOverride('canon.skeleton');
  const requirements = dbOverride('canon.requirements');
  const blueprint = dbOverride('blueprint.requirements');
  const summary = dbOverride('summary.spec');
  return {
    ...(skeleton ? { canonSkeleton: skeleton } : {}),
    ...(requirements ? { canonRequirements: requirements } : {}),
    ...(blueprint ? { blueprintRequirements: blueprint } : {}),
    ...(summary ? { summarySpec: summary } : {}),
  };
}

/** 文风块：优先取覆盖，其次按预设 id 取代码默认（未知 id 回落默认预设，行为不变）。 */
export function styleBlockFor(presetId?: string | null): string {
  const id = String(presetId ?? '');
  const preset = STYLE_PRESETS.find((item) => item.id === id);
  const override = preset ? dbOverride(`style.${preset.id}`) : null;
  return override ?? resolveStyleBlock(id);
}

/** 平台块：优先取覆盖，其次取代码默认。 */
export function platformBlockFor(platformId?: string | null): string {
  const id = String(platformId ?? '');
  // 用 in 判断而不是真值判断：generic 的默认值就是空串
  const override = id in PLATFORM_BLOCKS ? dbOverride(`platform.${id}`) : null;
  return override ?? (PLATFORM_BLOCKS[id] ?? PLATFORM_BLOCKS.generic);
}

/** 审稿尺度对应的段 key；standard 沿用历史 key，未知尺度回落 standard。 */
function reviewToneKey(kind: 'role' | 'struct', tone?: string | null): string {
  const id = reviewTone(tone).id;
  return id === DEFAULT_REVIEW_TONE_ID ? `review.${kind}` : `review.${kind}.${id}`;
}

export function reviewRoleText(tone?: string | null): string {
  return dbOverride(reviewToneKey('role', tone)) ?? reviewTone(tone).role;
}

export function reviewStructText(tone?: string | null): string {
  return dbOverride(reviewToneKey('struct', tone)) ?? reviewTone(tone).struct;
}

// ---------------------------------------------------------------- 写入与运维

export interface SegmentSnapshot {
  /** 所有激活覆盖的指纹；无覆盖时为固定值，因此同一提示词配置的章节可以分组对比 */
  hash: string;
  /** key → { version, sha256 }，没有覆盖的段不出现在这里 */
  versions: Record<string, { version: number; sha256: string }>;
}

/**
 * 生成一章前取一次快照，随章节落库（S7）：
 * 之后就能回答"这一章是用哪一版提示词生成的"，也是 A/B 对比的分组依据。
 * 只包含**激活的覆盖**——没有覆盖时 hash 恒定，代表"代码默认提示词"。
 */
export function segmentSnapshot(): SegmentSnapshot {
  const rows = many<StoredRow>(
    `SELECT key, version, body_cipher, body_sha256, chars, note, actor, is_active, created_at
     FROM prompt_segments WHERE is_active = 1`,
  );
  const versions: Record<string, { version: number; sha256: string }> = {};
  for (const row of rows) versions[row.key] = { version: row.version, sha256: row.body_sha256 };
  const stable = JSON.stringify(Object.keys(versions).sort().map((key) => [key, versions[key]]));
  return { hash: createHash('sha256').update(stable, 'utf8').digest('hex'), versions };
}

export function listSegments(): SegmentRow[] {
  return many<StoredRow>(
    `SELECT key, version, body_cipher, body_sha256, chars, note, actor, is_active, created_at
     FROM prompt_segments ORDER BY key ASC, version DESC`,
  ).map((row) => ({
    key: row.key,
    version: row.version,
    chars: row.chars,
    bodySha256: row.body_sha256,
    note: row.note,
    actor: row.actor,
    isActive: row.is_active === 1,
    createdAt: row.created_at,
  }));
}

/** 读取指定版本明文（CLI 的 show / diff 用）。 */
export function segmentBody(key: string, version: number): string {
  const row = one<StoredRow>(
    `SELECT key, version, body_cipher, body_sha256, chars, note, actor, is_active, created_at
     FROM prompt_segments WHERE key = ? AND version = ?`,
    key, version,
  );
  if (!row) throw new PromptSegmentError(`提示词段 ${key} v${version} 不存在`);
  return decode(row);
}

function nextVersion(key: string): number {
  const row = one<{ v: number | null }>('SELECT MAX(version) AS v FROM prompt_segments WHERE key = ?', key);
  return Number(row?.v ?? 0) + 1;
}

/**
 * 写入新版本并激活（单事务）。
 * 调用方负责先做内容过审（S4）——这里只做结构性校验（白名单、占位符、长度、非空）。
 */
export function saveSegment(key: string, body: string, options: { note?: string; actor?: string } = {}): { version: number; sha256: string } {
  if (!isOverridable(key)) {
    throw new PromptSegmentError(`提示词段 ${key} 不在可覆盖白名单内，拒绝写入`);
  }
  const issues = [...validateSegmentText(body), ...storySpecificIssues(key, body)];
  if (issues.length) throw new PromptSegmentError(`提示词段 ${key} 校验未通过：${issues.join('；')}`);

  const sha256 = createHash('sha256').update(body, 'utf8').digest('hex');
  const version = nextVersion(key);
  const cipher = encryptSecret(body);

  transaction(() => {
    // 顺序不能反：idx_prompt_segments_active 是 WHERE is_active = 1 的部分唯一索引，
    // 先插入新激活行会瞬时出现两行激活，直接被索引拒绝。同事务内先停用再插入。
    run('UPDATE prompt_segments SET is_active = 0 WHERE key = ?', key);
    run(
      `INSERT INTO prompt_segments (id, key, version, body_cipher, body_sha256, chars, note, actor, is_active, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
      uid(), key, version, cipher, sha256, body.length, options.note ?? '', options.actor ?? '', now(),
    );
  });
  invalidatePromptCache();
  logger.info('prompt_segment_saved', { segmentKey: key, version, chars: body.length, actor: options.actor ?? '' });
  return { version, sha256 };
}

/** 回滚：把某个历史版本重新设为激活（单事务，不改动任何已写内容）。 */
export function activateSegment(key: string, version: number, actor = ''): void {
  const row = one<{ version: number }>('SELECT version FROM prompt_segments WHERE key = ? AND version = ?', key, version);
  if (!row) throw new PromptSegmentError(`提示词段 ${key} v${version} 不存在，无法回滚`);
  const issues = storySpecificIssues(key, segmentBody(key, version));
  if (issues.length) {
    throw new PromptSegmentError(`提示词段 ${key} v${version} 不能激活：${issues.join('；')}`);
  }
  transaction(() => {
    run('UPDATE prompt_segments SET is_active = 0 WHERE key = ?', key);
    run('UPDATE prompt_segments SET is_active = 1 WHERE key = ? AND version = ?', key, version);
  });
  invalidatePromptCache();
  logger.info('prompt_segment_activated', { segmentKey: key, version, actor });
}

export interface SegmentVerifyResult {
  key: string;
  version: number;
  ok: boolean;
  issue: string;
}

/** 校验全部版本：可解密、哈希一致、占位符合法。任一不通过即说明该段不可用于生成。 */
export function verifySegments(actor = 'verify'): SegmentVerifyResult[] {
  const results: SegmentVerifyResult[] = [];
  for (const row of many<StoredRow>(
    `SELECT key, version, body_cipher, body_sha256, chars, note, actor, is_active, created_at
     FROM prompt_segments ORDER BY key ASC, version ASC`,
  )) {
    try {
      const body = decode(row);
      const issues = validateSegmentText(body);
      results.push({ key: row.key, version: row.version, ok: issues.length === 0, issue: issues.join('；') });
    } catch (error) {
      results.push({ key: row.key, version: row.version, ok: false, issue: (error as Error).message });
    }
  }
  // 注意：字段名不能叫 key —— logger 的 REDACTED_KEYS 里有 'key'（用于屏蔽 API Key），
// 叫 key 会让审计日志变成 "[redacted]"，排障时看不出改的是哪个段。
  if (results.some((item) => !item.ok)) logger.warn('prompt_segment_verify_failed', { actor, failed: results.filter((item) => !item.ok).length });
  return results;
}

/** 审计：由 CLI 在写入/回滚后调用，保证"谁在何时改了哪个段"可查（S6/⑦）。 */
export function auditSegmentChange(actor: string, action: string, detail: Record<string, unknown>): void {
  logEvent(null, `prompt_segment_${action}`, { actor, ...detail });
}