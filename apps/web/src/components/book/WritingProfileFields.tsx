import { RotateCcw } from 'lucide-react';
import type { WritingProfileOptions, WritingProfileSelection } from '../../lib/types';
import { cn } from '../../lib/format';
import {
  describeProfileSelection, HOOK_INTENSITY_OPTIONS, subgenreOptionsFor,
} from '../../lib/writingProfile';

/**
 * 创作画像编辑器：题材卡片 + 细分题材 chips + 写法参数（视角/风格/节奏/驱动力/结尾钩子）。
 *
 * 与书籍详情页的 WritingProfilePanel 不同，这里用于「新建书」流程：
 *   - 一级题材用可选卡片（带说明）替代裸下拉，一眼看清商业方向；
 *   - 每个写法参数都即时展示当前选项的说明，而不是只有一串选项名；
 *   - 用户改动后会标记 source=user，并给出「恢复题材推荐」入口。
 */

const FIELD_LABEL = 'text-[12px] font-medium text-ink';

interface WritingProfileFieldsProps {
  options: WritingProfileOptions;
  selection: WritingProfileSelection;
  disabled?: boolean;
  /** 切换一级题材：由父级负责补全该题材的默认细分/风格/节奏/驱动力/钩子 */
  onPrimaryChange: (primary: string) => void;
  /** 修改某个写法参数（视角/风格/节奏/驱动力/细分题材/钩子），父级负责标记 source=user */
  onChange: (patch: Partial<WritingProfileSelection>) => void;
  /** 恢复按题材标签自动推荐（source=recommended）；仅在用户改过后展示 */
  onResetRecommended?: () => void;
}

export function WritingProfileFields({
  options,
  selection,
  disabled = false,
  onPrimaryChange,
  onChange,
  onResetRecommended,
}: WritingProfileFieldsProps) {
  const description = describeProfileSelection(options, selection);
  const subgenres = subgenreOptionsFor(options, selection.primary);
  const customized = selection.source === 'user';

  return (
    <div className="space-y-5">
      {/* 一级题材：可选卡片 */}
      <div>
        <div className="flex items-center justify-between gap-2">
          <p className={FIELD_LABEL}>一级题材</p>
          <span className="text-[11px] text-ink-faint">决定世界观机制、章节推进与读者期待</span>
        </div>
        <div className="mt-2.5 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
          {options.genres.map((genre) => {
            const active = genre.id === selection.primary;
            return (
              <button
                key={genre.id}
                type="button"
                disabled={disabled}
                onClick={() => onPrimaryChange(genre.id)}
                aria-pressed={active}
                className={cn(
                  'rounded-xl border px-3 py-2.5 text-left transition disabled:cursor-not-allowed disabled:opacity-60',
                  active
                    ? 'border-teal-600/40 bg-teal-600/[0.06] shadow-[0_0_0_1px_rgba(42,107,124,0.15)]'
                    : 'border-ink/10 bg-white/60 hover:border-ink/20',
                )}
              >
                <p className={cn('text-[13px] font-medium', active ? 'text-teal-800' : 'text-ink')}>{genre.label}</p>
                <p className="mt-0.5 line-clamp-2 text-[11px] leading-snug text-ink-faint">{genre.description}</p>
              </button>
            );
          })}
        </div>
      </div>

      {/* 细分题材：chips + 说明 */}
      <div>
        <p className={FIELD_LABEL}>细分题材</p>
        <div className="mt-2.5 flex flex-wrap gap-1.5">
          {subgenres.map((subgenre) => {
            const active = subgenre.id === selection.subgenre;
            return (
              <button
                key={subgenre.id}
                type="button"
                disabled={disabled}
                onClick={() => onChange({ subgenre: subgenre.id })}
                aria-pressed={active}
                className={cn(
                  'rounded-full border px-3 py-1.5 text-[12px] transition disabled:cursor-not-allowed disabled:opacity-60',
                  active
                    ? 'border-teal-600/40 bg-teal-600/[0.08] font-medium text-teal-800'
                    : 'border-ink/10 bg-white/60 text-ink-soft hover:border-ink/25',
                )}
              >
                {subgenre.label}
              </button>
            );
          })}
        </div>
        <p className="mt-2 text-[11.5px] leading-relaxed text-ink-faint">{description.subgenreDescription}</p>
      </div>

      {/* 写法参数：视角 / 风格 / 节奏 / 驱动力 / 钩子 */}
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block">
          <span className={FIELD_LABEL}>叙事视角</span>
          <select
            className="field mt-1.5"
            value={selection.pov ?? 'third_person_limited'}
            disabled={disabled}
            onChange={(event) => onChange({ pov: event.target.value })}
          >
            {options.povs.map((pov) => <option key={pov.id} value={pov.id}>{pov.label}</option>)}
          </select>
          <span className="mt-1 block text-[11.5px] leading-relaxed text-ink-faint">{description.povHint}</span>
        </label>
        <label className="block">
          <span className={FIELD_LABEL}>语言风格</span>
          <select
            className="field mt-1.5"
            value={selection.voice ?? 'conversational'}
            disabled={disabled}
            onChange={(event) => onChange({ voice: event.target.value })}
          >
            {options.voices.map((voice) => <option key={voice.id} value={voice.id}>{voice.label}</option>)}
          </select>
          <span className="mt-1 block text-[11.5px] leading-relaxed text-ink-faint">{description.voiceHint}</span>
        </label>
        <label className="block">
          <span className={FIELD_LABEL}>叙事节奏</span>
          <select
            className="field mt-1.5"
            value={selection.pacing ?? 'fast'}
            disabled={disabled}
            onChange={(event) => onChange({ pacing: event.target.value })}
          >
            {options.pacings.map((pacing) => <option key={pacing.id} value={pacing.id}>{pacing.label}</option>)}
          </select>
          <span className="mt-1 block text-[11.5px] leading-relaxed text-ink-faint">{description.pacingHint}</span>
        </label>
        <label className="block">
          <span className={FIELD_LABEL}>故事驱动力</span>
          <select
            className="field mt-1.5"
            value={selection.storyDrive ?? 'career'}
            disabled={disabled}
            onChange={(event) => onChange({ storyDrive: event.target.value })}
          >
            {options.storyDrives.map((drive) => <option key={drive.id} value={drive.id}>{drive.label}</option>)}
          </select>
          <span className="mt-1 block text-[11.5px] leading-relaxed text-ink-faint">{description.driveHint}</span>
        </label>
        <label className="block sm:col-span-2">
          <span className={FIELD_LABEL}>结尾钩子强度</span>
          <div className="mt-1.5 grid grid-cols-3 gap-2">
            {HOOK_INTENSITY_OPTIONS.map((hook) => {
              const active = hook.id === selection.hookIntensity;
              return (
                <button
                  key={hook.id}
                  type="button"
                  disabled={disabled}
                  onClick={() => onChange({ hookIntensity: hook.id })}
                  aria-pressed={active}
                  className={cn(
                    'rounded-xl border px-3 py-2 text-left transition disabled:cursor-not-allowed disabled:opacity-60',
                    active
                      ? 'border-teal-600/40 bg-teal-600/[0.06] shadow-[0_0_0_1px_rgba(42,107,124,0.15)]'
                      : 'border-ink/10 bg-white/60 hover:border-ink/20',
                  )}
                >
                  <span className={cn('block text-[12.5px] font-medium', active ? 'text-teal-800' : 'text-ink')}>{hook.label}</span>
                  <span className="mt-0.5 block text-[11px] leading-snug text-ink-faint">{hook.hint}</span>
                </button>
              );
            })}
          </div>
        </label>
      </div>

      {/* 摘要 + 恢复推荐 */}
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-ink/8 bg-paper/60 px-3 py-2.5">
        <p className="min-w-0 flex-1 text-[11.5px] leading-relaxed text-ink-soft">
          当前画像：
          <span className="font-medium text-ink">{description.genreLabel}</span> · {description.subgenreLabel} · {description.povLabel} ·
          {' '}{description.voiceLabel} · {description.pacingLabel} · {description.driveLabel} · {description.hookLabel}
        </p>
        {customized && onResetRecommended ? (
          <button
            type="button"
            onClick={onResetRecommended}
            disabled={disabled}
            className="inline-flex items-center gap-1 rounded-lg border border-ink/10 bg-white px-2 py-1 text-[11px] text-teal-700 transition hover:border-teal-500/40 disabled:opacity-50"
          >
            <RotateCcw size={11} /> 恢复题材推荐
          </button>
        ) : null}
      </div>
    </div>
  );
}
