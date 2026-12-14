import { validActions, type ScopedAction } from "@services/scopedActions"
import { isApiError } from "@services/api/errors"
import { apiClient } from "@services/api"

export type Observation = { kind: string, target: string }
interface Until { conditions: Observation[], head?: string, repository?: string, base?: string, delivery?: boolean, delivery_task?: string }
interface Receipt { request: Until, observations: string[], timed_out: boolean, satisfied: boolean }
export interface WaitRoute extends Observation { session_id?: string, ticket_id?: string }
export interface Orchestration {
  scoped_actions_v2?: { project_id: string, items: ScopedAction[] }
  delivery_targets?: Receipt[]
  wait_routes?: { project_id: string, items: WaitRoute[] }
  session_id: string
  created_at: string
  delivery_status: "untracked" | "verified" | "awaiting_evidence" | "completed_with_open_loops"
  delivery?: Receipt | null
  last_wait?: Receipt | null
  wait?: { reason: string, waited_on: string[], elapsed_seconds: number, next_deadline?: string, until?: Until } | null
  progress?: { stalled: boolean, no_progress_iterations: number, empty_poll_ratio: number } | null
  ready: string[]
  blocked: { id: string, reason: string, waiting_on: string[] }[]
  next_action: string
}

const strings = (list: unknown) => Array.isArray(list) && list.every(id => typeof id === "string")
const valid = (plan?: Until | null) => !plan || (Array.isArray(plan.conditions) &&
  plan.conditions.every(c => typeof c?.kind === "string" && typeof c.target === "string") &&
  [plan.delivery_task, plan.head, plan.base, plan.repository].every(v => v == null || typeof v === "string"))

function validReceipt(row: Receipt) {
  return !!row?.request && valid(row.request) && strings(row.observations)
}
function verified(row: Receipt) {
  return row.satisfied && !row.timed_out && row.observations.length > 0 &&
    row.observations.length === row.request.conditions.length && row.observations.every(result => result === "satisfied")
}

export const orchestrationClient = {
  async read(id: string, signal: AbortSignal): Promise<Orchestration | undefined> {
    const row = await apiClient.getOnce<Orchestration>("sessions/" + encodeURIComponent(id) + "/orchestration", { signal, cache: "no-store" }).catch((error: unknown) => {
      if (isApiError(error) && [401, 403, 404, 405, 410, 501].includes(error.status)) return undefined
      throw error
    })
    if (row?.session_id !== id || typeof row.created_at !== "string" ||
        !strings(row.ready) || !Array.isArray(row.blocked) ||
        !row.blocked.every(b => typeof b?.id === "string" && typeof b.reason === "string" && strings(b.waiting_on)) ||
        (row.wait && (!strings(row.wait.waited_on) || !Number.isFinite(row.wait.elapsed_seconds) || !valid(row.wait.until))) ||
        (row.scoped_actions_v2 !== undefined && (typeof row.scoped_actions_v2?.project_id !== "string" ||
          !validActions(row.scoped_actions_v2.items))) ||
        (row.delivery_targets !== undefined && (!Array.isArray(row.delivery_targets) || row.delivery_targets.length > 16 ||
          !row.delivery_targets.every(target => validReceipt(target) && !!target.request.delivery_task))) ||
        (row.delivery && !validReceipt(row.delivery)) || (row.last_wait && !validReceipt(row.last_wait))) return
    if (!["untracked", "awaiting_evidence", "completed_with_open_loops", "verified"].includes(row.delivery_status)) return
    if (row.delivery_status === "verified" && (!row.delivery || !verified(row.delivery) ||
        row.delivery_targets?.some(target => !verified(target)))) return
    return row
  },
}
