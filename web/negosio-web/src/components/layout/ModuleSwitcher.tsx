import { Check, ShoppingCart, UtensilsCrossed } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { cn } from '../../lib/cn'
import { type AppModule, MODULE_LABELS, moduleForPath } from '../../lib/appModule'
import { useActiveModule } from '../../theme/moduleContext'

const ICONS: Record<AppModule, LucideIcon> = { restaurant: UtensilsCrossed, retail: ShoppingCart }

/** A clear, always-visible statement of which module the screen is in (decorative accent dot + label). */
export function ModuleBadge({ className }: { className?: string }) {
  const { effective } = useActiveModule()
  const Icon = ICONS[effective]
  return (
    <span
      data-testid="module-badge"
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border border-primary-100 bg-primary-50 px-2.5 py-1 text-xs font-semibold text-primary-700',
        className,
      )}
    >
      <span className="size-1.5 rounded-full bg-accent" aria-hidden="true" />
      <Icon className="size-3.5" aria-hidden="true" />
      {MODULE_LABELS[effective]}
    </span>
  )
}

/**
 * Explicit module selection. Choosing a module stores the choice and, when the current screen belongs to the OTHER module
 * (a Restaurant screen or the Retail terminal), returns to the shared dashboard so the screen and the theme agree.
 */
export function ModuleSwitcher({ onChosen }: { onChosen?: () => void }) {
  const { selected, effective, available, select } = useActiveModule()
  const navigate = useNavigate()
  if (available.length < 2) return <ModuleBadge />

  const choose = (module: AppModule) => {
    select(module)
    const routed = moduleForPath(window.location.pathname)
    if (routed && routed !== module) navigate('/dashboard')
    onChosen?.()
  }

  return (
    <div role="group" aria-label="Module" className="grid grid-cols-2 gap-1 rounded-xl border border-border bg-surface-subtle p-1" data-testid="module-switcher">
      {available.map((m) => {
        const Icon = ICONS[m]
        const active = effective === m
        return (
          <button
            key={m}
            type="button"
            data-module-option={m}
            aria-pressed={active}
            onClick={() => choose(m)}
            className={cn(
              'flex min-h-9 items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-xs font-semibold transition-colors',
              
              active ? 'bg-primary-600 text-on-primary shadow-sm' : 'text-text-secondary hover:bg-surface hover:text-text-primary',
            )}
          >
            <Icon className="size-3.5" aria-hidden="true" />
            {MODULE_LABELS[m]}
            {active && <Check className="size-3.5" aria-hidden="true" />}
          </button>
        )
      })}
      <span className="sr-only">Selected module: {MODULE_LABELS[selected]}</span>
    </div>
  )
}
