import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { categoriesApi } from '../../../api/catalog'
import { restoOrdersApi } from '../../../api/restoOrders'
import type { RestoMenuItemDto } from '../../../api/restoTypes'
import { useDebouncedValue } from '../../../hooks/useDebouncedValue'
import { cn } from '../../../lib/cn'
import { formatMoney } from '../../../lib/format'
import { itemLabel, notOrderableCopy } from '../../../lib/restoOrderFlow'
import { Badge, ErrorState, Pagination, SearchInput, Select, SkeletonCard } from '../../ui'

interface Props {
  tenantId: string
  branchId: string
  canOpenSetup: boolean
  /** Bumped by the counter when the server says the menu no longer matches setup. */
  menuVersion: number
  disabled: boolean
  onPick: (item: RestoMenuItemDto) => void
}

const PAGE_SIZE = 24

export function MenuGrid({ tenantId, branchId, canOpenSetup, menuVersion, disabled, onPick }: Props) {
  const [search, setSearch] = useState('')
  const [categoryId, setCategoryId] = useState('')
  const [page, setPage] = useState(1)
  const term = useDebouncedValue(search.trim(), 250)

  const categories = useQuery({ queryKey: ['categories', 'active'], queryFn: () => categoriesApi.listAllActive() })
  const menu = useQuery({
    queryKey: ['resto', tenantId, branchId, 'menu', { term, categoryId, page, menuVersion }],
    queryFn: () =>
      restoOrdersApi.menu({ branchId, search: term || undefined, categoryId: categoryId || undefined, page, pageSize: PAGE_SIZE }),
    placeholderData: (prev) => prev,
  })

  return (
    <section aria-label="Menu" className="space-y-3">
      <div className="flex flex-wrap items-end gap-3">
        <SearchInput
          id="menu-search"
          label="Search the menu"
          className="min-w-56 flex-1"
          value={search}
          onChange={(v) => {
            setSearch(v)
            setPage(1)
          }}
          placeholder="Search the menu"
        />
        {/* Same label + control structure as the search field so the two controls share a baseline (FormField reserves an error line that would push the select up). */}
        <div className="min-w-44">
          <label htmlFor="menu-category" className="mb-1.5 block text-sm font-semibold text-text-primary">
            Category
          </label>
          <Select
            id="menu-category"
            name="category"
            value={categoryId}
            onChange={(e) => {
              setCategoryId(e.target.value)
              setPage(1)
            }}
          >
            <option value="">All categories</option>
            {(categories.data ?? []).map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        </div>
      </div>

      {menu.isLoading ? (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3" aria-busy="true">
          {Array.from({ length: 6 }, (_, i) => (
            <SkeletonCard key={i} />
          ))}
        </div>
      ) : menu.isError ? (
        <ErrorState title="Could not load the menu" onRetry={() => void menu.refetch()} />
      ) : menu.data && menu.data.items.length === 0 ? (
        <p className="rounded-xl border border-dashed border-border px-4 py-10 text-center text-sm text-text-muted">
          {term || categoryId ? 'No menu items match.' : 'The menu is empty.'}
          {canOpenSetup && !term && !categoryId && (
            <>
              {' '}
              <Link to="/restaurant/setup" className="font-semibold text-primary-700 hover:underline">
                Open Restaurant setup
              </Link>
            </>
          )}
        </p>
      ) : (
        <ul className="grid grid-cols-2 gap-3 md:grid-cols-3" data-testid="menu-grid">
          {menu.data?.items.map((m) => {
            const blocked = !m.isOrderable
            return (
              <li key={m.productVariantId}>
                <button
                  type="button"
                  onClick={() => onPick(m)}
                  disabled={blocked || disabled}
                  aria-label={itemLabel(m)}
                  data-orderable={m.isOrderable ? 'yes' : 'no'}
                  className={cn(
                    'flex h-full min-h-20 w-full flex-col items-start gap-1 rounded-xl border border-border-subtle bg-surface p-3 text-left transition-colors',
                    'hover:border-primary-500',
                    (blocked || disabled) && 'cursor-not-allowed opacity-60 hover:border-border',
                  )}
                >
                  <span className="text-base font-semibold text-text-primary">{itemLabel(m)}</span>
                  <span className="text-base tabular-nums text-text-secondary">{formatMoney(m.sellingPrice)}</span>
                  {blocked ? (
                    <span className="text-sm text-text-secondary" data-testid="not-orderable">
                      {notOrderableCopy(m.notOrderableReason, canOpenSetup)}
                    </span>
                  ) : (
                    m.stockState === 'Low' && <Badge tone="warning">Low stock</Badge>
                  )}
                </button>
              </li>
            )
          })}
        </ul>
      )}

      {menu.data && (
        <Pagination
          page={menu.data.page}
          pageSize={menu.data.pageSize}
          totalCount={menu.data.totalCount}
          totalPages={menu.data.totalPages}
          onPageChange={setPage}
        />
      )}
      <p className="text-xs text-text-muted">Stock is checked when the order is paid.</p>
    </section>
  )
}
