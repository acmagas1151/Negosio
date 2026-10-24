import { useCallback, useEffect, useRef, useState } from 'react'
import type { RestoKeysetPageDto } from '../api/restoTypes'

/**
 * Accumulates keyset pages. A page that fails to load never discards what is already shown: the list is marked
 * `incomplete` instead, so a partial list is never presented as the whole.
 */
export function useKeysetList<T>(fetchPage: (after: string | undefined) => Promise<RestoKeysetPageDto<T>>, resetKey: string) {
  const [items, setItems] = useState<T[]>([])
  const [next, setNext] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [firstFailed, setFirstFailed] = useState(false)
  const [incomplete, setIncomplete] = useState(false)
  const fetchRef = useRef(fetchPage)
  useEffect(() => {
    fetchRef.current = fetchPage
  })

  const load = useCallback(async () => {
    setLoading(true)
    setFirstFailed(false)
    setIncomplete(false)
    try {
      const page = await fetchRef.current(undefined)
      setItems([...page.items])
      setNext(page.nextAfterId)
    } catch {
      setFirstFailed(true)
    } finally {
      setLoading(false)
    }
  }, [])

  const loadMore = useCallback(async () => {
    if (!next) return
    setLoading(true)
    try {
      const page = await fetchRef.current(next)
      setItems((cur) => [...cur, ...page.items])
      setNext(page.nextAfterId)
      setIncomplete(false)
    } catch {
      setIncomplete(true)
    } finally {
      setLoading(false)
    }
  }, [next])

  // First load for this key (the component is also re-mounted per branch). Nothing is set synchronously here.
  useEffect(() => {
    let alive = true
    fetchRef.current(undefined)
      .then((page) => {
        if (!alive) return
        setItems([...page.items])
        setNext(page.nextAfterId)
        setLoading(false)
      })
      .catch(() => {
        if (!alive) return
        setFirstFailed(true)
        setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [resetKey])

  return { items, loading, firstFailed, incomplete, hasMore: next !== null, reload: load, loadMore }
}
