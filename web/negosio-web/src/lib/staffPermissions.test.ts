import { describe, expect, it } from 'vitest'
import { PERMISSION_KEYS, permissionsEqual, permissionsFromMember, toPermissionsRequest } from './staffPermissions'

const member = {
  salesVoid: false, salesReturn: true, discountApply: false, cashDrawerOpen: false, fulfillmentCancel: false,
  cashMovement: false, restoItemVoid: true, restoOrderCancel: false, restoUnpaidClose: true,
}

describe('staff permissions', () => {
  it('has exactly the nine grantable keys', () => {
    expect([...PERMISSION_KEYS].sort()).toEqual(
      ['cashDrawerOpen', 'cashMovement', 'discountApply', 'fulfillmentCancel', 'restoItemVoid', 'restoOrderCancel',
        'restoUnpaidClose', 'salesReturn', 'salesVoid'].sort(),
    )
  })

  it('reads every flag from a member, including the Resto grants', () => {
    expect(permissionsFromMember(member)).toEqual(member)
  })

  it('builds a request carrying ALL nine flags (the backend defaults a missing Resto flag to false = revoke)', () => {
    const body = toPermissionsRequest(permissionsFromMember(member))
    expect(Object.keys(body).sort()).toEqual([...PERMISSION_KEYS].sort())
    expect(body.restoItemVoid).toBe(true)
    expect(body.restoUnpaidClose).toBe(true)
  })

  it('detects changes and no-changes', () => {
    const a = permissionsFromMember(member)
    expect(permissionsEqual(a, { ...a })).toBe(true)
    expect(permissionsEqual(a, { ...a, restoOrderCancel: true })).toBe(false)
  })
})
