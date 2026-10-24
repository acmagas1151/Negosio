import { CheckCircle2 } from 'lucide-react'
import type { RestoOrderDto, RestoSettlementResultDto } from '../../../api/restoTypes'
import { formatMoney, formatTime } from '../../../lib/format'
import { RELEASE_COPY } from '../../../lib/restoRelease'
import type { ReleaseState } from '../../../lib/restoRelease'
import type { SettleMessage } from '../../../hooks/useRestoSettlement'
import { Button, Callout, StatusBadge } from '../../ui'

interface Props {
  order: RestoOrderDto
  result: RestoSettlementResultDto | null
  saleNumber: string | null
  message: SettleMessage | null
  release: { state: ReleaseState; busy: boolean; note: string | null; pollExpired: boolean; release: () => void }
  onNewOrder: () => void
}

/** Shown once the order is paid. Payment and kitchen release are separate rows: a release problem never changes "Paid". */
export function PaidPanel({ order, result, saleNumber, message, release, onNewOrder }: Props) {
  const roundReleasedAt = order.rounds.find((r) => r.releasedAtUtc)?.releasedAtUtc
  return (
    <section aria-label="Paid order" className="space-y-3 rounded-xl border border-border bg-surface p-4" data-testid="paid-panel">
      <div className="flex items-center gap-2">
        <CheckCircle2 className="size-5 text-success" aria-hidden="true" />
        <h2 className="text-base font-bold text-text-primary">Paid{saleNumber ? ` — Sale ${saleNumber}` : ''}</h2>
        <StatusBadge kind="success" label="Payment received" />
      </div>
      {message && <Callout tone={message.tone}>{message.text}</Callout>}

      <dl className="space-y-1 text-sm">
        <div className="flex justify-between"><dt className="text-text-secondary">Total</dt><dd className="tabular-nums font-semibold" data-testid="paid-total">{formatMoney(result?.grandTotal ?? order.summary.grandTotal)}</dd></div>
        {result && <div className="flex justify-between"><dt className="text-text-secondary">Paid</dt><dd className="tabular-nums">{formatMoney(result.amountPaid)}</dd></div>}
        {result && result.changeDue > 0 && (
          <div className="flex justify-between"><dt className="text-text-secondary">Change due</dt><dd className="tabular-nums font-semibold" data-testid="paid-change">{formatMoney(result.changeDue)}</dd></div>
        )}
      </dl>

      <div className="space-y-2 border-t border-border pt-3" data-testid="release-row">
        <div className="flex items-center gap-2">
          <h3 className="text-sm font-bold text-text-primary">Kitchen</h3>
          {release.state === 'pending' && <StatusBadge kind="warning" label="Kitchen release pending" />}
          {release.state === 'released' && <StatusBadge kind="success" label="Order released" />}
        </div>
        {release.state === 'pending' && (
          <>
            <p className="text-sm text-text-secondary" data-testid="release-pending-copy">{RELEASE_COPY.pending}</p>
            {release.pollExpired && <p className="text-xs text-text-muted">{RELEASE_COPY.pollExpired}</p>}
            <Button size="touch" onClick={release.release} loading={release.busy}>Release now</Button>
          </>
        )}
        {release.state === 'released' && (
          <p className="text-sm text-text-secondary" data-testid="release-done-copy">
            {RELEASE_COPY.released}{roundReleasedAt ? ` (${formatTime(roundReleasedAt)})` : ''}
          </p>
        )}
        {release.state === 'unknown' && <p className="text-sm text-text-secondary">The kitchen status of this order could not be determined. Look it up under Kitchen release.</p>}
        {release.note && <Callout tone="info">{release.note}</Callout>}
      </div>

      <Button block size="touch" onClick={onNewOrder}>New order</Button>
    </section>
  )
}
