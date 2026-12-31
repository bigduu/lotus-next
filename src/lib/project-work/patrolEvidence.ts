import type { PatrolStatusRead } from "../../services/tickets/patrolStatusProtocol"

export const states = {
  available: "patrol_status_saved", stale: "patrol_status_stale", unknown: "assignment_health_unknown",
  denied: "patrol_status_denied", unavailable: "patrol_status_unavailable", not_checked: "patrol_status_not_checked",
  busy: "patrol_status_busy", corrupt: "patrol_status_corrupt", unsupported: "assignment_health_unsupported",
} as const

export const usageLabels = {
  diagnosing: "patrol_usage_diagnosing", awaiting_provider: "patrol_usage_awaiting_provider",
  known: "patrol_usage_known", over_cap: "patrol_usage_over_cap", unknown: "patrol_usage_unknown",
} as const

export const phases = {
  open: "assignment_health_open", diagnosing: "assignment_health_diagnosing", cooldown: "assignment_health_cooldown",
  blocked: "assignment_health_blocked", resolved: "patrol_status_resolved",
} as const

export const reasons = {
  no_progress: "patrol_status_no_progress", repeated_errors: "patrol_status_repeated_errors",
  missing_heartbeat: "patrol_status_missing_heartbeat", wait_expired: "patrol_status_wait_expired",
  execution_unknown: "patrol_status_execution_unknown", evidence_unknown: "patrol_status_evidence_unknown",
} as const

const blockReasons = new Map(Object.entries({
  "budget/work": "patrol_block_budget_work",
  "budget/daily": "patrol_block_budget_daily",
  "budget/total": "patrol_block_budget_total",
  "budget/unavailable": "patrol_block_budget_unavailable",
  "provider": "patrol_block_provider",
  "input": "patrol_block_input",
  "session_timeout": "patrol_block_session_timeout",
  "unknown_usage": "patrol_block_unknown_usage",
  "attempt_limit": "patrol_block_attempt_limit",
} as const))

const escalationReasons = new Map(Object.entries({
  reconcile_receipt: "patrol_escalation_reconcile_receipt",
  deterministic_anomaly: "patrol_escalation_deterministic_anomaly",
  replan: "patrol_escalation_replan",
  resource_conflict: "patrol_escalation_resource_conflict",
  acceptance_dispute: "patrol_escalation_acceptance_dispute",
  authority_change: "patrol_escalation_authority_change",
  uncertain: "patrol_escalation_uncertain",
  persistent_anomaly: "patrol_escalation_persistent_anomaly",
  diagnostic_timeout: "patrol_escalation_diagnostic_timeout",
  diagnostic_unavailable: "patrol_escalation_diagnostic_unavailable",
  budget_blocked: "patrol_escalation_budget_blocked",
  invalid_diagnostic: "patrol_escalation_invalid_diagnostic",
} as const))

export function patrolEvidence(read: PatrolStatusRead) {
  const sample = "checkpoint" in read ? read.checkpoint : undefined
  const incident = sample?.incident
  const escalation = incident?.escalation
  const pending = escalation && !escalation.queued && incident.phase !== "resolved"
  const exhausted = pending && escalation.deliveryLimit !== undefined && escalation.deliveries >= escalation.deliveryLimit
  const assessment = incident?.diagnosis
  const recommendation = assessment && assessment.advice !== "observe" ? assessment.advice.escalate : null
  const reasonLabel = recommendation && escalationReasons.get(recommendation)
  const block = incident?.blockedReason
  const blockLabel = block && blockReasons.get(block)
  const escalationLabel = escalation && escalationReasons.get(escalation.reason)
  return { sample, incident, escalation, pending, exhausted, assessment, recommendation, reasonLabel, block, blockLabel, escalationLabel }
}
