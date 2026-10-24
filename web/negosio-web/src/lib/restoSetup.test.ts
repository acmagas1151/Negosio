import { describe, expect, it } from 'vitest'
import { ApiError } from '../api/client'
import type {
  ProductModifierGroupDto,
  RestoStationAssignmentSummaryDto,
  RestoStationDto,
  RestoTableDto,
} from '../api/restoTypes'
import type { BranchDto } from '../api/types'
import { moveAttachment, canMoveDown, canMoveUp, sortAttachments, toInputs } from './restoAttachments'
import { resolveWorkingBranch } from './restoBranch'
import { isOutcomeUnknown, restoErrorField, restoErrorMessage } from './restoErrors'
import { restoKeys } from './restoQueryKeys'
import { buildChecklist, isReadyToOrder } from './restoSetupChecklist'
import { stationDisableCopy, tableDisableCopy } from './restoSetupCopy'
import { describeFlow, isFullSuccess, planStationCreation, stepOutcomeForError } from './restoStationFlow'

const err = (status: number, code: string, message = 'server said so') => new ApiError(status, { code, message })

const station = (id: string, name: string, isActive = true): RestoStationDto => ({
  id, branchId: 'b1', branchName: 'Main', name, isActive, createdAtUtc: '', updatedAtUtc: '',
})
const table = (id: string, isActive = true): RestoTableDto => ({ ...station(id, id, isActive) })
const summary = (over: Partial<RestoStationAssignmentSummaryDto> = {}): RestoStationAssignmentSummaryDto => ({
  activeStationCount: 1, activeProductCount: 5, explicitCount: 0, assignedDisabledCount: 0, unassignedCount: 0,
  relyingOnSingleStationDefaultCount: 5, ...over,
})
const branch = (id: string, isActive = true): BranchDto => ({ id, name: id, isActive } as BranchDto)

describe('restoErrorMessage', () => {
  it.each([
    ['RESTO_TABLE_NAME_TAKEN', 'table with that name'],
    ['RESTO_STATION_NAME_TAKEN', 'station with that name'],
    ['RESTO_MODIFIER_GROUP_NAME_TAKEN', 'modifier group with that name'],
    ['RESTO_MODIFIER_OPTION_NAME_TAKEN', 'option with that name'],
    ['RESTO_STATION_BRANCH_MISMATCH', 'different branch'],
    ['RESTO_STATION_INACTIVE', 'disabled'],
    ['RESTO_STATION_ASSIGNMENT_CONFLICT', 'nothing was changed'],
    ['BRANCH_FORBIDDEN', 'own branch'],
    ['RESTO_MODIFIER_GROUP_NOT_FOUND', 'unavailable'],
  ])('maps %s to a specific message', (code, fragment) => {
    expect(restoErrorMessage(err(409, code))).toContain(fragment)
  })

  it('uses a generic permission message for an unmapped 403 and the server message for unknown codes', () => {
    expect(restoErrorMessage(err(403, 'SOMETHING'))).toContain('permission')
    expect(restoErrorMessage(err(400, 'SOMETHING', 'custom text'))).toBe('custom text')
    expect(restoErrorMessage(new Error('boom'))).toBe('boom')
  })

  it('attaches only the *_NAME_TAKEN codes to the name field', () => {
    expect(restoErrorField(err(409, 'RESTO_TABLE_NAME_TAKEN'))).toBe('name')
    expect(restoErrorField(err(409, 'RESTO_STATION_ASSIGNMENT_CONFLICT'))).toBeNull()
    expect(restoErrorField(new Error('x'))).toBeNull()
  })

  it('treats no-response and 5xx as an unknown outcome but 4xx as a definite rejection', () => {
    expect(isOutcomeUnknown(err(0, 'NETWORK_ERROR'))).toBe(true)
    expect(isOutcomeUnknown(err(503, 'X'))).toBe(true)
    expect(isOutcomeUnknown(err(409, 'X'))).toBe(false)
    expect(isOutcomeUnknown(err(400, 'X'))).toBe(false)
    expect(stepOutcomeForError(err(0, 'NETWORK_ERROR'))).toBe('unknown')
    expect(stepOutcomeForError(err(409, 'X'))).toBe('failed')
  })
})

describe('restoKeys', () => {
  it('scopes branch data by tenant and branch, and tenant-wide data by tenant only', () => {
    expect(restoKeys.tables('t1', 'b1')).not.toEqual(restoKeys.tables('t1', 'b2'))
    expect(restoKeys.tables('t1', 'b1')).not.toEqual(restoKeys.tables('t2', 'b1'))
    expect(restoKeys.modifierGroups('t1')).toEqual(['resto', 't1', 'setup', 'modifier-groups'])
    expect(restoKeys.modifierGroups('t1')).not.toContain('b1')
  })

  it('has a branch prefix that every branch-owned key starts with (so one invalidation covers the branch)', () => {
    const prefix = restoKeys.branchSetup('t1', 'b1')
    for (const key of [restoKeys.tables('t1', 'b1'), restoKeys.stations('t1', 'b1'), restoKeys.summary('t1', 'b1'),
      restoKeys.assignments('t1', 'b1', { page: 1 })]) {
      expect(key.slice(0, prefix.length)).toEqual([...prefix])
    }
  })
})

describe('resolveWorkingBranch', () => {
  it('lets Owner/Admin pick among several branches and honours a valid requested id', () => {
    const r = resolveWorkingBranch([branch('a'), branch('b')], 'b', 'Owner')
    expect(r.branch?.id).toBe('b')
    expect(r.canPick).toBe(true)
    expect(resolveWorkingBranch([branch('a'), branch('b')], null, 'Admin').branch?.id).toBe('a')
  })

  it('never lets a Manager pick, and ignores a requested id outside the list the server returned', () => {
    const r = resolveWorkingBranch([branch('mine')], 'someone-elses', 'Manager')
    expect(r.canPick).toBe(false)
    expect(r.branch?.id).toBe('mine')
  })

  it('skips inactive branches when an active one exists and copes with no branches', () => {
    expect(resolveWorkingBranch([branch('old', false), branch('new')], null, 'Owner').branch?.id).toBe('new')
    expect(resolveWorkingBranch([], null, 'Owner')).toEqual({ branch: null, canPick: false })
  })
})

describe('buildChecklist', () => {
  const base = {
    branch: { supportsPayAsYouOrder: true, supportsBillOut: true },
    tables: [table('T1')],
    stations: [station('s1', 'Kitchen')],
    summary: summary(),
    modifierGroupCount: 0,
    attachedProductCount: 0,
  }

  it('is ready when types, a table, a station and product stations are in place (single-station default counts)', () => {
    const items = buildChecklist(base)
    expect(isReadyToOrder(items)).toBe(true)
    expect(items.find((i) => i.key === 'assignments')?.detail).toContain('only station by default')
  })

  it('blocks on no order type, no active table (bill out only), no station, and no products', () => {
    expect(buildChecklist({ ...base, branch: { supportsPayAsYouOrder: false, supportsBillOut: false } }).some((i) => i.key === 'service-types' && i.status === 'blocking')).toBe(true)
    expect(buildChecklist({ ...base, tables: [table('T1', false)] }).some((i) => i.key === 'tables' && i.status === 'blocking')).toBe(true)
    // a pay-as-you-order-only branch does not need tables
    expect(buildChecklist({ ...base, branch: { supportsPayAsYouOrder: true, supportsBillOut: false }, tables: [] }).some((i) => i.key === 'tables')).toBe(false)
    expect(buildChecklist({ ...base, stations: [station('s1', 'K', false)] }).some((i) => i.key === 'stations' && i.status === 'blocking')).toBe(true)
    expect(buildChecklist({ ...base, summary: summary({ activeProductCount: 0 }) }).some((i) => i.key === 'products' && i.status === 'blocking')).toBe(true)
  })

  it('distinguishes unassigned from assigned-to-a-disabled-station and counts each', () => {
    const items = buildChecklist({
      ...base, stations: [station('s1', 'K'), station('s2', 'Bar')],
      summary: summary({ activeStationCount: 2, unassignedCount: 3, assignedDisabledCount: 2, relyingOnSingleStationDefaultCount: 0 }),
    })
    expect(items.find((i) => i.key === 'unassigned')?.title).toBe('3 products have no station')
    expect(items.find((i) => i.key === 'assigned-disabled')?.title).toBe('2 products are assigned to a disabled station')
    expect(isReadyToOrder(items)).toBe(false)
  })

  it('uses singular wording for one product and flags groups that exist but are attached to nothing', () => {
    const items = buildChecklist({ ...base, summary: summary({ unassignedCount: 1, relyingOnSingleStationDefaultCount: 0 }), modifierGroupCount: 2 })
    expect(items.find((i) => i.key === 'unassigned')?.title).toBe('1 product has no station')
    expect(items.find((i) => i.key === 'attachments')?.status).toBe('info')
  })
})

describe('disable copy', () => {
  it('says an occupied table keeps its order and a free one only blocks new visits', () => {
    expect(tableDisableCopy({ tableId: 't', hasOpenOrder: true, openOrderId: 'o' })).toContain('stays open');
    expect(tableDisableCopy({ tableId: 't', hasOpenOrder: false, openOrderId: null })).toContain('No new visit')
  })

  it('describes tickets, drafts and assigned products with correct singular/plural and omits zero clauses', () => {
    const copy = stationDisableCopy({ stationId: 's', draftItemCount: 1, liveTicketCount: 2, assignedProductCount: 1 })
    expect(copy).toContain('2 tickets')
    expect(copy).toContain('1 draft item')
    expect(copy).toContain('1 product is assigned')
    expect(copy).toContain('tickets already on the kitchen display')
    const bare = stationDisableCopy({ stationId: 's', draftItemCount: 0, liveTicketCount: 0, assignedProductCount: 0 })
    expect(bare).toBe('No new items can be sent to this station.')
  })
})

describe('station creation flow (D-30)', () => {
  const kitchen = station('s1', 'Kitchen')

  it('needs the warning only for exactly one active station with products on the default', () => {
    expect(planStationCreation(summary(), [kitchen])).toEqual({ needed: true, productCount: 5, station: { id: 's1', name: 'Kitchen' } })
    expect(planStationCreation(summary({ relyingOnSingleStationDefaultCount: 0 }), [kitchen]).needed).toBe(false)
    expect(planStationCreation(summary(), [kitchen, station('s2', 'Bar')]).needed).toBe(false)
    expect(planStationCreation(summary(), [station('s1', 'K', false)]).needed).toBe(false)
    expect(planStationCreation(summary(), []).needed).toBe(false)
  })

  const ctx = { count: 5, stationName: 'Kitchen', newName: 'Bar' }

  it('claims full success only when every requested step is confirmed done', () => {
    expect(isFullSuccess({ assign: 'done', create: 'done' })).toBe(true)
    expect(isFullSuccess({ assign: 'skipped', create: 'done' })).toBe(true)
    for (const steps of [
      { assign: 'done', create: 'failed' }, { assign: 'done', create: 'unknown' }, { assign: 'done', create: 'working' },
      { assign: 'failed', create: 'waiting' }, { assign: 'unknown', create: 'waiting' }, { assign: 'working', create: 'waiting' },
    ] as const) {
      expect(isFullSuccess(steps)).toBe(false)
    }
  })

  it('reports exactly what happened when only one of the two calls succeeded', () => {
    expect(describeFlow({ assign: 'done', create: 'done' }, ctx)).toBe('5 products assigned to “Kitchen”, and “Bar” was added.')
    expect(describeFlow({ assign: 'done', create: 'failed' }, ctx)).toContain('stay assigned to “Kitchen”')
    expect(describeFlow({ assign: 'done', create: 'failed' }, ctx)).toContain('has not been added')
    expect(describeFlow({ assign: 'done', create: 'unknown' }, ctx)).toContain('No response was received for adding “Bar”')
    expect(describeFlow({ assign: 'failed', create: 'waiting' }, ctx)).toContain('Nothing was changed')
    expect(describeFlow({ assign: 'unknown', create: 'waiting' }, ctx)).toContain('not known whether that was applied')
    expect(describeFlow({ assign: 'unknown', create: 'waiting' }, ctx)).toContain('The station was not added')
    expect(describeFlow({ assign: 'skipped', create: 'done' }, ctx)).toContain('5 products have no station')
    expect(describeFlow({ assign: 'working', create: 'waiting' }, ctx)).toBe('Working…')
  })

  it('states only what is known about an uncertain create: no response, and what the list check showed', () => {
    const absent = describeFlow({ assign: 'done', create: 'unknown' }, { ...ctx, listCheck: 'absent' })
    expect(absent).toContain('No response was received')
    expect(absent).toContain('not in the station list right now')
    expect(absent).toContain('may still be added')
    expect(absent).not.toMatch(/was added|has been added|failed/i)
    const unreadable = describeFlow({ assign: 'done', create: 'unknown' }, { ...ctx, listCheck: 'failed' })
    expect(unreadable).toContain('could not be checked')
    expect(unreadable).toContain('not known whether it was added')
    expect(describeFlow({ assign: 'skipped', create: 'unknown' }, { ...ctx, listCheck: 'absent' })).not.toContain('stay assigned')
  })

  it('says a reconciled create is in the list because the list was checked, never that the request was confirmed', () => {
    const done = describeFlow({ assign: 'done', create: 'done' }, { ...ctx, reconciled: true })
    expect(done).toContain('5 products assigned to “Kitchen”')
    expect(done).toContain('“Bar” is now in the station list')
    expect(done).toContain('confirmation did not reach this screen')
    expect(done).toContain('the list was checked')
    expect(describeFlow({ assign: 'skipped', create: 'done' }, { ...ctx, reconciled: true })).toContain('5 products have no station')
    // an ordinary success keeps the plain wording
    expect(describeFlow({ assign: 'done', create: 'done' }, ctx)).not.toContain('checked')
  })

  it('uses the server-reported count when fewer products needed assigning', () => {
    expect(describeFlow({ assign: 'done', create: 'done' }, { ...ctx, assignedCount: 3 })).toContain('3 products assigned')
  })
})

describe('attachment ordering (D-32)', () => {
  const dto = (id: string, name: string, order: number, required = false): ProductModifierGroupDto => ({
    modifierGroupId: id, groupName: name, selectionType: 'Single', groupIsActive: true, isRequired: required, displayOrder: order,
  })

  it('sorts by stored order then name so a reload shows the saved order', () => {
    expect(sortAttachments([dto('b', 'Beta', 2), dto('a', 'Alpha', 2), dto('c', 'Gamma', 1)]).map((g) => g.modifierGroupId)).toEqual(['c', 'a', 'b'])
  })

  it('moves a group one place and leaves out-of-range moves untouched', () => {
    const list = ['a', 'b', 'c']
    expect(moveAttachment(list, 1, -1)).toEqual(['b', 'a', 'c'])
    expect(moveAttachment(list, 1, 1)).toEqual(['a', 'c', 'b'])
    expect(moveAttachment(list, 0, -1)).toBe(list)
    expect(moveAttachment(list, 2, 1)).toBe(list)
    expect(list).toEqual(['a', 'b', 'c'])
  })

  it('disables the boundary buttons', () => {
    expect([canMoveUp(0), canMoveUp(1)]).toEqual([false, true])
    expect([canMoveDown(2, 3), canMoveDown(1, 3), canMoveDown(0, 1)]).toEqual([false, true, false])
  })

  it('saves contiguous display orders 1..n that match the on-screen order, keeping the required flags', () => {
    const moved = moveAttachment([dto('a', 'A', 5, true), dto('b', 'B', 9, false), dto('c', 'C', 20, true)], 2, -1)
    expect(toInputs(moved)).toEqual([
      { modifierGroupId: 'a', isRequired: true, displayOrder: 1 },
      { modifierGroupId: 'c', isRequired: true, displayOrder: 2 },
      { modifierGroupId: 'b', isRequired: false, displayOrder: 3 },
    ])
  })
})
