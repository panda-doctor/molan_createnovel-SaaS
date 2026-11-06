/**
 * 后台提示词管理（只读 + 激活）。
 *
 * 刻意不提供 HTTP 写入/编辑：提示词是核心资产，内容仍走 scripts/prompt.ts（CLI + 审计）；
 * 后台只允许查看版本、对比代码默认值、把某个历史版本重新设为激活。
 */
import { Router } from 'express';
import { z } from 'zod';
import { clientMeta, recordAudit } from '../../admin/audit';
import { requireAdmin, requirePermission } from '../../admin/session';
import {
  activateSegment, isOverridable, listSegments, PromptSegmentError,
  segmentBody, segmentDefault, segmentKeys,
} from '../../prompt-store';

export const adminPromptsRouter = Router();

adminPromptsRouter.use(requireAdmin);

const activateSchema = z.object({
  version: z.coerce.number().int().positive('版本号必须为正整数'),
  reason: z.string().trim().min(2).max(200).optional(),
}).strict('只接受 version / reason 两个字段');

interface PromptVersion {
  version: number;
  chars: number;
  note: string;
  actor: string;
  isActive: boolean;
  createdAt: string;
  body: string;
}

adminPromptsRouter.get('/', requirePermission('prompt:read'), (_req, res) => {
  const rows = listSegments();
  const items = segmentKeys().map((key) => {
    const versions = rows.filter((row) => row.key === key);
    const active = versions.find((row) => row.isActive);
    return {
      key,
      activeVersion: active?.version ?? null,
      chars: active?.chars ?? 0,
      note: active?.note ?? '',
      actor: active?.actor ?? '',
      updatedAt: active?.createdAt ?? null,
      versionCount: versions.length,
      overridden: Boolean(active),
    };
  });
  res.json({ items });
});

adminPromptsRouter.get('/:key', requirePermission('prompt:read'), (req, res) => {
  const key = req.params.key;
  if (!isOverridable(key)) {
    res.status(404).json({ error: 'not_found', message: '提示词段不在可覆盖白名单内' });
    return;
  }

  try {
    const rows = listSegments().filter((row) => row.key === key);
    const versions: PromptVersion[] = rows.map((row) => ({
      version: row.version,
      chars: row.chars,
      note: row.note,
      actor: row.actor,
      isActive: row.isActive,
      createdAt: row.createdAt,
      body: segmentBody(key, row.version),
    }));
    const active = versions.find((row) => row.isActive);
    res.json({
      key,
      activeVersion: active?.version ?? null,
      defaultBody: segmentDefault(key),
      versions,
    });
  } catch (error) {
    if (error instanceof PromptSegmentError) {
      res.status(422).json({ error: 'prompt_segment_invalid', message: error.message });
      return;
    }
    throw error;
  }
});

adminPromptsRouter.post('/:key/activate', requirePermission('prompt:write'), (req, res) => {
  const key = req.params.key;
  if (!isOverridable(key)) {
    res.status(404).json({ error: 'not_found', message: '提示词段不在可覆盖白名单内' });
    return;
  }

  const parsed = activateSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_input', message: parsed.error.issues[0].message });
    return;
  }

  const admin = req.admin!;
  try {
    // 先解密校验目标版本，避免把损坏版本设为激活
    segmentBody(key, parsed.data.version);
    const active = listSegments().find((row) => row.key === key && row.isActive);
    activateSegment(key, parsed.data.version, admin.email);

    const meta = clientMeta(req);
    recordAudit({
      admin,
      action: 'prompt.activate',
      targetType: 'prompt',
      targetId: key,
      before: { activeVersion: active?.version ?? null },
      after: { activeVersion: parsed.data.version },
      reason: parsed.data.reason,
      ...meta,
    });

    res.json({ ok: true, key, activeVersion: parsed.data.version });
  } catch (error) {
    if (error instanceof PromptSegmentError) {
      res.status(422).json({ error: 'prompt_segment_invalid', message: error.message });
      return;
    }
    throw error;
  }
});