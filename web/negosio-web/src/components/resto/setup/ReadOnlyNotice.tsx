import { Lock } from 'lucide-react'

/** Shown instead of write controls for definitions the caller may read but not change. */
export function ReadOnlyNotice({ children }: { children: React.ReactNode }) {
  return (
    <div
      role="note"
      data-testid="read-only-notice"
      className="mb-4 flex items-start gap-2.5 rounded-lg border border-primary-100 bg-primary-50 px-3.5 py-3 text-sm text-primary-700"
    >
      <Lock className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <p>{children}</p>
    </div>
  )
}
