import { useId, useRef, useState } from 'react'
import { Bell, LogOut, Menu, Search, X } from 'lucide-react'
import { useAuth } from '../../auth/AuthContext'
import { ModuleBadge } from './ModuleSwitcher'

interface DashboardHeaderProps {
  title: string
  /** Opens the mobile navigation drawer. */
  onOpenNav: () => void
  navId: string
}

function initials(first?: string, last?: string) {
  return `${first?.[0] ?? ''}${last?.[0] ?? ''}`.toUpperCase() || 'U'
}

export function DashboardHeader({ title, onOpenNav, navId }: DashboardHeaderProps) {
  const { user, logout } = useAuth()
  // Below the md breakpoint the inline search box is hidden, so search is reached through an icon button that opens a full-width row.
  const [searchOpen, setSearchOpen] = useState(false)
  const searchId = useId()
  const toggleRef = useRef<HTMLButtonElement>(null)
  const closeSearch = () => {
    setSearchOpen(false)
    toggleRef.current?.focus()
  }

  return (
    <div className="sticky top-0 z-30">
    <header className="flex h-16 items-center gap-3 border-b border-border bg-surface px-4 sm:px-6">
      <button
        type="button"
        onClick={onOpenNav}
        aria-label="Open navigation"
        aria-controls={navId}
        aria-expanded={false}
        className="rounded-lg p-2 text-text-secondary hover:bg-surface-subtle lg:hidden"
      >
        <Menu className="size-5" aria-hidden="true" />
      </button>

      <h1 className="text-base font-bold text-text-primary sm:text-lg">{title}</h1>
      <ModuleBadge className="hidden sm:inline-flex" />

      <div className="relative ml-auto hidden md:block">
        <Search
          className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-text-muted"
          aria-hidden="true"
        />
        <input
          type="search"
          placeholder="Search…"
          aria-label="Search"
          className="h-9 w-56 rounded-lg border border-border-strong bg-surface-subtle pl-9 pr-3 text-sm text-text-primary placeholder:text-text-muted focus:border-primary-600 focus:bg-white"
        />
      </div>

      <button
        ref={toggleRef}
        type="button"
        aria-label="Search"
        aria-expanded={searchOpen}
        aria-controls={searchId}
        data-testid="search-toggle"
        onClick={() => setSearchOpen((v) => !v)}
        className="ml-auto grid size-11 shrink-0 place-items-center rounded-lg text-text-secondary hover:bg-surface-subtle md:hidden"
      >
        <Search className="size-5" aria-hidden="true" />
      </button>

      <button
        type="button"
        aria-label="Notifications"
        className="grid size-11 shrink-0 place-items-center rounded-lg text-text-secondary hover:bg-surface-subtle md:ml-0"
      >
        <Bell className="size-5" aria-hidden="true" />
      </button>

      <details className="group relative">
        <summary className="flex cursor-pointer list-none items-center gap-2 rounded-lg p-1 hover:bg-surface-subtle [&::-webkit-details-marker]:hidden">
          <span className="flex size-8 items-center justify-center rounded-full bg-primary-600 text-xs font-bold text-white">
            {initials(user?.firstName, user?.lastName)}
          </span>
          <span className="hidden text-left sm:block">
            <span className="block text-sm font-semibold leading-tight text-text-primary">
              {user?.firstName} {user?.lastName}
            </span>
            <span className="block text-xs leading-tight text-text-muted">{user?.role}</span>
          </span>
        </summary>

        <div className="absolute right-0 mt-2 w-52 rounded-xl border border-border bg-surface p-1 shadow-popover">
          <div className="border-b border-border-light px-3 py-2">
            <p className="truncate text-sm font-semibold text-text-primary">
              {user?.firstName} {user?.lastName}
            </p>
            <p className="truncate text-xs text-text-muted">{user?.email}</p>
          </div>
          <button
            type="button"
            onClick={logout}
            className="mt-1 flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium text-text-secondary hover:bg-surface-subtle hover:text-text-primary"
          >
            <LogOut className="size-4" aria-hidden="true" />
            Sign out
          </button>
        </div>
      </details>
    </header>

      {searchOpen && (
        <div id={searchId} className="border-b border-border bg-surface px-4 py-2 md:hidden" data-testid="search-row">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-text-muted" aria-hidden="true" />
            <input
              type="search"
              placeholder="Search…"
              aria-label="Search"
              autoFocus
              onKeyDown={(e) => {
                if (e.key === 'Escape') closeSearch()
              }}
              className="h-11 w-full rounded-lg border border-border-strong bg-surface-subtle pl-9 pr-11 text-base text-text-primary placeholder:text-text-muted focus:border-primary-600 focus:bg-white"
            />
            <button type="button" aria-label="Close search" onClick={closeSearch} className="absolute right-0.5 top-1/2 grid size-10 -translate-y-1/2 place-items-center rounded-lg text-text-muted hover:bg-surface-subtle">
              <X className="size-4" aria-hidden="true" />
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
