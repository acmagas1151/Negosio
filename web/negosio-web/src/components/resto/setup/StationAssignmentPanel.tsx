import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { PackageSearch } from 'lucide-react'
import { restoSetupApi } from '../../../api/restoSetup'
import type { RestoProductStationRowDto, RestoStationState } from '../../../api/restoTypes'
import { usePagedQuery } from '../../../hooks/usePagedQuery'
import { restoErrorMessage } from '../../../lib/restoErrors'
import { restoKeys } from '../../../lib/restoQueryKeys'
import { pluralize } from '../../../lib/restoSetupCopy'
import {
  Badge, Button, Callout, ConfirmDialog, EmptyState, ErrorState, Pagination, SearchInput, Select, SkeletonText, Table, useToast,
} from '../../ui'

type Filters = { state: string | undefined }
const DEFAULTS: Filters = { state: undefined }
const STATES: RestoStationState[] = ['Assigned', 'AssignedDisabled', 'Unassigned']

function StateBadge({ row }: { row: RestoProductStationRowDto }) {
  if (row.state === 'Unassigned') return <Badge tone="danger">Unassigned</Badge>
  if (row.state === 'AssignedDisabled') return <Badge tone="warning">Disabled station</Badge>
  return <Badge tone="success">{row.source === 'SingleStationDefault' ? 'Default' : 'Assigned'}</Badge>
}

/**
 * Product → station assignment for one branch. Three distinct states: Assigned (explicit or the single-station default),
 * Assigned to a DISABLED station (not the same as unassigned) and Unassigned. The bulk action is all-or-nothing.
 */
export function StationAssignmentPanel({ tenantId, branchId }: { tenantId: string; branchId: string }) {
  const q = usePagedQuery<Filters>({ defaultFilters: DEFAULTS, defaultPageSize: 12 })
  const qc = useQueryClient()
  const { toast } = useToast()
  const [bulkStationId, setBulkStationId] = useState('')
  const [confirmBulk, setConfirmBulk] = useState(false)

  const state = STATES.find((s) => s === q.filters.state)
  const refresh = () => qc.invalidateQueries({ queryKey: restoKeys.branchSetup(tenantId, branchId) })

  const stations = useQuery({ queryKey: restoKeys.stations(tenantId, branchId), queryFn: () => restoSetupApi.listStations(branchId) })
  const summary = useQuery({ queryKey: restoKeys.summary(tenantId, branchId), queryFn: () => restoSetupApi.assignmentSummary(branchId) })
  const rows = useQuery({
    queryKey: restoKeys.assignments(tenantId, branchId, { search: q.search || undefined, state, page: q.page }),
    queryFn: () => restoSetupApi.listAssignments(branchId, { search: q.search || undefined, state, page: q.page, pageSize: q.pageSize }),
  })

  const activeStations = (stations.data ?? []).filter((s) => s.isActive)

  const setStation = useMutation({
    mutationFn: ({ productId, stationId }: { productId: string; stationId: string | null }) =>
      restoSetupApi.setProductStation(branchId, productId, stationId),
    onSuccess: () => void refresh(),
    onError: (error) => {
      toast('error', restoErrorMessage(error))
      void refresh()
    },
  })

  const bulk = useMutation({
    mutationFn: () => restoSetupApi.bulkAssign(branchId, bulkStationId),
    onSuccess: (result) => {
      const target = activeStations.find((s) => s.id === bulkStationId)?.name ?? 'the station'
      toast('success', result.assignedCount === 0 ? 'Every product already had a station.' : `${pluralize(result.assignedCount, 'product', 'products')} assigned to “${target}”.`)
      setConfirmBulk(false)
      void refresh()
    },
    onError: (error) => {
      setConfirmBulk(false)
      toast('error', restoErrorMessage(error))
      void refresh()
    },
  })

  const withoutRow = summary.data ? Math.max(0, summary.data.activeProductCount - summary.data.explicitCount) : 0
  const singleStation = activeStations.length === 1

  return (
    <section aria-label="Product stations">
      {summary.data && (
        <ul className="mb-4 flex flex-wrap gap-2" aria-label="Summary" data-testid="assignment-summary">
          <li><Badge tone="neutral">{pluralize(summary.data.activeProductCount, 'active product', 'active products')}</Badge></li>
          <li><Badge tone={summary.data.unassignedCount > 0 ? 'danger' : 'success'}>{summary.data.unassignedCount} unassigned</Badge></li>
          <li><Badge tone={summary.data.assignedDisabledCount > 0 ? 'warning' : 'neutral'}>{summary.data.assignedDisabledCount} on a disabled station</Badge></li>
          {summary.data.relyingOnSingleStationDefaultCount > 0 && (
            <li><Badge tone="brand">{summary.data.relyingOnSingleStationDefaultCount} using the default</Badge></li>
          )}
        </ul>
      )}

      {singleStation && (
        <Callout tone="info">
          “{activeStations[0].name}” is this branch’s only active station, so products without their own setting use it by default. You
          only need to set a station here once you add another.
        </Callout>
      )}
      {!stations.isLoading && activeStations.length === 0 && (
        <Callout tone="warning">There is no active station. Add or enable a station first.</Callout>
      )}

      <div className="mb-3 flex flex-wrap items-end gap-3">
        <SearchInput value={q.searchInput} onChange={q.setSearchInput} placeholder="Search products" className="w-64" />
        <Select
          label="Show"
          compact
          name="state"
          value={state ?? ''}
          onChange={(e) => q.setFilter('state', e.target.value || undefined)}
          className="min-w-52"
        >
          <option value="">All products</option>
          <option value="Unassigned">Unassigned</option>
          <option value="AssignedDisabled">On a disabled station</option>
          <option value="Assigned">Assigned</option>
        </Select>
        <div className="ml-auto flex flex-wrap items-end gap-2">
          <Select
            label="Assign products without a station to"
            compact
            name="bulk-station"
            value={bulkStationId}
            onChange={(e) => setBulkStationId(e.target.value)}
            className="min-w-52"
          >
            <option value="">Choose a station…</option>
            {activeStations.map((s) => (
              <option key={s.id} value={s.id}>{s.name}</option>
            ))}
          </Select>
          <Button variant="secondary" disabled={!bulkStationId || withoutRow === 0} onClick={() => setConfirmBulk(true)}>
            Assign all
          </Button>
        </div>
      </div>

      {rows.isLoading ? (
        <div className="space-y-2" aria-busy="true"><SkeletonText className="w-full" /><SkeletonText className="w-full" /><SkeletonText className="w-2/3" /></div>
      ) : rows.isError ? (
        <ErrorState title="Could not load products" message={restoErrorMessage(rows.error)} onRetry={() => void rows.refetch()} />
      ) : rows.data && rows.data.items.length === 0 ? (
        rows.data.totalCount > 0 ? (
          // The list shrank under the user (for example the only row on the last page just got a station while a state
          // filter was on): say so and offer the way back, rather than showing a misleading "no products".
          <EmptyState
            icon={PackageSearch}
            title="This page is now empty"
            description="Products moved while you were working, so there is nothing left on this page."
            action={<Button onClick={() => q.setPage(rows.data.totalPages)}>Go to the last page</Button>}
          />
        ) : (
          <EmptyState icon={PackageSearch} title="No products match" description="Try a different search or filter." />
        )
      ) : (
        rows.data && (
          <>
            <Table>
              <Table.Head>
                <Table.HeaderCell>Product</Table.HeaderCell>
                <Table.HeaderCell>Category</Table.HeaderCell>
                <Table.HeaderCell>State</Table.HeaderCell>
                <Table.HeaderCell>Station</Table.HeaderCell>
              </Table.Head>
              <Table.Body>
                {rows.data.items.map((row) => (
                  <Table.Row key={row.productId}>
                    <Table.Cell className="font-semibold text-text-primary">{row.productName}</Table.Cell>
                    <Table.Cell>{row.categoryName ?? '—'}</Table.Cell>
                    <Table.Cell>
                      <StateBadge row={row} />
                      {row.state === 'AssignedDisabled' && row.stationName && (
                        <span className="ml-2 text-[13px] text-text-muted">{row.stationName}</span>
                      )}
                    </Table.Cell>
                    <Table.Cell>
                      <div className="flex items-center gap-2">
                        <Select
                          aria-label={`Station for ${row.productName}`}
                          value={row.source === 'Explicit' && row.state === 'Assigned' ? (row.stationId ?? '') : ''}
                          disabled={setStation.isPending && setStation.variables?.productId === row.productId}
                          onChange={(e) => e.target.value && setStation.mutate({ productId: row.productId, stationId: e.target.value })}
                          className="h-9 min-w-44"
                        >
                          <option value="">
                            {row.source === 'SingleStationDefault' ? `Default (${row.stationName})` : 'Choose a station…'}
                          </option>
                          {activeStations.map((s) => (
                            <option key={s.id} value={s.id}>{s.name}</option>
                          ))}
                        </Select>
                        {row.source === 'Explicit' && (
                          <Button
                            variant="ghost"
                            size="sm"
                            aria-label={`Clear station for ${row.productName}`}
                            onClick={() => setStation.mutate({ productId: row.productId, stationId: null })}
                          >
                            Clear
                          </Button>
                        )}
                      </div>
                    </Table.Cell>
                  </Table.Row>
                ))}
              </Table.Body>
            </Table>
            <Pagination
              page={rows.data.page}
              pageSize={rows.data.pageSize}
              totalCount={rows.data.totalCount}
              totalPages={rows.data.totalPages}
              onPageChange={q.setPage}
            />
          </>
        )
      )}

      <ConfirmDialog
        open={confirmBulk}
        onClose={() => {
          if (!bulk.isPending) setConfirmBulk(false)
        }}
        onConfirm={() => bulk.mutate()}
        loading={bulk.isPending}
        title="Assign products without a station?"
        confirmLabel="Assign"
        message={
          <>
            {pluralize(withoutRow, 'product', 'products')} without their own station will be assigned to “
            {activeStations.find((s) => s.id === bulkStationId)?.name}”. Products that already have a station are not touched. This
            is all-or-nothing: if anything goes wrong, nothing is changed.
          </>
        }
      />
    </section>
  )
}
