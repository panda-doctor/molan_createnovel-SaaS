import { Link } from 'react-router-dom';
import { ArrowRight, Check, FileText, Sparkles } from 'lucide-react';

const PREVIEW = [
  '走廊尽头的窗户开着，风把公告栏上的纸吹得翻卷。陈默停在门口，先看了一眼墙上的时钟，七点四十二分。',
  '自习区只剩两盏灯，长桌上摊着一本翻到一半的账本。温柚坐在最里面，背对着门，肩线绷得很紧。',
  '“这笔钱不是学费。”他把账本转过来，指尖点在其中一行，“是保证金。”',
];

export function Hero() {
  return (
    <section className="relative overflow-hidden px-6 pb-16 pt-32">
      <div className="pointer-events-none absolute -right-40 top-10 h-[520px] w-[520px] rounded-full bg-teal-500/8 blur-3xl" />
      <div className="pointer-events-none absolute -left-32 top-56 h-[380px] w-[380px] rounded-full bg-clay/8 blur-3xl" />

      <div className="mx-auto grid max-w-6xl items-center gap-14 lg:grid-cols-[1.05fr_1fr]">
        <div className="animate-fade-up">
          <div className="inline-flex items-center gap-2 rounded-full border border-teal-600/20 bg-white/60 px-3 py-1.5 text-[12px] text-teal-700">
            <Sparkles size={13} />
            面向长篇连载作者的写作系统
          </div>

          <h1 className="mt-6 font-serif text-[46px] leading-[1.15] tracking-tight text-ink sm:text-[56px]">
            一句话，
            <br />
            写出<span className="relative mx-1 text-teal-700">
              一本书的骨架
              <span className="absolute inset-x-0 -bottom-1 h-[6px] rounded-full bg-teal-600/15" />
            </span>
          </h1>

          <p className="mt-6 max-w-xl text-[15.5px] leading-[1.9] text-ink-soft">
            墨阑把设定卡、卷蓝图、逐章质量门和三栏改稿台连成一条线。
            你带自己的 DeepSeek Key，我们只负责让每一章都<strong className="font-medium text-ink">写得出、看得见、改得动</strong>。
          </p>

          <div className="mt-9 flex flex-wrap items-center gap-3">
            <Link
              to="/register"
              className="group inline-flex h-12 items-center gap-2 rounded-xl bg-teal-600 px-6 text-[15px] font-medium text-white shadow-[0_18px_36px_-18px_rgba(27,75,90,0.9)] transition hover:bg-teal-500"
            >
              用我的 Key 开始
              <ArrowRight size={16} className="transition group-hover:translate-x-0.5" />
            </Link>
            <a
              href="#how"
              className="inline-flex h-12 items-center gap-2 rounded-xl border border-ink/12 bg-white/60 px-5 text-[15px] text-ink transition hover:border-teal-500/40 hover:bg-white"
            >
              <FileText size={16} />
              看一章真实产出
            </a>
          </div>

          <div className="mt-8 flex flex-wrap items-center gap-x-6 gap-y-2 text-[12.5px] text-ink-faint">
            {['自带 Key，不抽成 token 费用', '设定卡贯穿全书', '生成与改稿同屏'].map((text) => (
              <span key={text} className="inline-flex items-center gap-1.5">
                <Check size={13} className="text-moss" />
                {text}
              </span>
            ))}
          </div>
        </div>

        <div className="relative animate-fade-up pb-16 [animation-delay:120ms]">
          <div className="relative rotate-[1.2deg] rounded-2xl border border-ink/10 bg-white p-6 shadow-lift transition duration-500 hover:rotate-0">
            <div className="flex items-center justify-between border-b border-ink/8 pb-3">
              <div>
                <p className="text-[11px] uppercase tracking-[0.2em] text-ink-faint">第一卷 · 第 12 章</p>
                <h3 className="mt-1 font-serif text-[19px] font-semibold">旧实验楼</h3>
              </div>
              <span className="chip border-clay/30 bg-clay/10 text-clay">
                <span className="h-1.5 w-1.5 rounded-full bg-clay" />
                待复审
              </span>
            </div>

            <div className="mt-4 space-y-3 font-serif text-[14.5px] leading-[1.95] text-ink/90">
              {PREVIEW.map((paragraph, index) => (
                <p key={paragraph} className={index === 1 ? 'bg-clay/8 px-1' : ''}>
                  {paragraph}
                </p>
              ))}
            </div>

            <div className="mt-6 flex items-center justify-between border-t border-ink/8 pt-3 text-[11.5px] text-ink-faint">
              <div className="flex items-center gap-3">
                <span>2,246 字</span>
                <span>AI 词 1</span>
                <span>对话 24%</span>
              </div>
              <span className="chip border-clay/25 bg-clay/8 text-clay">1 条 P1 建议</span>
            </div>
          </div>

          <div className="absolute bottom-0 right-5 z-10 rotate-1 rounded-xl border border-ink/10 bg-white/95 px-3.5 py-2.5 shadow-paper">
            <p className="text-[11px] text-ink-faint">质量门 · 设定卡注入</p>
            <p className="mt-0.5 flex items-center gap-1 text-[13px] font-medium text-moss">
              <Check size={13} /> 4/4 通过 · 4 条铁律
            </p>
          </div>

          <div className="absolute -bottom-2 left-10 right-10 h-8 rounded-full bg-ink/10 blur-2xl" />
        </div>
      </div>
    </section>
  );
}
