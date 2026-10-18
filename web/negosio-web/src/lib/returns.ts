import type { SaleItemDto, SaleOrigin } from '../api/types'

/** Units still eligible for return on a sale line. */
export const returnableQty = (i: SaleItemDto) => i.quantity - i.returnedQuantity

export const hasReturnableQty = (items: SaleItemDto[]) =>
  items.some((i) => returnableQty(i) > 0)

/** Restaurant sales are void-only; the server rejects a return with RETURN_NOT_ALLOWED_FOR_RESTO. The UI simply never
 * offers the action — the server stays authoritative. */
export const RESTO_RETURN_NOTE = 'Restaurant sales can be voided but not returned.'

/** A missing origin (an older payload) is treated as Retail. */
export const isReturnAllowedForOrigin = (origin: SaleOrigin | undefined) => origin !== 'Resto'
