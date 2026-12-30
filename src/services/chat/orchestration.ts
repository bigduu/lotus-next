import { validActions, type ScopedAction } from "@services/scopedActions"
import { isApiError } from "@services/api/errors"
import { apiClient } from "@services/api"

export type Observation = { kind: string, target: string }
interface Requirement {
  id: string
  revision: number
  background?: boolean
  source: { provider: "host" } | { provider: "github" } | { provider: "gitlab", instance: string, project_id: number, environment_id?: number, artifact_sha256?: string, fork?: { project_id: number, repository: string } } |
    { provider: "ticket", submission: string, sha256?: string, report?: { head: string } }
}
export interface Until { delivery_v3?: Requirement, checkout?: string, conditions: Observation[], head?: string, repository?: string, base?: string, delivery?: boolean, delivery_task?: string }
export interface Receipt {
  observed_at?: string
  evidence?: Record<string, {
    url?: string
    detail?: string
    mergedAt?: string
    closedAt?: string
    deployment?: { jobId?: number, finishedAt?: string }
  }>
  request: Until, observations: string[], timed_out: boolean, satisfied: boolean }
export interface WaitRoute extends Observation { session_id?: string, ticket_id?: string }
export interface ProcessStep {
  id: string, parent: string | null, depends_on: string[], held_by: string | null
  status: "pending" | "blocked" | "in_progress" | "completed"
  group: boolean, ready: boolean, completed: boolean
  criteria: number, evidence: number, phase: string
}
export interface ProcessPlan {
  created_at: string, revision: string, valid: boolean, total: number, steps: ProcessStep[]
}
export interface Orchestration {
  process_v1?: ProcessPlan
  review_outline?: unknown
  scoped_actions_v2?: { project_id: string, items: ScopedAction[] }
  delivery_targets?: Receipt[]
  delivery_refresh_v3?: { reference: string, delivery_task: string, id: string }[]
  wait_routes?: { project_id: string, items: WaitRoute[] }
  session_id: string
  created_at: string
  observed_at?: string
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

const count = (v: number) => Number.isSafeInteger(v) && v >= 0
const identifier = (id: unknown) => typeof id === "string" && id.length > 0 && id.length <= 64
function validPlan(plan: ProcessPlan) {
  return !!plan && typeof plan.revision === "string" && /^\d{1,20}$/.test(plan.revision) &&
    typeof plan.created_at === "string" && typeof plan.valid === "boolean" && count(plan.total) &&
    Array.isArray(plan.steps) && plan.steps.length <= Math.min(plan.total, 32) &&
    plan.steps.every(s => identifier(s?.id) && (s.parent === null || identifier(s.parent)) &&
      (s.held_by === null || identifier(s.held_by)) && strings(s.depends_on) && s.depends_on.length <= 64 &&
      s.depends_on.every(identifier) && ["pending", "blocked", "in_progress", "completed"].includes(s.status) &&
      ["planning", "execution", "verification", "handoff"].includes(s.phase) &&
      [s.ready, s.group, s.completed].every(value => typeof value === "boolean") && count(s.evidence) && count(s.criteria)) &&
    new Set(plan.steps.map(s => s.id)).size === plan.steps.length
}

// Copy only the reviewed structural fields. Do not serialize the wire
// response, which can contain task identities, routes and evidence.
export function outlineText(plan: ProcessPlan, raw: unknown): string | undefined {
  if (!plan.valid || !plan.total || plan.steps.length !== plan.total || !raw || typeof raw !== "object" ||
      !("review_only" in raw) || raw.review_only !== true || !("steps" in raw) || !Array.isArray(raw.steps) ||
      raw.steps.length !== plan.total) return
  const numbers = new Map(plan.steps.map((s, i) => [s.id, i + 1]))
  const steps = []
  for (const [i, s] of plan.steps.entries()) {
    const row = raw.steps[i]
    const parent = s.parent === null ? null : numbers.get(s.parent)
    const after = s.depends_on.map(id => numbers.get(id))
    if (parent === undefined || after.includes(undefined) || row?.step !== i + 1 || row.parent !== parent ||
        !Array.isArray(row.after) || JSON.stringify(row.after) !== JSON.stringify(after) ||
        row.phase !== s.phase || row.criteria_to_define !== s.criteria) return
    steps.push({ step: i + 1, parent, after, phase: s.phase, criteria_to_define: s.criteria })
  }
  return JSON.stringify({ review_only: true, steps }, null, 2)
}

function requirementValid(plan: Until) {
  const spec = plan.delivery_v3
  if (spec === undefined) return true
  if (!plan.delivery_task || !plan.delivery || !spec?.id || typeof spec.id !== "string" ||
    !Number.isSafeInteger(spec.revision) || spec.revision < 1 || !spec.source ||
    plan.conditions.length < 1 || plan.conditions.length > 8) return false
  const source = spec.source
  const all = (names: string[]) => plan.conditions.every(c => names.includes(c.kind) && c.target === plan.conditions[0].target)
  if (source.provider === "host") return plan.conditions.length === 1 && all(["process_succeeded"]) &&
    !plan.repository && !plan.head && !plan.base && !plan.checkout && plan.conditions[0].target !== "unbound" &&
    /^[A-Za-z0-9_.-]{1,128}$/.test(plan.conditions[0].target)
  if (source.provider === "ticket") return typeof source.submission === "string" && !!source.submission &&
    all(["artifact_verified", "report_passed", "ticket_accepted"])
  const gitlab = source.provider === "gitlab" && typeof source.instance === "string" && !!source.instance &&
    Number.isSafeInteger(source.project_id) && source.project_id > 0
  if (source.provider === "gitlab") {
    if (all(["deployment_succeeded"])) {
      return gitlab && !!plan.repository && !!plan.head && !plan.base && !source.fork &&
        Number.isSafeInteger(source.environment_id) && (source.environment_id ?? 0) > 0 &&
        (source.artifact_sha256 === undefined || /^[0-9a-f]{64}$/.test(source.artifact_sha256))
    }
    if (source.environment_id !== undefined || source.artifact_sha256 !== undefined) return false
  }
  return !!plan.repository && (source.provider === "github" || gitlab) &&
    (all(["pr_created", "pr_merged", "ci_passed", "review_passed", "change_created", "change_merged", "checks_passed"]) ||
      all(["issue_closed"]))
}

export function sameDelivery(a: Until, b: Until) {
  return a.delivery_task === b.delivery_task && a.checkout === b.checkout &&
    a.repository === b.repository && a.head === b.head && a.base === b.base &&
    a.delivery_v3?.id === b.delivery_v3?.id && a.delivery_v3?.revision === b.delivery_v3?.revision &&
    a.delivery_v3?.source.provider === b.delivery_v3?.source.provider &&
    (a.delivery_v3?.source.provider !== "gitlab" || (b.delivery_v3?.source.provider === "gitlab" &&
      a.delivery_v3.source.instance === b.delivery_v3.source.instance && a.delivery_v3.source.project_id === b.delivery_v3.source.project_id &&
      a.delivery_v3.source.fork?.project_id === b.delivery_v3.source.fork?.project_id &&
      a.delivery_v3.source.fork?.repository === b.delivery_v3.source.fork?.repository &&
      a.delivery_v3.source.environment_id === b.delivery_v3.source.environment_id &&
      a.delivery_v3.source.artifact_sha256 === b.delivery_v3.source.artifact_sha256)) &&
    (a.delivery_v3?.source.provider !== "ticket" || (b.delivery_v3?.source.provider === "ticket" &&
      a.delivery_v3.source.submission === b.delivery_v3.source.submission &&
      a.delivery_v3.source.sha256 === b.delivery_v3.source.sha256)) &&
    a.conditions.length === b.conditions.length && a.conditions.every((c, i) =>
      c.kind === b.conditions[i].kind && c.target === b.conditions[i].target)
}
const valid = (plan?: Until | null) => !plan || (Array.isArray(plan.conditions) &&
  plan.conditions.every(c => typeof c?.kind === "string" && typeof c.target === "string") &&
  requirementValid(plan) && [plan.delivery_task, plan.head, plan.base, plan.repository, plan.checkout].every(v => v == null || typeof v === "string"))

function validReceipt(row: Receipt) {
  return !!row?.request && valid(row.request) && strings(row.observations)
}
function verified(row: Receipt) {
  return !row.request.conditions.some(c => c.target === "unbound") && row.satisfied === true && !row.timed_out && row.observations.length > 0 &&
    row.observations.length === row.request.conditions.length && row.observations.every(result => result === "satisfied")
}

export const orchestrationClient = {
  async recheck(id: string, reference: string, signal: AbortSignal) {
    await apiClient.postOnce("sessions/" + encodeURIComponent(id) + "/orchestration/recheck",
      { reference }, { signal, logicalTimeoutMs: 35000 })
  },
  async read(id: string, signal: AbortSignal, review = false): Promise<Orchestration | undefined> {
    const row = await apiClient.getOnce<Orchestration>("sessions/" + encodeURIComponent(id) + "/orchestration" + (review ? "?review_outline=true" : ""), { signal, cache: "no-store" }).catch((error: unknown) => {
      if (isApiError(error) && [401, 403, 404, 405, 410, 501].includes(error.status)) return undefined
      throw error
    })
    if (row?.session_id !== id || typeof row.created_at !== "string" ||
        (row.process_v1 !== undefined && !validPlan(row.process_v1)) ||
        !strings(row.ready) || !Array.isArray(row.blocked) ||
        !row.blocked.every(b => typeof b?.id === "string" && typeof b.reason === "string" && strings(b.waiting_on)) ||
        (row.wait && (!strings(row.wait.waited_on) || !Number.isFinite(row.wait.elapsed_seconds) || !valid(row.wait.until))) ||
        (row.scoped_actions_v2 !== undefined && (typeof row.scoped_actions_v2?.project_id !== "string" ||
          !validActions(row.scoped_actions_v2.items))) ||
        (row.delivery_refresh_v3 !== undefined && (!Array.isArray(row.delivery_refresh_v3) ||
          row.delivery_refresh_v3.length > 16 || !row.delivery_refresh_v3.every(r =>
            [r?.reference, r?.delivery_task, r?.id].every(v => typeof v === "string" && !!v)))) ||
        (row.delivery_targets !== undefined && (!Array.isArray(row.delivery_targets) || row.delivery_targets.length > 16 ||
          !row.delivery_targets.every(target => validReceipt(target) && !!target.request.delivery_task))) ||
        (row.delivery && !validReceipt(row.delivery)) || (row.last_wait && !validReceipt(row.last_wait))) return
    if (!["untracked", "awaiting_evidence", "completed_with_open_loops", "verified"].includes(row.delivery_status)) return
    if (row.delivery_status === "verified" && (!row.delivery || !verified(row.delivery) ||
        row.delivery_targets?.some(target => !verified(target)))) return
    return row
  },
}
