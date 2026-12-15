import { LoaderCircle } from "@lucide/solid"
import { createEffect, For, onCleanup, Show } from "solid-js"
import { agentClient, type ModelReviewState } from "@services/chat/AgentService"
import { createObservableCell } from "../../chat/snapshots"
import { createUiText } from "../../shell/uiText"
import { Button } from "../../ui/button"

const kinds = {
  goal_missing: "model_review_goal",
  condition_lost: "model_review_condition",
  meaning_changed: "model_review_meaning",
  withdrawal_ignored: "model_review_withdrawal",
  completion_overstated: "model_review_completion",
} as const
const errors = {
  provider: "model_review_provider",
  invalid: "model_review_invalid",
  incomplete: "model_review_incomplete",
  timed_out: "model_review_timeout",
} as const

export function ModelReview(props: {
  chatRunning: boolean
  sessionId: string; revision: string; review: ModelReviewState; reload: () => void; reveal?: (id: string) => void
}) {
  const text = createUiText()
  // Admit one action synchronously, even before Solid flushes the disabled state.
  const action = createObservableCell<"ready" | "busy" | "failed">("ready")
  const busy = () => action.current === "busy"
  const failed = () => action.current === "failed"
  const running = () => props.review.status === "running"
  const visit = new AbortController()
  onCleanup(() => visit.abort())

  // Poll only liveness. Quotes must come from a fresh, version-checked history read.
  createEffect(() => running() && props.review.attempt, attempt => {
    if (!attempt) return
    const read = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    async function poll(id: string) {
      try {
        const active = await agentClient.summaryReviewRunning(props.sessionId, id, read.signal)
        if (read.signal.aborted || action.current !== "ready") return
        if (active) timer = setTimeout(() => void poll(id), 1500)
        else props.reload()
      } catch {
        if (!read.signal.aborted && action.current === "ready") action.current = "failed"
      }
    }
    timer = setTimeout(() => void poll(attempt), 1200)
    return () => {
      clearTimeout(timer)
      read.abort()
    }
  })

  async function act() {
    if (visit.signal.aborted || action.current !== "ready" || (props.chatRunning && !running())) return
    action.current = "busy"
    try {
      if (running()) {
        if (!props.review.attempt) throw new Error("Missing review attempt")
        await agentClient.cancelSummaryReview(props.sessionId, props.review.attempt)
      } else await agentClient.startSummaryReview(props.sessionId, props.revision, props.review)
      if (!visit.signal.aborted) props.reload()
    } catch {
      if (!visit.signal.aborted) action.current = "failed"
    }
  }

  const controls = () => <section data-model-review="" class="space-y-2 rounded-md border p-3">
    <div class="font-medium">{text("model_review_title")}</div>
    <div class="select-text">{props.review.provider} · {props.review.model}</div>
    <p class="text-muted-foreground">{text("model_review_scope", { count: props.review.sources })}</p>
    <Show when={props.review.partial}><p>{text("model_review_partial")}</p></Show>
    <div role="status" class="space-y-1">
      <Show when={failed()} fallback={<>
        <Show when={running() || busy()}>
          <div class="flex items-center gap-2">
            <LoaderCircle class="size-4 shrink-0 motion-safe:animate-spin" aria-hidden="true" />
            {text(busy() ? "model_review_updating" : "model_review_running")}
          </div>
        </Show>
        <Show when={props.review.reason}>{reason => <p>{text(errors[reason()])}</p>}</Show>
        <Show when={props.review.status === "cancelled"}>{text("model_review_cancelled")}</Show>
        <Show when={props.review.findings}>{items =>
          items().length ? text("model_review_flags", { count: items().length }) : text("model_review_clear")
        }</Show>
      </>}>{text("model_review_unknown")}</Show>
    </div>
    <For each={props.review.findings}>{item =>
      <div class="space-y-1 rounded bg-muted p-2">
        <div class="font-medium">{text(kinds[item.kind])}</div>
        <div class="text-muted-foreground">{text("model_review_original")}</div>
        <blockquote class="whitespace-pre-wrap select-text">{item.original}</blockquote>
        <div class="text-muted-foreground">{text("model_review_quote")}</div>
        <blockquote class="whitespace-pre-wrap select-text">{item.summary ?? text("model_review_absent")}</blockquote>
        <Show when={props.reveal}>
          <Button variant="ghost" size="sm" onClick={() => props.reveal?.(item.source)}>{text("summary_history_reveal")}</Button>
        </Show>
      </div>
    }</For>
    <Show when={!failed()} fallback={<Button variant="outline" size="sm" onClick={props.reload}>{text("refresh_aee88743")}</Button>}>
      <Button variant="outline" size="sm" disabled={busy()} onClick={() => void act()}>
        {text(running() ? "model_review_cancel" : props.review.status === "idle" ? "model_review_start" : "model_review_again")}
      </Button>
    </Show>
  </section>

  // Keep the attempt and pending receipts alive while chat runs. Only an
  // accepted running attempt may expose controls until history refreshes.
  const status = () => busy() ? text("model_review_updating") : failed() ? text("model_review_unknown")
    : props.review.status === "cancelled" ? text("model_review_cancelled") : null
  return <Show when={!props.chatRunning || running()} fallback={
    <Show when={status()}>{message => <p role="status">{message()}</p>}</Show>
  }>{controls()}</Show>
}
