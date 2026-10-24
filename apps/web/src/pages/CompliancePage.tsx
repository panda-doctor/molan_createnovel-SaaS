import { Link } from 'react-router-dom';
import { ArrowLeft, ShieldCheck } from 'lucide-react';
import { ComplianceStatus } from '../components/compliance/ComplianceStatus';

export default function CompliancePage() {
  return (
    <div className="mx-auto max-w-5xl px-6 py-10">
      <Link to="/app/settings" className="inline-flex items-center gap-1.5 text-[13px] text-ink-soft transition hover:text-ink">
        <ArrowLeft size={14} /> 返回设置
      </Link>

      <header className="mt-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="label">合规状态</p>
          <h1 className="mt-2 flex items-center gap-2 font-serif text-[30px] leading-tight tracking-tight">
            <ShieldCheck size={26} className="text-teal-700" />
            一眼看清账号的合规状态
          </h1>
          <p className="mt-2 max-w-2xl text-[13px] leading-relaxed text-ink-soft">
            邮箱、协议、AI 标识与内容审核集中在这里；所有状态来自服务端，页面不缓存额外个人信息。
          </p>
        </div>
      </header>

      <div className="mt-7">
        <ComplianceStatus />
      </div>
    </div>
  );
}
