import { ApiError } from '../api/client'

// One place that turns backend error codes into messages a restaurant manager can act on. Codes mirror
// src/Negosio.Application/Common/ErrorCodes.cs. Anything unknown falls back to the server's own message.
const MESSAGES: Record<string, string> = {
  RESTO_TABLE_NAME_TAKEN: 'A table with that name already exists at this branch.',
  RESTO_STATION_NAME_TAKEN: 'A station with that name already exists at this branch.',
  RESTO_MODIFIER_GROUP_NAME_TAKEN: 'A modifier group with that name already exists.',
  RESTO_MODIFIER_OPTION_NAME_TAKEN: 'An option with that name already exists in this group.',
  RESTO_TABLE_NOT_FOUND: 'That table no longer exists. The list has been refreshed.',
  RESTO_STATION_NOT_FOUND: 'That station no longer exists. The list has been refreshed.',
  RESTO_MODIFIER_GROUP_NOT_FOUND: 'That modifier group is unavailable (it may be disabled or removed). Refresh and try again.',
  RESTO_MODIFIER_OPTION_NOT_FOUND: 'That option no longer exists. The list has been refreshed.',
  RESTO_STATION_BRANCH_MISMATCH: 'That station belongs to a different branch.',
  RESTO_STATION_INACTIVE: 'That station is disabled. Enable it before assigning products to it.',
  RESTO_STATION_ASSIGNMENT_CONFLICT: 'Another change was saved at the same time, so nothing was changed. Try again.',
  PRODUCT_NOT_FOUND: 'That product no longer exists. The list has been refreshed.',
  BRANCH_FORBIDDEN: 'You can only change settings for your own branch.',
  FORBIDDEN: 'You do not have permission to do that.',
  NETWORK_ERROR: 'Unable to reach the server. Check your connection and try again.',
}

/** The form field a code belongs to, or null when it should be shown as a general message. */
const FIELD_FOR: Record<string, 'name'> = {
  RESTO_TABLE_NAME_TAKEN: 'name',
  RESTO_STATION_NAME_TAKEN: 'name',
  RESTO_MODIFIER_GROUP_NAME_TAKEN: 'name',
  RESTO_MODIFIER_OPTION_NAME_TAKEN: 'name',
}

export function restoErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 403 && !MESSAGES[error.code]) return MESSAGES.FORBIDDEN
    return MESSAGES[error.code] ?? error.message
  }
  return error instanceof Error ? error.message : 'Something went wrong. Please try again.'
}

export function restoErrorField(error: unknown): 'name' | null {
  return error instanceof ApiError ? (FIELD_FOR[error.code] ?? null) : null
}

/** True when the request may or may not have been applied: no response (network) or a server fault. */
export function isOutcomeUnknown(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 0 || error.status >= 500)
}

/** True for conflicts that mean the thing the user wanted to change is gone — the list should be refetched. */
export function isStaleReference(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404
}
