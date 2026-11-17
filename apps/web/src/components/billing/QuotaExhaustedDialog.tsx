import { ArrowUpRight, Clock, Sparkles } from 'lucide-react';
import { Modal } from '../ui/Modal';

/**
 * 当日生成额度用完的提醒弹窗。
 *
 * 为什么用弹窗而不是行内红字：
 *   - 行内提示一闪而过，作者往往没看到就被按钮禁用；
 *   - 额度用完后唯一的有效动作是「升级」或「明天再来」，需要明确二选一；
 *   - 旧文案写死「每天 1 章」，对创作者/工作室是错的，这里按方案区分。
 */
export function QuotaExhaustedDialog({
  open,
  onClose,
  onUpgrade,
  plan,
  used,
  limit,
}: {
  open: boolean;
  onClose: () => void;
  onUpgrade: () => void;
  plan?: string | null;
  used?: number | null;
  limit?: number | null;
}) {
  const isTrial = plan === 'trial' || !plan;
  const planLabel = plan === 'studio' ? '工作室版' : plan === 'creator' ? '创作者' : '试用版';
  const perDay = limit ?? (isTrial ? 1 : plan === 'studio' ? 6 : 4);
  const usedText = typeof used === 'number' ? `今日已生成 ${used} / ${perDay} 章。` : '';

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="今日生成额度已用完"
      subtitle={`${planLabel} · 每天 ${perDay} 章${isTrial ? '（新章与重生成合计）' : ''}`}
      width="max-w-lg"
    >
      <div className="space-y-4">
        <p className="text-[13px] leading-relaxed text-ink-soft">
          {usedText}
          {isTrial
            ? '试用版每天只能生成或重生成 1 章，额度用完后需要等到明天，或升级方案立即继续。'
            : '当前方案的每日额度已经用完，明天会自动恢复；升级方案可以立即获得更高的每日章数。'}
        </p>

        <div className="grid gap-2 sm:grid-cols-2">
          <div className="rounded-xl border border-ink/10 bg-paper/60 p-3">
            <p className="flex items-center gap-1.5 text-[12px] text-ink-faint">
              <Clock size={12} /> 明天再来
            </p>
            <p className="mt-1 text-[12.5px] leading-relaxed text-ink-soft">
              每天 00:00（东八区）自动恢复，不需要操作。
            </p>
          </div>
          <div className="rounded-xl border border-teal-600/20 bg-teal-600/[0.04] p-3">
            <p className="flex items-center gap-1.5 text-[12px] text-teal-700">
              <Sparkles size={12} /> 升级方案
            </p>
            <p className="mt-1 text-[12.5px] leading-relaxed text-ink-soft">
              创作者每天 4 章、工作室每天 6 章，升级后立即生效。
            </p>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            onClick={onClose}
            className="inline-flex h-9 items-center rounded-xl border border-ink/12 bg-white/70 px-4 text-[13px] text-ink-soft transition hover:border-ink/20"
          >
            明天再来
          </button>
          <button
            onClick={onUpgrade}
            className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-teal-600 px-4 text-[13px] font-medium text-white transition hover:bg-teal-500"
          >
            升级方案 <ArrowUpRight size={13} />
          </button>
        </div>
      </div>
    </Modal>
  );
}
