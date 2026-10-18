import { createContext, useContext } from 'react'

export const ThemeClassContext = createContext<string | null>(null)

/** The theme class currently in effect, or null for the default (Retail, blue) theme. Portals read this to re-apply
 * the theme to markup that React renders outside the themed subtree. */
export const useThemeClass = () => useContext(ThemeClassContext)
