import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  availableModules,
  defaultModule,
  isAppModule,
  loadModule,
  moduleForPath,
  resolveModule,
  saveModule,
} from './appModule'

describe('which routes belong to exactly one module', () => {
  it('only the Restaurant screens belong to one module; shared screens - including the POS terminal - belong to neither', () => {
    expect(moduleForPath('/restaurant')).toBe('restaurant')
    expect(moduleForPath('/restaurant/counter')).toBe('restaurant')
    expect(moduleForPath('/restaurant/setup/menu')).toBe('restaurant')
    for (const shared of ['/pos', '/pos/complete', '/dashboard', '/sales', '/sales/abc', '/products', '/inventory', '/staff', '/reports', '/settings', '/registers']) {
      expect(moduleForPath(shared)).toBeNull()
    }
    // near-misses must not match
    expect(moduleForPath('/restaurants')).toBeNull()
    expect(moduleForPath('/position')).toBeNull()
  })
})

describe('the first-visit default', () => {
  it('is Restaurant only for a Food & Beverage business that may use Restaurant', () => {
    expect(defaultModule('FoodAndBeverage', true)).toBe('restaurant')
    expect(defaultModule('FoodAndBeverage', false)).toBe('retail')
    expect(defaultModule('Retail', true)).toBe('retail')
    expect(defaultModule(undefined, true)).toBe('retail')
  })
})

describe('resolving the module', () => {
  const base = { businessType: 'FoodAndBeverage' as const, restaurantAvailable: true, pathname: '/dashboard' }

  it('a stored choice wins over the business type - the theme is not decided by the business type alone', () => {
    expect(resolveModule({ ...base, stored: 'retail' })).toEqual({ selected: 'retail', effective: 'retail' })
    expect(resolveModule({ ...base, stored: 'restaurant', businessType: 'Retail' })).toEqual({ selected: 'restaurant', effective: 'restaurant' })
    expect(resolveModule({ ...base, stored: null })).toEqual({ selected: 'restaurant', effective: 'restaurant' })
  })

  it('Retail stays Retail when selected, on every shared screen', () => {
    for (const pathname of ['/dashboard', '/sales', '/products', '/inventory', '/reports']) {
      expect(resolveModule({ ...base, stored: 'retail', pathname }).effective).toBe('retail')
    }
  })

  it('a single-module route wins over the selection', () => {
    expect(resolveModule({ ...base, stored: 'retail', pathname: '/restaurant/counter' })).toEqual({ selected: 'retail', effective: 'restaurant' })
    // the POS terminal is shared: it follows the selection in both directions
    expect(resolveModule({ ...base, stored: 'restaurant', pathname: '/pos' })).toEqual({ selected: 'restaurant', effective: 'restaurant' })
    expect(resolveModule({ ...base, stored: 'retail', pathname: '/pos' })).toEqual({ selected: 'retail', effective: 'retail' })
  })

  it('without Restaurant access nothing can turn the shell Restaurant, stored choice or route', () => {
    const noAccess = { ...base, restaurantAvailable: false }
    expect(resolveModule({ ...noAccess, stored: 'restaurant' })).toEqual({ selected: 'retail', effective: 'retail' })
    expect(resolveModule({ ...noAccess, stored: null, pathname: '/restaurant/counter' })).toEqual({ selected: 'retail', effective: 'retail' })
    expect(availableModules(false)).toEqual(['retail'])
    expect(availableModules(true)).toEqual(['restaurant', 'retail'])
  })
})

describe('persistence', () => {
  const store = new Map<string, string>()
  beforeEach(() => {
    store.clear()
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    })
  })
  afterEach(() => vi.unstubAllGlobals())

  it('is per tenant and user, and only accepts the two known values', () => {
    saveModule('t1', 'u1', 'retail')
    expect(loadModule('t1', 'u1')).toBe('retail')
    expect(loadModule('t1', 'u2')).toBeNull()
    expect(loadModule('t2', 'u1')).toBeNull()
    store.set('negosio.module.v1.t1/u1', 'neon')
    expect(loadModule('t1', 'u1')).toBeNull()
    expect(isAppModule('restaurant')).toBe(true)
    expect(isAppModule('dark')).toBe(false)
  })

  it('degrades to "no choice" when storage is blocked', () => {
    vi.stubGlobal('localStorage', { getItem: () => { throw new Error('blocked') }, setItem: () => { throw new Error('blocked') } })
    expect(() => saveModule('t1', 'u1', 'retail')).not.toThrow()
    expect(loadModule('t1', 'u1')).toBeNull()
  })
})
