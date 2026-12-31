import { locale } from "nsh"
import { timestampMs, type AssignmentAttempt } from "../../src/lib/project-work/assignmentHealth"
import { assignmentProgress } from "../../src/lib/project-work/assignmentProgress"
import { patrolEvidence, phases, reasons, usageLabels } from "../../src/lib/project-work/patrolEvidence"
import { text as tr, type LabelKey } from "./preferences"
import type { Ticket } from "./ProjectTickets"
import type { ProjectPatrolReport } from "./ProjectPatrol"

export type Facts = [LabelKey, string | number][]

function formatTime() {
  const format = new Intl.DateTimeFormat(locale(), { dateStyle: "medium", timeStyle: "long" })
  return (at?: number | null) => at == null ? tr("assignment_health_unknown") : format.format(at)
}

export function attemptFacts(a: AssignmentAttempt) {
  const absent = tr("assignment_health_not_recorded")
  const id = (value?: string | null) => typeof value === "string" && value ? value : absent
  const claimed = timestampMs(a.claimed_at)
  const rows: Facts = [
    ["assignment_health_assignment", a.id],
    ["assignment_health_role", tr(a.role === "collaborator" ? "assignment_health_collaborator"
      : a.role === "reviewer" ? "assignment_health_reviewer"
      : a.role === undefined || a.role === "executor" ? "assignment_health_executor" : "assignment_health_unknown")],
    ["assignment_health_generation", a.generation ?? absent],
    ["assignment_health_authority_epoch", a.authority_epoch ?? absent],
  ]
  if (a.step_id) rows.push(["assignment_health_step", id(a.step_id)])
  rows.push(
    ["assignment_health_attempt", id(a.attempt_id)],
    ["assignment_health_session", id(a.runtime?.session_id)],
    ["assignment_health_run", id(a.runtime?.run_id)],
    ["assignment_health_claimed_at", claimed === null ? absent : formatTime()(claimed)],
    ["assignment_health_process_stopped", tr(a.process_stopped === true ? "assignment_health_stopped_confirmed" : "assignment_health_stop_unconfirmed")],
    ["assignment_health_end_reason", id(a.end_reason)],
  )
  if (a.awaiting_request) rows.push(["assignment_health_awaiting_request", id(a.awaiting_request)])
  return rows
}

const progress = {
  unknown: "assignment_health_unknown", progress_observed: "assignment_health_progress_observed",
  noNewProgress: "assignment_health_no_new_progress", withinAllowance: "assignment_health_within_allowance",
  allowanceElapsed: "assignment_health_allowance_elapsed",
} as const
const stopLabels = {
  waiting: "ticket_decision_stopping", unconfirmed: "assignment_health_stop_unconfirmed",
  unresolved: "assignment_health_outcome_unknown", stopped: "assignment_health_stopped_confirmed", held: "project_work_control_held",
} as const

export function runtimeFacts(ticket: Ticket, report: ProjectPatrolReport) {
  const { owner, at, patrol, observation, stop } = report
  const time = formatTime()
  const { runtime, incidentProgress, diagnosisProgress, allowanceAtCheck } = assignmentProgress({
    workId: ticket.id, generation: ticket.generation, currentId: owner.attempt?.id, nowMs: at, observation, patrol,
  })
  const rows: Facts = []
  if (stop) rows.push(["project_work_controls_actual_state", tr(stopLabels[stop])])
  if (ticket.state === "accepted" || ticket.state === "cancelled") {
    rows.push(["assignment_health_terminal_outcome", tr(observation.status === "terminal" && observation.outcome === ticket.state
      ? ticket.state === "accepted" ? "project_work_controls_states_accepted" : "project_work_controls_states_cancelled"
      : "assignment_health_unknown")])
  }
  if ("process" in observation && observation.process) rows.push(["assignment_health_process_report",
    tr(observation.process === "running_reported" ? "assignment_health_reported_running"
      : observation.process === "stopped" ? "assignment_health_reported_stopped" : "assignment_health_unknown")])
  rows.push(
    ["assignment_health_task_entry", time(runtime?.startedAt)],
    ["assignment_health_heartbeat", time(runtime?.heartbeatAt)],
    ["assignment_health_progress", time(runtime?.progress?.at)],
  )
  if (runtime?.progress) rows.push(["assignment_health_progress_sequence", runtime.progress.sequence])
  if (incidentProgress) rows.push(["assignment_health_incident_progress", tr(progress[incidentProgress])])
  if (diagnosisProgress) rows.push(["assignment_health_diagnosis_progress", tr(progress[diagnosisProgress])])
  const wait = runtime?.wait
  rows.push(["assignment_health_wait_reason", tr(wait ? `assignment_health_wait_${wait.kind}` : "assignment_health_unknown")],
    ["assignment_health_block_reason", ticket.blocked?.reason || tr("assignment_health_not_recorded")])
  if (wait) rows.push(
    ["assignment_health_wait_issued", time(wait.issuedAt)],
    ["assignment_health_diagnostic_allowance", time(wait.allowanceUntil)],
    ["assignment_health_allowance_at_check", tr(progress[allowanceAtCheck])],
  )
  return rows
}

function attempts(count: number, limit?: number) {
  return limit === undefined ? count : tr("patrol_attempts_with_limit")
    .replace("{{count}}", String(count)).replace("{{limit}}", String(limit))
}
function source(point?: { cursor: number; revision?: number } | null) {
  if (!point) return ""
  return " · " + tr(point.revision === undefined ? "patrol_event" : "patrol_event_record")
    .replace("{{cursor}}", String(point.cursor)).replace("{{revision}}", String(point.revision))
}

export function checkpointFacts({ patrol }: ProjectPatrolReport) {
  const { sample, incident, escalation, pending, exhausted, assessment, recommendation, reasonLabel,
    block, blockLabel, escalationLabel } = patrolEvidence(patrol)
  const rows: Facts = [], notes: string[] = []
  if (!sample) return { rows, notes }
  const time = formatTime()
  const cursor = tr("patrol_checkpoint_cursor").replace("{{cursor}}", String(sample.cursor))
  const revision = tr(patrol.status === "stale" ? "patrol_status_historical_hint" : "patrol_status_current_hint")
    .replace("{{checked}}", String(sample.checkedRevision)).replace("{{current}}", String(sample.currentRevision))
  rows.push(["patrol_status_last_check", time(sample.lastCheck)], ["patrol_status_next_check", time(sample.nextCheck)])
  if (incident) {
    rows.push(
      ["patrol_status_project_id", incident.projectId], ["patrol_status_work_id", incident.workId],
      ["assignment_health_assignment", incident.assignmentId], ["assignment_health_generation", incident.generation],
      ["assignment_health_authority_epoch", incident.assignmentAuthorityEpoch],
      ["patrol_status_incident_sequence", incident.progressSequence], ["patrol_status_incident_reason", tr(reasons[incident.reason])],
      ["patrol_status_incident_phase", tr(phases[incident.phase])], ["patrol_opened", time(incident.opened?.at) + source(incident.opened)],
      ["assignment_health_diagnosis_attempts", attempts(incident.attempts, incident.diagnosticAttemptLimit)],
      ["patrol_status_last_diagnosis", time(incident.lastDiagnosis) + source(assessment)],
    )
    if (assessment) rows.push(
      ["patrol_advice", recommendation ? tr("patrol_advise_escalate") + " · " + (reasonLabel ? tr(reasonLabel) : recommendation)
        : tr("patrol_advise_observe")],
      ["patrol_uncertainty", tr(assessment.uncertain ? "patrol_uncertain" : "patrol_not_flagged")],
    )
    if (incident.phase === "diagnosing") rows.push(["patrol_status_diagnostic_deadline", time(incident.diagnosticDeadline)])
    if (incident.phase === "cooldown") rows.push(["patrol_status_cooldown_end", time(incident.cooldownUntil)])
    if (block) rows.push(["patrol_status_block_reason", blockLabel ? tr(blockLabel) : block])
    if (escalation) {
      rows.push(
        ["assignment_health_escalation", tr(escalation.queued ? "patrol_status_escalation_queued" : "patrol_status_escalation_unconfirmed")
          + source(escalation.source) + (exhausted ? " · " + tr("patrol_status_escalation_exhausted") : "")],
        ["patrol_status_escalation_reason", escalationLabel ? tr(escalationLabel) : escalation.reason],
        ["patrol_status_escalation_attempts", attempts(escalation.deliveries, escalation.deliveryLimit)],
      )
      if (pending && !exhausted) rows.push(["patrol_status_escalation_next", time(escalation.nextDelivery)])
    }
    if (incident.phase === "resolved") rows.push(["patrol_resolution_time", time(incident.resolution?.at) + source(incident.resolution)])
    if (incident.accountingPending) {
      notes.push(tr("patrol_status_accounting_pending"))
      if (incident.pendingDiagnosticUsage) notes.push(tr(usageLabels[incident.pendingDiagnosticUsage]))
    }
  } else if (patrol.status === "available") notes.push(tr("assignment_health_no_incidents"))
  return { rows, cursor, revision, notes }
}
