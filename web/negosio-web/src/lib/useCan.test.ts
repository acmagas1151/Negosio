import { describe, expect, it } from 'vitest'
import { CAPABILITY_ROLES } from './useCan'

const roles = (c: keyof typeof CAPABILITY_ROLES) => [...CAPABILITY_ROLES[c]].sort()

describe('Resto capabilities mirror the backend policies', () => {
  it('resto:operate == pos:operate (PosOperate)', () => expect(roles('resto:operate')).toEqual(roles('pos:operate')))

  it('resto:kds == KdsOperate, the only set that includes KitchenStaff', () => {
    expect(roles('resto:kds')).toEqual(['Admin', 'Cashier', 'KitchenStaff', 'Manager', 'Owner'])
    expect(CAPABILITY_ROLES['pos:operate'].has('KitchenStaff')).toBe(false)
  })

  it('resto:setup is Owner/Admin/Manager (branch-owned data; Manager own branch is enforced server-side)', () =>
    expect(roles('resto:setup')).toEqual(['Admin', 'Manager', 'Owner']))

  it('resto:menu:write is Owner/Admin only (tenant-wide definitions)', () =>
    expect(roles('resto:menu:write')).toEqual(['Admin', 'Owner']))
})
