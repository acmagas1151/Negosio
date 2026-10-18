import type { ReactNode } from 'react'
import { cn } from '../lib/cn'
import { ThemeClassContext } from './themeContext'

const RESTO_THEME_CLASS = 'theme-resto'

/** Wraps Resto screens. Only the brand colour scale changes (see `.theme-resto` in index.css); Retail and shared
 * screens never mount this, so they stay blue. */
export function RestoThemeScope({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <ThemeClassContext.Provider value={RESTO_THEME_CLASS}>
      <div className={cn(RESTO_THEME_CLASS, className)}>{children}</div>
    </ThemeClassContext.Provider>
  )
}
