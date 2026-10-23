import { X } from 'lucide-react';
import type { ReactNode } from 'react';
import { useEffect } from 'react';
import { cn } from '../../lib/format';

export function Modal({
  open,
  onClose,
  title,
  subtitle,
  children,
  width = 'max-w-2xl',
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  children: ReactNode;
  width?: string;
}) {
  useEffect(() => {
    if (!open) return;
    const handler = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <button
        aria-label="关闭"
        className="absolute inset-0 cursor-default bg-ink/25 backdrop-blur-[2px]"
        onClick={onClose}
      />
      <div className={cn('relative w-full animate-fade-up rounded-2xl border border-ink/10 bg-paper shadow-lift', width)}>
        <div className="flex items-start justify-between border-b border-ink/8 px-6 py-4">
          <div>
            <h2 className="text-[17px] font-semibold tracking-tight">{title}</h2>
            {subtitle ? <p className="mt-0.5 text-[13px] text-ink-soft">{subtitle}</p> : null}
          </div>
          <button className="rounded-lg p-1.5 text-ink-faint transition hover:bg-ink/5 hover:text-ink" onClick={onClose}>
            <X size={16} />
          </button>
        </div>
        <div className="max-h-[76vh] overflow-auto px-6 py-5">{children}</div>
      </div>
    </div>
  );
}
