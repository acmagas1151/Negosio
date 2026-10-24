import { Trash2 } from 'lucide-react'
import type { RestoItemDto, RestoOrderDto } from '../../../api/restoTypes'
import { formatMoney } from '../../../lib/format'
import { itemLabel, liveItems, modifierText } from '../../../lib/restoOrderFlow'
import { Button } from '../../ui'

interface Props {
  order: RestoOrderDto | null
  /** True while a write is in flight or its outcome is unknown: nothing in the cart may change. */
  locked: boolean
  editable: boolean
  onRemove: (item: RestoItemDto) => void
  onStartOver: () => void
  /** Opens the payment dialog. `payLabel` changes when a payment status is unknown. */
  onPay: () => void
  payLabel: string
  payDisabled: boolean
}

/** The cart is the SERVER's order. Every amount shown here was computed by the server; none is derived in the browser. */
export function CartPanel({ order, locked, editable, onRemove, onStartOver, onPay, payLabel, payDisabled }: Props) {
  const items = order ? liveItems(order) : []
  return (
    <section aria-label="Order" className="flex flex-col rounded-xl border border-border bg-surface" data-testid="cart">
      <header className="border-b border-border px-4 py-3">
        <h2 className="text-sm font-bold text-text-primary">Current order</h2>
        <p className="text-xs text-text-muted">{order ? 'Counter order — pay as you order' : 'No items yet'}</p>
      </header>

      {items.length === 0 ? (
        <p className="px-4 py-8 text-center text-sm text-text-muted">Tap a menu item to start the order.</p>
      ) : (
        <ul className="divide-y divide-border">
          {items.map((i) => (
            <li key={i.id} className="flex gap-3 px-4 py-3 text-sm" data-testid="cart-line">
              <div className="min-w-0 flex-1">
                <p className="text-base font-semibold text-text-primary">
                  <span className="tabular-nums">{i.quantity}</span> × {itemLabel(i)}
                </p>
                {modifierText(i).length > 0 && <p className="text-xs text-text-secondary">{modifierText(i).join(', ')}</p>}
                {i.kitchenNote && <p className="text-xs italic text-text-secondary" data-testid="cart-note">Note: {i.kitchenNote}</p>}
                {i.discountAmount > 0 && <p className="text-xs text-text-muted">Discount −{formatMoney(i.discountAmount)}</p>}
                <p className="text-xs text-text-muted">{i.stationName}</p>
              </div>
              <div className="flex flex-col items-end gap-1">
                <span className="text-base font-semibold tabular-nums">{formatMoney(i.grossAmount)}</span>
                {editable && (
                  <button
                    type="button"
                    onClick={() => onRemove(i)}
                    disabled={locked}
                    aria-label={`Remove ${itemLabel(i)}`}
                    className="inline-flex min-h-11 items-center gap-1 rounded-lg px-2 text-sm font-semibold text-danger hover:bg-danger-light disabled:cursor-not-allowed disabled:text-text-muted disabled:hover:bg-transparent"
                  >
                    <Trash2 className="size-3.5" aria-hidden="true" /> Remove
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}

      {order && items.length > 0 && (
        <dl className="space-y-1 border-t border-border px-4 py-3 text-base" data-testid="cart-summary">
          <Row label="Subtotal" value={order.summary.subtotal} />
          {order.summary.discountTotal > 0 && <Row label="Discount" value={-order.summary.discountTotal} />}
          <Row label={order.pricesIncludeTax ? 'Tax (included)' : 'Tax'} value={order.summary.taxTotal} />
          <div className="flex justify-between border-t border-border pt-2 text-xl font-bold text-text-primary">
            <dt>Total</dt>
            <dd className="tabular-nums" data-testid="cart-total">
              {formatMoney(order.summary.grandTotal)}
            </dd>
          </div>
        </dl>
      )}

      <footer className="space-y-2 border-t border-border px-4 py-3">
        <Button block size="touch" onClick={onPay} disabled={payDisabled}>
          {payLabel}
        </Button>
        {order && editable && (
          <Button block variant="secondary" size="md" onClick={onStartOver} disabled={locked}>
            Start over (cancel this order)
          </Button>
        )}
      </footer>
    </section>
  )
}

function Row({ label, value }: { label: string; value: number }) {
  return (
    <div className="flex justify-between text-text-secondary">
      <dt>{label}</dt>
      <dd className="tabular-nums">
        {value < 0 ? '−' : ''}
        {formatMoney(Math.abs(value))}
      </dd>
    </div>
  )
}
