import { LoaderCircle, X } from "@lucide/solid"
import { createEffect, createMemo, createSignal, Show, untrack } from "solid-js"
import { uiText } from "@shared/i18n/text"
import { backendSupports, onBackendFeatures } from "@/lib/backendFeatures"
import type { ContextCompressionFeedback } from "@/lib/contextCompression"
import { getBackendStorageScope } from "@services/api"
import { agentClient, type ActiveCompaction, type CompactionStrategy, type SessionCompactionStatus } from "@services/chat/AgentService"
import { createUiLocale } from "../../shell/uiText"
import { Button } from "../../ui/button"
import { createExternalSnapshot } from "../snapshots"

const completionNoticeMs = 8_000
const dismissedResultLimit = 32
type CompletedResult = string | { sessionId: string | null }

function readDismissedResults(key: string): ReadonlySet<CompletedResult> {
  try {
    const saved: unknown = JSON.parse(sessionStorage.getItem(key) ?? "[]")
    if (Array.isArray(saved)) {
      return new Set(saved.slice(-dismissedResultLimit).filter((entry): entry is string =>
        typeof entry === "string" && entry.length <= 1_024))
    }
  } catch { /* storage is optional for this notice */ }
  return new Set()
}

const strategyLabels = {
  summary: "context_full_summary_label",
  message_summary: "context_message_summary_label",
  retrieval_window: "context_retrieval_window_label",
} satisfies Record<CompactionStrategy, Parameters<typeof uiText>[0]>

function compressionMessage(text: typeof uiText, feedback?: ContextCompressionFeedback | null): string | undefined {
  switch (feedback?.status) {
    case "running": return text("context_compression_notice_running")
    case "completed":
      if (feedback.awaitingUsage === true) return text("context_compression_notice_completed_waiting")
      if (feedback.awaitingUsage === false) return text("context_compression_notice_completed")
      return undefined
    case "failed":
      switch (feedback.reason) {
        case "candidate_plan": return text("context_compression_notice_failed_candidate")
        case "empty_summary": return text("context_compression_notice_empty_summary")
        case "postcondition": return text("context_compression_notice_failed_postcondition")
        case "other": return text("context_compression_notice_failed")
        default: return undefined
      }
    case "deferred":
      switch (feedback.reason) {
        case "tool_protocol": return text("context_compression_notice_deferred_tool")
        case "other": return text("context_compression_notice_deferred")
        default: return undefined
      }
    case "skipped":
      switch (feedback.reason) {
        case "no_model": return text("context_compression_notice_skipped_no_model")
        case "other": return text("context_compression_notice_skipped")
        default: return undefined
      }
    case "cancelled": return text("context_compression_notice_cancelled")
    case "unconfirmed": return text("context_compression_notice_unconfirmed")
    default: return undefined
  }
}

function progressMessage(text: typeof uiText, active: ActiveCompaction) {
  switch (active.phase) {
    case "preparing": return text("compact_status_preparing")
    case "summarizing": return text("compact_status_summarizing", { part: active.part, total: active.total })
    case "merging": return text("compact_status_merging", { part: active.part, total: active.total })
    case "validating": return text("compact_status_validating")
    case "saving": return text("compact_status_saving")
  }
}

export function ContextCompressionNotice(props: {
  feedback?: ContextCompressionFeedback | null
  sessionId?: string | null
  manualPending?: boolean
  runActive?: boolean
}) {
  const locale = createUiLocale()
  const text: typeof uiText = (key, values) => uiText(key, { ...values, lng: locale() })
  const supported = createExternalSnapshot(onBackendFeatures, () => backendSupports("session_compaction_status"))
  const visit = createMemo(() => ({ id: supported() ? props.sessionId : null }), {
    equals: (previous, next) => previous?.id === next.id,
  })
  const [observation, setObservation] = createSignal<{
    visit: ReturnType<typeof visit>
    status: SessionCompactionStatus
    attemptId?: string
  }>()
  const [uncertainty, setUncertainty] = createSignal<ReturnType<typeof visit>>()
  const currentObservation = () => {
    const read = observation()
    return read?.visit === visit() ? read : undefined
  }
  const status = () => currentObservation()?.status
  const confirmed = () => {
    const read = currentObservation()
    return read?.attemptId !== undefined && read.status.active === null
      && read.status.applied?.id === read.attemptId
  }
  const streamRunning = () => props.feedback?.status === "running"
  const readScope = createMemo(() => ({
    visit: visit(),
    awaitingAttempt: props.manualPending === true || (props.runActive === true && streamRunning()),
    feedbackStatus: props.feedback?.status ?? null,
  }), {
    equals: (previous, next) => previous?.visit === next.visit
      && previous.awaitingAttempt === next.awaitingAttempt
      && previous.feedbackStatus === next.feedbackStatus,
  })

  // An advertised endpoint is authoritative for operation progress and saved
  // strategies. Scope discovery, focus refresh and asynchronous polls to
  // this exact session visit, even if the user switches away and back.
  createEffect(readScope,
    ({ visit: origin, awaitingAttempt }, previousScope) => {
      if (!origin.id) return
      if (awaitingAttempt && !previousScope?.awaitingAttempt) {
        const read = untrack(currentObservation)
        if (read?.attemptId && !read.status.active) setObservation({ ...read, attemptId: undefined })
      }
      const sessionId = origin.id
      const controller = new AbortController()
      let timer: number | undefined
      let reading = false
      let consecutiveFailures = 0
      let shouldPoll = awaitingAttempt
      const current = () => !controller.signal.aborted && untrack(visit) === origin

      async function refresh() {
        if (reading || !current()) return
        window.clearTimeout(timer)
        reading = true
        try {
          const value = await agentClient.getSessionCompactionStatus(sessionId, controller.signal)
          if (!current()) return
          const prior = untrack(currentObservation)
          const savedId = value.applied?.id
          const savedDuringAttempt = awaitingAttempt && prior && savedId !== prior.status.applied?.id
          const attemptId = value.active?.id ?? (savedDuringAttempt ? savedId : prior?.attemptId)
          shouldPoll = value.active !== null || (awaitingAttempt && (!savedId || savedId !== attemptId))
          consecutiveFailures = 0
          setObservation({ visit: origin, status: value, attemptId })
          setUncertainty(undefined)
        } catch {
          if (current()) {
            consecutiveFailures += 1
            setUncertainty(origin)
          }
        } finally {
          reading = false
          const retryDiscovery = consecutiveFailures > 0 && consecutiveFailures <= 2
          if (current() && (shouldPoll || retryDiscovery)) timer = window.setTimeout(refresh, 2_000)
        }
      }

      void refresh()
      window.addEventListener("focus", refresh)
      return () => {
        controller.abort()
        window.clearTimeout(timer)
        window.removeEventListener("focus", refresh)
      }
    })

  const uncertain = () => visit().id && uncertainty() === visit()
    && (props.manualPending || status()?.active
      || (!confirmed() && (streamRunning() || props.feedback?.status === "completed")))
  const active = () => uncertain() ? null : status()?.active
  const observedFeedback = () => visit().id && (props.feedback?.status === "completed" || (streamRunning() && status())
    || (props.feedback?.status === "unconfirmed" && confirmed()))
    ? null : props.feedback
  const spinning = () => !uncertain() && (active() || props.manualPending || observedFeedback()?.status === "running")
  const message = () => {
    if (uncertain()) return text("context_compression_notice_unconfirmed")
    const current = active()
    if (current) return progressMessage(text, current)
    if (props.manualPending) return text(visit().id ? "compact_status_preparing" : "compact_in_progress")
    return compressionMessage(text, observedFeedback())
  }
  const previous = () => message() || (readScope().awaitingAttempt && !confirmed()) ? undefined : status()?.applied
  const pendingStrategy = () => {
    const known = previous()?.strategy
    const configured = status()?.configured_strategy
    return known && configured && configured !== known ? configured : undefined
  }
  const number = createMemo(() => new Intl.NumberFormat(locale(), { maximumFractionDigits: 1 }))
  const streamCompletion = createMemo(() => {
    const feedback = observedFeedback()
    return feedback?.status === "completed" && typeof feedback.awaitingUsage === "boolean"
      ? { sessionId: props.sessionId ?? null } : null
  }, { equals: (previous, next) => previous === next || Boolean(previous && next && previous.sessionId === next.sessionId) })
  const completedResult = createMemo<CompletedResult | null>(() => {
    const feedback = observedFeedback()
    if (uncertain() || spinning() || (feedback && feedback.status !== "completed")) return null
    const saved = previous()
    return saved ? JSON.stringify([visit().id, saved.id]) : streamCompletion()
  })
  const storageKey = `lotus-next.compression-notice-dismissed.v1.${encodeURIComponent(getBackendStorageScope())}`
  const [dismissed, setDismissed] = createSignal(readDismissedResults(storageKey))
  const dismissibleResult = () => {
    const result = completedResult()
    return result !== null && !dismissed().has(result) ? result : null
  }
  const dismiss = (result: CompletedResult) => {
    const next = new Set([...untrack(dismissed), result].slice(-dismissedResultLimit))
    setDismissed(next)
    if (typeof result === "string") {
      try {
        sessionStorage.setItem(storageKey, JSON.stringify([...next].filter((entry) => typeof entry === "string")))
      } catch { /* keep this dismissal for the current view */ }
    }
  }
  createEffect(dismissibleResult, (result) => {
    if (result === null) return
    const timer = window.setTimeout(() => dismiss(result), completionNoticeMs)
    return () => window.clearTimeout(timer)
  })

  return <Show when={(message() || previous()) && (completedResult() === null || dismissibleResult() !== null)}>
    <div class="flex min-w-0 items-start gap-2 rounded-md border bg-muted/40 px-3 py-2 text-xs text-muted-foreground"
      data-testid="context-compression-notice">
      <div role="status" aria-live="polite" aria-atomic="true" class="flex min-w-0 flex-1 items-start gap-2">
        <Show when={message() && spinning()}>
          <LoaderCircle aria-hidden="true" class="mt-0.5 size-3.5 shrink-0 motion-safe:animate-spin" />
        </Show>
        <div class="min-w-0 break-words">
          <Show when={message()}>
            <div>{message()}<Show when={active()}>{(attempt) =>
              <span aria-hidden="true"> · {text("compact_status_elapsed", {
                seconds: number().format(Math.floor(attempt().elapsed_ms / 1_000)),
              })}</span>}
            </Show></div>
          </Show>
          <Show when={active()?.strategy}>{(strategy) => <div>{text("compact_status_attempt_strategy", { strategy: text(strategyLabels[strategy()]) })}</div>}</Show>
          <Show when={previous()}>{(applied) => <div>{text("compact_status_applied", { strategy: text(strategyLabels[applied().strategy]) })}</div>}</Show>
          <Show when={pendingStrategy()}>{(strategy) => <div>{text("compact_status_pending_strategy", { strategy: text(strategyLabels[strategy()]) })}</div>}</Show>
        </div>
      </div>
      <Show when={dismissibleResult()}>{(result) =>
        <Button type="button" variant="ghost" size="icon" class="-my-1 -mr-1 size-6"
          aria-label={text("context_compression_notice_dismiss")} title={text("context_compression_notice_dismiss")}
          onClick={() => dismiss(result())}>
          <X aria-hidden="true" class="size-3.5" />
        </Button>}
      </Show>
    </div>
  </Show>
}
