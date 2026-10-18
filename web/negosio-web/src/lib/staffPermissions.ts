import type { ChangeStaffPermissionsRequest, StaffMemberDto } from '../api/types'

/** Every grantable permission, matching the backend's PUT /api/staff/{id}/permissions body. The request is
 * full-replace: a flag that is not sent is read as false and REVOKES an existing grant, so the request builder below
 * always sends all nine. */
export const PERMISSION_KEYS = [
  'salesVoid',
  'salesReturn',
  'discountApply',
  'cashDrawerOpen',
  'fulfillmentCancel',
  'cashMovement',
  'restoItemVoid',
  'restoOrderCancel',
  'restoUnpaidClose',
] as const

export type PermissionKey = (typeof PERMISSION_KEYS)[number]
export type PermissionValues = Record<PermissionKey, boolean>

export function permissionsFromMember(member: Pick<StaffMemberDto, PermissionKey>): PermissionValues {
  return Object.fromEntries(PERMISSION_KEYS.map((k) => [k, member[k]])) as PermissionValues
}

export function toPermissionsRequest(values: PermissionValues): ChangeStaffPermissionsRequest {
  return Object.fromEntries(PERMISSION_KEYS.map((k) => [k, values[k]])) as unknown as ChangeStaffPermissionsRequest
}

export const permissionsEqual = (a: PermissionValues, b: PermissionValues) =>
  PERMISSION_KEYS.every((k) => a[k] === b[k])
