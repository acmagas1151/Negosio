import type { CreateCheck, Notice } from '../../../hooks/useRestoCounter'
import type { PendingWrite } from '../../../lib/restoOrderFlow'
import { uncertainCopy } from '../../../lib/restoOrderFlow'
import { formatTime } from '../../../lib/format'
import { Button, Callout } from '../../ui'

interface Props {
  notice: Notice | null
  pending: PendingWrite | null
  createCheck: CreateCheck
  busy: boolean
  onDismiss: () => void
  onResend: () => void
  onCheckCreated: () => void
  onAdopt: (orderId: string) => void
  onAbandonCreate: () => void
}

/** Everything the cashier needs to know about a write whose outcome is not known, in plain factual wording. */
export function CounterNotices({ notice, pending, createCheck, busy, onDismiss, onResend, onCheckCreated, onAdopt, onAbandonCreate }: Props) {
  return (
    <div className="space-y-3" data-testid="counter-notices">
      {notice && (
        <div className="flex items-start gap-2">
          <div className="flex-1">
            <Callout tone={notice.tone}>{notice.text}</Callout>
          </div>
          <Button variant="secondary" size="sm" onClick={onDismiss}>
            Dismiss
          </Button>
        </div>
      )}

      {pending && pending.kind !== 'create' && (
        <div data-testid="uncertain-write" className="space-y-2">
          <Callout tone="error">
            {uncertainCopy(pending)} The order is locked until this is settled. Checking sends the same request again; it
            cannot add or remove anything twice.
          </Callout>
          <Button size="sm" onClick={onResend} loading={busy}>
            Check again
          </Button>
        </div>
      )}

      {pending && pending.kind === 'create' && (
        <div data-testid="uncertain-create" className="space-y-2">
          <Callout tone="error">
            {uncertainCopy(pending)}{' '}
            {createCheck.status === 'checking' && 'Looking for an order it may have created…'}
            {createCheck.status === 'none' && 'No new empty order was found. It may still be created, so nothing is sent again automatically.'}
            {createCheck.status === 'failed' && 'Your open orders could not be checked.'}
            {createCheck.status === 'found' && 'These empty orders are possible matches for that attempt; it cannot be confirmed that any of them came from it. Nothing is chosen for you.'}
          </Callout>

          {createCheck.status === 'found' && (
            <ul className="space-y-2">
              {createCheck.candidates.map((c) => (
                <li key={c.orderId} className="flex items-center justify-between gap-3 rounded-lg border border-border bg-surface px-3 py-2 text-sm">
                  <span>
                    <span className="font-semibold">Possible match:</span> empty counter order opened at {formatTime(c.openedAtUtc)}
                  </span>
                  <Button size="sm" onClick={() => onAdopt(c.orderId)} loading={busy}>
                    Use this order
                  </Button>
                </li>
              ))}
            </ul>
          )}

          <div className="flex flex-wrap gap-2">
            {(createCheck.status === 'none' || createCheck.status === 'failed' || createCheck.status === 'found') && (
              <Button variant="secondary" size="sm" onClick={onCheckCreated} loading={busy}>
                Check again
              </Button>
            )}
            {(createCheck.status === 'none' || createCheck.status === 'failed' || createCheck.status === 'found') && (
              <Button variant="secondary" size="sm" onClick={onAbandonCreate} disabled={busy}>
                {createCheck.status === 'found' ? 'None of these — start a new order' : 'Start a new order'}
              </Button>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
