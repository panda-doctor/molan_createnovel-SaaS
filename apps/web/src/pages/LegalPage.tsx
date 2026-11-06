import { Link } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';

type LegalKind = 'terms' | 'privacy' | 'content';

interface Section {
  heading: string;
  paragraphs?: string[];
  bullets?: string[];
}

interface LegalDoc {
  title: string;
  updatedAt: string;
  intro: string;
  sections: Section[];
}

const DOCS: Record<LegalKind, LegalDoc> = {
  terms: {
    title: '用户协议',
    updatedAt: '2026-10-23',
    intro:
      '本协议是你与墨阑（下称“本服务”）之间的服务约定。注册或使用本服务即表示你已阅读并同意本协议。',
    sections: [
      {
        heading: '一、服务内容',
        paragraphs: [
          '本服务提供长篇网文创作辅助：设定卡管理、分卷与章节生成、质量门检查、改稿与导出。',
          '生成能力由你自行绑定的第三方模型账号提供计费与额度，本服务不代付 token 费用，也不对模型输出作出可用性承诺。',
        ],
      },
      {
        heading: '二、账号与安全',
        bullets: [
          '你应提供真实可用的邮箱，并妥善保管账号密码；因保管不当造成的损失由你承担。',
          'API Key 采用 AES-256-GCM 信封加密存储，仅在生成任务进程内解密，接口只回显后四位。',
          '发现账号被他人使用时，应立即修改密码或注销账号，并联系我们。',
        ],
      },
      {
        heading: '三、内容与权利',
        bullets: [
          '你上传的设定、正文与修改稿归你所有；本服务不将其用于训练、不署名、不二次分发。',
          '你可随时导出全部数据（设置 → 数据与隐私 → 导出我的数据）。',
          '使用 AI 辅助生成的内容，你需自行核实其原创性并承担发布责任；发布时应遵守目标平台对 AI 内容的规定。',
        ],
      },
      {
        heading: '四、使用规范',
        paragraphs: [
          '你不得利用本服务生成、存储或传播违反法律法规或本服务《内容规范》的内容。违规内容将被删除，情节严重时账号将被停用。',
        ],
      },
      {
        heading: '五、服务变更与终止',
        bullets: [
          '本服务可能调整功能或停止运营，重大变更会提前在站内通知。',
          '你可随时在设置页注销账号；注销后账号数据不可恢复。',
        ],
      },
      {
        heading: '六、免责与争议',
        paragraphs: [
          '因网络、第三方模型服务或不可抗力导致的中断，本服务不承担间接损失。',
          '本协议适用中华人民共和国法律；争议优先协商解决，协商不成按服务提供方所在地法院管辖。',
        ],
      },
    ],
  },
  privacy: {
    title: '隐私政策',
    updatedAt: '2026-10-23',
    intro: '我们只收集提供服务所必需的信息，并按最小必要原则处理。',
    sections: [
      {
        heading: '一、我们收集什么',
        bullets: [
          '账号信息：邮箱、笔名、密码哈希（scrypt，不可逆）。',
          '创作数据：书籍设定、卷章正文、版本记录、质检与审稿结果。',
          '密钥信息：你绑定的 API Key 密文与后四位，用于调用模型。',
          '使用记录：登录事件、调用次数与字符数、任务状态，用于配额与排障。',
          '技术日志：请求路径、状态码、耗时与请求 ID；日志默认不记录完整正文与密钥。',
        ],
      },
      {
        heading: '二、如何使用',
        bullets: [
          '完成登录、生成、质检与导出等核心功能。',
          '计算配额、排查故障、防止滥用（登录与留资接口有频率限制）。',
          '我们不会将你的内容用于广告投放或模型训练。',
        ],
      },
      {
        heading: '三、第三方共享',
        paragraphs: [
          '只有在你绑定 Key 并触发生成时，提示词与上下文才会发送给你自行选择的国内模型服务商（如 DeepSeek、硅基流动、月之暗面等），其处理行为适用该服务商的隐私政策。',
          '除法律要求外，我们不会向其他第三方提供你的个人信息。',
        ],
      },
      {
        heading: '四、存储与安全',
        bullets: [
          '书稿存放于部署方自有的数据库中，容器重建不影响数据。',
          '密码不可逆哈希、密钥信封加密、会话采用 HttpOnly + SameSite Cookie。',
          '建议部署方启用 HTTPS、定期备份，并限制数据库文件访问权限。',
        ],
      },
      {
        heading: '五、你的权利',
        bullets: [
          '导出：设置 → 数据与隐私 → 导出我的数据（JSON）。',
          '更正：可在设置页修改笔名与密钥。',
          '删除：注销账号会级联删除书籍、章节、版本、通知与调用记录，且不可恢复。',
        ],
      },
      {
        heading: '六、保留期与联系',
        paragraphs: [
          '账号存续期间保留创作数据；注销后立即删除。备份文件按部署方设定的保留策略滚动覆盖。',
          '隐私相关问题可通过站内通知渠道联系部署方。',
        ],
      },
    ],
  },
  content: {
    title: '内容规范',
    updatedAt: '2026-10-23',
    intro: '本规范适用于你通过本服务生成、编辑、存储与导出的全部内容。',
    sections: [
      {
        heading: '一、禁止内容',
        bullets: [
          '违反法律法规、危害国家安全与社会公共利益的内容。',
          '淫秽色情、暴力血腥、恐怖主义与极端主义内容。',
          '侵犯他人著作权、商标权、肖像权、隐私或商业秘密的内容。',
          '诽谤、侮辱、歧视，以及针对未成年人的有害内容。',
          '以欺骗为目的的虚假信息，或冒充官方机构的内容。',
        ],
      },
      {
        heading: '二、AI 辅助创作与内容标识',
        bullets: [
          'AI 生成的是初稿，作者需对事实、设定一致性与最终发布内容负责。',
          '不得用本服务批量生成垃圾内容、刷量或规避平台审核。',
          '平台会对输入与生成内容进行安全审核，并在导出文件文首加入显式 AI 声明、文末写入机器可读标识。',
          '生成台账会记录模型、标识版本与生成时间，留存不少于 6 个月，用于合规审计与问题追溯。',
          '发布到第三方平台时，还应遵守该平台关于 AI 生成内容的标注要求。',
        ],
      },
      {
        heading: '三、平台处置',
        paragraphs: [
          '发现违规内容时，我们可要求限期整改、删除内容或停用账号；涉嫌违法的，将依法向主管部门报告。',
        ],
      },
    ],
  },
};

const PATHS: Record<LegalKind, string> = {
  terms: '/terms',
  privacy: '/privacy',
  'content': '/content-policy',
};

export function LegalPage({ kind }: { kind: LegalKind }) {
  const doc = DOCS[kind];
  const others = (Object.keys(DOCS) as LegalKind[]).filter((key) => key !== kind);

  return (
    <div className="min-h-screen px-6 py-12">
      <div className="mx-auto max-w-3xl">
        <Link to="/" className="inline-flex items-center gap-1.5 text-[12.5px] text-ink-soft hover:text-ink">
          <ArrowLeft size={14} /> 返回首页
        </Link>

        <h1 className="mt-6 font-serif text-[32px] leading-tight tracking-tight">{doc.title}</h1>
        <p className="mt-2 text-[12px] text-ink-faint">最近更新：{doc.updatedAt} · 本文为通用模板，部署方应经法务审阅后使用</p>
        <p className="mt-5 text-[14px] leading-[1.9] text-ink-soft">{doc.intro}</p>

        <div className="mt-8 space-y-7">
          {doc.sections.map((section) => (
            <section key={section.heading}>
              <h2 className="text-[15.5px] font-medium text-ink">{section.heading}</h2>
              {section.paragraphs?.map((text) => (
                <p key={text} className="mt-2 text-[13.5px] leading-[1.9] text-ink-soft">{text}</p>
              ))}
              {section.bullets ? (
                <ul className="mt-2.5 space-y-1.5">
                  {section.bullets.map((text) => (
                    <li key={text} className="flex gap-2 text-[13.5px] leading-[1.85] text-ink-soft">
                      <span className="mt-2 h-1 w-1 shrink-0 rounded-full bg-ink-faint" />
                      {text}
                    </li>
                  ))}
                </ul>
              ) : null}
            </section>
          ))}
        </div>

        <div className="mt-10 flex flex-wrap gap-4 border-t border-ink/8 pt-5 text-[12.5px]">
          {others.map((key) => (
            <Link key={key} to={PATHS[key]} className="text-teal-700 hover:underline">
              {DOCS[key].title}
            </Link>
          ))}
        </div>
      </div>
    </div>
  );
}
