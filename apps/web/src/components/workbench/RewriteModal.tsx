import { useEffect, useState } from 'react';
import { Loader2, Sparkles } from 'lucide-react';
import { Modal } from '../ui/Modal';
import { api } from '../../lib/api';

const PRESETS = ['更有画面感', '压缩一句，信息让给动作', '加强人物语气，去掉解释', '补一个具体的感官细节'];

export function RewriteModal({
  open,
  onClose,
  chapterId,
  selection,
  onApply,
}: {
  open: boolean;
  onClose: () => void;
  chapterId: string;
  selection: string;
  onApply: (text: string) => boolean;
}) {
  const [instruction, setInstruction] = useState(PRESETS[0]);
  const [result, setResult] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (open) {
      setResult('');
      setError('');
    }
  }, [open, selection]);

  const run = async () => {
    setLoading(true);
    setError('');
    setResult('');
    try {
      const response = await api.rewrite(chapterId, selection, instruction);
      setResult(response.text);
    } catch (caught) {
      setError(String((caught as Error).message));
    } finally {
      setLoading(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="局部重写" subtitle={`已选中 ${selection.length} 字，只改这一段`} width="max-w-4xl">
      <div className="flex flex-wrap gap-2">
        {PRESETS.map((preset) => (
          <button
            key={preset}
            onClick={() => setInstruction(preset)}
            className={
              instruction === preset
                ? 'rounded-full border border-teal-600/35 bg-teal-600/[0.07] px-3 py-1.5 text-[12px] text-teal-800'
                : 'rounded-full border border-ink/10 px-3 py-1.5 text-[12px] text-ink-soft transition hover:border-ink/25'
            }
          >
            {preset}
          </button>
        ))}
      </div>

      <input
        className="field mt-3"
        value={instruction}
        onChange={(event) => setInstruction(event.target.value)}
        placeholder="也可以直接写你的修改意图"
      />

      <div className="mt-4 grid gap-4 md:grid-cols-2">
        <div className="rounded-xl border border-ink/8 bg-paper/60">
          <p className="border-b border-ink/8 px-3 py-2 text-[11.5px] text-ink-faint">原文</p>
          <div className="max-h-[38vh] overflow-auto px-3 py-3 font-serif text-[13px] leading-[1.9] text-ink/75">{selection}</div>
        </div>
        <div className="rounded-xl border border-teal-600/20 bg-teal-600/[0.03]">
          <p className="border-b border-teal-600/15 px-3 py-2 text-[11.5px] text-teal-700">改写结果</p>
          <div className="max-h-[38vh] overflow-auto px-3 py-3 font-serif text-[13px] leading-[1.9]">
            {loading ? (
              <span className="inline-flex items-center gap-2 text-ink-faint"><Loader2 size={14} className="animate-spin" /> 正在改写</span>
            ) : result ? (
              result
            ) : (
              <span className="text-[12.5px] text-ink-faint">选择修改意图后生成，不会自动覆盖正文。</span>
            )}
          </div>
        </div>
      </div>

      {error ? <p className="mt-3 rounded-lg border border-brick/20 bg-brick/5 px-3 py-2 text-[12px] text-brick">{error}</p> : null}

      <div className="mt-5 flex flex-wrap items-center justify-end gap-2 border-t border-ink/8 pt-4">
        <button className="inline-flex h-9 items-center rounded-lg px-3 text-[13px] text-ink-soft hover:bg-ink/5" onClick={onClose}>
          {result ? '放弃' : '取消'}
        </button>
        {result ? (
          <>
            <button
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-ink/12 bg-white/70 px-3.5 text-[13px] text-ink-soft transition hover:border-teal-500/40 disabled:opacity-50"
              disabled={loading}
              onClick={run}
            >
              {loading ? <Loader2 size={14} className="animate-spin" /> : <Sparkles size={14} />}
              再来一版
            </button>
            <button
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-teal-600 px-3.5 text-[13px] font-medium text-white hover:bg-teal-500"
              onClick={() => { if (onApply(result)) onClose(); }}
            >
              替换选区
            </button>
          </>
        ) : (
          <button
            className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-teal-600 px-3.5 text-[13px] font-medium text-white hover:bg-teal-500 disabled:opacity-50"
            disabled={loading}
            onClick={run}
          >
            {loading ? <Loader2 size={14} className="animate-spin" /> : <Sparkles size={14} />}
            生成改写
          </button>
        )}
      </div>
    </Modal>
  );
}
