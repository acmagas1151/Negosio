import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import type { RestoOrderDto, RestoStockCheckDto } from '../../../api/restoTypes'
import type { SettleMessage, SettlePhase } from '../../../hooks/useRestoSettlement'
import { formatMoney } from '../../../lib/format'
import { PAYMENT_METHOD_LABELS, REFERENCE_LABELS } from '../../../lib/pos'
import { type AttemptRecord, COPY, TENDER_METHODS, type TenderRow, previewTender } from '../../../lib/restoSettlement'
import { Button, Callout, Modal, Select, TextField } from '../../ui'

interface Props {
  order: RestoOrderDto
  phase: SettlePhase
  record: AttemptRecord | null
  busy: boolean
  message: SettleMessage | null
  stock: RestoStockCheckDto | 'failed' | null
  canFixStock: boolean
  onPay: (rows: TenderRow[]) => void
  onRetrySame: () => void
  onCheckStatus: () => void
  onClearCorrupt: () => void
  onClose: () => void
}

let rowSeq = 0
const newRow = (): TenderRow => ({ id: `row-${++rowSeq}`, method: 'Cash', amount: '', reference: '' })

/**
 * Take payment for a counter order. The amount due is the SERVER's total. Once a payment has been sent and the answer is
 * unknown, this dialog shows the frozen request read-only and offers only: check status, or send that same request again.
 */
export function RestoPaymentModal({
  order, phase, record, busy, message, stock, canFixStock, onPay, onRetrySame, onCheckStatus, onClearCorrupt, onClose,
}: Props) {
  const [rows, setRows] = useState<TenderRow[]>(() => [newRow()])
  const [confirmClear, setConfirmClear] = useState(false)
  const total = order.summary.grandTotal
  // The footer buttons change with the phase, which can remove the focused button; keep keyboard focus (and so Escape and
  // the focus trap) inside the dialog by moving it to the status region whenever the phase changes.
  const statusRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (phase !== 'idle') statusRef.current?.focus()
  }, [phase])
  const preview = previewTender(rows, total)
  const locked = phase !== 'idle'
  const update = (id: string, patch: Partial<TenderRow>) => setRows((cur) => cur.map((r) => (r.id === id ? { ...r, ...patch } : r)))
  const sending = phase === 'submitting'

  const shortage = stock && stock !== 'failed' && stock.applicable && stock.hasShortage ? stock : null

  return (
    <Modal
      open
      onClose={() => { if (!sending) onClose() }}
      title="Take payment"
      footer={
        phase === 'idle' ? (
          <>
            <Button variant="secondary" size="touch" onClick={onClose} disabled={busy}>Cancel</Button>
            <Button size="touch" onClick={() => onPay(rows)} disabled={!preview.canPay} loading={busy}>
              Take payment
            </Button>
          </>
        ) : phase === 'unresolved' || phase === 'held' ? (
          <>
            <Button variant="secondary" size="touch" onClick={onClose} disabled={busy}>Close</Button>
            <Button variant="secondary" size="touch" onClick={onCheckStatus} loading={busy}>Check status</Button>
            <Button size="touch" onClick={onRetrySame} loading={busy}>Retry the same payment</Button>
          </>
        ) : phase === 'mismatch' || phase === 'corrupt' ? (
          <>
            <Button variant="secondary" size="touch" onClick={onClose} disabled={busy}>Close</Button>
            <Button size="touch" onClick={onCheckStatus} loading={busy}>Check status</Button>
          </>
        ) : (
          <Button variant="secondary" size="sm" disabled>Working…</Button>
        )
      }
    >
      <div ref={statusRef} tabIndex={-1} className="rounded-lg bg-primary-50 px-4 py-3 outline-none" data-testid="amount-due">
        <p className="text-sm font-semibold text-primary-700">Amount due</p>
        <p className="text-3xl font-bold tabular-nums text-text-primary">{formatMoney(total)}</p>
      </div>

      {message && <Callout tone={message.tone}>{message.text}</Callout>}

      {shortage && phase === 'idle' && (
        <Callout tone="warning">
          <span data-testid="stock-warning">
            Not enough stock for: {shortage.lines.filter((l) => l.shortfall > 0).map((l) => `${l.variantName ? `${l.productName} (${l.variantName})` : l.productName} (short by ${l.shortfall})`).join(', ')}.{' '}
            {canFixStock ? <Link to="/inventory" className="font-semibold underline">Adjust stock</Link> : 'Ask a manager to adjust stock.'} You can still try; stock is checked again when payment is taken.
          </span>
        </Callout>
      )}
      {stock === 'failed' && phase === 'idle' && <Callout tone="info">Stock could not be checked. It will be checked when the order is paid.</Callout>}

      {phase === 'idle' && (
        <div className="space-y-3" data-testid="tender">
          {rows.map((r, i) => (
            <div key={r.id} className="grid grid-cols-[8rem_1fr] gap-3 sm:grid-cols-[8rem_1fr_1fr]">
              <Select label={i === 0 ? 'Method' : `Method ${i + 1}`} name={`method-${i}`} value={r.method} onChange={(e) => update(r.id, { method: e.target.value as TenderRow['method'] })}>
                {TENDER_METHODS.map((m) => <option key={m} value={m}>{PAYMENT_METHOD_LABELS[m]}</option>)}
              </Select>
              <TextField label={r.method === 'Cash' ? 'Cash received' : 'Amount'} name={`amount-${i}`} inputMode="decimal" value={r.amount} onChange={(e) => update(r.id, { amount: e.target.value })} />
              {r.method !== 'Cash' && (
                <TextField label={REFERENCE_LABELS[r.method] ?? 'Reference (optional)'} name={`reference-${i}`} value={r.reference} onChange={(e) => update(r.id, { reference: e.target.value })} />
              )}
              {rows.length > 1 && (
                <button type="button" className="text-left text-xs font-semibold text-danger hover:underline" onClick={() => setRows((cur) => cur.filter((x) => x.id !== r.id))}>
                  Remove payment {i + 1}
                </button>
              )}
            </div>
          ))}
          <Button variant="secondary" size="sm" onClick={() => setRows((cur) => [...cur, newRow()])}>Add another payment</Button>
          <dl className="space-y-1 text-sm" data-testid="tender-summary">
            <div className="flex justify-between"><dt className="text-text-secondary">Still to pay</dt><dd className="tabular-nums font-semibold">{formatMoney(preview.outstanding)}</dd></div>
            {preview.change > 0 && <div className="flex justify-between"><dt className="text-text-secondary">Change due</dt><dd className="tabular-nums font-semibold" data-testid="change-due">{formatMoney(preview.change)}</dd></div>}
          </dl>
          {preview.problem && <p className="text-xs text-text-muted">{preview.problem}</p>}
        </div>
      )}

      {locked && record && (
        <div className="space-y-2" data-testid="frozen-payment">
          <p className="text-sm font-semibold text-text-primary">Payment sent</p>
          <ul className="space-y-1 text-sm text-text-secondary">
            {record.request.payments.map((p, i) => (
              <li key={i} className="flex justify-between rounded border border-border px-3 py-2">
                <span>{PAYMENT_METHOD_LABELS[p.method]}{p.referenceNumber ? ` · ${p.referenceNumber}` : ''}</span>
                <span className="tabular-nums">{formatMoney(p.method === 'Cash' ? (p.receivedAmount ?? 0) : (p.amount ?? 0))}</span>
              </li>
            ))}
          </ul>
          {phase === 'unresolved' && (
            <p className="text-xs text-text-muted" data-testid="unresolved-help">
              {COPY.unresolvedHelp} These payments cannot be changed until the status is known.
            </p>
          )}
          {phase === 'held' && (
            <p className="text-xs text-text-muted" data-testid="held-help">
              {COPY.heldHelp}
            </p>
          )}
          {sending && <p role="status" className="text-sm text-text-secondary">Taking payment… do not close or refresh this page.</p>}
        </div>
      )}

      {phase === 'corrupt' && (
        <div className="space-y-2">
          {!confirmClear ? (
            <Button variant="secondary" size="sm" onClick={() => setConfirmClear(true)}>I have confirmed no payment was taken…</Button>
          ) : (
            <Callout tone="warning">
              Only clear this if you have confirmed that no payment was taken for this order.{' '}
              <button type="button" className="font-semibold underline" onClick={onClearCorrupt}>Clear the unreadable record</button>
            </Callout>
          )}
        </div>
      )}
    </Modal>
  )
}
