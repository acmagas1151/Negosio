import { useState } from 'react'
import type { FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus, SlidersHorizontal, Trash2 } from 'lucide-react'
import { restoSetupApi } from '../../../api/restoSetup'
import type { ModifierGroupDto, ModifierOptionDto, ModifierSelectionType } from '../../../api/restoTypes'
import { restoErrorField, restoErrorMessage } from '../../../lib/restoErrors'
import { restoKeys } from '../../../lib/restoQueryKeys'
import { formatMoney } from '../../../lib/format'
import {
  Badge, Button, Callout, Card, ConfirmDialog, EmptyState, ErrorState, Modal, Select, SkeletonText, Table, TextField, useToast,
} from '../../ui'
import { NameModal } from './NameModal'

const parsePrice = (text: string): number | null => {
  if (text.trim() === '') return 0
  const n = Number(text)
  return Number.isFinite(n) && n >= 0 && Math.round(n * 100) === n * 100 ? n : null
}

/**
 * Modifier groups and their options (tenant-wide: they apply to every branch, so only Owner/Admin can change them —
 * `canWrite`). A group's selection type is fixed at creation; options are listed in the order they were created.
 */
export function ModifierGroupsPanel({ tenantId, canWrite }: { tenantId: string; canWrite: boolean }) {
  const qc = useQueryClient()
  const { toast } = useToast()
  const key = restoKeys.modifierGroups(tenantId)
  const query = useQuery({ queryKey: key, queryFn: () => restoSetupApi.listModifierGroups() })
  const refresh = () => qc.invalidateQueries({ queryKey: restoKeys.tenantSetup(tenantId) })

  const [creating, setCreating] = useState(false)
  const [renaming, setRenaming] = useState<ModifierGroupDto | null>(null)
  const [toggling, setToggling] = useState<ModifierGroupDto | null>(null)
  const [optionTarget, setOptionTarget] = useState<{ group: ModifierGroupDto; option: ModifierOptionDto | null } | null>(null)
  const [optionToggle, setOptionToggle] = useState<{ group: ModifierGroupDto; option: ModifierOptionDto } | null>(null)

  const onError = (error: unknown) => {
    toast('error', restoErrorMessage(error))
    void refresh()
  }

  const create = useMutation({
    mutationFn: (body: Parameters<typeof restoSetupApi.createModifierGroup>[0]) => restoSetupApi.createModifierGroup(body),
    onSuccess: (g) => { toast('success', `Group “${g.name}” created.`); setCreating(false); void refresh() },
  })
  const rename = useMutation({
    mutationFn: ({ id, name }: { id: string; name: string }) => restoSetupApi.renameModifierGroup(id, name),
    onSuccess: () => { toast('success', 'Group renamed.'); setRenaming(null); void refresh() },
    onError: (e) => { if (restoErrorField(e) === null) onError(e) },
  })
  const toggleGroup = useMutation({
    mutationFn: (g: ModifierGroupDto) => restoSetupApi.setModifierGroupActive(g.id, !g.isActive),
    onSuccess: (_d, g) => { toast('success', `Group “${g.name}” ${g.isActive ? 'disabled' : 'enabled'}.`); setToggling(null); void refresh() },
    onError: (e) => { setToggling(null); onError(e) },
  })
  const saveOption = useMutation({
    mutationFn: ({ group, option, name, priceDelta }: { group: ModifierGroupDto; option: ModifierOptionDto | null; name: string; priceDelta: number }) =>
      option ? restoSetupApi.updateModifierOption(group.id, option.id, { name, priceDelta }) : restoSetupApi.addModifierOption(group.id, { name, priceDelta }),
    onSuccess: () => { toast('success', 'Option saved.'); setOptionTarget(null); void refresh() },
    onError: (e) => { if (restoErrorField(e) === null) onError(e) },
  })
  const toggleOption = useMutation({
    mutationFn: ({ group, option }: { group: ModifierGroupDto; option: ModifierOptionDto }) =>
      restoSetupApi.setModifierOptionActive(group.id, option.id, !option.isActive),
    onSuccess: (_d, v) => { toast('success', `Option “${v.option.name}” ${v.option.isActive ? 'disabled' : 'enabled'}.`); setOptionToggle(null); void refresh() },
    onError: (e) => { setOptionToggle(null); onError(e) },
  })

  return (
    <section aria-label="Modifier groups">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <p className="min-w-0 flex-1 basis-80 text-sm text-text-secondary">
          Choices a customer can add to an item, such as size or extras. Changing a price or turning something off never changes
          orders already placed or sales already paid.
        </p>
        {canWrite && (
          <Button className="shrink-0" leadingIcon={<Plus className="size-4" aria-hidden="true" />} onClick={() => setCreating(true)}>
            Add modifier group
          </Button>
        )}
      </div>

      {query.isLoading ? (
        <div className="space-y-2" aria-busy="true"><SkeletonText className="w-full" /><SkeletonText className="w-2/3" /></div>
      ) : query.isError ? (
        <ErrorState title="Could not load modifier groups" message={restoErrorMessage(query.error)} onRetry={() => void query.refetch()} />
      ) : query.data && query.data.length === 0 ? (
        <EmptyState
          icon={SlidersHorizontal}
          title="No modifier groups yet"
          description={canWrite ? 'Add a group (for example Size or Extras) and attach it to products.' : 'An owner or admin can add modifier groups.'}
        />
      ) : (
        <div className="space-y-4">
          {query.data?.map((group) => (
            <Card key={group.id} padding="md" data-group={group.name}>
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-base font-bold text-text-primary">{group.name}</h3>
                  <Badge tone="brand">{group.selectionType === 'Single' ? 'Choose one' : 'Choose any'}</Badge>
                  <Badge tone={group.isActive ? 'success' : 'neutral'}>{group.isActive ? 'Active' : 'Disabled'}</Badge>
                  <span className="text-[13px] text-text-muted">
                    {group.attachedProductCount === 0 ? 'Not attached to any product' : `Attached to ${group.attachedProductCount} ${group.attachedProductCount === 1 ? 'product' : 'products'}`}
                  </span>
                </div>
                {canWrite && (
                  <div className="flex gap-2">
                    <Button variant="secondary" size="sm" aria-label={`Rename group ${group.name}`} onClick={() => setRenaming(group)}>Rename</Button>
                    <Button variant="secondary" size="sm" aria-label={`${group.isActive ? 'Disable' : 'Enable'} group ${group.name}`} onClick={() => setToggling(group)}>
                      {group.isActive ? 'Disable' : 'Enable'}
                    </Button>
                  </div>
                )}
              </div>
              {group.options.length === 0 ? (
                <p className="text-sm text-text-muted">No options yet.</p>
              ) : (
                <Table>
                  <Table.Head>
                    <Table.HeaderCell>Option</Table.HeaderCell>
                    <Table.HeaderCell align="right">Extra price</Table.HeaderCell>
                    <Table.HeaderCell>Status</Table.HeaderCell>
                    {canWrite && <Table.HeaderCell align="right">Actions</Table.HeaderCell>}
                  </Table.Head>
                  <Table.Body>
                    {group.options.map((o) => (
                      <Table.Row key={o.id}>
                        <Table.Cell className="font-semibold text-text-primary">{o.name}</Table.Cell>
                        <Table.Cell align="right">{o.priceDelta === 0 ? 'Free' : `+${formatMoney(o.priceDelta)}`}</Table.Cell>
                        <Table.Cell><Badge tone={o.isActive ? 'success' : 'neutral'}>{o.isActive ? 'Active' : 'Disabled'}</Badge></Table.Cell>
                        {canWrite && (
                          <Table.Cell align="right">
                            <div className="flex justify-end gap-2">
                              <Button variant="secondary" size="sm" aria-label={`Edit option ${o.name}`} onClick={() => setOptionTarget({ group, option: o })}>Edit</Button>
                              <Button variant="secondary" size="sm" aria-label={`${o.isActive ? 'Disable' : 'Enable'} option ${o.name}`} onClick={() => setOptionToggle({ group, option: o })}>
                                {o.isActive ? 'Disable' : 'Enable'}
                              </Button>
                            </div>
                          </Table.Cell>
                        )}
                      </Table.Row>
                    ))}
                  </Table.Body>
                </Table>
              )}
              {canWrite && (
                <div className="mt-3">
                  <Button variant="ghost" size="sm" leadingIcon={<Plus className="size-4" aria-hidden="true" />} onClick={() => setOptionTarget({ group, option: null })}>
                    Add option to {group.name}
                  </Button>
                </div>
              )}
            </Card>
          ))}
        </div>
      )}

      {creating && (
        <GroupCreateModal
          pending={create.isPending}
          error={create.error}
          onClose={() => { create.reset(); setCreating(false) }}
          onSubmit={(body) => create.mutate(body)}
        />
      )}
      {renaming && (
        <NameModal
          open
          title="Rename modifier group"
          label="Group name"
          initial={renaming.name}
          submitLabel="Save name"
          pending={rename.isPending}
          fieldError={rename.isError && restoErrorField(rename.error) ? restoErrorMessage(rename.error) : undefined}
          onSubmit={(name) => rename.mutate({ id: renaming.id, name })}
          onClose={() => { rename.reset(); setRenaming(null) }}
        />
      )}
      {optionTarget && (
        <OptionModal
          group={optionTarget.group}
          option={optionTarget.option}
          pending={saveOption.isPending}
          error={saveOption.error}
          onClose={() => { saveOption.reset(); setOptionTarget(null) }}
          onSubmit={(name, priceDelta) => saveOption.mutate({ group: optionTarget.group, option: optionTarget.option, name, priceDelta })}
        />
      )}
      <ConfirmDialog
        open={toggling !== null}
        onClose={() => { if (!toggleGroup.isPending) setToggling(null) }}
        onConfirm={() => toggling && toggleGroup.mutate(toggling)}
        loading={toggleGroup.isPending}
        title={toggling?.isActive ? `Disable “${toggling?.name}”?` : `Enable “${toggling?.name}”?`}
        confirmLabel={toggling?.isActive ? 'Disable group' : 'Enable group'}
        message={toggling?.isActive
          ? 'While disabled the group is not offered when ordering. If it is required for a product, that product cannot be ordered until you enable the group again or remove it from the product. Orders already placed and sales already paid are not changed.'
          : 'The group will be offered again on the products it is attached to.'}
      />
      <ConfirmDialog
        open={optionToggle !== null}
        onClose={() => { if (!toggleOption.isPending) setOptionToggle(null) }}
        onConfirm={() => optionToggle && toggleOption.mutate(optionToggle)}
        loading={toggleOption.isPending}
        title={optionToggle?.option.isActive ? `Disable “${optionToggle?.option.name}”?` : `Enable “${optionToggle?.option.name}”?`}
        confirmLabel={optionToggle?.option.isActive ? 'Disable option' : 'Enable option'}
        message={optionToggle?.option.isActive
          ? 'It will no longer be offered when ordering. Orders already placed keep it, and paid sales are not changed.'
          : 'It will be offered again when ordering.'}
      />
    </section>
  )
}

function GroupCreateModal({
  pending, error, onClose, onSubmit,
}: {
  pending: boolean
  error: unknown
  onClose: () => void
  onSubmit: (body: { name: string; selectionType: ModifierSelectionType; options: { name: string; priceDelta: number }[] | null }) => void
}) {
  const [name, setName] = useState('')
  const [type, setType] = useState<ModifierSelectionType>('Single')
  const [rows, setRows] = useState<{ name: string; price: string }[]>([])
  const [touched, setTouched] = useState(false)

  const nameError = touched && name.trim().length === 0 ? 'Enter a name.' : undefined
  const rowErrors = rows.map((r) => (touched && r.name.trim().length === 0 ? 'Enter a name.' : touched && parsePrice(r.price) === null ? 'Enter a price of 0 or more.' : undefined))
  const serverName = error && restoErrorField(error) ? restoErrorMessage(error) : undefined
  const serverGeneral = error && !restoErrorField(error) ? restoErrorMessage(error) : undefined

  const submit = (e: FormEvent) => {
    e.preventDefault()
    setTouched(true)
    if (name.trim().length === 0 || rows.some((r) => r.name.trim().length === 0 || parsePrice(r.price) === null) || pending) return
    onSubmit({ name: name.trim(), selectionType: type, options: rows.length ? rows.map((r) => ({ name: r.name.trim(), priceDelta: parsePrice(r.price) ?? 0 })) : null })
  }

  return (
    <Modal
      open
      onClose={() => { if (!pending) onClose() }}
      title="Add modifier group"
      size="md"
      footer={
        <>
          <Button variant="secondary" size="sm" onClick={onClose} disabled={pending}>Cancel</Button>
          <Button size="sm" type="submit" form="resto-group-form" loading={pending}>Create group</Button>
        </>
      }
    >
      <form id="resto-group-form" onSubmit={submit} noValidate className="space-y-4">
        {serverGeneral && <Callout tone="error">{serverGeneral}</Callout>}
        <TextField label="Group name" name="group-name" value={name} onChange={(e) => setName(e.target.value)} error={serverName ?? nameError} autoFocus autoComplete="off" maxLength={120} />
        <Select label="Selection" name="group-type" value={type} onChange={(e) => setType(e.target.value as ModifierSelectionType)}
          hint="This cannot be changed after the group is created.">
          <option value="Single">Choose one (for example Size)</option>
          <option value="Multiple">Choose any (for example Extras)</option>
        </Select>
        <fieldset className="space-y-2">
          <legend className="text-sm font-semibold text-text-secondary">Options (you can add more later)</legend>
          {rows.map((r, i) => (
            <div key={i} className="flex items-start gap-2">
              <TextField label={`Option ${i + 1} name`} name={`opt-name-${i}`} value={r.name} error={rowErrors[i]}
                onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} autoComplete="off" maxLength={120} />
              <TextField label="Extra price" name={`opt-price-${i}`} value={r.price} inputMode="decimal" placeholder="0"
                onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, price: e.target.value } : x)))} className="w-28" />
              <Button variant="ghost" size="sm" className="mt-7" aria-label={`Remove option ${i + 1}`} onClick={() => setRows(rows.filter((_, j) => j !== i))}>
                <Trash2 className="size-4" aria-hidden="true" />
              </Button>
            </div>
          ))}
          <Button variant="secondary" size="sm" onClick={() => setRows([...rows, { name: '', price: '' }])}>Add option row</Button>
        </fieldset>
      </form>
    </Modal>
  )
}

function OptionModal({
  group, option, pending, error, onClose, onSubmit,
}: {
  group: ModifierGroupDto
  option: ModifierOptionDto | null
  pending: boolean
  error: unknown
  onClose: () => void
  onSubmit: (name: string, priceDelta: number) => void
}) {
  const [name, setName] = useState(option?.name ?? '')
  const [price, setPrice] = useState(option ? String(option.priceDelta) : '')
  const [touched, setTouched] = useState(false)
  const nameError = touched && name.trim().length === 0 ? 'Enter a name.' : undefined
  const parsed = parsePrice(price)
  const priceError = touched && parsed === null ? 'Enter a price of 0 or more (up to two decimals).' : undefined

  const submit = (e: FormEvent) => {
    e.preventDefault()
    setTouched(true)
    if (name.trim().length === 0 || parsed === null || pending) return
    onSubmit(name.trim(), parsed)
  }

  return (
    <Modal
      open
      onClose={() => { if (!pending) onClose() }}
      title={option ? `Edit option in ${group.name}` : `Add option to ${group.name}`}
      size="sm"
      footer={
        <>
          <Button variant="secondary" size="sm" onClick={onClose} disabled={pending}>Cancel</Button>
          <Button size="sm" type="submit" form="resto-option-form" loading={pending}>Save option</Button>
        </>
      }
    >
      <form id="resto-option-form" onSubmit={submit} noValidate className="space-y-4">
        {!!error && !restoErrorField(error) && <Callout tone="error">{restoErrorMessage(error)}</Callout>}
        <TextField label="Option name" name="option-name" value={name} onChange={(e) => setName(e.target.value)}
          error={(error && restoErrorField(error) ? restoErrorMessage(error) : undefined) ?? nameError} autoFocus autoComplete="off" maxLength={120} />
        <TextField label="Extra price" name="option-price" value={price} onChange={(e) => setPrice(e.target.value)} inputMode="decimal" placeholder="0"
          error={priceError} hint="Added to the item price. Use 0 for no extra charge." />
      </form>
    </Modal>
  )
}
