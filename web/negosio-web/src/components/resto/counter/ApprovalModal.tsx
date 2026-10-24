import { useState } from 'react'
import { Button, Callout, Modal, TextField } from '../../ui'

interface Props {
  /** What is waiting for approval, e.g. "A discount on Chicken Inasal". */
  subject: string
  error: string | null
  submitting: boolean
  onSubmit: (credentials: { approverEmail: string; approverPassword: string }) => void
  onCancel: () => void
}

/**
 * Collects a Manager/Admin/Owner's credentials for ONE retry. They live only in this component's state: they are passed
 * up for the single request and are never stored, logged or put in a query key. The parent unmounts this on close.
 */
export function ApprovalModal({ subject, error, submitting, onSubmit, onCancel }: Props) {
  const [approverEmail, setEmail] = useState('')
  const [approverPassword, setPassword] = useState('')
  const canSubmit = approverEmail.trim() !== '' && approverPassword !== '' && !submitting

  return (
    <Modal
      open
      onClose={() => {
        if (!submitting) onCancel()
      }}
      title="Manager approval needed"
      footer={
        <>
          <Button variant="secondary" size="sm" onClick={onCancel} disabled={submitting}>
            Cancel
          </Button>
          <Button
            size="sm"
            loading={submitting}
            disabled={!canSubmit}
            onClick={() => onSubmit({ approverEmail, approverPassword })}
          >
            Approve
          </Button>
        </>
      }
    >
      {error && <Callout tone="error">{error}</Callout>}
      <Callout tone="info">{subject} needs approval from a Manager, Admin or Owner. If you cancel, nothing is added.</Callout>
      <TextField
        label="Approver email"
        name="approverEmail"
        type="email"
        value={approverEmail}
        onChange={(e) => setEmail(e.target.value)}
        autoFocus
        autoComplete="off"
      />
      <TextField
        label="Password"
        name="approverPassword"
        type="password"
        value={approverPassword}
        onChange={(e) => setPassword(e.target.value)}
        autoComplete="off"
      />
    </Modal>
  )
}
