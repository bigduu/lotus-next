import { apiClient } from "@services/api"

/**
 * Per-checkout merge state, derived by the backend from **local Git refs only**.
 *
 * The backend never fetches and never contacts a forge, so this is exactly as
 * fresh as the last `git fetch`. Local refs cannot observe a squash merge, so a
 * squash-landed branch stays `in_progress` until an authoritative provider
 * answers. The UI therefore never presents `in_progress` as proof of anything
 * and never invents a `merged` state.
 */
export type WorktreeMergeState = "primary" | "merged" | "in_progress" | "unknown"

interface MergeEntry {
  path: string
  state: WorktreeMergeState
  reason?: string
  branch: string | null
  head: string
}

/** A resolved checkout state plus the branch it was judged against. */
export interface CheckoutMergeState {
  state: WorktreeMergeState
  /** Both are primary. Older servers may not say which one. */
  reason?: "main_checkout" | "base_tip"
  /** Integration branch the verdict refers to, e.g. `origin/dev`. */
  baseRef?: string
}

interface MergeRepository {
  base_ref?: string
  worktrees: MergeEntry[]
}

/** Normalised key so a trailing slash never splits one checkout into two rows. */
const key = (projectId: string, path: string) => JSON.stringify([projectId, path.replace(/\/+$/, "")])

/** The capability the backend must advertise before this feature may ask it. */
export const WORKTREE_MERGE_STATE_FEATURE = "worktree_merge_state"

/**
 * Load merge state for the given Projects in one batch.
 *
 * One request per Project, shared by every row: a sidebar with fifty sessions in
 * one repository must not issue fifty inventories. A failed load is deliberately
 * silent. Only a registered checkout can receive a badge.
 */
export async function loadWorktreeMergeStates(
  projectIds: readonly string[],
): Promise<Map<string, CheckoutMergeState>> {
  const states = new Map<string, CheckoutMergeState>()
  const ids = [...new Set(projectIds)].filter(Boolean)
  const results = await Promise.all(
    ids.map(async (id) => ({
      id,
      result: await apiClient
        .get<{ repositories: MergeRepository[] }>(
          `projects/${encodeURIComponent(id)}/worktrees/merge-state`,
        )
        .catch(() => null),
    })),
  )
  for (const { id, result } of results) {
    if (!result) continue
    for (const repository of result.repositories) {
      for (const entry of repository.worktrees) {
        const state = entry.state
        states.set(key(id, entry.path), {
          // Anything the backend added later than this build must stay muted,
          // never borrow a state it might mean something else by.
          state: state === "merged" || state === "in_progress" || state === "primary" ? state : "unknown",
          reason: state === "primary" && (entry.reason === "main_checkout" || entry.reason === "base_tip")
            ? entry.reason : undefined,
          baseRef: repository.base_ref,
        })
      }
    }
  }
  return states
}

/**
 * The state to paint for one session's checkout.
 *
 * `undefined` means this session does not run in a registered worktree (or the
 * inventory has not loaded yet), so the row must render nothing at all rather
 * than an empty badge that shifts the layout.
 */
export const mergeStateFor = (
  states: Map<string, CheckoutMergeState>,
  projectId: string | undefined,
  workspacePath: string | null | undefined,
): CheckoutMergeState | undefined =>
  projectId && workspacePath ? states.get(key(projectId, workspacePath)) : undefined
