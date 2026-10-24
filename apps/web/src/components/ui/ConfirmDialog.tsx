import type { ReactNode } from 'react';
import { AlertTriangle, Loader2 } from 'lucide-react';
import { Modal } from './Modal';

/** 统一确认弹窗：危险操作使用 danger 色调，替代原生 confirm。 */
export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel = '确认',
  cancelLabel = '取消',
  tone = 'default',
  busy = false,
  onConfirm,
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  description?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'default' | 'danger';
  busy?: boolean;
  onConfirm: () => void;
  onClose: () => void;
  children?: ReactNode;
}) {
  const danger = tone === 'danger';

  return (
    <Modal
      open={open}
      onClose={() => {
        if (!busy) onClose();
      }}
      title={title}
      width="max-w-md"
    >
      <div className="space-y-4">
        <div className="flex items-start gap-2.5">
          {danger ? <AlertTriangle size={17} className="mt-0.5 shrink-0 text-brick" /> : null}
          {description ? (
            <p className={`text-[13px] leading-relaxed ${danger ? 'text-ink-soft' : 'text-ink-soft'}`}>
              {description}
            </p>
          ) : null}
        </div>
        {children}
        <div className="flex items-center justify-end gap-2">
          <button
            onClick={onClose}
            disabled={busy}
            className="inline-flex h-9 items-center rounded-xl border border-ink/12 bg-white/70 px-4 text-[13px] text-ink-soft transition hover:border-ink/20 disabled:opacity-50"
          >
            {cancelLabel}
          </button>
          <button
            onClick={onConfirm}
            disabled={busy}
            className={`inline-flex h-9 items-center gap-1.5 rounded-xl px-4 text-[13px] font-medium text-white transition disabled:opacity-50 ${
              danger ? 'bg-brick hover:bg-brick/90' : 'bg-teal-600 hover:bg-teal-500'
            }`}
          >
            {busy ? <Loader2 size={13} className="animate-spin" /> : null}
            {busy ? '处理中' : confirmLabel}
          </button>
        </div>
      </div>
    </Modal>
  );
}
