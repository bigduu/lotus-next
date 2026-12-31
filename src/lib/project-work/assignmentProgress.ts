import type { PatrolStatusRead } from "../../services/tickets/patrolStatusProtocol"
import type { RuntimeObservationRead } from "../../services/tickets/runtimeObservationProtocol"

type Progress = "unknown" | "progress_observed" | "noNewProgress" | undefined
type Evidence = {
  workId: string
  generation: number
  currentId?: string
  nowMs: number
  observation: RuntimeObservationRead
  patrol: PatrolStatusRead
}

// The live sample and the persisted check are independent evidence. A newer
// progress record alone cannot close an incident or confirm a terminal state.
export function assignmentProgress({ workId, generation, currentId, nowMs, observation, patrol }: Evidence) {
  const runtime = observation.status === "sample" ? observation.facts : undefined
  const incident = "checkpoint" in patrol ? patrol.checkpoint.incident : null
  const active = incident && incident.phase !== "resolved" && incident.workId === workId
    && incident.generation === generation && incident.assignmentId === currentId ? incident : null
  // A known sample can explicitly report no progress (null).
  const progress = active?.opened && active.opened.at <= nowMs && runtime?.startedAt != null
    && runtime.startedAt <= nowMs && !runtime.outcomeUnknown && (!runtime.progress || runtime.progress.at <= nowMs)
    ? runtime.progress : undefined

  function sinceOpening(): Progress {
    if (!active) return
    if (!active.opened || progress === undefined) return "unknown"
    return progress && progress.sequence > active.progressSequence && progress.at >= active.opened.at
      ? "progress_observed" : "noNewProgress"
  }
  function sinceDiagnosis(): Progress {
    if (active?.lastDiagnosis == null) return
    const { lastDiagnosis, diagnosis } = active
    if (!diagnosis || lastDiagnosis > nowMs || progress === undefined) return "unknown"
    // A write can follow the diagnostic input while diagnosis is still running.
    if (!progress || progress.at <= lastDiagnosis) return "noNewProgress"
    if (progress.sequence <= diagnosis.cursor || progress.sequence <= active.progressSequence) return "unknown"
    return "progress_observed"
  }
  function allowance(): "unknown" | "withinAllowance" | "allowanceElapsed" {
    const wait = runtime?.wait
    if (!wait || runtime?.outcomeUnknown || patrol.status !== "available") return "unknown"
    // Both reads use the same selector. Compare Host times, never the viewer's clock.
    const checked = patrol.checkpoint.lastCheck
    if (checked < wait.issuedAt) return "unknown"
    return checked < wait.allowanceUntil ? "withinAllowance" : "allowanceElapsed"
  }
  return { runtime, incidentProgress: sinceOpening(), diagnosisProgress: sinceDiagnosis(), allowanceAtCheck: allowance() }
}
