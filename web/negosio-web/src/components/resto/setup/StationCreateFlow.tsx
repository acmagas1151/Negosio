import { useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, Check, CircleDashed, HelpCircle, Loader2, X } from 'lucide-react'
import { ApiError } from '../../../api/client'
import { restoSetupApi } from '../../../api/restoSetup'
import type { RestoStationDto } from '../../../api/restoTypes'
import { restoErrorField, restoErrorMessage } from '../../../lib/restoErrors'
import { restoKeys } from '../../../lib/restoQueryKeys'
import { describeFlow, isFullSuccess, planStationCreation, stepOutcomeForError } from '../../../lib/restoStationFlow'
import type { AssignmentWarning, FlowSteps, StepStatus } from '../../../lib/restoStationFlow'
import { Button, Callout, Modal, TextField, useToast } from '../../ui'

type Phase = 'name' | 'warning' | 'progress'

const STATUS_LABEL: Record<StepStatus | 'skipped', string> = {
  waiting: 'Waiting', working: 'Working…', done: 'Done', failed: 'Failed', unknown: 'Not confirmed', skipped: 'Skipped',
}

function StatusIcon({ status }: { status: StepStatus | 'skipped' }) {
  const cls = 'size-4 shrink-0'
  if (status === 'working') return <Loader2 className={`${cls} animate-spin text-primary-600`} aria-hidden="true" />
  if (status === 'done') return <Check className={`${cls} text-success`} aria-hidden="true" />
  if (status === 'failed') return <X className={`${cls} text-danger`} aria-hidden="true" />
  if (status === 'unknown') return <HelpCircle className={`${cls} text-warning`} aria-hidden="true" />
  return <CircleDashed className={`${cls} text-text-muted`} aria-hidden="true" />
}

/**
 * Add-station dialog (D-30). When the branch has exactly one active station and products rely on it as the default,
 * adding a second one would leave those products with no station, so the flow first pins them to the EXISTING station
 * (atomic bulk assign) and only then creates the new one. The two calls are shown as two honest steps: the dialog never
 * reports success unless it has confirmed both, and a failure in the second leaves the first valid and says so.
 */
export function StationCreateFlow({
  tenantId,
  branchId,
  stations,
  onClose,
}: {
  tenantId: string
  branchId: string
  stations: RestoStationDto[]
  onClose: () => void
}) {
  const qc = useQueryClient()
  const { toast } = useToast()
  const [phase, setPhase] = useState<Phase>('name')
  const [name, setName] = useState('')
  const [nameError, setNameError] = useState<string | undefined>()
  const [generalError, setGeneralError] = useState<string | undefined>()
  const [checking, setChecking] = useState(false)
  const [warning, setWarning] = useState<AssignmentWarning | null>(null)
  const [steps, setSteps] = useState<FlowSteps>({ assign: 'waiting', create: 'waiting' })
  const [assignedCount, setAssignedCount] = useState<number | undefined>()
  const [reconciled, setReconciled] = useState(false)
  const [listCheck, setListCheck] = useState<'absent' | 'failed' | undefined>()
  // Names that existed before this dialog started, and whether an earlier create attempt ended without an answer.
  const initialNames = useRef(new Set(stations.map((s) => s.name.trim().toLowerCase())))
  const earlierUnknown = useRef(false)

  const working = checking || steps.assign === 'working' || steps.create === 'working'
  const refresh = () => qc.invalidateQueries({ queryKey: restoKeys.branchSetup(tenantId, branchId) })
  const trimmed = name.trim()

  /** After an unconfirmed create, look at the server instead of guessing. */
  const stationExists = async (stationName: string) => {
    const list = await restoSetupApi.listStations(branchId)
    return list.some((s) => s.name.trim().toLowerCase() === stationName.trim().toLowerCase())
  }

  const runCreate = async (stationName: string, assign: FlowSteps['assign']) => {
    setNameError(undefined)
    setGeneralError(undefined)
    setListCheck(undefined)
    setReconciled(false)
    setSteps({ assign, create: 'working' })
    try {
      await restoSetupApi.createStation({ branchId, name: stationName })
      setSteps({ assign, create: 'done' })
      toast('success', `Station “${stationName}” added.`)
      void refresh()
    } catch (error) {
      const outcome = stepOutcomeForError(error)
      const nameTaken = error instanceof ApiError && error.code === 'RESTO_STATION_NAME_TAKEN'
      // No definite answer (or a name clash right after one): the station may or may not exist. Only the server can say, so look.
      if (outcome === 'unknown' || (nameTaken && earlierUnknown.current)) {
        try {
          const exists = await stationExists(stationName)
          // A clash only counts as "our earlier request landed" if that name was not there when we started.
          if (exists && (outcome === 'unknown' || !initialNames.current.has(stationName.trim().toLowerCase()))) {
            setReconciled(true)
            setSteps({ assign, create: 'done' })
            toast('success', `Station “${stationName}” is in the station list.`)
            void refresh()
            return
          }
          setListCheck('absent')
        } catch {
          setListCheck('failed')
        }
      }
      if (outcome === 'unknown') earlierUnknown.current = true
      setSteps({ assign, create: outcome })
      if (restoErrorField(error) === 'name') setNameError(restoErrorMessage(error))
      else setGeneralError(restoErrorMessage(error))
      void refresh()
    }
  }

  const runAssign = async (plan: AssignmentWarning, stationName: string) => {
    if (!plan.station) return
    setPhase('progress')
    setGeneralError(undefined)
    setSteps({ assign: 'working', create: 'waiting' })
    try {
      const result = await restoSetupApi.bulkAssign(branchId, plan.station.id)
      setAssignedCount(result.assignedCount)
      void refresh()
      await runCreate(stationName, 'done')
    } catch (error) {
      setSteps({ assign: stepOutcomeForError(error), create: 'waiting' })
      setGeneralError(restoErrorMessage(error))
      void refresh()
    }
  }

  const submitName = async (e: FormEvent) => {
    e.preventDefault()
    if (trimmed.length === 0) return setNameError('Enter a name.')
    if (trimmed.length > 100) return setNameError('Use 100 characters or fewer.')
    setNameError(undefined)
    setGeneralError(undefined)
    setChecking(true)
    try {
      const summary = await qc.fetchQuery({
        queryKey: restoKeys.summary(tenantId, branchId),
        queryFn: () => restoSetupApi.assignmentSummary(branchId),
        staleTime: 0,
      })
      const plan = planStationCreation(summary, stations)
      if (plan.needed) {
        setWarning(plan)
        setPhase('warning')
      } else {
        setPhase('progress')
        await runCreate(trimmed, 'skipped')
      }
    } catch (error) {
      setGeneralError(restoErrorMessage(error))
    } finally {
      setChecking(false)
    }
  }

  const ctx = { count: warning?.productCount ?? 0, stationName: warning?.station?.name ?? '', newName: trimmed, assignedCount, reconciled, listCheck }
  const done = isFullSuccess(steps)
  const createRetryable = (steps.create === 'failed' || steps.create === 'unknown') && steps.assign !== 'working'
  const assignRetryable = steps.assign === 'failed' || steps.assign === 'unknown'

  const guardedClose = () => {
    if (!working) {
      if (phase === 'progress') void refresh()
      onClose()
    }
  }

  let footer
  if (phase === 'name') {
    footer = (
      <>
        <Button variant="secondary" size="sm" onClick={guardedClose} disabled={working}>Cancel</Button>
        <Button size="sm" type="submit" form="resto-station-form" loading={checking}>Add station</Button>
      </>
    )
  } else if (phase === 'warning' && warning?.station) {
    footer = (
      <>
        <Button variant="ghost" size="sm" onClick={guardedClose}>Cancel</Button>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => {
            setPhase('progress')
            void runCreate(trimmed, 'skipped')
          }}
        >
          Add without assigning
        </Button>
        <Button size="sm" onClick={() => void runAssign(warning, trimmed)}>
          Assign {warning.productCount} {warning.productCount === 1 ? 'product' : 'products'} to “{warning.station.name}”, then add
        </Button>
      </>
    )
  } else if (done) {
    footer = <Button size="sm" onClick={guardedClose}>Done</Button>
  } else {
    footer = (
      <>
        <Button variant="secondary" size="sm" onClick={guardedClose} disabled={working}>Close</Button>
        {assignRetryable && warning && (
          <Button size="sm" onClick={() => void runAssign(warning, trimmed)}>Try again</Button>
        )}
        {createRetryable && (
          <Button size="sm" onClick={() => void runCreate(trimmed, steps.assign)} disabled={trimmed.length === 0}>
            Add station
          </Button>
        )}
      </>
    )
  }

  return (
    <Modal open onClose={guardedClose} title="Add station" size="md" footer={footer}>
      {phase === 'name' && (
        <form id="resto-station-form" onSubmit={(e) => void submitName(e)} noValidate>
          {generalError && <Callout tone="error">{generalError}</Callout>}
          <TextField
            label="Station name"
            name="resto-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            error={nameError}
            autoFocus
            autoComplete="off"
            maxLength={120}
            hint="For example Kitchen, Bar or Grill."
          />
        </form>
      )}

      {phase === 'warning' && warning?.station && (
        <div className="space-y-3 text-sm text-text-secondary">
          <div className="flex items-start gap-2.5 rounded-lg border border-warning/20 bg-warning-light px-3.5 py-3 text-warning-strong">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <p>
              Right now {warning.productCount} {warning.productCount === 1 ? 'product goes' : 'products go'} to “{warning.station.name}”
              only because it is this branch’s single station. Once “{trimmed}” exists, they would have <strong>no station</strong> until
              you assign them, and could not be ordered.
            </p>
          </div>
          <p>
            Choose <strong>Assign … then add</strong> to pin them to “{warning.station.name}” first (nothing about where they are
            prepared changes), then add “{trimmed}”. This takes two steps; the result of each is shown.
          </p>
        </div>
      )}

      {phase === 'progress' && (
        <div className="space-y-3" aria-live="polite">
          <ul className="divide-y divide-border rounded-lg border border-border" aria-label="Progress">
            {warning && steps.assign !== 'skipped' && (
              <li className="flex items-center gap-2.5 px-3.5 py-2.5 text-sm" data-step="assign" data-status={steps.assign}>
                <StatusIcon status={steps.assign} />
                <span className="flex-1">Assign {warning.productCount} products to “{warning.station?.name}”</span>
                <span className="text-xs font-semibold text-text-muted">{STATUS_LABEL[steps.assign]}</span>
              </li>
            )}
            <li className="flex items-center gap-2.5 px-3.5 py-2.5 text-sm" data-step="create" data-status={steps.create}>
              <StatusIcon status={steps.create} />
              <span className="flex-1">Add station “{trimmed}”</span>
              <span className="text-xs font-semibold text-text-muted">{STATUS_LABEL[steps.create]}</span>
            </li>
          </ul>
          <p className="text-sm text-text-secondary" data-testid="flow-summary">
            {describeFlow(steps, ctx)}
          </p>
          {generalError && <Callout tone="error">{generalError}</Callout>}
          {createRetryable && (
            <TextField
              label="Station name"
              name="resto-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              error={nameError}
              autoComplete="off"
              maxLength={120}
            />
          )}
        </div>
      )}
    </Modal>
  )
}
