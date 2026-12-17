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
  state_first: "context_state_first_label",
} satisfies Record<CompactionStrategy, Parameters<typeof uiText>[0]>

function compressionMessage(text: typeof uiText, feedback?: ContextCompressionFeedback | null): string | undefined {
  switch (feedback?.status) {
    case "running": {
      const step = feedback.progress
      if (!step) return text("context_compression_notice_running")
      return text(step.phase === "summarizing" ? "compact_status_summarizing" : "compact_status_merging",
        { part: step.part, total: step.total })
    }
    case "background": return text("compact_background")
    case "completed":
      if (feedback.awaitingUsage === true) return text("context_compression_notice_completed_waiting")
      if (feedback.awaitingUsage === false) return text("context_compression_notice_completed")
      return undefined
    case "failed":
      switch (feedback.reason) {
        case "candidate_plan": return text("context_compression_notice_failed_candidate")
        case "empty_summary": return text("context_compression_notice_empty_summary")
        case "postcondition": return text("context_compression_notice_failed_postcondition")
        case "background": return text("compact_background_failed")
        case "reasoning": return text("compact_reasoning_unsupported")
        case "deadline": return text("compact_timeout")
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
  onActivity?: (id: string | null) => void
  onRestart?: (id: string) => void
  restartReady?: boolean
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
    checkingExpired?: boolean
  }>()
  const [uncertainty, setUncertainty] = createSignal<{ visit: ReturnType<typeof visit>; failures: number }>()
  const currentObservation = () => {
    const read = observation()
    return read?.visit === visit() ? read : undefined
  }
  const status = () => currentObservation()?.status
  const confirmed = () => {
    const read = currentObservation()
    return read?.attemptId !== undefined && read.status.active === null && !read.status.last_attempt
      && read.status.applied?.id === read.attemptId
  }
  const streamRunning = () => props.feedback?.status === "running" || props.feedback?.status === "background"
  const [cancelState, setCancelState] = createSignal<{ id: string; failed: boolean }>()
  const [stopped, setStopped] = createSignal<string>()
  let watched: string | undefined
  const [decision, setDecision] = createSignal<{ visit: ReturnType<typeof visit>; id: string; uncertain: boolean }>()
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
      const feedback = untrack(() => props.feedback?.status)
      const ended = feedback === "failed" || feedback === "cancelled" || feedback === "skipped" || feedback === "deferred" || feedback === "completed"
      if (ended && !untrack(() => props.manualPending)) {
        setStopped(untrack(currentObservation)?.status.active?.id)
      } else if (awaitingAttempt || previousScope?.visit !== origin) setStopped(undefined)
      if (awaitingAttempt && !previousScope?.awaitingAttempt) {
        const read = untrack(currentObservation)
        if (read?.attemptId && !read.status.active) setObservation({ ...read, attemptId: undefined })
      }
      const sessionId = origin.id
      const controller = new AbortController()
      let timer: number | undefined
      let reading = false
      let consecutiveFailures = 0
      let checking = 0
      let shouldPoll = awaitingAttempt || Boolean(untrack(currentObservation)?.status.active)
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
          const attemptId = value.active?.id ?? value.last_attempt?.id ?? (savedDuringAttempt ? savedId : prior?.attemptId)
          // The first read may race the engine's final request-fit check.
          const pending = value.last_attempt?.recovery?.dispatch === "checking"
          if (!pending || prior?.attemptId !== attemptId) checking = 0
          const checkingExpired = pending && checking++ >= 4
          shouldPoll = awaitingAttempt || value.active !== null || (pending && !checkingExpired)
          const operation = value.active
          if (operation?.can_watch_recovery === true && operation.id !== watched && !operation.recovery
            && untrack(() => props.runActive) && document.visibilityState !== "hidden") {
            watched = operation.id
            // Subscribe only. This never approves either choice.
            void agentClient.respondToCompaction(sessionId, operation.id, "watch").catch(() => {})
          }
          consecutiveFailures = 0
          setObservation({ visit: origin, status: value, attemptId, checkingExpired })
          setUncertainty(undefined)
        } catch {
          if (current()) {
            consecutiveFailures += 1
            setUncertainty({ visit: origin, failures: consecutiveFailures })
          }
        } finally {
          reading = false
          const retryDiscovery = consecutiveFailures > 0 && consecutiveFailures <= 2
          if (current() && (shouldPoll || retryDiscovery)) {
            timer = window.setTimeout(refresh, consecutiveFailures >= 3 ? 10_000 : 2_000)
          }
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

  const streamEnded = () => {
    const status = props.feedback?.status
    return !props.manualPending && (status === "failed" || status === "cancelled" ||
      status === "skipped" || status === "deferred" || status === "completed")
  }
  // An old GET must not lock the composer indefinitely during an outage.
  // Keep polling in the background. A local POST owns its own busy state.
  const stale = () => !props.manualPending && !streamEnded() && status()?.active
    && uncertainty()?.visit === visit() && (uncertainty()?.failures ?? 0) >= 3
  const active = () => {
    const latest = status()?.active
    if (!latest || stale() || (streamEnded() && latest.id === stopped())) return null
    return latest
  }
  // Send the same foreground observation to the editor without feeding it
  // back as a local POST. A recovered attempt must release on its next idle GET.
  createEffect(() => active() && !active()?.background ? visit().id : null,
    id => { props.onActivity?.(id ?? null) })
  const uncertain = () => visit().id && uncertainty()?.visit === visit() && !confirmed()
    && (props.manualPending || active() || (!streamEnded() && streamRunning()))
  const observedFeedback = () => visit().id && (props.feedback?.status === "completed" || (streamRunning() && status())
    || (props.feedback?.status === "unconfirmed" && confirmed()))
    ? null : props.feedback
  const recovery = () => {
    if (uncertain() || stale() || props.manualPending || confirmed()) return
    if (active()) return active()?.recovery
    if (status()?.active || streamRunning() || props.feedback?.status === "completed" || props.feedback?.status === "cancelled") return
    const receipt = status()?.last_attempt?.recovery
    if (props.feedback?.status === "failed" && (props.feedback.reason === "deadline") !== (receipt?.reason === "deadline")) return
    return receipt
  }
  const offered = () => active() && recovery()?.dispatch === "awaiting_choice"
  const submitted = () => decision()?.visit === visit() && decision()?.id === active()?.id ? decision() : undefined
  // Solid batches signals within an event. Claim synchronously before
  // starting the POST so a second click cannot enqueue another decision.
  let claimed: { id: string; visit: ReturnType<typeof visit> } | undefined
  const choose = async (action: "continue" | "compress_less") => {
    const origin = visit()
    const id = active()?.id
    if (!id || !origin.id || submitted() || !offered() || (claimed?.visit === origin && claimed.id === id)) return
    if (action === "continue" ? !recovery()?.can_continue : !recovery()?.can_compress_less) return
    claimed = { visit: origin, id }
    setDecision({ visit: origin, id, uncertain: false })
    try {
      await agentClient.respondToCompaction(origin.id, id, action)
    } catch {
      // The response may have been lost after acceptance. Poll the current
      // attempt and never retry a decision or submit a new chat here.
      if (visit() === origin && active()?.id === id) setDecision({ visit: origin, id, uncertain: true })
    }
  }
  const recoveryText = () => {
    const info = recovery()
    if (!info) return
    if (offered() && submitted()) return text(submitted()?.uncertain ? "compact_recovery_unknown" : "compact_recovery_pending_ack")
    const reason = text(info.reason === "deadline" ? "compact_recovery_timeout"
      : info.reason === "retained_input" ? "compact_recovery_floor" : "compact_recovery_above")
    const next = info.dispatch === "continuing" ? text("compact_recovery_continued")
      : info.dispatch === "cannot_fit" ? text("compact_recovery_cannot_fit")
      : info.dispatch === "awaiting_choice" ? text("compact_recovery_pending")
      : info.dispatch === "checking" && !currentObservation()?.checkingExpired && uncertainty()?.visit !== visit()
        ? text("compact_recovery_checking") : text("compact_recovery_unconfirmed")
    return [reason, next, info.deferred && text("compact_recovery_deferred")].filter(Boolean).join(" ")
  }
  const spinning = () => !offered() && !confirmed() && (active() || props.manualPending || observedFeedback()?.status === "running")
  const cancelling = () => cancelState()?.id === active()?.id ? cancelState() : undefined
  const [restart, setRestart] = createSignal<{ visit: ReturnType<typeof visit>; id: string; until: number }>()
  // The cancellation POST acknowledges intent. Only the matching idle
  // readback may start one replacement, using the latest server settings.
  createEffect(() => {
    const next = restart()
    if (!next || next.visit !== visit() || !props.restartReady || props.manualPending || uncertainty()?.visit === visit()) return
    const observed = status()
    if (observed?.active || observed?.last_attempt?.id !== next.id || observed.last_attempt.outcome !== "cancelled") return
    return next
  }, next => {
    if (!next) return
    setRestart(undefined)
    if (next.visit.id && next.until > Date.now()) props.onRestart?.(next.visit.id)
  })
  const cancel = async (useLatest = false) => {
    const attempt = active()
    const origin = visit()
    const sessionId = origin.id
    if (!sessionId || !attempt?.cancellable || (cancelling() && !cancelling()?.failed)) return
    setCancelState({ id: attempt.id, failed: false })
    try {
      await agentClient.cancelSessionCompaction(sessionId, attempt.id)
      if (useLatest && visit() === origin) {
        setRestart({ visit: origin, id: attempt.id, until: Date.now() + 30_000 })
      }
    } catch {
      if (active()?.id === attempt.id) setCancelState({ id: attempt.id, failed: true })
    }
  }
  const message = () => {
    if (props.manualPending && confirmed()) return text("compact_status_saved_pending")
    if (stale()) return text("context_compression_notice_unconfirmed")
    if (uncertain()) return text("compact_status_checking")
    const result = recoveryText()
    if (result) return result
    if (confirmed() && status()?.applied?.compressed_less === true) return text("compact_recovery_saved")
    const current = active()
    if (current) {
      if (cancelling()) return text(cancelling()?.failed ? "compact_cancel_unconfirmed" : "compact_status_cancelling")
      const feedback = props.feedback
      const live = feedback?.status === "running" && !props.manualPending ? feedback.progress : undefined
      if (live && (current.phase === "preparing" || (current.phase === "summarizing" &&
        (live.phase === "merging" || (current.total === live.total && current.part < live.part))) ||
        (current.phase === "merging" && live.phase === "merging" && current.total === live.total && current.part < live.part))) {
        return progressMessage(text, { ...current, ...live })
      }
      return progressMessage(text, current)
    }
    if (props.manualPending) return text(visit().id ? "compact_status_preparing" : "compact_in_progress")
    const streamMessage = compressionMessage(text, observedFeedback())
    if (streamMessage || confirmed() || (streamRunning() && !status()?.last_attempt)) return streamMessage
    switch (status()?.last_attempt?.outcome) {
      case "failed": return text("context_compression_notice_failed")
      case "failed_checkpoint": return text("compact_save_failed")
      case "reasoning_unsupported": return text("compact_reasoning_unsupported")
      case "timed_out": return text("compact_timeout")
      case "cancelled": return text("context_compression_notice_cancelled")
      case "skipped": return text("context_compression_notice_skipped")
      case "background_failed": return text("compact_background_failed")
      default: return undefined
    }
  }
  const previous = () => message() || (readScope().awaitingAttempt && !confirmed()) ? undefined : status()?.applied
  const pendingStrategy = () => {
    const known = active()?.strategy ?? previous()?.strategy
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
    const ended = status()?.last_attempt
    if (ended && !active() && !props.manualPending && (!props.feedback ||
      (recovery() && (recovery()?.dispatch !== "checking" || currentObservation()?.checkingExpired)))) return JSON.stringify([visit().id, ended.id])
    const feedback = observedFeedback()
    if (stale() || uncertain() || spinning() || (feedback && feedback.status !== "completed")) return null
    // A confirmed exception has its own message, so it is never a
    // previous-strategy label. Dismiss it by the same durable event ID.
    const saved = confirmed() && status()?.applied?.compressed_less === true ? status()?.applied : previous()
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
            <div>{message()}<Show when={!offered() && active()}>{(attempt) =>
              <span aria-hidden="true"> · {text("compact_status_elapsed", {
                seconds: number().format(Math.floor(attempt().elapsed_ms / 1_000)),
              })}</span>}
            </Show></div>
          </Show>
          <Show when={recovery()}>{(info) => <>
            <Show when={offered() && !submitted()}>
              <div class="mt-2 flex flex-wrap gap-2">
                <Show when={info().can_continue}>
                  <Button type="button" size="sm" variant="outline" class="h-auto max-w-full whitespace-normal py-1.5 text-xs"
                    onClick={() => void choose("continue")}>{text("compact_recovery_continue")}</Button>
                </Show>
                <Show when={info().can_compress_less && info().projected_tokens != null}>
                  <Button type="button" size="sm" class="h-auto max-w-full whitespace-normal py-1.5 text-xs"
                    onClick={() => void choose("compress_less")}>{text("compact_recovery_less", {
                      tokens: number().format(info().projected_tokens!),
                    })}</Button>
                </Show>
              </div>
            </Show>
            <details class="mt-1">
              <summary class="cursor-pointer">{text("compact_recovery_details")}</summary>
              <div>{text("compact_recovery_counts", { input: number().format(info().verified_input_tokens ?? info().estimated_input_tokens),
                limit: number().format(info().input_limit), target: number().format(info().target_tokens) })}</div>
              <Show when={info().retained_tokens != null}><div>{text("compact_recovery_floor_count", {
                tokens: number().format(info().retained_tokens!),
              })}</div></Show>
              <Show when={info().projected_tokens != null}><div>{text("compact_recovery_after", {
                tokens: number().format(info().projected_tokens!),
              })}</div></Show>
              <Show when={!active() && info().elapsed_ms != null && !info().deferred}><div>{text("compact_status_elapsed", {
                seconds: number().format(info().elapsed_ms! / 1_000),
              })}</div></Show>
            </details>
          </>}</Show>
          <Show when={active()?.reused_parts}>{(count) =>
            <div>{text("compact_status_reused", { count: count() })}</div>}
          </Show>
          <Show when={active()?.background}><div>{text("compact_background")}</div></Show>
          <Show when={!offered() && active()?.strategy}>{(strategy) => <div>{text("compact_status_attempt_strategy", { strategy: text(strategyLabels[strategy()]) })}</div>}</Show>
          <Show when={previous()}>{(applied) => <div>{text("compact_status_applied", { strategy: text(strategyLabels[applied().strategy]) })}</div>}</Show>
          <Show when={pendingStrategy()}>{(strategy) => <div>
            {text("compact_status_pending_strategy", { strategy: text(strategyLabels[strategy()]) })}
            <Show when={props.onRestart && active()?.cancellable === true && active()?.phase !== "saving"}>
              <button type="button" class="ml-1 font-medium underline underline-offset-2"
                disabled={Boolean(cancelling() && !cancelling()?.failed)} onClick={() => void cancel(true)}>
                {text("compact_switch_retry")}
              </button>
            </Show>
          </div>}</Show>
        </div>
      </div>
      <Show when={active()?.cancellable === true && active()?.phase !== "saving"}>
        <Button type="button" variant="ghost" size="sm" class="-my-1 h-6 shrink-0 px-2 text-xs"
          disabled={Boolean(cancelling() && !cancelling()?.failed)} onClick={() => void cancel()}>
          {text("compact_status_cancel")}
        </Button>
      </Show>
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
