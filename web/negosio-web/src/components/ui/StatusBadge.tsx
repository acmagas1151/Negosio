import { CheckCircle2, CircleAlert, Info, TriangleAlert } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { cn } from '../../lib/cn'

/**
 * The shared status vocabulary. The meaning of a status is fixed and independent of the module colour: success = completed,
 * warning = needs attention, error = failed or blocking, info = neutral update. Ordinary states (Draft, Waiting, Cancelled)
 * are `neutral` unless the context warrants attention. A status always has an icon AND a meaningful label (for example
 * "Payment received", "Ticket overdue", "Payment failed", "Order released") - never colour alone.
 *
 * Keep different domains apart: payment status, kitchen/fulfilment status, diagnostic results and clinical urgency are separate
 * badges with their own labels; this component only styles a state, it never decides or merges one.
 */
export type StatusKind = 'success' | 'warning' | 'error' | 'info' | 'neutral'

const STYLES: Record<StatusKind, { box: string; icon: LucideIcon | null }> = {
  success: { box: 'bg-success-light text-success-strong border-success/30', icon: CheckCircle2 },
  warning: { box: 'bg-warning-light text-warning-strong border-warning/30', icon: TriangleAlert },
  error: { box: 'bg-danger-light text-danger-strong border-danger/30', icon: CircleAlert },
  info: { box: 'bg-info-light text-info-strong border-info/30', icon: Info },
  neutral: { box: 'bg-surface-subtle text-text-secondary border-border-subtle', icon: null },
}

export function StatusBadge({
  kind,
  label,
  className,
  ...rest
}: {
  kind: StatusKind
  /** A meaningful, specific label - not just "OK" or "Status". */
  label: string
  className?: string
} & { 'data-testid'?: string }) {
  const { box, icon: Icon } = STYLES[kind]
  return (
    <span
      data-status={kind}
      className={cn('inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[13px] font-semibold leading-none', box, className)}
      {...rest}
    >
      {Icon && <Icon className="size-4 shrink-0" aria-hidden="true" />}
      {label}
    </span>
  )
}
