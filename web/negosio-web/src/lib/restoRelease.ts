import type { RestoOrderDto } from '../api/restoTypes'

export type ReleaseState = 'none' | 'pending' | 'released' | 'unknown'

/**
 * Where a paid counter order is with the kitchen, read from the order itself:
 *  - pending: the order is Settled and its round is still a Draft (nothing has been made available to the kitchen yet);
 *  - released: the round was released (available to the kitchen - not proof anyone has seen or acknowledged it).
 */
export function releaseState(order: RestoOrderDto): ReleaseState {
  if (order.status !== 'Settled') return 'none'
  const rounds = order.rounds.filter((r) => r.status !== 'Voided')
  if (rounds.length === 0) return 'unknown'
  if (rounds.some((r) => r.status === 'Draft')) return 'pending'
  if (rounds.every((r) => r.status === 'Released')) return 'released'
  return 'unknown'
}

export const RELEASE_COPY = {
  pending: 'Kitchen release is pending. Automatic release will retry; you can also release it now.',
  released: 'Released to the kitchen. This makes the ticket available to the kitchen; it does not confirm the kitchen has seen it.',
  pollExpired: 'Still waiting for the automatic release. Use "Release now", or find this order later under Kitchen release.',
} as const
