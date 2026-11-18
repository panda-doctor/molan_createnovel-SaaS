import { useState } from 'react';
import { SlidersHorizontal } from 'lucide-react';
import { ApiError, api } from '../../lib/api';
import { REVIEW_TONE_OPTIONS } from '../../lib/reviewTones';
import type { BookDetail, BookPolicies } from '../../lib/types';
import { Modal } from '../ui/Modal';

/**
 * 书级写作策略面板（记忆窗口 / 群像配比 / 审稿尺度）。
 *
 * 这些参数服务端早就能配（policies_json + zod 校验），但一直没有入口——等于能力建成却用不上。
 * 策略只影响**后续章节**，所以放在详情页而不是建书向导；设定卡生成后也能改。
 * 保存走 PATCH /books/:id（服务端 strict 校验：未知字段或越界值返回 400，这里如实展示）。
 */

const MEMORY_OPTIONS = [0, 1, 3, 5, 8, 10];
const ALWAYS_OPTIONS = [1, 2, 3, 4, 5, 6];
const ROTATE_OPTIONS = [0, 1, 2, 3, 4];
const VILLAIN_EVERY_OPTIONS = [0, 1, 2, 3, 5];

function Field({ label, hint, children }: { label: string; hint: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="text-[13px] font-medium text-ink">{label}</span>
      <span className="mt-0.5 block text-[11.5px] leading-relaxed text-ink-faint">{hint}</span>
      <div className="mt-1.5">{children}</div>
    </label>
  );
}

const selectClass = 'h-9 w-full rounded-xl border border-ink/12 bg-white px-2.5 text-[13px] text-ink disabled:opacity-60';

export function PoliciesPanel({
  book,
  onSaved,
}: {
  book: BookDetail;
  onSaved: (policies: BookPolicies) => void;
}) {
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const policies = book.policies;

  const save = async (next: BookPolicies) => {
    setSaving(true);
    setError('');
    try {
      await api.updateBook(book.id, { policies: next });
      onSaved(next);
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : '保存失败，请稍后重试');
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <button
        onClick={() => setOpen(true)}
        className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-ink/12 bg-white/70 px-3 text-[13px] text-ink transition hover:border-teal-500/40"
      >
        <SlidersHorizontal size={14} /> 写作策略
      </button>

      <Modal open={open} onClose={() => setOpen(false)} title="写作策略" subtitle="生成参数：只影响后续正文与审稿，不改变故事进度、章节蓝图或已生成正文">
        <div className="space-y-4">
          <p className="rounded-xl border border-ink/10 bg-ink/[0.03] px-3 py-2 text-[11.5px] leading-relaxed text-ink-soft">
            这些设置不会推进或回退故事进度。记忆窗口和人物配比会改变后续章节的上下文；审稿尺度只决定是否触发重写。
          </p>

          <Field label="记忆窗口" hint="生成每一章时注入最近几章的摘要；0 表示不注入（省 token，但长程一致性会变弱）">
            <select
              className={selectClass}
              value={policies.memory.recentChapters}
              disabled={saving}
              onChange={(event) => void save({
                ...policies,
                memory: { recentChapters: Number(event.target.value) },
              })}
            >
              {MEMORY_OPTIONS.map((value) => (
                <option key={value} value={value}>{value === 0 ? '不注入' : `最近 ${value} 章`}</option>
              ))}
            </select>
          </Field>

          <Field label="每章固定出场人物" hint="主角团按定位排序后，固定进入每一章的人数（写群像的书可以调大）">
            <select
              className={selectClass}
              value={policies.cast.always}
              disabled={saving}
              onChange={(event) => void save({
                ...policies,
                cast: { ...policies.cast, always: Number(event.target.value) },
              })}
            >
              {ALWAYS_OPTIONS.map((value) => <option key={value} value={value}>{value} 人</option>)}
            </select>
          </Field>

          <Field label="轮换人物" hint="固定席位之外再轮换几个人；0 表示只保留固定席位">
            <select
              className={selectClass}
              value={policies.cast.rotate}
              disabled={saving}
              onChange={(event) => void save({
                ...policies,
                cast: { ...policies.cast, rotate: Number(event.target.value) },
              })}
            >
              {ROTATE_OPTIONS.map((value) => <option key={value} value={value}>{value} 人</option>)}
            </select>
          </Field>

          <Field label="反派登场间隔" hint="每隔几章把轮换席位换成一名反派；0 表示从不注入反派">
            <select
              className={selectClass}
              value={policies.cast.rotateVillainEvery}
              disabled={saving}
              onChange={(event) => void save({
                ...policies,
                cast: { ...policies.cast, rotateVillainEvery: Number(event.target.value) },
              })}
            >
              {VILLAIN_EVERY_OPTIONS.map((value) => (
                <option key={value} value={value}>{value === 0 ? '从不' : `每 ${value} 章`}</option>
              ))}
            </select>
          </Field>

          <details className="rounded-xl border border-ink/8 px-3 py-2">
            <summary className="cursor-pointer text-[12px] text-ink-soft">高级：审稿尺度</summary>
            <div className="mt-3">
              <Field label="审稿尺度" hint="影响审稿模型对叙事问题的判定口径；AI 套话、禁意象、字数这些硬门不受影响">
                <select
                  className={selectClass}
                  value={policies.review.tone}
                  disabled={saving}
                  onChange={(event) => void save({
                    ...policies,
                    review: { tone: event.target.value },
                  })}
                >
                  {REVIEW_TONE_OPTIONS.map((tone) => (
                    <option key={tone.id} value={tone.id}>{tone.label}——{tone.hint}</option>
                  ))}
                </select>
              </Field>
            </div>
          </details>

          {error ? (
            <p className="rounded-xl border border-brick/20 bg-brick/5 px-3 py-2 text-[12.5px] text-brick">{error}</p>
          ) : null}
          <p className="text-[11.5px] text-ink-faint">
            {saving ? '保存中…' : '改动即时生效，不影响已生成的章节。'}
          </p>
        </div>
      </Modal>
    </>
  );
}