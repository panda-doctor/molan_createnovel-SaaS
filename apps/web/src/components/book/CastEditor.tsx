import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import type { CanonCharacter } from '../../lib/types';
import { cn } from '../../lib/format';

/**
 * 主角团编辑器（受控组件）。
 *
 * 用途：设定卡生成后人工修改人物 —— 新建页预览步骤、失败态修补、详情页设定卡弹窗共用。
 * 与服务端校验保持一致（apps/api/src/canon.ts#validateCanon）：主角团至少 2 人，
 * 因此少于 2 人时删除按钮直接禁用，避免用户填完才拿到 422。
 */

export const MIN_CAST = 2;
/** 与提示词里的人物呈现篇幅匹配，避免设定卡长到无法注入 */
export const MAX_CAST = 8;
/** 反派命名空间从 C90 开始（mock/prompt 一致），主角编号不得越过 */
const ID_CEILING = 89;

/** 取 C01..C89 中最小的空闲编号：既不与反派撞号，也不因删人留下永久空洞。 */
export function nextCharacterId(team: CanonCharacter[]): string {
  const used = new Set(team.map((item) => item.id));
  for (let n = 1; n <= ID_CEILING; n += 1) {
    const id = `C${String(n).padStart(2, '0')}`;
    if (!used.has(id)) return id;
  }
  // MAX_CAST（8）远小于 89，正常不可达；保底返回 C89 以免产生非法编号
  return `C${ID_CEILING}`;
}

/** 成长弧线在界面上按「一行一条」编辑。 */
export function arcToText(arc?: string[]): string {
  return (arc ?? []).join('\n');
}

export function textToArc(text: string): string[] {
  return text.split('\n').map((line) => line.trim()).filter(Boolean);
}

export function canRemoveCharacter(team: CanonCharacter[]): boolean {
  return team.length > MIN_CAST;
}

const TEXT_FIELDS: Array<{ key: keyof CanonCharacter; label: string; placeholder: string }> = [
  { key: 'role', label: '定位', placeholder: '主角 / 女主 / 同伴' },
  { key: 'personality', label: '性格', placeholder: '嘴硬心软、遇事果断' },
  { key: 'speech_style', label: '说话方式', placeholder: '短句，少解释，偶尔贫嘴' },
  { key: 'deep_motivation', label: '深层动机', placeholder: '守住身边的人' },
  { key: 'appearance_signature', label: '标志性外貌', placeholder: '左手食指有一道旧伤' },
];

export interface CastEditorProps {
  value: CanonCharacter[];
  onChange: (next: CanonCharacter[]) => void;
  disabled?: boolean;
}

export function CastEditor({ value, onChange, disabled = false }: CastEditorProps) {
  const patch = (index: number, key: keyof CanonCharacter, next: string | string[]) => {
    onChange(value.map((item, i) => (i === index ? { ...item, [key]: next } : item)));
  };

  const move = (index: number, delta: number) => {
    const target = index + delta;
    if (target < 0 || target >= value.length) return;
    const next = [...value];
    [next[index], next[target]] = [next[target], next[index]];
    onChange(next);
  };

  const remove = (index: number) => {
    if (!canRemoveCharacter(value)) return;
    onChange(value.filter((_, i) => i !== index));
  };

  const add = () => {
    if (value.length >= MAX_CAST) return;
    onChange([...value, { id: nextCharacterId(value), role: '同伴', name: '' }]);
  };

  const removable = canRemoveCharacter(value);

  return (
    <div className="space-y-3">
      {value.map((character, index) => {
        const nameMissing = !character.name?.trim();
        return (
          <div key={character.id} className="rounded-xl border border-ink/10 bg-white/80 p-3.5">
            <div className="flex items-center gap-2">
              <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-teal-600/10 text-[11px] font-medium text-teal-700">
                {index + 1}
              </span>
              <input
                className={cn('field h-9 flex-1', nameMissing && 'border-brick/40')}
                value={character.name ?? ''}
                maxLength={12}
                disabled={disabled}
                aria-label={`第 ${index + 1} 位角色的姓名`}
                aria-invalid={nameMissing}
                onChange={(event) => patch(index, 'name', event.target.value)}
                placeholder="姓名"
              />
              <span className="shrink-0 text-[10.5px] text-ink-faint">{character.id}</span>
              <div className="flex shrink-0 items-center gap-0.5">
                <button
                  type="button"
                  disabled={disabled || index === 0}
                  onClick={() => move(index, -1)}
                  aria-label={`把第 ${index + 1} 位角色上移`}
                  className="grid h-7 w-7 place-items-center rounded-lg text-ink-faint hover:bg-ink/[0.04] hover:text-ink disabled:opacity-30"
                >
                  <ArrowUp size={13} />
                </button>
                <button
                  type="button"
                  disabled={disabled || index === value.length - 1}
                  onClick={() => move(index, 1)}
                  aria-label={`把第 ${index + 1} 位角色下移`}
                  className="grid h-7 w-7 place-items-center rounded-lg text-ink-faint hover:bg-ink/[0.04] hover:text-ink disabled:opacity-30"
                >
                  <ArrowDown size={13} />
                </button>
                <button
                  type="button"
                  disabled={disabled || !removable}
                  onClick={() => remove(index)}
                  aria-label={`删除第 ${index + 1} 位角色`}
                  title={removable ? '删除这位角色' : `至少保留 ${MIN_CAST} 名主角`}
                  className="grid h-7 w-7 place-items-center rounded-lg text-ink-faint hover:bg-brick/[0.06] hover:text-brick disabled:opacity-30"
                >
                  <Trash2 size={13} />
                </button>
              </div>
            </div>

            <div className="mt-2.5 grid gap-2.5 sm:grid-cols-2">
              {TEXT_FIELDS.map((field) => (
                <label key={field.key} className="block">
                  <span className="mb-1 block text-[11px] text-ink-faint">{field.label}</span>
                  <input
                    className="field h-9"
                    value={(character[field.key] as string | undefined) ?? ''}
                    maxLength={60}
                    disabled={disabled}
                    aria-label={`第 ${index + 1} 位角色的${field.label}`}
                    onChange={(event) => patch(index, field.key, event.target.value)}
                    placeholder={field.placeholder}
                  />
                </label>
              ))}
            </div>

            <label className="mt-2.5 block">
              <span className="mb-1 block text-[11px] text-ink-faint">成长弧线（一行一个阶段）</span>
              <textarea
                className="field min-h-[62px] resize-y py-2 leading-relaxed"
                value={arcToText(character.growth_arc)}
                maxLength={200}
                disabled={disabled}
                aria-label={`第 ${index + 1} 位角色的成长弧线`}
                onChange={(event) => patch(index, 'growth_arc', textToArc(event.target.value))}
                placeholder={'被动卷入\n主动承担\n学会取舍'}
              />
            </label>
          </div>
        );
      })}

      <div className="flex items-center justify-between gap-3">
        <button
          type="button"
          disabled={disabled || value.length >= MAX_CAST}
          onClick={add}
          className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-ink/12 bg-white px-3 text-[12.5px] text-ink hover:border-teal-500/40 disabled:opacity-50"
        >
          <Plus size={13} /> 添加人物
        </button>
        <p className="text-[11px] text-ink-faint">
          至少 {MIN_CAST} 名、最多 {MAX_CAST} 名 · 顺序影响设定卡里的人物呈现次序
        </p>
      </div>
    </div>
  );
}