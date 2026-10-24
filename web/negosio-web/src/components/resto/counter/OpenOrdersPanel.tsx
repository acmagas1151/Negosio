import type { RestoOrderListRowDto } from '../../../api/restoTypes'
import { formatMoney, formatTime } from '../../../lib/format'
import { Button } from '../../ui'

interface Props {
  rows: RestoOrderListRowDto[]
  currentId: string | null
  disabled: boolean
  onResume: (orderId: string) => void
}

/** The caller's other open counter orders, so a cashier can pick one back up after a refresh or a switch. */
export function OpenOrdersPanel({ rows, currentId, disabled, onResume }: Props) {
  const others = rows.filter((r) => r.serviceType === 'PayAsYouOrder' && r.orderId !== currentId)
  if (others.length === 0) return null
  return (
    <section aria-label="Open orders" className="rounded-xl border border-border bg-surface p-3" data-testid="open-orders">
      <h2 className="mb-2 text-sm font-bold text-text-primary">Your open counter orders</h2>
      <ul className="space-y-2">
        {others.map((r) => {
          const count = r.draftItemCount + r.sentItemCount
          return (
            <li key={r.orderId} className="flex items-center justify-between gap-3 text-sm">
              <span className="text-text-secondary">
                {count === 0 ? 'Empty order' : `${count} item${count === 1 ? '' : 's'}`} · opened {formatTime(r.openedAtUtc)}
                {r.sentTotal > 0 && <> · {formatMoney(r.sentTotal)}</>}
              </span>
              <Button variant="secondary" size="sm" onClick={() => onResume(r.orderId)} disabled={disabled}>
                Resume
              </Button>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
