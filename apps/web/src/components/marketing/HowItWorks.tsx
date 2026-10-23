import { BookMarked, ListChecks, PenLine } from 'lucide-react';

const steps = [
  {
    no: '01',
    icon: BookMarked,
    title: '先把设定卡立住',
    desc: '世界观、能力代价、主角团、反派动机、不可违背的铁律，一次性写死。之后每一章都注入同一份 canon，人物不会越写越不像。',
    detail: ['能力必须有代价', '反派动机可共情', '铁律 ≥ 4 条'],
  },
  {
    no: '02',
    icon: ListChecks,
    title: '一卷一卷地跑',
    desc: '卷蓝图把五章分工写清楚，逐章生成、逐章过质量门。中途关掉页面也没关系，已落库的章节会自动跳过。',
    detail: ['断点续跑', '重复触发不重复落库', '成本按章可见'],
  },
  {
    no: '03',
    icon: PenLine,
    title: '在改稿台上收尾',
    desc: '不需要"重新生成一整章"。选中一段，说明意图，只改这一段；旧稿与新稿并排对比，任何一版都能回滚。',
    detail: ['选区局部重写', '版本 diff', '通过 / 退回留痕'],
  },
];

export function HowItWorks() {
  return (
    <section id="how" className="scroll-mt-20 border-t border-ink/8 px-6 py-20">
      <div className="mx-auto max-w-6xl">
        <div className="max-w-2xl">
          <p className="label">工作方式</p>
          <h2 className="mt-3 font-serif text-[34px] leading-tight tracking-tight">
            不是"一键生成"，是<span className="text-teal-700">一条能收尾的产线</span>
          </h2>
          <p className="mt-4 text-[15px] leading-[1.9] text-ink-soft">
            长篇最难的不是写出第一章，而是第三百章还像同一个人写的。墨阑把可控性放在生成之前，把决定权留在改稿台上。
          </p>
        </div>

        <div className="mt-12 grid gap-5 md:grid-cols-3">
          {steps.map(({ no, icon: Icon, title, desc, detail }) => (
            <article
              key={no}
              className="group relative overflow-hidden rounded-2xl border border-ink/8 bg-white/70 p-6 transition duration-300 hover:-translate-y-1 hover:border-teal-600/25 hover:shadow-paper"
            >
              <span className="absolute right-5 top-4 font-serif text-[42px] leading-none text-ink/[0.06]">{no}</span>
              <span className="grid h-10 w-10 place-items-center rounded-xl bg-teal-600/8 text-teal-700">
                <Icon size={19} />
              </span>
              <h3 className="mt-5 text-[17px] font-semibold tracking-tight">{title}</h3>
              <p className="mt-2.5 text-[13.5px] leading-[1.85] text-ink-soft">{desc}</p>
              <ul className="mt-5 space-y-1.5 border-t border-ink/8 pt-4">
                {detail.map((line) => (
                  <li key={line} className="flex items-center gap-2 text-[12.5px] text-ink-faint">
                    <span className="h-1 w-1 rounded-full bg-teal-500" />
                    {line}
                  </li>
                ))}
              </ul>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}
