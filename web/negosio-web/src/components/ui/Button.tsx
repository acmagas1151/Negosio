import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { Loader2 } from 'lucide-react'
import { cn } from '../../lib/cn'

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'destructive' | 'destructive-outline'
/** `touch` is the 48px operational size for checkout, order entry and anything used on a touch screen. */
type ButtonSize = 'sm' | 'md' | 'touch' | 'lg'

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant
  size?: ButtonSize
  loading?: boolean
  block?: boolean
  leadingIcon?: ReactNode
  trailingIcon?: ReactNode
}

// Every state is explicit: rest, hover, pressed (active), focus (offset ring, below), disabled. Disabled controls are neutral
// (not a faded brand colour) so they cannot be mistaken for an available action. Primary text is --color-on-primary so a
// future dark mode can flip it; destructive keeps white on a >= 4.5:1 red.
const VARIANTS: Record<ButtonVariant, string> = {
  primary:
    'bg-primary-600 text-on-primary hover:bg-primary-700 active:bg-primary-800 ' +
    'disabled:bg-border disabled:text-text-muted disabled:hover:bg-border disabled:active:bg-border',
  secondary:
    'bg-surface text-text-secondary border border-border-strong hover:bg-surface-subtle hover:text-text-primary active:bg-border ' +
    'disabled:bg-surface-subtle disabled:text-text-muted disabled:border-border disabled:hover:bg-surface-subtle',
  ghost:
    'bg-transparent text-text-secondary hover:bg-surface-subtle hover:text-text-primary active:bg-border ' +
    'disabled:text-text-muted disabled:hover:bg-transparent',
  destructive:
    'bg-danger text-white hover:bg-danger-strong active:bg-danger-strong active:brightness-90 ' +
    'disabled:bg-border disabled:text-text-muted disabled:hover:bg-border',
  'destructive-outline':
    'bg-surface text-danger border border-danger hover:bg-danger-light active:bg-danger-light active:brightness-95 ' +
    'disabled:bg-surface-subtle disabled:text-text-muted disabled:border-border disabled:hover:bg-surface-subtle',
}

const SIZES: Record<ButtonSize, string> = {
  sm: 'h-9 px-3 text-sm gap-1.5',
  md: 'h-11 px-5 text-sm gap-2',
  touch: 'h-12 px-5 text-base gap-2',
  lg: 'h-14 px-6 text-base gap-2.5',
}

export function Button({
  variant = 'primary',
  size = 'md',
  loading = false,
  block = false,
  leadingIcon,
  trailingIcon,
  className,
  children,
  disabled,
  type = 'button',
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={cn(
        'inline-flex items-center justify-center whitespace-nowrap rounded-lg font-semibold',
        // The focus ring is offset so it stays distinguishable from a button of a similar colour.
        'transition-colors focus-visible:outline-2 focus-visible:outline-offset-2',
        'focus-visible:outline-focus-ring disabled:cursor-not-allowed',
        VARIANTS[variant],
        SIZES[size],
        block && 'w-full',
        className,
      )}
      {...rest}
    >
      {loading ? (
        <Loader2 className="size-4 animate-spin" aria-hidden="true" />
      ) : (
        leadingIcon
      )}
      {children}
      {!loading && trailingIcon}
    </button>
  )
}
