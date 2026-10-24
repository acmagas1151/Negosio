import { createContext, useContext } from 'react'
import type { AppModule } from '../lib/appModule'

export interface ModuleContextValue {
  selected: AppModule
  effective: AppModule
  available: AppModule[]
  /** Makes `module` the active module. Navigation away from a single-module screen is the caller's job. */
  select: (module: AppModule) => void
}

export const ModuleContext = createContext<ModuleContextValue>({
  selected: 'retail',
  effective: 'retail',
  available: ['retail'],
  select: () => undefined,
})

export const useActiveModule = () => useContext(ModuleContext)
