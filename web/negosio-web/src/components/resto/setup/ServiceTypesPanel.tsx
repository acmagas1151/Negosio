import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { restoSetupApi } from '../../../api/restoSetup'
import type { BranchDto } from '../../../api/types'
import { restoErrorMessage } from '../../../lib/restoErrors'
import { restoKeys } from '../../../lib/restoQueryKeys'
import { Button, Callout, Card, useToast } from '../../ui'
import { Switch } from './Switch'

/**
 * The two order types a branch accepts. The endpoint is a full replace, so Save always sends both flags. Turning a type
 * off only stops NEW orders of that type; orders already open can still be completed.
 */
export function ServiceTypesPanel({ tenantId, branch }: { tenantId: string; branch: BranchDto }) {
  const qc = useQueryClient()
  const { toast } = useToast()
  const [payo, setPayo] = useState(branch.supportsPayAsYouOrder)
  const [billOut, setBillOut] = useState(branch.supportsBillOut)

  const dirty = payo !== branch.supportsPayAsYouOrder || billOut !== branch.supportsBillOut
  const mutation = useMutation({
    mutationFn: () => restoSetupApi.updateServiceTypes(branch.id, { supportsPayAsYouOrder: payo, supportsBillOut: billOut }),
    onSuccess: () => {
      toast('success', 'Order types saved.')
      void qc.invalidateQueries({ queryKey: ['branches'] })
      void qc.invalidateQueries({ queryKey: restoKeys.branchSetup(tenantId, branch.id) })
    },
  })

  return (
    <Card padding="md">
      {mutation.isError && <Callout tone="error">{restoErrorMessage(mutation.error)}</Callout>}
      <p className="mb-4 text-sm text-text-secondary">
        Choose which kinds of order {branch.name} accepts. Turning one off only stops <strong>new</strong> orders of that type —
        orders already open can still be completed.
      </p>
      <ul className="divide-y divide-border">
        <li className="flex items-center justify-between gap-4 py-3">
          <div>
            <p className="text-sm font-semibold text-text-primary">Pay as you order</p>
            <p className="text-[13px] text-text-secondary">Counter orders: the customer pays when they order.</p>
          </div>
          <Switch label="Pay as you order" checked={payo} onChange={setPayo} disabled={mutation.isPending} />
        </li>
        <li className="flex items-center justify-between gap-4 py-3">
          <div>
            <p className="text-sm font-semibold text-text-primary">Bill out</p>
            <p className="text-[13px] text-text-secondary">Table service: orders are sent in rounds and paid at the end.</p>
          </div>
          <Switch label="Bill out" checked={billOut} onChange={setBillOut} disabled={mutation.isPending} />
        </li>
      </ul>
      {!payo && !billOut && (
        <Callout tone="warning">With both off, no order can be started at this branch.</Callout>
      )}
      <div className="mt-4 flex justify-end">
        <Button onClick={() => mutation.mutate()} disabled={!dirty} loading={mutation.isPending}>
          Save order types
        </Button>
      </div>
    </Card>
  )
}
