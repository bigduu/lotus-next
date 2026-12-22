import { apiClient } from "@services/api"
import { metricsService } from "@services/metrics"
import { ACTOR_SNAPSHOT_MAX_NODES } from "./actorSnapshot"
import type { ActorTreeData } from "./actorTreeView"

export const contributionKinds = ["offer", "claim", "contract", "finding", "blocker", "evidence"] as const
type Contribution = {
  counts: Partial<Record<typeof contributionKinds[number], number>>
  state?: "waiting" | "retired" | "active"
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

function count(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
}

function contribution(row: Record<string, unknown>): Contribution | null {
  if (!record(row.counts)) return null
  const counts: Contribution["counts"] = {}
  for (const kind of contributionKinds) {
    const n = row.counts[kind]
    if (n === undefined) continue
    if (!count(n)) return null
    if (n > 0) counts[kind] = n
  }
  const state = row.state
  return { counts, state: state === "waiting" || state === "retired" || state === "active" ? state : undefined }
}

function tokens(row: Record<string, unknown>) {
  const usage = row.total_token_usage
  return record(usage) && count(usage.total_tokens) ? usage.total_tokens : null
}

// The metrics list is backend-wide. Keep only scalar fields for confirmed members.
// Duplicate or malformed rows cannot contribute to a total.
function index<T>(rows: unknown, tree: ActorTreeData, parse: (row: Record<string, unknown>) => T | null) {
  if (!Array.isArray(rows)) return null
  const byId = new Map<string, T | null>()
  for (const row of rows) {
    if (!record(row) || typeof row.session_id !== "string" || !Object.hasOwn(tree.byId, row.session_id)) continue
    byId.set(row.session_id, byId.has(row.session_id) ? null : parse(row))
  }
  return byId
}

export function projectTeam(tree: ActorTreeData, board: unknown, usage: unknown) {
  const notes = index(record(board) ? board.contributions : null, tree, contribution)
  const costs = index(usage, tree, tokens)
  let covered = 0
  let total = 0
  // Order parents before children even when the underlying snapshot is unordered.
  const members: { id: string; tokens: number | null; contribution: Contribution | null }[] = []
  const stack = [tree.rootActorId]
  while (stack.length) {
    const id = stack.pop()!
    const value = costs?.get(id) ?? null
    if (value !== null) {
      total += value
      covered++
    }
    members.push({ id, tokens: value, contribution: notes?.get(id) ?? (notes && !notes.has(id) ? { counts: {} } : null) })
    stack.push(...[...tree.childrenById[id]].reverse())
  }
  return { members, covered, total: covered && Number.isSafeInteger(total) ? total : null, boardAvailable: !!notes }
}

export type TeamOverviewData = ReturnType<typeof projectTeam>

export async function getTeamOverview(tree: ActorTreeData, signal: AbortSignal): Promise<TeamOverviewData> {
  // Two bounded reads regardless of team size. Never load transcripts or all rounds per session.
  const [board, usage] = await Promise.all([
    apiClient.getOnce<unknown>(`subagents/team/${encodeURIComponent(tree.rootActorId)}`, { signal, cache: "no-store" })
      .catch(() => null),
    metricsService.getSessions({ limit: ACTOR_SNAPSHOT_MAX_NODES }, signal).catch(() => null),
  ])
  return projectTeam(tree, board, usage)
}
