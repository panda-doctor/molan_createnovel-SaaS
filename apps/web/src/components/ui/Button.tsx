import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { cn } from '../../lib/format';

type Variant = 'primary' | 'ghost' | 'quiet' | 'danger';
type Size = 'sm' | 'md' | 'lg';

interface Props extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
  icon?: ReactNode;
}

const VARIANTS: Record<Variant, string> = {
  primary: 'bg-teal-600 text-white hover:bg-teal-500 active:bg-teal-700 shadow-[0_10px_24px_-14px_rgba(27,75,90,0.9)]',
  ghost: 'border border-ink/12 bg-white/70 text-ink hover:border-teal-500/40 hover:bg-white',
  quiet: 'text-ink-soft hover:bg-ink/5 hover:text-ink',
  danger: 'border border-brick/25 bg-brick/5 text-brick hover:bg-brick/10',
};

const SIZES: Record<Size, string> = {
  sm: 'h-8 px-3 text-[13px] rounded-lg gap-1.5',
  md: 'h-10 px-4 text-sm rounded-xl gap-2',
  lg: 'h-12 px-6 text-[15px] rounded-xl gap-2',
};

export function Button({ variant = 'ghost', size = 'md', icon, className, children, ...rest }: Props) {
  return (
    <button
      className={cn(
        'inline-flex select-none items-center justify-center font-medium transition duration-200 focus-ring',
        'disabled:cursor-not-allowed disabled:opacity-45',
        VARIANTS[variant],
        SIZES[size],
        className,
      )}
      {...rest}
    >
      {icon}
      {children}
    </button>
  );
}
