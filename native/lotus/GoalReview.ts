import { compareRfc3339Instants } from "../../src/shared/utils/compareRfc3339Instants"
import { isRecord, type Goal } from "./messageProjection"

export interface GoalReview {
  needsReverification?: boolean
  observedAt?: string
  guardian?: { verdict: "approved" | "rejected"; findingCount: number }
}

export interface GoalResumeBinding {
  birth?: string
  created?: string
  observedAt?: string
  etag?: string | null
}

// Date.parse alone also accepts a bare year and rolls invalid days into the next month.
function timestamp(value: unknown): value is string {
  if (typeof value !== "string") return false
  const match =
    /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(
      value,
    )
  if (!match || !Number.isFinite(Date.parse(value))) return false
  return new Date(match[1] + "T00:00:00Z").toISOString().slice(0, 10) === match[1]
}

// The orchestration response can contain private evidence and task details.
// Project only the two independent summaries for this session lifetime.
export function goalReview(sid: string, created: string, raw: unknown, updatedAt?: string): GoalReview {
  if (!isRecord(raw) || raw.session_id !== sid || raw.created_at !== created || !timestamp(created))
    throw Error("无法核对会话身份")
  const result: GoalReview = {}
  const delivery = raw.goal_delivery_v1
  // A snapshot taken before this checkpoint cannot describe its current delivery.
  if (
    isRecord(delivery) &&
    delivery.checkpoint_status === "complete" &&
    timestamp(updatedAt) &&
    timestamp(raw.observed_at) &&
    compareRfc3339Instants(raw.observed_at, updatedAt) >= 0
  ) {
    const status = raw.delivery_status
    if (
      delivery.needs_reverification === true &&
      (status === "completed_with_open_loops" || status === "awaiting_evidence")
    )
      result.needsReverification = true
    if (delivery.needs_reverification === false && (status === "verified" || status === "untracked"))
      result.needsReverification = false
    if (result.needsReverification !== undefined) result.observedAt = raw.observed_at
  }
  const review = raw.guardian_review_v1
  if (isRecord(review)) {
    const verdict = review.last_verdict
    const findingCount = review.last_finding_count
    if (
      (verdict === "approved" || verdict === "rejected") &&
      typeof findingCount === "number" &&
      Number.isSafeInteger(findingCount) &&
      findingCount >= 0
    )
      result.guardian = { verdict, findingCount }
  }
  return result
}

export function canResumeGoal(goal: Goal | undefined, needsReverification?: boolean): goal is Goal {
  return (
    goal?.enabled === true &&
    goal.config?.auto_continue_enabled === true &&
    (["blocked", "budget_limited", "active"].includes(goal.status) ||
      (goal.status === "complete" && needsReverification === true))
  )
}
