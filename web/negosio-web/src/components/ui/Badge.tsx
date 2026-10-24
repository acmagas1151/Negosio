import type { ReactNode } from 'react'
import { CheckCircle2, CircleAlert, TriangleAlert } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { cn } from '../../lib/cn'

type BadgeTone = 'neutral' | 'blue' | 'brand' | 'success' | 'warning' | 'danger' | 'purple'

const TONES: Record<BadgeTone, string> = {
  neutral: 'bg-surface-subtle text-text-secondary border-border-subtle',
  blue: 'bg-primary-50 text-primary-700 border-primary-100',
  // Same classes as `blue`: it follows whichever brand scale is in effect (blue for Retail, teal inside a Resto
  // theme scope), so Resto code never has to call a teal badge "blue".
  brand: 'bg-primary-50 text-primary-700 border-primary-100',
  success: 'bg-success-light text-success-strong border-success/30',
  warning: 'bg-warning-light text-warning-strong border-warning/30',
  danger: 'bg-danger-light text-danger-strong border-danger/30',
  purple: 'bg-purple-light text-purple border-purple/20',
}

// A status never relies on colour alone: the semantic tones carry an icon as well as their label.
const ICONS: Partial<Record<BadgeTone, LucideIcon>> = {
  success: CheckCircle2,
  warning: TriangleAlert,
  danger: CircleAlert,
}

export function Badge({
  tone = 'neutral',
  children,
  className,
}: {
  tone?: BadgeTone
  children: ReactNode
  className?: string
}) {
  const Icon = ICONS[tone]
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5',
        'text-xs font-semibold uppercase tracking-wide',
        TONES[tone],
        className,
      )}
    >
      {Icon && <Icon className="size-3.5 shrink-0" aria-hidden="true" />}
      {children}
    </span>
  )
}
