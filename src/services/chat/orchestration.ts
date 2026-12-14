import { isApiError } from "@services/api/errors"
import { apiClient } from "@services/api"

export type Observation = { kind: string, target: string }
interface Until { conditions: Observation[], head?: string, repository?: string, base?: string, delivery?: boolean }
interface Receipt { request: Until, observations: string[], timed_out: boolean, satisfied: boolean }
export interface WaitRoute extends Observation { session_id?: string, ticket_id?: string }
export interface Orchestration {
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
  [plan.head, plan.base, plan.repository].every(v => v == null || typeof v === "string"))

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
        (row.delivery && (!row.delivery.request || !valid(row.delivery.request) || !strings(row.delivery.observations))) ||
        (row.last_wait && (!row.last_wait.request || !valid(row.last_wait.request) || !strings(row.last_wait.observations)))) return
    if (!["untracked", "awaiting_evidence", "completed_with_open_loops", "verified"].includes(row.delivery_status)) return
    if (row.delivery_status === "verified" && (!row.delivery?.satisfied || row.delivery.timed_out ||
        !row.delivery.observations.length || row.delivery.observations.length !== row.delivery.request.conditions.length ||
        !row.delivery.observations.every(result => result === "satisfied"))) return
    return row
  },
}
