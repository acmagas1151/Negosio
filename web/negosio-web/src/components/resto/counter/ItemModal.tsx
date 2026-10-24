import { useState } from 'react'
import type { RestoDiscountInput, RestoMenuItemDto } from '../../../api/restoTypes'
import { formatMoney } from '../../../lib/format'
import { itemLabel, toggleOption, validateSelection } from '../../../lib/restoOrderFlow'
import { Button, Callout, Modal, Select, TextArea, TextField } from '../../ui'

interface Props {
  item: RestoMenuItemDto
  busy: boolean
  /** Resolves true once the item is on the order (the modal then closes). */
  onAdd: (input: {
    item: RestoMenuItemDto
    selectedOptionIds: string[]
    quantity: number
    note: string
    discount: RestoDiscountInput
  }) => Promise<boolean>
  onClose: () => void
}

/** Choose options, quantity, a kitchen note and an optional line discount. The server prices it; nothing is totalled here. */
export function ItemModal({ item, busy, onAdd, onClose }: Props) {
  const [selected, setSelected] = useState<string[]>([])
  const [quantity, setQuantity] = useState('1')
  const [note, setNote] = useState('')
  const [discountType, setDiscountType] = useState<RestoDiscountInput['type']>('None')
  const [discountValue, setDiscountValue] = useState('')
  const [showErrors, setShowErrors] = useState(false)

  const groups = [...item.modifierGroups].sort((a, b) => a.displayOrder - b.displayOrder)
  const selectionErrors = validateSelection(groups, selected)
  const qty = Number(quantity)
  const qtyError = !Number.isInteger(qty) || qty < 1 || qty > 99 ? 'Enter a whole quantity from 1 to 99.' : undefined
  const value = Number(discountValue)
  const discountError =
    discountType === 'None'
      ? undefined
      : !(value > 0) || (discountType === 'Percentage' && value > 100)
        ? discountType === 'Percentage'
          ? 'Enter a percentage above 0 and up to 100.'
          : 'Enter an amount above 0.'
        : undefined
  const invalid = Object.keys(selectionErrors).length > 0 || !!qtyError || !!discountError

  const submit = async () => {
    setShowErrors(true)
    if (invalid || busy) return
    const added = await onAdd({
      item,
      selectedOptionIds: selected,
      quantity: qty,
      note,
      discount: discountType === 'None' ? { type: 'None', value: 0 } : { type: discountType, value },
    })
    if (added) onClose()
  }

  return (
    <Modal
      open
      onClose={() => {
        if (!busy) onClose()
      }}
      title={itemLabel(item)}
      footer={
        <>
          <Button variant="secondary" size="touch" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button size="touch" onClick={() => void submit()} loading={busy}>
            Add to order
          </Button>
        </>
      }
    >
      <p className="text-sm text-text-secondary">
        {formatMoney(item.sellingPrice)} each
        {item.stationName ? (
          <>
            {' '}
            · prepared at <span className="font-semibold text-text-primary">{item.stationName}</span>
          </>
        ) : null}
      </p>

      {groups.map((g) => (
        <fieldset key={g.id} className="space-y-2" data-testid={`group-${g.name}`}>
          <legend className="text-sm font-semibold text-text-primary">
            {g.name}{' '}
            <span className="font-normal text-text-muted">
              {g.isRequired ? 'Required' : 'Optional'} · {g.selectionType === 'Single' ? 'choose one' : 'choose any'}
            </span>
          </legend>
          {g.options.map((o) => (
            <label
              key={o.id}
              className="flex min-h-12 cursor-pointer items-center gap-3 rounded-lg border border-border-strong px-3 py-2 text-base has-[:checked]:border-primary-600 has-[:checked]:bg-primary-50 has-[:checked]:font-semibold"
            >
              <input
                type={g.selectionType === 'Single' ? 'radio' : 'checkbox'}
                name={`g-${g.id}`}
                checked={selected.includes(o.id)}
                onChange={() => setSelected((cur) => toggleOption(g, cur, o.id))}
                className="size-5 accent-primary-600"
              />
              <span className="flex-1">{o.name}</span>
              {o.priceDelta !== 0 && (
                <span className="text-text-muted">
                  {o.priceDelta > 0 ? '+' : '−'}
                  {formatMoney(Math.abs(o.priceDelta))}
                </span>
              )}
            </label>
          ))}
          {showErrors && selectionErrors[g.id] && (
            <p role="alert" className="text-xs font-medium text-danger">
              {selectionErrors[g.id]}
            </p>
          )}
        </fieldset>
      ))}

      <TextField
        label="Quantity"
        name="quantity"
        type="number"
        inputMode="numeric"
        min={1}
        max={99}
        value={quantity}
        onChange={(e) => setQuantity(e.target.value)}
        error={showErrors ? qtyError : undefined}
      />
      <TextArea
        label="Note for the kitchen (optional)"
        name="note"
        value={note}
        maxLength={200}
        rows={2}
        onChange={(e) => setNote(e.target.value)}
      />

      <div className="grid grid-cols-2 gap-3">
        <Select
          label="Discount"
          name="discountType"
          value={discountType}
          onChange={(e) => setDiscountType(e.target.value as RestoDiscountInput['type'])}
        >
          <option value="None">None</option>
          <option value="Percentage">Percent</option>
          <option value="FixedAmount">Amount</option>
        </Select>
        {discountType !== 'None' && (
          <TextField
            label={discountType === 'Percentage' ? 'Percent off' : 'Amount off'}
            name="discountValue"
            type="number"
            min={0}
            step="0.01"
            value={discountValue}
            onChange={(e) => setDiscountValue(e.target.value)}
            error={showErrors ? discountError : undefined}
          />
        )}
      </div>
      {discountType !== 'None' && (
        <Callout tone="info">A manager’s approval may be asked for before this discount is applied.</Callout>
      )}
      <p className="text-xs text-text-muted">The price, tax and total are calculated by the system when the item is added.</p>
    </Modal>
  )
}
