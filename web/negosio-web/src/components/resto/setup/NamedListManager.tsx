import { useState } from 'react'
import type { ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Armchair, ChefHat, Plus } from 'lucide-react'
import { restoSetupApi } from '../../../api/restoSetup'
import type { RestoStationDto, RestoStationImpactDto, RestoTableDto, RestoTableImpactDto } from '../../../api/restoTypes'
import { restoErrorField, restoErrorMessage } from '../../../lib/restoErrors'
import { restoKeys } from '../../../lib/restoQueryKeys'
import { stationDisableCopy, tableDisableCopy } from '../../../lib/restoSetupCopy'
import { Badge, Button, Callout, EmptyState, ErrorState, Modal, Select, SkeletonText, Table, useToast } from '../../ui'
import { NameModal } from './NameModal'

export type NamedKind = 'table' | 'station'
type Row = RestoTableDto | RestoStationDto
type Impact = RestoTableImpactDto | RestoStationImpactDto

const COPY = {
  table: { noun: 'table', nouns: 'tables', Noun: 'Table', icon: Armchair, emptyHint: 'Add a table so bill-out orders can be opened on it.' },
  station: { noun: 'station', nouns: 'stations', Noun: 'Station', icon: ChefHat, emptyHint: 'Add a kitchen station (for example Kitchen or Bar) so items have somewhere to be prepared.' },
} as const

const api = {
  table: {
    list: restoSetupApi.listTables, create: restoSetupApi.createTable, rename: restoSetupApi.renameTable,
    setActive: restoSetupApi.setTableActive, impact: restoSetupApi.tableImpact,
  },
  station: {
    list: restoSetupApi.listStations, create: restoSetupApi.createStation, rename: restoSetupApi.renameStation,
    setActive: restoSetupApi.setStationActive, impact: restoSetupApi.stationImpact,
  },
} as const

/**
 * Tables and stations share one manager: list, filter, create, rename, disable (after showing what it really does) and
 * enable. Stations pass `renderCreate` to take over the "Add" flow (the single-station warning, D-30).
 */
export function NamedListManager({
  kind,
  tenantId,
  branchId,
  renderCreate,
}: {
  kind: NamedKind
  tenantId: string
  branchId: string
  renderCreate?: (props: { open: boolean; onClose: () => void; rows: Row[] }) => ReactNode
}) {
  const copy = COPY[kind]
  const qc = useQueryClient()
  const { toast } = useToast()
  const listKey = kind === 'table' ? restoKeys.tables(tenantId, branchId) : restoKeys.stations(tenantId, branchId)

  const [filter, setFilter] = useState<'all' | 'active' | 'disabled'>('all')
  const [creating, setCreating] = useState(false)
  const [renaming, setRenaming] = useState<Row | null>(null)
  const [disabling, setDisabling] = useState<Row | null>(null)

  const query = useQuery({ queryKey: listKey, queryFn: () => api[kind].list(branchId) })
  const rows = query.data ?? []
  const visible = rows.filter((r) => (filter === 'all' ? true : filter === 'active' ? r.isActive : !r.isActive))

  const refresh = () => qc.invalidateQueries({ queryKey: restoKeys.branchSetup(tenantId, branchId) })

  const createMutation = useMutation({
    mutationFn: (name: string) => api[kind].create({ branchId, name }),
    onSuccess: (created) => {
      toast('success', `${copy.Noun} “${created.name}” added.`)
      setCreating(false)
      void refresh()
    },
  })

  const renameMutation = useMutation({
    mutationFn: ({ id, name }: { id: string; name: string }) => api[kind].rename(id, name),
    onSuccess: () => {
      toast('success', `${copy.Noun} renamed.`)
      setRenaming(null)
      void refresh()
    },
    onError: (error) => {
      if (restoErrorField(error) === null) toast('error', restoErrorMessage(error))
      void refresh()
    },
  })

  const enableMutation = useMutation({
    mutationFn: (row: Row) => api[kind].setActive(row.id, true),
    onSuccess: (_d, row) => {
      toast('success', `${copy.Noun} “${row.name}” enabled.`)
      void refresh()
    },
    onError: (error) => {
      toast('error', restoErrorMessage(error))
      void refresh()
    },
  })

  const disableMutation = useMutation({
    mutationFn: (row: Row) => api[kind].setActive(row.id, false),
    onSuccess: (_d, row) => {
      toast('success', `${copy.Noun} “${row.name}” disabled.`)
      setDisabling(null)
      void refresh()
    },
    onError: (error) => {
      toast('error', restoErrorMessage(error))
      void refresh()
    },
  })

  const addLabel = `Add ${copy.noun}`

  return (
    <section aria-label={copy.nouns}>
      <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
        <Select
          label="Show"
          compact
          name="filter"
          value={filter}
          onChange={(e) => setFilter(e.target.value as typeof filter)}
          className="min-w-40"
        >
          <option value="all">All {copy.nouns}</option>
          <option value="active">Active only</option>
          <option value="disabled">Disabled only</option>
        </Select>
        <Button leadingIcon={<Plus className="size-4" aria-hidden="true" />} onClick={() => setCreating(true)}>
          {addLabel}
        </Button>
      </div>

      {query.isLoading ? (
        <div className="space-y-2" aria-busy="true">
          <SkeletonText className="w-full" />
          <SkeletonText className="w-full" />
          <SkeletonText className="w-2/3" />
        </div>
      ) : query.isError ? (
        <ErrorState title={`Could not load ${copy.nouns}`} message={restoErrorMessage(query.error)} onRetry={() => void query.refetch()} />
      ) : rows.length === 0 ? (
        <EmptyState
          icon={copy.icon}
          title={`No ${copy.nouns} yet`}
          description={copy.emptyHint}
          action={<Button onClick={() => setCreating(true)}>{addLabel}</Button>}
        />
      ) : (
        <Table>
          <Table.Head>
            <Table.HeaderCell>Name</Table.HeaderCell>
            <Table.HeaderCell>Status</Table.HeaderCell>
            <Table.HeaderCell align="right">Actions</Table.HeaderCell>
          </Table.Head>
          <Table.Body>
            {visible.length === 0 ? (
              <Table.Row>
                <Table.Cell colSpan={3}>No {filter === 'active' ? 'active' : 'disabled'} {copy.nouns}.</Table.Cell>
              </Table.Row>
            ) : (
              visible.map((row) => (
                <Table.Row key={row.id}>
                  <Table.Cell className="font-semibold text-text-primary">{row.name}</Table.Cell>
                  <Table.Cell>
                    <Badge tone={row.isActive ? 'success' : 'neutral'}>{row.isActive ? 'Active' : 'Disabled'}</Badge>
                  </Table.Cell>
                  <Table.Cell align="right">
                    <div className="flex justify-end gap-2">
                      <Button variant="secondary" size="sm" aria-label={`Rename ${row.name}`} onClick={() => setRenaming(row)}>
                        Rename
                      </Button>
                      {row.isActive ? (
                        <Button variant="secondary" size="sm" aria-label={`Disable ${row.name}`} onClick={() => setDisabling(row)}>
                          Disable
                        </Button>
                      ) : (
                        <Button
                          variant="secondary"
                          size="sm"
                          aria-label={`Enable ${row.name}`}
                          loading={enableMutation.isPending && enableMutation.variables?.id === row.id}
                          onClick={() => enableMutation.mutate(row)}
                        >
                          Enable
                        </Button>
                      )}
                    </div>
                  </Table.Cell>
                </Table.Row>
              ))
            )}
          </Table.Body>
        </Table>
      )}

      {creating && renderCreate
        ? renderCreate({ open: true, onClose: () => setCreating(false), rows })
        : creating && (
            <NameModal
              open
              title={addLabel[0].toUpperCase() + addLabel.slice(1)}
              label={`${copy.Noun} name`}
              submitLabel={addLabel[0].toUpperCase() + addLabel.slice(1)}
              pending={createMutation.isPending}
              fieldError={createMutation.isError && restoErrorField(createMutation.error) ? restoErrorMessage(createMutation.error) : undefined}
              generalError={createMutation.isError && !restoErrorField(createMutation.error) ? restoErrorMessage(createMutation.error) : undefined}
              onSubmit={(name) => createMutation.mutate(name)}
              onClose={() => {
                createMutation.reset()
                setCreating(false)
              }}
            />
          )}

      {renaming && (
        <NameModal
          open
          title={`Rename ${copy.noun}`}
          label={`${copy.Noun} name`}
          initial={renaming.name}
          submitLabel="Save name"
          pending={renameMutation.isPending}
          fieldError={renameMutation.isError && restoErrorField(renameMutation.error) ? restoErrorMessage(renameMutation.error) : undefined}
          generalError={renameMutation.isError && !restoErrorField(renameMutation.error) ? restoErrorMessage(renameMutation.error) : undefined}
          onSubmit={(name) => renameMutation.mutate({ id: renaming.id, name })}
          onClose={() => {
            renameMutation.reset()
            setRenaming(null)
          }}
        />
      )}

      {disabling && (
        <DisableDialog
          kind={kind}
          row={disabling}
          pending={disableMutation.isPending}
          onConfirm={() => disableMutation.mutate(disabling)}
          onClose={() => {
            if (!disableMutation.isPending) setDisabling(null)
          }}
        />
      )}
    </section>
  )
}

/** Loads the impact read first and shows the real consequences before the disable is allowed to proceed (D-2). */
function DisableDialog({
  kind,
  row,
  pending,
  onConfirm,
  onClose,
}: {
  kind: NamedKind
  row: Row
  pending: boolean
  onConfirm: () => void
  onClose: () => void
}) {
  const impact = useQuery<Impact>({
    queryKey: ['resto-impact', kind, row.id],
    queryFn: () => api[kind].impact(row.id),
    gcTime: 0,
  })
  const message =
    impact.data === undefined
      ? null
      : kind === 'table'
        ? tableDisableCopy(impact.data as RestoTableImpactDto)
        : stationDisableCopy(impact.data as RestoStationImpactDto)

  return (
    <Modal
      open
      onClose={onClose}
      title={`Disable ${COPY[kind].noun} “${row.name}”?`}
      size="sm"
      footer={
        <>
          <Button variant="secondary" size="sm" onClick={onClose} disabled={pending}>
            Cancel
          </Button>
          <Button size="sm" onClick={onConfirm} loading={pending} disabled={impact.data === undefined}>
            Disable {COPY[kind].noun}
          </Button>
        </>
      }
    >
      {impact.isLoading && (
        <p className="text-sm text-text-muted" role="status">
          Checking what this affects…
        </p>
      )}
      {impact.isError && (
        <Callout tone="error">
          {restoErrorMessage(impact.error)}{' '}
          <button type="button" className="font-semibold underline" onClick={() => void impact.refetch()}>
            Try again
          </button>
        </Callout>
      )}
      {message && <p className="text-sm text-text-secondary">{message}</p>}
      {message && <p className="mt-2 text-xs text-text-muted">You can enable it again at any time. Nothing is deleted.</p>}
    </Modal>
  )
}
