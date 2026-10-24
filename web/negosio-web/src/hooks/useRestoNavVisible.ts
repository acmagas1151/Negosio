import { useQuery } from '@tanstack/react-query'
import { branchesApi } from '../api/branches'
import { restoOrdersApi } from '../api/restoOrders'
import { useAuth } from '../auth/AuthContext'
import { needsOpenOrderLookup, restoNavVisible } from '../lib/restoNav'
import { useCan } from '../lib/useCan'

/** Capability AND (restaurant tenant OR any branch has a Resto service type on OR open Resto orders exist). */
export function useRestoNavVisible(): boolean {
  const { user } = useAuth()
  const hasCapability = useCan('resto:operate')
  const businessType = user?.businessType
  const decidedByType = businessType === 'FoodAndBeverage'

  const branches = useQuery({
    queryKey: ['branches'],
    queryFn: () => branchesApi.list(),
    enabled: hasCapability && !decidedByType,
  })
  const list = branches.data ?? []
  const lookup = needsOpenOrderLookup({ hasCapability, businessType, branches: list, branchesLoaded: branches.isSuccess })
  const open = useQuery({
    queryKey: ['resto', user?.tenantId ?? '', 'nav-open-orders'],
    queryFn: () => restoOrdersApi.list({ status: 'Open', limit: 1 }),
    enabled: lookup,
  })

  return restoNavVisible({ hasCapability, businessType, branches: list, hasOpenOrders: (open.data?.items.length ?? 0) > 0 })
}
