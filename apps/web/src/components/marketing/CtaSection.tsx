import { Link } from 'react-router-dom';
import { ArrowRight, Check } from 'lucide-react';

const POINTS = [
  '14 天完整功能试用，无需信用卡',
  '自带 DeepSeek Key，token 成本自己掌握',
  '正文、设定卡与版本可随时导出，不锁定供应商',
];

export function CtaSection() {
  return (
    <section id="start" className="scroll-mt-20 bg-teal-700 px-6 py-16 text-paper sm:py-20">
      <div className="mx-auto grid max-w-6xl items-center gap-10 lg:grid-cols-[1fr_1fr]">
        <div>
          <p className="text-[11px] font-medium uppercase tracking-[0.18em] text-paper/55">开始写作</p>
          <h2 className="mt-3 font-serif text-[30px] leading-tight tracking-tight sm:text-[34px]">
            把下一章，
            <br />
            交给一套能改的工作台
          </h2>
          <p className="mt-4 max-w-lg text-[14px] leading-[1.9] text-paper/70">
            注册后先用演示模式走完「建书 → 设定卡 → 生成一卷 → 改稿 → 导出」，
            再绑定自己的 Key。写不下去时，至少知道问题出在设定、蓝图还是正文。
          </p>

          <ul className="mt-7 space-y-2.5">
            {POINTS.map((point) => (
              <li key={point} className="flex items-start gap-2 text-[13px] text-paper/75">
                <Check size={15} className="mt-0.5 shrink-0 text-paper/60" />
                {point}
              </li>
            ))}
          </ul>
        </div>

        <div className="rounded-2xl bg-white p-7 text-ink shadow-lift">
          <h3 className="font-serif text-[24px] leading-tight">免费试用 14 天</h3>
          <p className="mt-2 text-[13px] leading-relaxed text-ink-soft">
            试用版可创建 1 本书、每天生成 1 章，功能与付费版一致；到期后已有书籍仍可阅读、改稿与导出。
          </p>
          <Link
            to="/register"
            className="mt-6 inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-teal-600 text-[14.5px] font-medium text-white transition hover:bg-teal-500"
          >
            创建账号，开始第一本
            <ArrowRight size={15} />
          </Link>
          <p className="mt-3 text-center text-[11.5px] text-ink-faint">
            已有账号？<Link to="/login" className="text-teal-700 hover:underline">直接登录</Link>
          </p>
        </div>
      </div>
    </section>
  );
}
