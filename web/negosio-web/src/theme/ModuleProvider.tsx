import { useCallback, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { useLocation } from 'react-router-dom'
import { useAuth } from '../auth/AuthContext'
import { useRestoNavVisible } from '../hooks/useRestoNavVisible'
import { type AppModule, availableModules, loadModule, resolveModule, saveModule } from '../lib/appModule'
import { ModuleContext } from './moduleContext'

/**
 * Owns the explicit active-module choice. Restaurant availability reuses the Restaurant navigation rule (capability AND a
 * restaurant context), so permissions are respected: a role without Restaurant access never gets the Restaurant theme.
 */
export function ModuleProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth()
  const { pathname } = useLocation()
  const restaurantAvailable = useRestoNavVisible()
  const tenantId = user?.tenantId ?? ''
  const userId = user?.id ?? ''
  const [version, setVersion] = useState(0)

  const value = useMemo(() => {
    // `version` is only here so a new selection re-reads storage.
    void version
    const stored = tenantId && userId ? loadModule(tenantId, userId) : null
    const { selected, effective } = resolveModule({ stored, businessType: user?.businessType, restaurantAvailable, pathname })
    return { selected, effective, available: availableModules(restaurantAvailable) }
  }, [tenantId, userId, user?.businessType, restaurantAvailable, pathname, version])

  const select = useCallback(
    (module: AppModule) => {
      if (tenantId && userId) saveModule(tenantId, userId, module)
      setVersion((v) => v + 1)
    },
    [tenantId, userId],
  )

  const ctx = useMemo(() => ({ ...value, select }), [value, select])
  return <ModuleContext.Provider value={ctx}>{children}</ModuleContext.Provider>
}
