import type { ProductModifierGroupDto, ProductModifierGroupInput } from '../api/restoTypes'

/** The order shown on screen is the order saved: sorted by the stored displayOrder, then name, so reloads are stable. */
export function sortAttachments(list: ProductModifierGroupDto[]): ProductModifierGroupDto[] {
  return [...list].sort((a, b) => a.displayOrder - b.displayOrder || a.groupName.localeCompare(b.groupName))
}

export const canMoveUp = (index: number) => index > 0
export const canMoveDown = (index: number, length: number) => index < length - 1

/** Swaps the item at `index` with its neighbour. Out-of-range moves return the list unchanged (the buttons are disabled there). */
export function moveAttachment<T>(list: T[], index: number, delta: -1 | 1): T[] {
  const target = index + delta
  if (index < 0 || index >= list.length || target < 0 || target >= list.length) return list
  const next = [...list]
  ;[next[index], next[target]] = [next[target], next[index]]
  return next
}

/** Full-replace payload with contiguous display orders 1..n matching the on-screen order. */
export function toInputs(list: Pick<ProductModifierGroupDto, 'modifierGroupId' | 'isRequired'>[]): ProductModifierGroupInput[] {
  return list.map((g, i) => ({ modifierGroupId: g.modifierGroupId, isRequired: g.isRequired, displayOrder: i + 1 }))
}
