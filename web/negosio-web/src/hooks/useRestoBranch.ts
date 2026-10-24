import { useCallback, useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useSearchParams } from 'react-router-dom'
import { branchesApi } from '../api/branches'
import { useAuth } from '../auth/AuthContext'
import { resolveWorkingBranch } from '../lib/restoBranch'

/**
 * The branch the Restaurant setup screens work on, kept in the URL (`?branchId=`) so a refresh or a shared link keeps the
 * context. The list comes from the server already scoped to the caller (a Manager gets only their own branch).
 */
export function useRestoBranch() {
  const { user } = useAuth()
  const [params, setParams] = useSearchParams()
  const query = useQuery({ queryKey: ['branches'], queryFn: () => branchesApi.list() })

  const resolved = useMemo(
    () => resolveWorkingBranch(query.data ?? [], params.get('branchId'), user?.role),
    [query.data, params, user?.role],
  )

  const setBranchId = useCallback(
    (id: string) =>
      setParams((prev) => {
        const next = new URLSearchParams(prev)
        next.set('branchId', id)
        next.delete('page')
        return next
      }),
    [setParams],
  )

  return {
    tenantId: user?.tenantId ?? '',
    role: user?.role,
    branches: query.data ?? [],
    branch: resolved.branch,
    canPick: resolved.canPick,
    setBranchId,
    isLoading: query.isLoading,
    isError: query.isError,
    refetch: query.refetch,
  }
}

export type RestoBranchContext = ReturnType<typeof useRestoBranch>
