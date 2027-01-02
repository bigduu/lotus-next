import { createMemo, createSignal, onSettled, Show, untrack } from "solid-js"
import { getRuntimeConfig } from "@/runtime/runtimeConfig"
import { createRunDiagnostics, downloadRunDiagnostics, serializeRunDiagnostics, type DiagnosticEvidence } from "@/lib/runDiagnostics"
import type { RunDiagnosticsSubject } from "@/lib/runDiagnosticId"
import { agentClient } from "@services/chat/AgentService"
import { inspectCanonicalDiagnostic } from "@services/chat/runDiagnostic"
import { copyText } from "@shared/utils/clipboard"
import { createUiText } from "../../shell/uiText"
import { Button } from "../../ui/button"
import {
  ResponsiveDialog, ResponsiveDialogContent, ResponsiveDialogDescription, ResponsiveDialogTitle,
} from "../../ui/responsive-dialog"

const stageLabels = {
  send_headers: "run_diagnostics_phase_headers",
  error_body: "run_diagnostics_phase_body",
  response_status: "run_diagnostics_phase_status",
  backoff: "run_diagnostics_phase_backoff",
  bootstrap: "run_diagnostics_phase_bootstrap",
  transport_idle: "run_diagnostics_phase_transport_idle",
  first_semantic: "run_diagnostics_phase_first_semantic",
  semantic_idle: "run_diagnostics_phase_semantic_idle",
} as const

const activityLabels = {
  transport_marker: "run_diagnostics_activity_transport",
  empty_delta: "run_diagnostics_activity_empty",
  usage: "run_diagnostics_activity_usage",
  protocol: "run_diagnostics_activity_protocol",
  semantic: "run_diagnostics_activity_semantic",
  unknown: "run_diagnostics_activity_unknown",
} as const

const stopLabels = {
  attempts_exhausted: "run_diagnostics_stop_attempts",
  time_budget_exhausted: "run_diagnostics_stop_time",
  retry_delay_exceeds_budget: "run_diagnostics_stop_delay",
  non_retryable_transport: "run_diagnostics_stop_transport",
  retry_delay_too_large: "run_diagnostics_stop_delay_too_large",
  unclassified_error_body: "run_diagnostics_stop_body",
  cancelled_or_dropped: "run_diagnostics_stop_cancelled",
} as const

export function RunDiagnosticsDialogContent(props: {
  subject: RunDiagnosticsSubject
  isCurrent: () => boolean
  onClose: () => void
}) {
  const text = createUiText()
  const subject = untrack(() => props.subject)
  const collectedAt = new Date().toISOString()
  const [evidence, setEvidence] = createSignal<DiagnosticEvidence & { revision: number }>({
    diagnostic: subject.liveDiagnostic ?? null, source: "live_event", canonicalStatus: "not_checked", revision: 0,
  })
  const [outcome, setOutcome] = createSignal<{ role: "status" | "alert"; key: Parameters<typeof text>[0] } | null>(null)
  let revision = 0
  let reading = false
  let copying = false
  let active = true

  const { sessionId, errorBinding } = subject
  const isCurrent = () => active && props.isCurrent()
  const report = createMemo(() => createRunDiagnostics(subject, subject.sessionId, getRuntimeConfig(), collectedAt, evidence()))
  const detail = () => report()?.diagnostic
  const preview = createMemo(() => {
    const value = report()
    return value ? serializeRunDiagnostics(value) : null
  })
  const canRead = !!sessionId && !!errorBinding && subject.failureKind === "generation-failed"
  const canExport = () => report() !== null && evidence().canonicalStatus !== "loading"
  const canExportCurrent = () => isCurrent() && canExport() && evidence().revision === revision

  onSettled(() => {
    const canRestoreSavedError = subject.localOperationId === null || subject.diagnosticId !== null
    if (canRead && canRestoreSavedError && detail()?.structured_details === "not_provided") void refresh()
    return () => { active = false }
  })

  const sourceLabel = () => {
    const status = evidence().canonicalStatus
    if (status === "changed") return "run_diagnostics_changed"
    if (status === "unavailable") return "run_diagnostics_read_failed"
    if (status === "loading") return "loading_4927a53b"
    if (detail()?.source === "canonical_read") return "run_diagnostics_canonical"
    return detail()?.source === "live_event" ? "run_diagnostics_live" : "run_diagnostics_legacy"
  }
  const attempts = () => {
    const value = detail()
    if (value?.attempt == null) return null
    return value.retry_mode === "until_cancelled" ? text("run_diagnostics_continuous_attempts", { count: value.attempt })
      : `${value.attempt} / ${value.attempt_limit}`
  }

  const save = () => {
    const value = report()
    if (!value || !canExportCurrent()) return
    try {
      downloadRunDiagnostics(value)
      setOutcome({ role: "status", key: "run_diagnostics_download_requested" })
    } catch {
      setOutcome({ role: "alert", key: "run_diagnostics_download_failed" })
    }
  }

  const copy = async () => {
    const value = preview()
    if (!value || copying || !canExportCurrent()) return
    const requestedRevision = revision
    copying = true
    setOutcome(null)
    try {
      await copyText(value)
      if (isCurrent() && revision === requestedRevision) setOutcome({ role: "status", key: "run_diagnostics_copied" })
    } catch {
      if (isCurrent() && revision === requestedRevision) setOutcome({ role: "alert", key: "run_diagnostics_copy_failed" })
    } finally {
      copying = false
    }
  }

  async function refresh() {
    if (!canRead || reading || !isCurrent()) return
    reading = true
    const replace = (next: Pick<DiagnosticEvidence, "diagnostic" | "canonicalStatus">) => {
      setEvidence({ ...next, source: "canonical_read", revision: ++revision })
    }
    replace({ diagnostic: null, canonicalStatus: "loading" })
    setOutcome(null)
    try {
      const response = await agentClient.getSession(sessionId)
      if (!isCurrent()) return
      const confirmed = inspectCanonicalDiagnostic(response.session, sessionId, errorBinding)
      replace({ diagnostic: confirmed.diagnostic, canonicalStatus: confirmed.status })
    } catch {
      if (isCurrent()) replace({ diagnostic: null, canonicalStatus: "unavailable" })
    } finally {
      reading = false
    }
  }

  return <ResponsiveDialog open onOpenChange={(open) => { if (!open) props.onClose() }}>
    <ResponsiveDialogContent class="gap-3 overflow-y-auto p-4 sm:max-w-lg sm:pb-4">
      <ResponsiveDialogTitle>{text("run_diagnostics_title")}</ResponsiveDialogTitle>
      <ResponsiveDialogDescription>{text("run_diagnostics_privacy")}</ResponsiveDialogDescription>
      <Show when={report()}>{(value) =>
        <dl class="grid grid-cols-2 gap-2 text-sm">
          <dt class="col-span-2 font-medium">{text("run_diagnostics_error")}</dt>
          <dd class="col-span-2 break-words">{value().error}</dd>
          <Show when={detail()?.diagnostic_id}>{(id) => <>
            <dt>{text("run_diagnostics_id")}</dt><dd class="break-all font-mono text-xs">{id()}</dd>
          </>}</Show>
          <Show when={detail()?.failure_stage}>{(stage) => <>
            <dt>{text("run_diagnostics_stage")}</dt><dd>{text(stageLabels[stage()])}</dd>
          </>}</Show>
          <Show when={detail()?.kind === "stream_timeout"}>
            <dt>{text("run_diagnostics_deadline")}</dt><dd>{detail()?.deadline_ms} ms</dd>
            <dt>{text("run_diagnostics_transport_gap")}</dt><dd>{detail()?.last_transport_ms_ago} ms</dd>
            <Show when={detail()?.last_activity}>{(activity) => <>
              <dt>{text("run_diagnostics_activity")}</dt><dd>{text(activityLabels[activity()])}</dd>
            </>}</Show>
            <dt>{text("run_diagnostics_semantic_gap")}</dt>
            <dd>{detail()?.semantic_output_started ? `${detail()?.last_semantic_ms_ago} ms` : text("run_diagnostics_output_not_started")}</dd>
            <dt>{text("run_diagnostics_retry_safety")}</dt>
            <dd>{text(detail()?.retry_safe ? "run_diagnostics_retry_safe" : "run_diagnostics_retry_unsafe")}</dd>
          </Show>
          <Show when={attempts()}>{(count) => <>
            <dt>{text("run_diagnostics_attempts")}</dt><dd>{count()}</dd>
          </>}</Show>
          <Show when={detail()?.retry_stop_reason}>{(reason) => <>
            <dt>{text("run_diagnostics_stop_reason")}</dt><dd>{text(stopLabels[reason()])}</dd>
          </>}</Show>
        </dl>
      }</Show>
      <p role={evidence().canonicalStatus === "changed" ? "alert" : "status"} class="text-xs text-muted-foreground">
        {text(sourceLabel())}
      </p>
      <Show when={preview()}>{(json) =>
        <pre aria-label={text("run_diagnostics_preview")} class="max-h-64 overflow-auto whitespace-pre-wrap break-all rounded border p-2 text-xs">{json()}</pre>
      }</Show>
      <Show when={outcome()}>{(feedback) =>
        <p role={feedback().role} class="text-sm">{text(feedback().key)}</p>
      }</Show>
      <div class="flex flex-wrap justify-end gap-2">
        <Button type="button" size="sm" variant="secondary" onClick={props.onClose}>{text("close_3fd47edc")}</Button>
        <Show when={canRead}>
          <Button type="button" size="sm" variant="outline" disabled={evidence().canonicalStatus === "loading"} onClick={() => void refresh()}>
            {text("run_diagnostics_read")}
          </Button>
        </Show>
        <Button type="button" size="sm" variant="outline" disabled={!canExport()} onClick={() => void copy()}>{text("run_diagnostics_copy")}</Button>
        <Button type="button" size="sm" disabled={!canExport()} onClick={save}>{text("run_diagnostics_download")}</Button>
      </div>
    </ResponsiveDialogContent>
  </ResponsiveDialog>
}
