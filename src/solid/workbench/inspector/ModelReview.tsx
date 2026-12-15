import { LoaderCircle } from "@lucide/solid"
import { createEffect, createSignal, For, onCleanup, Show } from "solid-js"
import { agentClient, type ModelReviewState } from "@services/chat/AgentService"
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
  busy: boolean
  submit: () => Promise<void>
  sessionId: string; review: ModelReviewState; reload: () => void; reveal?: (id: string) => void
}) {
  const text = createUiText()
  const [failed, setFailed] = createSignal(false)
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
        if (read.signal.aborted || props.busy) return
        if (active) timer = setTimeout(() => void poll(id), 1500)
        else props.reload()
      } catch {
        if (!read.signal.aborted && !props.busy) setFailed(true)
      }
    }
    timer = setTimeout(() => void poll(attempt), 1200)
    return () => {
      clearTimeout(timer)
      read.abort()
    }
  })

  async function act() {
    if (visit.signal.aborted || props.busy || failed()) return
    try {
      await props.submit()
    } catch {
      if (!visit.signal.aborted) setFailed(true)
    }
  }

  const findings = () => !failed() && !props.busy ? props.review.findings : undefined
  const controls = () => <section data-model-review="" class="space-y-2 rounded-md border p-3">
    <div class="font-medium">{text("model_review_title")}</div>
    <div class="select-text">{props.review.provider} · {props.review.model}</div>
    <p class="text-muted-foreground">{text("model_review_scope", { count: props.review.sources })}</p>
    <Show when={props.review.partial}><p>{text("model_review_partial")}</p></Show>
    <div role="status" class="space-y-1">
      <Show when={failed()} fallback={<>
        <Show when={running() || props.busy}>
          <div class="flex items-center gap-2">
            <LoaderCircle class="size-4 shrink-0 motion-safe:animate-spin" aria-hidden="true" />
            {text(props.busy ? "model_review_updating" : "model_review_running")}
          </div>
        </Show>
        <Show when={props.review.reason}>{reason => <p>{text(errors[reason()])}</p>}</Show>
        <Show when={props.review.status === "cancelled"}>{text("model_review_cancelled")}</Show>
        <Show when={findings()}>{items =>
          items().length ? text("model_review_flags", { count: items().length }) : text("model_review_clear")
        }</Show>
      </>}>{text("model_review_unknown")}</Show>
    </div>
    <For each={findings()}>{item =>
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
      <Button variant="outline" size="sm" disabled={props.busy} onClick={() => void act()}>
        {text(running() ? "model_review_cancel" : props.review.status === "idle" ? "model_review_start" : "model_review_again")}
      </Button>
    </Show>
  </section>

  // Keep the attempt and pending receipts alive while chat runs. Only an
  // accepted running attempt may expose controls until history refreshes.
  const status = () => props.busy ? text("model_review_updating") : failed() ? text("model_review_unknown")
    : props.review.status === "cancelled" ? text("model_review_cancelled") : null
  return <Show when={!props.chatRunning || running()} fallback={
    <Show when={status()}>{message => <p role="status">{message()}</p>}</Show>
  }>{controls()}</Show>
}
