import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowDown, ArrowUp, PackageSearch, Trash2 } from 'lucide-react'
import { productsApi } from '../../../api/catalog'
import { restoSetupApi } from '../../../api/restoSetup'
import type { ProductModifierGroupDto } from '../../../api/restoTypes'
import type { ProductDto } from '../../../api/types'
import { useDebouncedValue } from '../../../hooks/useDebouncedValue'
import { canMoveDown, canMoveUp, moveAttachment, sortAttachments, toInputs } from '../../../lib/restoAttachments'
import { restoErrorMessage } from '../../../lib/restoErrors'
import { restoKeys } from '../../../lib/restoQueryKeys'
import { Badge, Button, Callout, EmptyState, ErrorState, Modal, Pagination, SearchInput, Select, SkeletonText, Table, useToast } from '../../ui'
import { Switch } from './Switch'

/** Product picker: search the catalog and open the modifier-group editor for a product. */
export function ProductAttachmentsPanel({ tenantId, canWrite }: { tenantId: string; canWrite: boolean }) {
  const [search, setSearch] = useState('')
  const debounced = useDebouncedValue(search, 350)
  const [page, setPage] = useState(1)
  const [target, setTarget] = useState<ProductDto | null>(null)

  const products = useQuery({
    queryKey: ['resto-setup-products', tenantId, debounced, page],
    queryFn: () => productsApi.list({ search: debounced || undefined, isActive: true, page, pageSize: 8 }),
  })

  return (
    <section aria-label="Product modifier groups">
      <p className="mb-3 text-sm text-text-secondary">
        {canWrite
          ? 'Pick a product to choose which modifier groups it offers, which are required, and the order they appear in.'
          : 'Pick a product to see which modifier groups it offers.'}
      </p>
      <SearchInput value={search} onChange={(v) => { setSearch(v); setPage(1) }} placeholder="Search products" className="mb-3 w-72" />

      {products.isLoading ? (
        <div className="space-y-2" aria-busy="true"><SkeletonText className="w-full" /><SkeletonText className="w-full" /></div>
      ) : products.isError ? (
        <ErrorState title="Could not load products" message={restoErrorMessage(products.error)} onRetry={() => void products.refetch()} />
      ) : products.data && products.data.items.length === 0 ? (
        <EmptyState icon={PackageSearch} title="No products found" description="Try a different search." />
      ) : (
        products.data && (
          <>
            <Table>
              <Table.Head>
                <Table.HeaderCell>Product</Table.HeaderCell>
                <Table.HeaderCell>Category</Table.HeaderCell>
                <Table.HeaderCell align="right">Modifier groups</Table.HeaderCell>
              </Table.Head>
              <Table.Body>
                {products.data.items.map((p) => (
                  <Table.Row key={p.id}>
                    <Table.Cell className="font-semibold text-text-primary">{p.name}</Table.Cell>
                    <Table.Cell>{p.categoryName}</Table.Cell>
                    <Table.Cell align="right">
                      <Button variant="secondary" size="sm" aria-label={`${canWrite ? 'Edit' : 'View'} modifier groups for ${p.name}`} onClick={() => setTarget(p)}>
                        {canWrite ? 'Edit groups' : 'View groups'}
                      </Button>
                    </Table.Cell>
                  </Table.Row>
                ))}
              </Table.Body>
            </Table>
            <Pagination page={products.data.page} pageSize={products.data.pageSize} totalCount={products.data.totalCount} totalPages={products.data.totalPages} onPageChange={setPage} />
          </>
        )
      )}

      {target && <AttachmentsModal tenantId={tenantId} product={target} canWrite={canWrite} onClose={() => setTarget(null)} />}
    </section>
  )
}

type Row = Pick<ProductModifierGroupDto, 'modifierGroupId' | 'groupName' | 'selectionType' | 'groupIsActive' | 'isRequired'>

function AttachmentsModal({ tenantId, product, canWrite, onClose }: { tenantId: string; product: ProductDto; canWrite: boolean; onClose: () => void }) {
  const qc = useQueryClient()
  const { toast } = useToast()
  const attached = useQuery({
    queryKey: restoKeys.productGroups(tenantId, product.id),
    queryFn: () => restoSetupApi.getProductGroups(product.id),
    gcTime: 0,
  })
  const groups = useQuery({ queryKey: restoKeys.modifierGroups(tenantId), queryFn: () => restoSetupApi.listModifierGroups() })

  // `edits` holds the user's working copy; until they change something the saved (server) order is shown.
  const [edits, setRows] = useState<Row[] | null>(null)
  const [addId, setAddId] = useState('')
  const [confirmingDiscard, setConfirmingDiscard] = useState(false)
  const rows: Row[] | null = edits ?? (attached.data ? sortAttachments(attached.data) : null)

  const save = useMutation({
    mutationFn: () => restoSetupApi.setProductGroups(product.id, toInputs(rows ?? [])),
    onSuccess: () => {
      toast('success', `Modifier groups saved for ${product.name}.`)
      void qc.invalidateQueries({ queryKey: restoKeys.tenantSetup(tenantId) })
      onClose()
    },
    onError: () => void qc.invalidateQueries({ queryKey: restoKeys.modifierGroups(tenantId) }),
  })

  const available = (groups.data ?? []).filter((g) => g.isActive && !(rows ?? []).some((r) => r.modifierGroupId === g.id))
  const dirty = rows !== null && attached.data !== undefined && JSON.stringify(toInputs(rows)) !== JSON.stringify(toInputs(sortAttachments(attached.data)))
  /** Every way out (Cancel, the X, Escape, a click on the backdrop) comes through here. Unsaved edits ask first. */
  const requestClose = () => {
    if (save.isPending) return
    if (confirmingDiscard) return setConfirmingDiscard(false) // Escape on the question means "keep editing"
    if (dirty) return setConfirmingDiscard(true)
    onClose()
  }
  const loading = attached.isLoading || groups.isLoading || (rows === null && !attached.isError)

  return (
    <Modal
      open
      onClose={requestClose}
      title={`Modifier groups — ${product.name}`}
      size="md"
      footer={
        confirmingDiscard ? (
          <>
            <Button variant="secondary" size="sm" autoFocus onClick={() => setConfirmingDiscard(false)}>Keep editing</Button>
            <Button variant="destructive" size="sm" onClick={onClose}>Discard changes</Button>
          </>
        ) : canWrite ? (
          <>
            <Button variant="secondary" size="sm" onClick={requestClose} disabled={save.isPending}>Cancel</Button>
            <Button size="sm" onClick={() => save.mutate()} loading={save.isPending} disabled={!dirty}>Save groups</Button>
          </>
        ) : (
          <Button size="sm" onClick={onClose}>Close</Button>
        )
      }
    >
      {save.isError && !confirmingDiscard && <Callout tone="error">{restoErrorMessage(save.error)}</Callout>}
      {confirmingDiscard ? (
        <div role="alert" data-testid="discard-confirmation" className="space-y-2 text-sm text-text-secondary">
          <p className="font-semibold text-text-primary">Discard your changes to {product.name}?</p>
          <p>You changed this product’s modifier groups but have not saved. If you discard, the product keeps the groups it had when you opened this window.</p>
        </div>
      ) : attached.isError ? (
        <ErrorState title="Could not load this product’s groups" message={restoErrorMessage(attached.error)} onRetry={() => void attached.refetch()} />
      ) : loading ? (
        <div className="space-y-2" aria-busy="true"><SkeletonText className="w-full" /><SkeletonText className="w-2/3" /></div>
      ) : (
        <div className="space-y-4">
          {(rows ?? []).length === 0 ? (
            <p className="text-sm text-text-muted">No modifier groups are attached to this product.</p>
          ) : (
            <ol className="divide-y divide-border rounded-lg border border-border" aria-label="Attached modifier groups">
              {(rows ?? []).map((r, i, all) => (
                <li key={r.modifierGroupId} className="flex flex-wrap items-center gap-3 px-3.5 py-2.5" data-group={r.groupName}>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold text-text-primary">{r.groupName}</p>
                    {/* The Required switch carries the required state for editors; read-only viewers get a badge instead. */}
                    {(!r.groupIsActive || (!canWrite && r.isRequired)) && (
                      <div className="mt-0.5 flex flex-wrap gap-1.5">
                        {!r.groupIsActive && <Badge tone="warning">Disabled</Badge>}
                        {!canWrite && r.isRequired && <Badge tone="danger">Required</Badge>}
                      </div>
                    )}
                  </div>
                  {canWrite ? (
                    <>
                      <label className="flex items-center gap-2 text-[13px] text-text-secondary">
                        Required
                        <Switch label={`Required: ${r.groupName}`} checked={r.isRequired}
                          onChange={(v) => setRows((rows ?? []).map((x) => (x.modifierGroupId === r.modifierGroupId ? { ...x, isRequired: v } : x)))} />
                      </label>
                      <div className="flex gap-1">
                        <Button variant="ghost" size="sm" aria-label={`Move ${r.groupName} up`} disabled={!canMoveUp(i)}
                          onClick={() => setRows(moveAttachment(all, i, -1))}><ArrowUp className="size-4" aria-hidden="true" /></Button>
                        <Button variant="ghost" size="sm" aria-label={`Move ${r.groupName} down`} disabled={!canMoveDown(i, all.length)}
                          onClick={() => setRows(moveAttachment(all, i, 1))}><ArrowDown className="size-4" aria-hidden="true" /></Button>
                        <Button variant="ghost" size="sm" aria-label={`Remove ${r.groupName}`}
                          onClick={() => setRows(all.filter((x) => x.modifierGroupId !== r.modifierGroupId))}><Trash2 className="size-4" aria-hidden="true" /></Button>
                      </div>
                    </>
                  ) : null}
                </li>
              ))}
            </ol>
          )}

          {canWrite && (
            <div className="flex items-end gap-2">
              <Select label="Add a group" name="add-group" value={addId} onChange={(e) => setAddId(e.target.value)} className="min-w-56"
                hint="Only active groups can be newly attached.">
                <option value="">Choose a group…</option>
                {available.map((g) => (<option key={g.id} value={g.id}>{g.name}</option>))}
              </Select>
              <Button variant="secondary" size="sm" className="mb-6" disabled={!addId}
                onClick={() => {
                  const g = groups.data?.find((x) => x.id === addId)
                  if (!g) return
                  setRows([...(rows ?? []), { modifierGroupId: g.id, groupName: g.name, selectionType: g.selectionType, groupIsActive: g.isActive, isRequired: false }])
                  setAddId('')
                }}>
                Add group
              </Button>
            </div>
          )}
          <p className="text-xs text-text-muted">The order shown is the order the groups appear when this product is ordered. Options inside a group appear in the order they were created.</p>
        </div>
      )}
    </Modal>
  )
}
