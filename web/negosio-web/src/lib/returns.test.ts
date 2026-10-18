import { describe, expect, it } from 'vitest'
import type { SaleItemDto } from '../api/types'
import { RESTO_RETURN_NOTE, hasReturnableQty, isReturnAllowedForOrigin, returnableQty } from './returns'

const item = (quantity: number, returnedQuantity: number) =>
  ({ quantity, returnedQuantity }) as SaleItemDto

describe('returnableQty / hasReturnableQty', () => {
  it('is quantity minus what was already returned', () => {
    expect(returnableQty(item(3, 1))).toBe(2)
  })
  it('is false when every line is fully returned', () => {
    expect(hasReturnableQty([item(2, 2), item(1, 1)])).toBe(false)
  })
  it('is true when any line has units left', () => {
    expect(hasReturnableQty([item(2, 2), item(1, 0)])).toBe(true)
  })
})

describe('isReturnAllowedForOrigin', () => {
  it('allows Retail sales', () => expect(isReturnAllowedForOrigin('Retail')).toBe(true))
  it('rejects Resto sales (void-only)', () => expect(isReturnAllowedForOrigin('Resto')).toBe(false))
  it('treats a missing origin as Retail (older payloads)', () => expect(isReturnAllowedForOrigin(undefined)).toBe(true))
  it('has the user-facing note', () =>
    expect(RESTO_RETURN_NOTE).toBe('Restaurant sales can be voided but not returned.'))
})
