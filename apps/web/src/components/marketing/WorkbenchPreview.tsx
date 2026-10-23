import { Check, GitCompare, Scissors, Sparkles } from 'lucide-react';

const CHAPTERS = [
  { n: 10, title: '楼下的面包车', status: 'ok' },
  { n: 11, title: '第四次兑换', status: 'ok' },
  { n: 12, title: '旧实验楼', status: 'review' },
  { n: 13, title: '失联的证人', status: 'none' },
];

export function WorkbenchPreview() {
  return (
    <section id="workbench" className="scroll-mt-20 border-t border-ink/8 px-6 py-20">
      <div className="mx-auto max-w-6xl">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="max-w-xl">
            <p className="label">改稿台</p>
            <h2 className="mt-3 font-serif text-[34px] leading-tight tracking-tight">三栏之内，完成从机器稿到可投稿</h2>
          </div>
          <div className="flex flex-wrap gap-2 text-[12px] text-ink-faint">
            <span className="chip border-ink/10 bg-white/70"><Sparkles size={12} /> 选区重写</span>
            <span className="chip border-ink/10 bg-white/70"><GitCompare size={12} /> 版本对比</span>
            <span className="chip border-ink/10 bg-white/70"><Scissors size={12} /> 段落级修订</span>
          </div>
        </div>

        <div className="mt-8 overflow-hidden rounded-2xl border border-ink/10 bg-white shadow-lift">
          <div className="flex h-10 items-center gap-2 border-b border-ink/8 bg-paper-deep/60 px-4">
            <span className="h-2.5 w-2.5 rounded-full bg-brick/40" />
            <span className="h-2.5 w-2.5 rounded-full bg-clay/40" />
            <span className="h-2.5 w-2.5 rounded-full bg-moss/40" />
            <span className="ml-3 text-[11.5px] text-ink-faint">济世积分 · 第一卷 / 第 12 章</span>
            <span className="ml-auto text-[11.5px] text-ink-faint">已自动保存</span>
          </div>

          <div className="grid min-h-[360px] grid-cols-1 md:grid-cols-[190px_1fr_240px]">
            <aside className="border-r border-ink/8 bg-paper/60 p-3">
              <p className="px-2 pb-2 text-[10.5px] uppercase tracking-[0.18em] text-ink-faint">第一卷 · 5 章</p>
              {CHAPTERS.map((chapter) => (
                <div
                  key={chapter.n}
                  className={`mb-0.5 flex items-center gap-2 rounded-lg px-2 py-2 text-[12.5px] ${
                    chapter.n === 12 ? 'bg-teal-600/8 text-teal-800' : 'text-ink-soft'
                  }`}
                >
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      chapter.status === 'ok' ? 'bg-moss' : chapter.status === 'review' ? 'bg-clay' : 'bg-ink/15'
                    }`}
                  />
                  <span className="tabular-nums text-ink-faint">{chapter.n}</span>
                  <span className="truncate">{chapter.title}</span>
                </div>
              ))}
            </aside>

            <div className="editor-paper px-7 py-6">
              <h3 className="font-serif text-[20px] font-semibold">旧实验楼</h3>
              <div className="mt-4 space-y-3 font-serif text-[13.5px] leading-[1.95] text-ink/90">
                <p>楼道的应急灯亮着，绿色的光落在台阶边缘。陈默沿着楼梯往下走，鞋底踩过一滩未干的水迹。</p>
                <p className="rounded bg-clay/10 px-1">
                  门外停着一辆旧面包车，车身上印着人力公司的字样。司机没有下车，只把车窗降下一半，打量着他。
                </p>
                <p>陈默记住了车牌的最后三位，转身走向宿舍区。</p>
              </div>
              <div className="mt-5 inline-flex items-center gap-1.5 rounded-lg border border-teal-600/25 bg-teal-50 px-2.5 py-1.5 text-[11.5px] text-teal-700">
                <Sparkles size={12} />
                选中段落 → 改写为更强的动作描写
              </div>
            </div>

            <aside className="border-l border-ink/8 p-4">
              <p className="text-[10.5px] uppercase tracking-[0.18em] text-ink-faint">审稿意见</p>
              <div className="mt-3 space-y-3">
                <div className="rounded-lg border border-clay/25 bg-clay/6 p-2.5">
                  <p className="text-[11px] font-medium text-clay">P1 · 场景冗余</p>
                  <p className="mt-1 text-[11.5px] leading-relaxed text-ink-soft">
                    面包车一段环境描写可再压缩一句，把信息让给动作。
                  </p>
                </div>
                <div className="rounded-lg border border-ink/10 bg-paper/60 p-2.5">
                  <p className="text-[11px] font-medium text-moss">QC · 全部通过</p>
                  <p className="mt-1 text-[11.5px] text-ink-soft">字数 2,246 · AI 词 1 · 引号外我 0</p>
                </div>
                <div className="flex items-center gap-2 pt-1">
                  <span className="grid h-4 w-4 place-items-center rounded-full bg-moss/15 text-moss"><Check size={10} /></span>
                  <span className="text-[11.5px] text-ink-soft">已通过本章，进入待导出</span>
                </div>
              </div>
            </aside>
          </div>
        </div>
      </div>
    </section>
  );
}
