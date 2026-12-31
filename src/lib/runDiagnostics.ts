import { decodeRunDiagnostic, generatedDiagnosticError, type PublicRunDiagnostic } from "@services/chat/runDiagnostic"
import { uiText } from "@shared/i18n/text"
import { isDiagnosticId, type RunDiagnosticsSubject } from "./runDiagnosticId"
import { describeRunFailure, runFailureHttpStatus } from "./runFailureGuidance"

const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const version = /^(?:0|[1-9][0-9]{0,3})\.[0-9]{1,2}\.[0-9]{1,3}(?:-[A-Za-z0-9][A-Za-z0-9.-]{0,63})?$/
const revision = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
const checked = (value: unknown, pattern: RegExp): string | null =>
  typeof value === "string" && pattern.test(value) ? value : null

export type DiagnosticEvidence = Readonly<{
  diagnostic: Readonly<PublicRunDiagnostic> | null
  source: "live_event" | "canonical_read"
  canonicalStatus: "not_checked" | "loading" | "confirmed" | "not_provided" | "unavailable" | "changed"
}>

function summarizeError(subject: RunDiagnosticsSubject, detail: PublicRunDiagnostic | null): string {
  if (detail) return generatedDiagnosticError(detail)
  const binding = typeof subject.errorBinding === "string" ? subject.errorBinding : ""
  const status = runFailureHttpStatus(binding)
  const message = describeRunFailure(binding)?.title ?? uiText(subject.failureKind === "submission-unconfirmed"
    ? "sending_is_unconfirmed_your_content_is_preserved_4f66238c"
    : "message_sent_but_generation_was_interrupted_62a4d83d")
  return status === null ? message : `${message} (HTTP ${status})`
}

/** Build from explicit safe primitives. Never spread a runtime/error/config object. */
export function createRunDiagnostics(
  subject: RunDiagnosticsSubject,
  expectedSessionId: string | null,
  runtime: unknown,
  collectedAt = new Date().toISOString(),
  evidence?: DiagnosticEvidence,
) {
  if (subject.sessionId !== expectedSessionId) return null
  if (subject.failureKind !== "generation-failed" && subject.failureKind !== "submission-unconfirmed") return null
  const artifact = record(record(runtime).artifact)
  const hostKind = record(record(runtime).host).kind
  if (evidence?.canonicalStatus === "changed") return null
  const value = evidence === undefined ? subject.liveDiagnostic : evidence.diagnostic
  const detail = subject.sessionId !== null && typeof subject.errorBinding === "string"
    ? decodeRunDiagnostic(value, subject.sessionId, subject.errorBinding) : null
  const diagnosticId = detail?.diagnostic_id ?? (isDiagnosticId(subject.diagnosticId) ? subject.diagnosticId : null)
  const timeout = detail?.kind === "stream_timeout" ? detail : null
  const request = detail?.kind === "stream_timeout" ? null : detail
  const timestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(collectedAt)
    && Number.isFinite(Date.parse(collectedAt)) ? collectedAt : null
  return Object.freeze({
    schema_version: 1 as const,
    collected_at: timestamp,
    error: summarizeError(subject, detail),
    frontend: Object.freeze({
      package_name: "@bigduu/lotus-next" as const,
      version: checked(artifact.version, version),
      source_revision: checked(artifact.revision, revision),
      host_kind: hostKind === "browser" || hostKind === "bamboo-embedded" || hostKind === "bodhi-desktop" ? hostKind : null,
    }),
    context: Object.freeze({
      session_id: subject.sessionId === "bamboo-default-supervisor" ? subject.sessionId : checked(subject.sessionId, uuid),
      client_operation_id: Number.isSafeInteger(subject.localOperationId) && subject.localOperationId !== null && subject.localOperationId >= 0
        ? subject.localOperationId : null,
      failure_kind: subject.failureKind,
    }),
    diagnostic: Object.freeze({
      diagnostic_id: diagnosticId,
      source: detail ? evidence?.source ?? "live_event" : diagnosticId ? "legacy_terminal_error_marker" : "not_provided",
      structured_details: detail ? "provided" : "not_provided",
      canonical_status: evidence?.canonicalStatus ?? "not_checked",
      kind: timeout?.kind ?? null,
      request_id: request?.request_id ?? null,
      error_id: detail?.error_id ?? null,
      observed_at: detail?.observed_at ?? null,
      provider: detail?.provider ?? null,
      model: timeout?.model ?? null,
      session_hash: detail?.session_hash ?? null,
      // Runtime correlation is distinct from the Host activation/backendRunId.
      runtime_run_id: detail?.run_id ?? null,
      backend_run_id: null,
      failure_stage: detail?.phase ?? null,
      retry_mode: request?.retry_mode ?? null,
      attempt: request?.attempt ?? null,
      attempt_limit: request?.attempt_limit ?? null,
      status: request?.status ?? null,
      attempt_timeout_ms: request?.attempt_timeout_ms ?? null,
      total_budget_ms: request?.total_budget_ms ?? null,
      attempt_elapsed_ms: request?.attempt_elapsed_ms ?? null,
      total_elapsed_ms: request?.total_elapsed_ms ?? null,
      remaining_budget_ms: request?.remaining_budget_ms ?? null,
      retry_delay_ms: detail?.retry_delay_ms ?? null,
      retry_stop_reason: request?.stop_reason ?? null,
      upstream_outcome: request?.upstream_outcome ?? null,
      deadline_ms: timeout?.deadline_ms ?? null,
      last_transport_ms_ago: timeout?.last_transport_ms_ago ?? null,
      last_activity: timeout?.last_activity ?? null,
      last_semantic_ms_ago: timeout?.last_semantic_ms_ago ?? null,
      semantic_output_started: timeout?.semantic_output_started ?? null,
      retry_safe: timeout?.retry_safe ?? null,
      last_http_status: timeout?.last_http_status ?? null,
    }),
  })
}

export type RunDiagnosticsReport = NonNullable<ReturnType<typeof createRunDiagnostics>>

/** Use the same JSON for preview, clipboard and download, omitting unavailable fields. */
export function serializeRunDiagnostics(report: RunDiagnosticsReport): string {
  return JSON.stringify(report, (_key, value: unknown) => value === null ? undefined : value, 2) + "\n"
}

/** Called only after the user reviewed this newly constructed allowlist report. */
export function downloadRunDiagnostics(report: RunDiagnosticsReport): void {
  const blob = new Blob([serializeRunDiagnostics(report)], { type: "application/json" })
  const url = URL.createObjectURL(blob)
  const link = document.createElement("a")
  try {
    link.href = url
    link.download = "bamboo-run-diagnostics.json"
    document.body.appendChild(link)
    link.click()
  } finally {
    link.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 0)
  }
}
