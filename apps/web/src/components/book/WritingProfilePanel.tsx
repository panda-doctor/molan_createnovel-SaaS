import { useEffect, useMemo, useState } from 'react';
import { SlidersHorizontal } from 'lucide-react';
import { api, ApiError } from '../../lib/api';
import type { BookDetail, WritingProfile, WritingProfileOptions, WritingProfileSelection } from '../../lib/types';
import { Modal } from '../ui/Modal';

const selectClass = 'h-9 w-full rounded-xl border border-ink/12 bg-white px-2.5 text-[13px] text-ink disabled:opacity-60';

function guessPrimary(genre: string): string {
  if (/系统流|签到|任务面板|金手指/.test(genre)) return 'system';
  if (/玄幻|奇幻|仙侠|修真|修仙|武侠|异能|魔法|末世|星际|科幻/.test(genre)) return 'fantasy';
  if (/悬疑|推理|刑侦|探案|惊悚|诡秘/.test(genre)) return 'mystery';
  if (/古代|古言|宫斗|宅斗|权谋/.test(genre)) return 'ancient_romance';
  if (/言情|甜宠|暗恋|追妻|虐恋|婚恋/.test(genre)) return 'romance';
  if (/历史|军事|战争/.test(genre)) return 'historical';
  if (/游戏|电竞|竞技/.test(genre)) return 'game';
  if (/现实|家庭|生活|成长/.test(genre)) return 'real_life';
  return 'urban';
}

function selectionFromBook(book: BookDetail): WritingProfileSelection {
  const p = book.writingProfile;
  if (p) {
    return {
      primary: p.genre.primary,
      subgenre: p.genre.subgenre,
      platform: book.platform,
      pov: p.narrative.pov,
      voice: p.narrative.voice,
      pacing: p.narrative.pacing,
      storyDrive: p.storyEngine.primaryDrive,
      hookIntensity: p.ending.hookIntensity,
      source: book.writingProfileSource === 'recommended' ? 'recommended' : 'user',
    };
  }
  return {
    primary: guessPrimary(book.genre),
    platform: book.platform,
    pov: 'third_person_limited',
    source: 'recommended',
  };
}

function Field({ label, hint, children }: { label: string; hint: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="text-[13px] font-medium text-ink">{label}</span>
      <span className="mt-0.5 block text-[11.5px] leading-relaxed text-ink-faint">{hint}</span>
      <div className="mt-1.5">{children}</div>
    </label>
  );
}

/** 书籍详情页创作画像面板：查看/调整画像；修改只影响之后入队的任务。 */
export function WritingProfilePanel({
  book,
  onSaved,
}: {
  book: BookDetail;
  onSaved: (profile: WritingProfile, source: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [options, setOptions] = useState<WritingProfileOptions | null>(null);
  const [selection, setSelection] = useState<WritingProfileSelection>(() => selectionFromBook(book));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    setSelection(selectionFromBook(book));
  }, [book]);

  useEffect(() => {
    if (!open || options) return;
    let active = true;
    void api.profileOptions()
      .then((result) => { if (active) setOptions(result); })
      .catch((caught) => {
        if (active) setError(caught instanceof ApiError ? caught.message : '画像选项加载失败');
      });
    return () => { active = false; };
  }, [open, options]);

  const genreOption = useMemo(
    () => options?.genres.find((item) => item.id === selection.primary),
    [options, selection.primary],
  );

  const changePrimary = (primary: string): void => {
    const option = options?.genres.find((item) => item.id === primary);
    setSelection((prev) => ({
      ...prev,
      primary,
      subgenre: option?.subgenres[0]?.id ?? 'general',
      voice: option?.defaultVoice ?? prev.voice,
      pacing: option?.defaultPacing ?? prev.pacing,
      storyDrive: option?.defaultDrive ?? prev.storyDrive,
      hookIntensity: option?.defaultHookIntensity ?? prev.hookIntensity,
      source: 'user',
    }));
  };

  const save = async (): Promise<void> => {
    setSaving(true);
    setError('');
    try {
      const result = await api.updateBookProfile(book.id, { ...selection, platform: book.platform, source: 'user' });
      onSaved(result.writingProfile, result.writingProfileSource);
      setOpen(false);
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : '画像保存失败，请稍后重试');
    } finally {
      setSaving(false);
    }
  };

  const current = book.writingProfile;

  return (
    <>
      <button
        onClick={() => setOpen(true)}
        className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-ink/12 bg-white/70 px-3 text-[13px] text-ink transition hover:border-teal-500/40"
      >
        <SlidersHorizontal size={14} /> 创作画像
      </button>

      <Modal
        open={open}
        onClose={() => { if (!saving) setOpen(false); }}
        title="创作画像"
        subtitle="题材写法、叙事视角、文风与节奏；修改只影响之后入队的任务，已生成章节保持原样"
      >
        <div className="space-y-4">
          {current ? (
            <div className="rounded-xl border border-ink/8 bg-paper/60 px-3 py-2.5 text-[12px] leading-relaxed text-ink-soft">
              当前：{current.genre.primary} / {current.genre.subgenre} · {current.narrative.pov} · {current.narrative.voice} ·
              {' '}{current.narrative.pacing} · {current.storyEngine.primaryDrive}
              <span className="ml-1 text-ink-faint">（v{current.profileVersion}）</span>
            </div>
          ) : (
            <div className="rounded-xl border border-clay/25 bg-clay/[0.05] px-3 py-2.5 text-[12px] leading-relaxed text-clay">
              这本书当前使用传统模式（legacy）。可以为它启用创作画像；启用后只影响后续章节与新任务。
            </div>
          )}

          {options ? (
            <>
              <Field label="一级题材" hint={genreOption?.description ?? '商业题材方向'}>
                <select className={selectClass} value={selection.primary} disabled={saving} onChange={(event) => changePrimary(event.target.value)}>
                  {options.genres.map((genre) => <option key={genre.id} value={genre.id}>{genre.label}</option>)}
                </select>
              </Field>
              <Field label="细分题材" hint="不同细分方向使用不同的章节推进与回报方式">
                <select
                  className={selectClass}
                  value={selection.subgenre ?? 'general'}
                  disabled={saving}
                  onChange={(event) => setSelection((prev) => ({ ...prev, subgenre: event.target.value, source: 'user' }))}
                >
                  {(genreOption?.subgenres.length ? genreOption.subgenres : [{ id: 'general', label: '通用' }])
                    .map((subgenre) => <option key={subgenre.id} value={subgenre.id}>{subgenre.label}</option>)}
                </select>
              </Field>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="叙事视角" hint="第一人称会同步放开 QC 对引号外“我”的限制">
                  <select
                    className={selectClass}
                    value={selection.pov ?? 'third_person_limited'}
                    disabled={saving}
                    onChange={(event) => setSelection((prev) => ({ ...prev, pov: event.target.value, source: 'user' }))}
                  >
                    {options.povs.map((pov) => <option key={pov.id} value={pov.id}>{pov.label}</option>)}
                  </select>
                </Field>
                <Field label="语言风格" hint="影响句式、描写密度、对话与情绪表达">
                  <select
                    className={selectClass}
                    value={selection.voice ?? 'conversational'}
                    disabled={saving}
                    onChange={(event) => setSelection((prev) => ({ ...prev, voice: event.target.value, source: 'user' }))}
                  >
                    {options.voices.map((voice) => <option key={voice.id} value={voice.id}>{voice.label}</option>)}
                  </select>
                </Field>
                <Field label="叙事节奏" hint="影响冲突频率、信息释放和章节结尾">
                  <select
                    className={selectClass}
                    value={selection.pacing ?? 'fast'}
                    disabled={saving}
                    onChange={(event) => setSelection((prev) => ({ ...prev, pacing: event.target.value, source: 'user' }))}
                  >
                    {options.pacings.map((pacing) => <option key={pacing.id} value={pacing.id}>{pacing.label}</option>)}
                  </select>
                </Field>
                <Field label="故事驱动力" hint="读者持续追读的核心动力">
                  <select
                    className={selectClass}
                    value={selection.storyDrive ?? 'career'}
                    disabled={saving}
                    onChange={(event) => setSelection((prev) => ({ ...prev, storyDrive: event.target.value, source: 'user' }))}
                  >
                    {options.storyDrives.map((drive) => <option key={drive.id} value={drive.id}>{drive.label}</option>)}
                  </select>
                </Field>
              </div>
            </>
          ) : (
            <p className="text-[12px] text-ink-faint">{error || '正在加载画像选项…'}</p>
          )}

          {error ? (
            <p className="rounded-xl border border-brick/20 bg-brick/5 px-3 py-2 text-[12.5px] text-brick">{error}</p>
          ) : null}

          <div className="flex items-center justify-end gap-2 border-t border-ink/8 pt-4">
            <button
              onClick={() => setOpen(false)}
              disabled={saving}
              className="inline-flex h-9 items-center rounded-xl border border-ink/12 bg-white px-4 text-[13px] text-ink-soft disabled:opacity-50"
            >
              取消
            </button>
            <button
              onClick={() => void save()}
              disabled={saving || !options}
              className="inline-flex h-9 items-center rounded-xl bg-teal-600 px-4 text-[13px] font-medium text-white transition hover:bg-teal-500 disabled:opacity-50"
            >
              {saving ? '保存中…' : '保存画像'}
            </button>
          </div>
        </div>
      </Modal>
    </>
  );
}
