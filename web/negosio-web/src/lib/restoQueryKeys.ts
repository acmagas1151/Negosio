// One factory for every RestoPOS query key. Keys are scoped by tenant and (for branch-owned data) by branch, so a branch
// switch or a different tenant can never be served another scope's cached data. Tenant-wide data (modifier definitions)
// omits the branch on purpose: it is the same for every branch.
export const restoKeys = {
  /** Prefix for everything branch-owned in setup — invalidate this after any setup write at that branch. */
  branchSetup: (tenantId: string, branchId: string) => ['resto', tenantId, branchId, 'setup'] as const,
  tables: (tenantId: string, branchId: string) => ['resto', tenantId, branchId, 'setup', 'tables'] as const,
  stations: (tenantId: string, branchId: string) => ['resto', tenantId, branchId, 'setup', 'stations'] as const,
  summary: (tenantId: string, branchId: string) => ['resto', tenantId, branchId, 'setup', 'summary'] as const,
  assignments: (tenantId: string, branchId: string, params: { search?: string; state?: string; page: number }) =>
    ['resto', tenantId, branchId, 'setup', 'assignments', params] as const,
  tenantSetup: (tenantId: string) => ['resto', tenantId, 'setup'] as const,
  modifierGroups: (tenantId: string) => ['resto', tenantId, 'setup', 'modifier-groups'] as const,
  productGroups: (tenantId: string, productId: string) => ['resto', tenantId, 'setup', 'product-groups', productId] as const,
}
