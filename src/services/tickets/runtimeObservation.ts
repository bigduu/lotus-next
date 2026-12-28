import { matchesPatrolScope, nonNegativeInteger, object, readPatrol, timestamp, type PatrolReadTarget } from "./patrolRead"

type WaitKind = "user" | "dependency" | "running_tool"

interface RuntimeFacts {
  startedAt: number | null
  heartbeatAt: number | null
  progress: { sequence: number; at: number } | null
  wait: { kind: WaitKind; issuedAt: number; allowanceUntil: number } | null
  outcomeUnknown: boolean
}

type ProcessReport = "running_reported" | "stopped" | "unknown"

export type RuntimeObservationRead =
  | { status: "terminal"; outcome: "accepted" | "cancelled"; process?: ProcessReport }
  | { status: "sample"; facts: RuntimeFacts; process?: ProcessReport }
  | { status: "unknown" | "denied" | "unavailable" }

export type RuntimeObservationMode = "active" | "yielded_question" | "outcome_unknown" | "accepted" | "cancelled"

interface ObservationTarget extends PatrolReadTarget {
  mode: RuntimeObservationMode
  assignmentState: string
}

// Older Hosts omit the card. A contradictory card cannot override independent
// wait, progress or terminal proofs. The selector already checked stop evidence
// on yielded questions and terminal attempts against the pinned inspector.
function processReport(value: unknown, target: ObservationTarget, startedAt: number | null): { process?: ProcessReport } {
  if (value === undefined) return {}
  const card = object(value)
  if (card && card.assignment_state === target.assignmentState) {
    if (card.process === "running_reported" && target.mode === "active"
      && target.assignmentState === "running" && startedAt !== null) return { process: "running_reported" }
    if (card.process === "stopped" && (target.mode === "yielded_question"
      || target.mode === "accepted" || target.mode === "cancelled")) return { process: "stopped" }
  }
  return { process: "unknown" }
}

function decode(value: unknown, target: ObservationTarget): RuntimeObservationRead {
  const data = object(value)
  const { snapshot } = target
  if (!data || !matchesPatrolScope(data.scope, target) || data.ticket_commit !== snapshot.commit
    || typeof data.execution_outcome_unknown !== "boolean") return { status: "unknown" }

  const { started_at_ms: startedAt, heartbeat_at_ms: heartbeatAt, execution_outcome_unknown: outcomeUnknown } = data
  if ((startedAt !== null && !timestamp(startedAt)) || (heartbeatAt !== null && !timestamp(heartbeatAt))) return { status: "unknown" }

  let progress: RuntimeFacts["progress"] = null
  if (data.progress !== null) {
    const item = object(data.progress)
    if (!item || !timestamp(item.at_ms) || !nonNegativeInteger(item.sequence)
      || item.sequence < 1 || item.sequence > snapshot.seq) return { status: "unknown" }
    progress = { at: item.at_ms, sequence: item.sequence }
  }
  let wait: RuntimeFacts["wait"] = null
  if (data.expected_wait !== null) {
    const item = object(data.expected_wait)
    if (!item || (item.kind !== "user" && item.kind !== "dependency" && item.kind !== "running_tool")
      || !timestamp(item.issued_at_ms) || !timestamp(item.diagnostic_allowance_until_ms)
      || item.diagnostic_allowance_until_ms <= item.issued_at_ms) return { status: "unknown" }
    wait = { kind: item.kind, issuedAt: item.issued_at_ms, allowanceUntil: item.diagnostic_allowance_until_ms }
  }

  const observed = startedAt !== null || heartbeatAt !== null || progress !== null || wait !== null
  // Only an explicit Host proof can confirm a terminal outcome for this exact
  // selector. A receipt, a stopped process or an old Host's empty sample cannot.
  if (target.mode === "accepted" || target.mode === "cancelled") {
    return data.state === "observed" && data.terminal_outcome === target.mode && !observed && !outcomeUnknown
      ? { status: "terminal", outcome: target.mode, ...processReport(data.shadow_card, target, null) } : { status: "unknown" }
  }
  if (data.terminal_outcome !== undefined || data.state !== (observed ? "observed" : "unknown") || (outcomeUnknown && observed)
    || startedAt === 0
    || (heartbeatAt !== null && (startedAt === null || heartbeatAt < startedAt))
    || (progress && (startedAt === null || progress.at < startedAt))
    || (target.mode === "yielded_question" && (startedAt !== null || (wait && wait.kind !== "user")))
    || (wait?.kind === "user" && target.mode !== "yielded_question")
    || (target.mode === "outcome_unknown" && !outcomeUnknown)) return { status: "unknown" }
  return { status: "sample", ...processReport(data.shadow_card, target, startedAt), facts: { startedAt, heartbeatAt, progress, wait, outcomeUnknown } }
}

export async function readRuntimeObservation(target: ObservationTarget, signal: AbortSignal): Promise<RuntimeObservationRead> {
  return readPatrol("observation", target, signal, (value) => decode(value, target))
}
