import type { ReactNode } from 'react'
import { ThemeClassContext } from './themeContext'
import { useActiveModule } from './moduleContext'

/**
 * Puts the whole app shell (header, navigation, page, and - through ThemeClassContext - body-level portals such as dialogs and
 * dropdown menus) under the active module's brand scale. `display: contents` keeps the wrapper out of the layout. Retail
 * adds no theme class, so Retail stays on the default blue tokens. `data-module` is the module axis; a future colour mode
 * would use its own `data-mode` attribute and combine with it.
 */
export function ModuleScope({ children }: { children: ReactNode }) {
  const { effective } = useActiveModule()
  if (effective === 'restaurant') {
    return (
      <ThemeClassContext.Provider value="theme-resto">
        <div className="theme-resto contents" data-module="restaurant">
          {children}
        </div>
      </ThemeClassContext.Provider>
    )
  }
  return (
    <ThemeClassContext.Provider value={null}>
      <div className="contents" data-module="retail">
        {children}
      </div>
    </ThemeClassContext.Provider>
  )
}
