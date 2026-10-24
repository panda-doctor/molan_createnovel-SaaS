import { Component, type ErrorInfo, type ReactNode } from 'react';
import * as Sentry from '@sentry/react';

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
}

/** 渲染异常兜底：避免白屏，并把错误交给 Sentry（未配置时 captureException 为 no-op）。 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    Sentry.captureException(error, { contexts: { react: { componentStack: info.componentStack } } });
  }

  render(): ReactNode {
    if (!this.state.error) return this.props.children;
    return (
      <div className="mx-auto mt-24 max-w-lg rounded-2xl border border-brick/20 bg-white/80 p-8 text-center">
        <p className="label text-brick">页面出错了</p>
        <h1 className="mt-3 font-serif text-[22px]">这一页没能加载完成</h1>
        <p className="mt-2 text-[13px] leading-relaxed text-ink-soft">
          已自动记录错误。刷新后可以继续，未保存的正文仍保留在本地草稿与版本链中。
        </p>
        <button
          onClick={() => window.location.reload()}
          className="mt-6 inline-flex h-10 items-center rounded-xl bg-teal-600 px-5 text-[13.5px] font-medium text-white hover:bg-teal-500"
        >
          刷新页面
        </button>
      </div>
    );
  }
}
