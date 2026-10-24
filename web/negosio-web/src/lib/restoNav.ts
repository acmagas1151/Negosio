import type { BranchDto, BusinessType } from '../api/types'

/**
 * Whether the Restaurant navigation group is shown (design spec section 5, D-12). Routes are never blocked by business
 * type; this only decides if the sidebar entry appears. Existing orders, enabled branches or a restaurant tenant each keep it.
 */
export function restoNavVisible(input: {
  hasCapability: boolean
  businessType: BusinessType | undefined
  branches: readonly Pick<BranchDto, 'supportsPayAsYouOrder' | 'supportsBillOut'>[]
  hasOpenOrders: boolean
}): boolean {
  if (!input.hasCapability) return false
  return (
    input.businessType === 'FoodAndBeverage' ||
    input.branches.some((b) => b.supportsPayAsYouOrder || b.supportsBillOut) ||
    input.hasOpenOrders
  )
}

/** The open-order lookup is only worth making when the cheaper facts have not already decided it. */
export function needsOpenOrderLookup(input: {
  hasCapability: boolean
  businessType: BusinessType | undefined
  branches: readonly Pick<BranchDto, 'supportsPayAsYouOrder' | 'supportsBillOut'>[]
  branchesLoaded: boolean
}): boolean {
  return (
    input.hasCapability &&
    input.branchesLoaded &&
    input.businessType !== 'FoodAndBeverage' &&
    !input.branches.some((b) => b.supportsPayAsYouOrder || b.supportsBillOut)
  )
}
