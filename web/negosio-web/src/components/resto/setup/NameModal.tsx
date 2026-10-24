import { useState } from 'react'
import type { FormEvent } from 'react'
import { Button, Callout, Modal, TextField } from '../../ui'

/** Create/rename dialog for a single name. The server's "name already taken" answer is shown on the field itself. */
export function NameModal({
  open,
  title,
  label,
  initial = '',
  submitLabel,
  pending,
  fieldError,
  generalError,
  onSubmit,
  onClose,
}: {
  open: boolean
  title: string
  label: string
  initial?: string
  submitLabel: string
  pending: boolean
  fieldError?: string
  generalError?: string
  onSubmit: (name: string) => void
  onClose: () => void
}) {
  const [name, setName] = useState(initial)
  const [touched, setTouched] = useState(false)
  const trimmed = name.trim()
  const clientError = !touched ? undefined : trimmed.length === 0 ? 'Enter a name.' : trimmed.length > 100 ? 'Use 100 characters or fewer.' : undefined

  const submit = (e: FormEvent) => {
    e.preventDefault()
    setTouched(true)
    if (trimmed.length === 0 || trimmed.length > 100 || pending) return
    onSubmit(trimmed)
  }

  return (
    <Modal
      open={open}
      onClose={() => {
        if (!pending) onClose()
      }}
      title={title}
      size="sm"
      footer={
        <>
          <Button variant="secondary" size="sm" onClick={onClose} disabled={pending}>
            Cancel
          </Button>
          <Button size="sm" type="submit" form="resto-name-form" loading={pending}>
            {submitLabel}
          </Button>
        </>
      }
    >
      <form id="resto-name-form" onSubmit={submit} noValidate>
        {generalError && <Callout tone="error">{generalError}</Callout>}
        <TextField
          label={label}
          name="resto-name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => setTouched(true)}
          error={fieldError ?? clientError}
          autoFocus
          autoComplete="off"
          maxLength={120}
        />
      </form>
    </Modal>
  )
}
