import { matchesPatrolScope, nonNegativeInteger, object, readPatrol, timestamp, type PatrolReadTarget } from "./patrolRead"

const usageStates = ["diagnosing", "awaiting_provider", "known", "over_cap", "unknown"] as const
const phases = ["open", "diagnosing", "cooldown", "blocked", "resolved"] as const
const reasons = ["no_progress", "repeated_errors", "missing_heartbeat", "wait_expired", "execution_unknown", "evidence_unknown"] as const

interface DecisionPoint {
  at: number
  cursor: number
}

interface SavedTimeline {
  opened: DecisionPoint & { revision: number } | null
  diagnosis: { cursor: number; revision: number; advice: "observe" | { escalate: string }; uncertain: boolean } | null
  resolution: DecisionPoint | null
}

interface SavedIncident extends SavedTimeline, Pick<PatrolReadTarget,
  "projectId" | "workId" | "assignmentId" | "generation" | "assignmentAuthorityEpoch"> {
  progressSequence: number
  reason: typeof reasons[number]
  phase: typeof phases[number]
  attempts: number
  diagnosticAttemptLimit?: number
  lastDiagnosis: number | null
  diagnosticDeadline?: number
  cooldownUntil: number | null
  blockedReason: string | null
  accountingPending: boolean
  pendingDiagnosticUsage?: typeof usageStates[number]
  escalation: { reason: string; deliveries: number; deliveryLimit?: number; queued: boolean; nextDelivery: number; source?: { cursor: number; revision: number } } | null
}

interface SavedCheckpoint {
  cursor: number
  checkedRevision: number
  currentRevision: number
  lastCheck: number
  nextCheck: number
  incident: SavedIncident | null
}

export type PatrolStatusRead =
  | { status: "available" | "stale"; checkpoint: SavedCheckpoint }
  | { status: "unknown" | "denied" | "unavailable" | "not_checked" | "busy" | "corrupt" | "unsupported" }

const enumValue = <T extends string>(value: unknown, values: readonly T[]): value is T =>
  typeof value === "string" && values.some((item) => item === value)
const reasonCode = (value: unknown): value is string => typeof value === "string" && /^[a-z][a-z_]{0,63}$/.test(value)
const counter = (value: unknown): value is number => nonNegativeInteger(value) && value <= 8
const attemptLimit = (value: unknown): value is number => counter(value) && value > 0
const absentStates = ["not_checked", "busy", "corrupt", "unavailable", "unsupported"] as const

interface CheckBounds { cursor: number; revision: number; lastCheck: number }

// An older Host only supplies last_diagnosis_at_ms. Never substitute the most
// recent program check for the opening, diagnostic source or resolution.
function decodeTimeline(item: Record<string, unknown>, bounds: CheckBounds): SavedTimeline | undefined {
  const result: SavedTimeline = { opened: null, diagnosis: null, resolution: null }
  if (item.opened !== undefined) {
    const start = object(item.opened)
    if (!start || !timestamp(start.at_ms) || start.at_ms > bounds.lastCheck
      || !nonNegativeInteger(start.cursor) || start.cursor > bounds.cursor
      || !nonNegativeInteger(start.source_revision) || start.source_revision > bounds.revision) return
    result.opened = { at: start.at_ms, cursor: start.cursor, revision: start.source_revision }
  }
  const firstTime = result.opened?.at ?? 0
  const firstCursor = result.opened?.cursor ?? 0
  const assessed = item.last_diagnosis_at_ms
  if (timestamp(assessed) && assessed < firstTime) return
  if (item.last_diagnosis !== undefined) {
    const record = object(item.last_diagnosis)
    if (!record || !timestamp(assessed) || typeof record.uncertain !== "boolean"
      || !nonNegativeInteger(record.through_cursor) || record.through_cursor < firstCursor || record.through_cursor > bounds.cursor
      || !nonNegativeInteger(record.source_revision) || record.source_revision < (result.opened?.revision ?? 0)
      || record.source_revision > bounds.revision) return
    const reason = object(record.advice)?.escalate
    const advice = record.advice === "observe" ? "observe" : reasonCode(reason) ? { escalate: reason } : null
    if (!advice) return
    result.diagnosis = { cursor: record.through_cursor, revision: record.source_revision, advice, uncertain: record.uncertain }
  }
  if (item.resolution !== undefined) {
    const end = object(item.resolution)
    if (!end || item.phase !== "resolved" || !timestamp(end.at_ms) || end.at_ms > bounds.lastCheck
      || end.at_ms < (timestamp(assessed) ? assessed : firstTime) || !nonNegativeInteger(end.cursor)
      || end.cursor < (result.diagnosis?.cursor ?? firstCursor) || end.cursor > bounds.cursor) return
    result.resolution = { at: end.at_ms, cursor: end.cursor }
  }
  return result
}

function decodeIncident(value: unknown, target: PatrolReadTarget, bounds: CheckBounds): SavedIncident | undefined {
  const { cursor, lastCheck } = bounds
  const item = object(value)
  const identity = object(item?.id)
  const sequence = identity?.progress_sequence
  if (!item || !matchesPatrolScope(identity?.scope, target) || !nonNegativeInteger(sequence) || sequence > cursor
    || !enumValue(item.reason, reasons) || !enumValue(item.phase, phases) || !counter(item.attempts)
    || (item.last_diagnosis_at_ms !== null && (!timestamp(item.last_diagnosis_at_ms) || item.last_diagnosis_at_ms > lastCheck))
    || typeof item.accounting_pending !== "boolean"
    || (item.attempts === 0 && (item.phase === "diagnosing" || item.last_diagnosis_at_ms !== null || item.accounting_pending))) return

  // The current policy may differ from the one that recorded these attempts.
  const diagnosticAttemptLimit = item.diagnostic_attempt_limit
  if (diagnosticAttemptLimit !== undefined && !attemptLimit(diagnosticAttemptLimit)) return

  // Older Hosts only report the pending flag. Keep that notice for unfamiliar details.
  const usage = item.pending_diagnostic_usage
  const showUsage = item.accounting_pending && enumValue(usage, usageStates)
    && (usage === "diagnosing") === (item.phase === "diagnosing")

  const timeline = decodeTimeline(item, bounds)
  if (!timeline) return
  const diagnosticDeadline = item.diagnostic_deadline_ms
  if (diagnosticDeadline !== undefined && (item.phase !== "diagnosing" || !timestamp(diagnosticDeadline)
    || (timeline.opened && diagnosticDeadline <= timeline.opened.at))) return
  const cooldownUntil = item.cooldown_until_ms ?? null
  if (cooldownUntil !== null && (item.phase !== "cooldown" || !timestamp(cooldownUntil))) return

  const block = item.blocked_reason
  const budget = object(block)?.budget
  const blockedReason = reasonCode(block) ? block : reasonCode(budget) ? `budget/${budget}` : null
  if (item.phase === "blocked" ? blockedReason === null : block !== null) return

  let escalation: SavedIncident["escalation"] = null
  if (item.escalation !== null) {
    const entry = object(item.escalation)
    const operation = object(entry?.operation)
    const incident = object(operation?.incident)
    if (!entry || operation?.kind !== "escalation" || !matchesPatrolScope(incident?.scope, target)
      || incident?.progress_sequence !== sequence || !reasonCode(entry.reason) || !counter(entry.deliveries)
      || typeof entry.queued !== "boolean" || (entry.queued && entry.deliveries === 0) || !timestamp(entry.next_delivery_ms)) return
    escalation = { reason: entry.reason, deliveries: entry.deliveries, queued: entry.queued, nextDelivery: entry.next_delivery_ms }
    if (entry.delivery_limit !== undefined) {
      if (!attemptLimit(entry.delivery_limit)) return
      escalation.deliveryLimit = entry.delivery_limit
    }
    // Older Hosts omit both fields. Later checks and delivery attempts cannot
    // identify the observation that first triggered this escalation.
    if (entry.cursor !== undefined || entry.source_revision !== undefined) {
      if (!nonNegativeInteger(entry.cursor) || entry.cursor < (timeline.opened?.cursor ?? sequence)
        || entry.cursor > (timeline.resolution?.cursor ?? cursor)
        || !nonNegativeInteger(entry.source_revision) || entry.source_revision < (timeline.opened?.revision ?? 0)
        || entry.source_revision > bounds.revision) return
      escalation.source = { cursor: entry.cursor, revision: entry.source_revision }
    }
  }

  return {
    ...timeline, assignmentAuthorityEpoch: target.assignmentAuthorityEpoch,
    projectId: target.projectId, workId: target.workId, assignmentId: target.assignmentId, generation: target.generation,
    progressSequence: sequence, reason: item.reason, phase: item.phase,
    attempts: item.attempts, lastDiagnosis: item.last_diagnosis_at_ms, cooldownUntil, blockedReason,
    accountingPending: item.accounting_pending, escalation,
    ...(diagnosticAttemptLimit !== undefined ? { diagnosticAttemptLimit } : {}),
    ...(diagnosticDeadline !== undefined ? { diagnosticDeadline } : {}),
    ...(showUsage ? { pendingDiagnosticUsage: usage } : {}),
  }
}

function decode(value: unknown, target: PatrolReadTarget): PatrolStatusRead {
  const data = object(value)
  if (!data || !matchesPatrolScope(data.scope, target) || data.ticket_commit !== target.snapshot.commit
    || data.ticket_cursor !== target.snapshot.seq || !nonNegativeInteger(data.execution_facts_revision)
    || data.execution_facts_revision > target.snapshot.seq) return { status: "unknown" }

  if (enumValue(data.state, absentStates) && data.checkpoint === null) return { status: data.state }
  const cp = object(data.checkpoint)
  if (!cp || !nonNegativeInteger(cp.version) || cp.version < 1
    || !nonNegativeInteger(cp.cursor) || cp.cursor > target.snapshot.seq
    || !nonNegativeInteger(cp.source_revision) || cp.source_revision > data.execution_facts_revision
    || !timestamp(cp.last_check_ms) || !timestamp(cp.next_check_ms) || cp.next_check_ms < cp.last_check_ms) return { status: "unknown" }
  const matches = cp.source_revision === data.execution_facts_revision
  const status = matches ? "available" : "stale"
  if (cp.execution_facts_match !== matches || data.state !== status) return { status: "unknown" }

  const incident = cp.incident === null ? null : decodeIncident(cp.incident, target, {
    cursor: cp.cursor, revision: cp.source_revision, lastCheck: cp.last_check_ms,
  })
  if (incident === undefined) return { status: "unknown" }
  return { status, checkpoint: {
    cursor: cp.cursor, checkedRevision: cp.source_revision, currentRevision: data.execution_facts_revision,
    lastCheck: cp.last_check_ms, nextCheck: cp.next_check_ms, incident,
  } }
}

export function readPatrolStatus(target: PatrolReadTarget, signal: AbortSignal): Promise<PatrolStatusRead> {
  return readPatrol("status", target, signal, (value) => decode(value, target))
}
