import { ApiError } from '../api/client'
import { restoErrorMessage } from './restoErrors'

// Messages for the ordering flow. Codes mirror src/Negosio.Application/Common/ErrorCodes.cs. Unknown codes fall back to
// the server's own message.
const MESSAGES: Record<string, string> = {
  RESTO_SESSION_REQUIRED: 'Open the order from your own open register session on this branch.',
  RESTO_SERVICE_TYPE_NOT_ENABLED: 'Counter ordering is not enabled for this branch. A manager can turn it on in Restaurant setup.',
  RESTO_PAYO_SINGLE_ROUND: 'A counter order has a single round of items.',
  RESTO_ORDER_NOT_OPEN: 'This order is no longer open.',
  RESTO_ORDER_NOT_FOUND: 'That order no longer exists.',
  RESTO_ROUND_NOT_DRAFT: 'Items can only be added before the order is sent to the kitchen.',
  RESTO_REQUIRED_MODIFIER_MISSING: 'A required option is missing. Choose it and try again.',
  RESTO_MODIFIER_SELECTION_INVALID: 'That combination of options is not allowed.',
  RESTO_MODIFIER_OPTION_NOT_FOUND: 'An option is no longer available. The menu was refreshed.',
  RESTO_ITEM_NOT_FOUND: 'That item is no longer on the order.',
  RESTO_ITEM_ALREADY_VOIDED: 'That item was already removed.',
  RESTO_ORDER_CANCEL_HAS_RELEASED_ROUND: 'This order has already been sent to the kitchen and can no longer be cancelled outright.',
  RESTO_ORDER_CANCEL_APPROVAL_REQUIRED: 'Cancelling this order needs a manager’s approval.',
  RESTO_ITEM_VOID_APPROVAL_REQUIRED: 'Removing this item needs a manager’s approval.',
  DISCOUNT_APPROVAL_REQUIRED: 'This discount needs a manager’s approval.',
  INVALID_APPROVER_CREDENTIALS: 'That approver email or password was not accepted.',
  REGISTER_SESSION_NOT_FOUND: 'No open register session was found.',
}

export function orderErrorMessage(error: unknown): string {
  if (error instanceof ApiError && MESSAGES[error.code]) return MESSAGES[error.code]
  return restoErrorMessage(error)
}
