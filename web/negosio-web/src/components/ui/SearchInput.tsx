import { Search, X } from 'lucide-react'
import { cn } from '../../lib/cn'
import { inputClass } from './TextField'

interface SearchInputProps {
  /** A persistent, visible label. The placeholder is only a hint. */
  label?: string
  id?: string
  value: string
  onChange: (value: string) => void
  placeholder?: string
  className?: string
}

export function SearchInput({ label, id, value, onChange, placeholder = 'Search', className }: SearchInputProps) {
  const field = (
    <div className={cn('relative', !label && className)}>
      <Search
        className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-text-muted"
        aria-hidden="true"
      />
      <input
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        id={id}
        placeholder={placeholder}
        aria-label={label ?? placeholder}
        className={cn(inputClass, 'pl-9 pr-9')}
      />
      {value && (
        <button
          type="button"
          onClick={() => onChange('')}
          aria-label="Clear search"
          className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-text-muted hover:bg-surface-subtle"
        >
          <X className="size-4" aria-hidden="true" />
        </button>
      )}
    </div>
  )
  if (!label) return field
  return (
    <div className={className}>
      <label htmlFor={id} className="mb-1.5 block text-sm font-semibold text-text-primary">
        {label}
      </label>
      {field}
    </div>
  )
}
