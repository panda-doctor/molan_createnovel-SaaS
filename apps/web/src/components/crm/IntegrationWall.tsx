/** 用内联几何图形代替真实商标，避免引入外部图片资源；灰度显示，hover 出现主色。 */
function Mark({ variant }: { variant: number }) {
  const shapes = [
    <g key="0"><circle cx="12" cy="12" r="7" /><circle cx="12" cy="12" r="3" fill="currentColor" /></g>,
    <g key="1"><rect x="5" y="5" width="14" height="14" rx="3" /><rect x="10" y="10" width="4" height="4" fill="currentColor" /></g>,
    <g key="2"><path d="M12 4l8 14H4z" /><path d="M12 10l4 7H8z" fill="currentColor" /></g>,
    <g key="3"><circle cx="9" cy="12" r="5" /><circle cx="15" cy="12" r="5" /></g>,
    <g key="4"><path d="M12 4l7 4v8l-7 4-7-4V8z" /><path d="M12 9l3 1.7v3.4L12 16l-3-1.9v-3.4z" fill="currentColor" /></g>,
    <g key="5"><rect x="4" y="7" width="16" height="3" rx="1.5" /><rect x="4" y="14" width="10" height="3" rx="1.5" fill="currentColor" /></g>,
  ];
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.4" className="h-5 w-5">
      {shapes[variant % shapes.length]}
    </svg>
  );
}

const PARTNERS = [
  { name: '企业微信', note: '线索与聊天记录' },
  { name: '钉钉', note: '审批与待办' },
  { name: '飞书', note: '文档与消息' },
  { name: 'Salesforce', note: '双向同步' },
  { name: 'HubSpot', note: '表单与营销' },
  { name: '金蝶', note: '订单与回款' },
  { name: '用友', note: '客户主数据' },
  { name: 'Zapier', note: '自动化编排' },
  { name: 'Slack', note: '商机动向' },
  { name: 'Notion', note: '方案文档' },
  { name: '企业邮箱', note: '收发件归档' },
  { name: 'Webhook', note: '自定义推送' },
];

export function IntegrationWall() {
  return (
    <section id="integrations" className="scroll-mt-20 border-y border-ink/8 bg-white/45 px-6 py-16 sm:py-20">
      <div className="mx-auto max-w-6xl">
        <div className="max-w-2xl">
          <p className="label">集成生态</p>
          <h2 className="mt-3 font-serif text-[28px] leading-tight tracking-tight sm:text-[32px]">
            不迁移工具栈，也能连成一条线
          </h2>
          <p className="mt-3 text-[14px] leading-relaxed text-ink-soft">
            客户数据留在你自己的系统里，墨阑负责把线索、沟通记录与成交结果对齐。
          </p>
        </div>

        <div className="mt-10 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {PARTNERS.map((partner, index) => (
            <div
              key={partner.name}
              className="group flex items-center gap-3 rounded-xl border border-ink/8 bg-paper/60 px-4 py-3.5 transition duration-300 hover:border-teal-600/25 hover:bg-white"
            >
              <span className="text-ink-faint transition group-hover:text-teal-700">
                <Mark variant={index} />
              </span>
              <span className="min-w-0">
                <span className="block truncate text-[13px] font-medium text-ink">{partner.name}</span>
                <span className="block truncate text-[11px] text-ink-faint">{partner.note}</span>
              </span>
            </div>
          ))}
        </div>

        <p className="mt-4 text-[11.5px] text-ink-faint">
          标识为占位图形，接入以实际开放能力为准。
        </p>
      </div>
    </section>
  );
}
