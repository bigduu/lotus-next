import { createMemo, For, Show } from "solid-js"
import { createUiText } from "../shell/uiText"
import type { PatrolStatusRead } from "@services/tickets/patrolStatus"

const states = {
  available: "patrol_status_saved", stale: "patrol_status_stale", unknown: "assignment_health_unknown",
  denied: "patrol_status_denied", unavailable: "patrol_status_unavailable", not_checked: "patrol_status_not_checked",
  busy: "patrol_status_busy", corrupt: "patrol_status_corrupt", unsupported: "assignment_health_unsupported",
} as const

const usageLabels = {
  diagnosing: "patrol_usage_diagnosing", awaiting_provider: "patrol_usage_awaiting_provider",
  known: "patrol_usage_known", over_cap: "patrol_usage_over_cap", unknown: "patrol_usage_unknown",
} as const

const phases = {
  open: "assignment_health_open", diagnosing: "assignment_health_diagnosing", cooldown: "assignment_health_cooldown",
  blocked: "assignment_health_blocked", resolved: "patrol_status_resolved",
} as const

const reasons = {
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

export function PatrolStatusSummary(props: { read: PatrolStatusRead; locale?: string }) {
  const uiText = createUiText()
  const checkpoint = () => "checkpoint" in props.read ? props.read.checkpoint : undefined
  const incident = () => checkpoint()?.incident
  const format = createMemo(() => new Intl.DateTimeFormat(props.locale, { dateStyle: "medium", timeStyle: "long" }))
  const time = (at: number | null) => at === null ? uiText("assignment_health_unknown")
    : <time datetime={new Date(at).toISOString()}>{format().format(at)}</time>
  const attempts = (count: number, limit?: number) =>
    limit === undefined ? count : uiText("patrol_attempts_with_limit", { count, limit })
  const source = (point: { cursor: number; revision?: number }) =>
    <span class="block text-xs text-muted-foreground">{point.revision === undefined
      ? uiText("patrol_event", { cursor: point.cursor })
      : uiText("patrol_event_record", { cursor: point.cursor, revision: point.revision })}</span>

  const fields = createMemo(() => {
    const sample = checkpoint()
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
    return sample ? [
      ["patrol_status_last_check", time(sample.lastCheck)],
      ["patrol_status_next_check", time(sample.nextCheck)],
      ...(incident ? [
        ["patrol_status_project_id", <code class="break-all text-xs">{incident.projectId}</code>],
        ["patrol_status_work_id", <code class="break-all text-xs">{incident.workId}</code>],
        ["assignment_health_assignment", <code class="break-all text-xs">{incident.assignmentId}</code>],
        ["assignment_health_generation", incident.generation],
        ["assignment_health_authority_epoch", incident.assignmentAuthorityEpoch],
        ["patrol_status_incident_sequence", incident.progressSequence],
        ["patrol_status_incident_reason", uiText(reasons[incident.reason])],
        ["patrol_status_incident_phase", uiText(phases[incident.phase])],
        ["patrol_opened", <>{time(incident.opened?.at ?? null)}{incident.opened && source(incident.opened)}</>],
        ["assignment_health_diagnosis_attempts", attempts(incident.attempts, incident.diagnosticAttemptLimit)],
        ["patrol_status_last_diagnosis", <>{time(incident.lastDiagnosis)}{assessment && source(assessment)}</>],
      ] as const : []),
      ...(assessment ? [
        ["patrol_advice", recommendation ? <>
          {uiText("patrol_advise_escalate")}
          <span class="block text-xs">{reasonLabel ? uiText(reasonLabel) : <code>{recommendation}</code>}</span>
        </> : uiText("patrol_advise_observe")],
        ["patrol_uncertainty", uiText(assessment.uncertain ? "patrol_uncertain" : "patrol_not_flagged")],
      ] as const : []),
      ...(incident?.phase === "diagnosing" ? [["patrol_status_diagnostic_deadline", time(incident.diagnosticDeadline ?? null)]] as const : []),
      ...(incident?.phase === "cooldown" ? [["patrol_status_cooldown_end", time(incident.cooldownUntil)]] as const : []),
      ...(block ? [["patrol_status_block_reason", blockLabel ? uiText(blockLabel) : <code>{block}</code>]] as const : []),
      ...(escalation ? [
        ["assignment_health_escalation", <>
          <span>{uiText(escalation.queued ? "patrol_status_escalation_queued" : "patrol_status_escalation_unconfirmed")}</span>
          {exhausted && <span class="block text-xs">{uiText("patrol_status_escalation_exhausted")}</span>}
          {escalation.source && source(escalation.source)}
        </>],
        ["patrol_status_escalation_reason", escalationLabel ? uiText(escalationLabel) : <code>{escalation.reason}</code>],
        ["patrol_status_escalation_attempts", attempts(escalation.deliveries, escalation.deliveryLimit)],
      ] as const : []),
      ...(pending && !exhausted ? [["patrol_status_escalation_next", time(escalation.nextDelivery)]] as const : []),
      ...(incident?.phase === "resolved" ? [
        ["patrol_resolution_time", <>{time(incident.resolution?.at ?? null)}{incident.resolution && source(incident.resolution)}</>],
      ] as const : []),
    ] as const : []
  })

  return <div class="mt-3 min-w-0 border-t pt-4" data-testid="assignment-patrol">
    <div class="flex flex-wrap items-center gap-2">
      <h5 class="font-medium">{uiText("patrol_status_heading")}</h5>
      <span class="text-xs text-muted-foreground" data-testid="patrol-checkpoint-state">{uiText(states[props.read.status])}</span>
      <Show when={checkpoint()}>{(saved) =>
        <span class="text-xs tabular-nums text-muted-foreground" data-testid="patrol-checkpoint-cursor">
          {uiText("patrol_checkpoint_cursor", { cursor: saved().cursor })}
        </span>
      }</Show>
    </div>
    <p class="mt-2 text-xs text-muted-foreground">{uiText("patrol_status_hint")}</p>
    {"checkpoint" in props.read ? <p class="mt-2 break-words text-xs tabular-nums" data-testid="patrol-execution-revision">
      {props.read.status === "stale"
        ? uiText("patrol_status_historical_hint", {
          checked: props.read.checkpoint.checkedRevision, current: props.read.checkpoint.currentRevision,
        })
        : uiText("patrol_status_current_hint", { checked: props.read.checkpoint.checkedRevision })}
    </p> : null}
    {checkpoint() ? <dl class="mt-3 grid min-w-0 grid-cols-1 gap-x-5 gap-y-3 @sm:grid-cols-2">
      <For each={fields()}>{([label, value]) => <div class="grid min-w-0 grid-cols-[minmax(0,1fr)_minmax(0,2fr)] items-baseline gap-x-3 wrap-anywhere @sm:block">
        <dt class="text-xs text-muted-foreground">{uiText(label)}</dt>
        <dd class="mt-0.5 min-w-0 break-words [overflow-wrap:anywhere]">{value}</dd>
      </div>}</For>
    </dl> : null}
    {checkpoint() && !incident() && props.read.status === "available" ? <p class="mt-2">{uiText("assignment_health_no_incidents")}</p> : null}
    {incident()?.accountingPending ? <p class="mt-2 break-words">
      {uiText("patrol_status_accounting_pending")}
      <Show when={incident()?.pendingDiagnosticUsage}>{(usage) =>
        <span class="block text-xs text-muted-foreground">{uiText(usageLabels[usage()])}</span>
      }</Show>
    </p> : null}
  </div>
}
