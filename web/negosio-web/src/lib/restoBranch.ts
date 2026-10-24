import type { BranchDto, UserRole } from '../api/types'

export interface WorkingBranch {
  branch: BranchDto | null
  /** Owner/Admin with more than one branch get a picker; everyone else works in their one branch. */
  canPick: boolean
}

/**
 * Chooses the branch the setup screens work on. The server already scopes the list to the caller (a Manager receives
 * only their branch); this function additionally refuses to honour a `?branchId=` that is not in that list, falling back
 * to the first branch, so a hand-edited URL can never point the UI at a branch the caller cannot see.
 */
export function resolveWorkingBranch(branches: BranchDto[], requestedId: string | null, role: UserRole | undefined): WorkingBranch {
  const usable = branches.filter((b) => b.isActive)
  const pool = usable.length > 0 ? usable : branches
  const canPick = (role === 'Owner' || role === 'Admin') && pool.length > 1
  if (pool.length === 0) return { branch: null, canPick: false }
  const requested = requestedId ? pool.find((b) => b.id === requestedId) : undefined
  return { branch: requested ?? pool[0], canPick }
}
