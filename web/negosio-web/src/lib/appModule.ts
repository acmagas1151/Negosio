import type { BusinessType } from '../api/types'

// The ACTIVE MODULE is an explicit choice, not something inferred from the business type. It drives which brand scale the app
// shell wears: Restaurant = teal, Retail = blue. It is deliberately a separate axis from any future light/dark mode: the module
// is carried by `data-module` on the shell and the colour mode would be carried by its own `data-mode`, so the two combine
// freely and neither reads the other.

export type AppModule = 'restaurant' | 'retail'
export const APP_MODULES: readonly AppModule[] = ['restaurant', 'retail']

export const MODULE_LABELS: Record<AppModule, string> = { restaurant: 'Restaurant', retail: 'Retail' }

/**
 * Routes that belong to exactly one module and therefore always wear that module's colours, whatever was selected: the
 * Restaurant screens. Everything else (dashboard, products, inventory, sales, staff, reports, settings AND the POS terminal,
 * where a restaurant opens its register session) is shared and follows the selected module.
 */
export function moduleForPath(pathname: string): AppModule | null {
  if (pathname === '/restaurant' || pathname.startsWith('/restaurant/')) return 'restaurant'
  return null
}

export function isAppModule(value: unknown): value is AppModule {
  return value === 'restaurant' || value === 'retail'
}

/** Retail is always available. Restaurant needs the caller's permission and a restaurant context (see restoNavVisible). */
export function availableModules(restaurantAvailable: boolean): AppModule[] {
  return restaurantAvailable ? ['restaurant', 'retail'] : ['retail']
}

/** First visit only: a Food & Beverage business starts in Restaurant, anything else in Retail. A stored choice always wins. */
export function defaultModule(businessType: BusinessType | undefined, restaurantAvailable: boolean): AppModule {
  return restaurantAvailable && businessType === 'FoodAndBeverage' ? 'restaurant' : 'retail'
}

export interface ResolvedModule {
  /** What the user chose (or the first-visit default). Shown by the switcher. */
  selected: AppModule
  /** What the current screen actually wears: a single-module route wins over the selection. */
  effective: AppModule
}

export function resolveModule(input: {
  stored: AppModule | null
  businessType: BusinessType | undefined
  restaurantAvailable: boolean
  pathname: string
}): ResolvedModule {
  const available = availableModules(input.restaurantAvailable)
  const selected =
    input.stored && available.includes(input.stored) ? input.stored : defaultModule(input.businessType, input.restaurantAvailable)
  const routed = moduleForPath(input.pathname)
  // A Restaurant route only wears Restaurant colours when the caller may use Restaurant at all; otherwise the access check
  // on the route decides what they see and the shell stays on a module they can use.
  const effective = routed === 'restaurant' && available.includes('restaurant') ? 'restaurant' : selected
  return { selected, effective }
}

// ---- persistence (per tenant and user; storage can be blocked, everything degrades to the default) ----

const PREFIX = 'negosio.module.v1.'
const keyFor = (tenantId: string, userId: string) => `${PREFIX}${tenantId}/${userId}`

export function loadModule(tenantId: string, userId: string): AppModule | null {
  try {
    const raw = localStorage.getItem(keyFor(tenantId, userId))
    return isAppModule(raw) ? raw : null
  } catch {
    return null
  }
}

export function saveModule(tenantId: string, userId: string, module: AppModule): void {
  try {
    localStorage.setItem(keyFor(tenantId, userId), module)
  } catch {
    /* the choice just will not survive a reload */
  }
}
