import { History } from "@lucide/solid"
import { createEffect, createSignal, For, Show } from "solid-js"
import { getBackendStorageScope } from "@services/api"
import { agentClient, type CompactionHistory, type HistoryChange, type ModelReviewState } from "@services/chat/AgentService"
import { appStore } from "@shared/store/appStore/state"
import { tokenBudgetRevision } from "@shared/store/appStore/slices/tokenBudgetSlice"
import { backendSupports, onBackendFeatures } from "@/lib/backendFeatures"
import { createExternalSnapshot, createObservableCell } from "../../chat/snapshots"
import { createUiLocale, createUiText } from "../../shell/uiText"
import { ModelReview } from "./ModelReview"
import { SemanticReview } from "./SemanticReview"
import { EarlierVersion, SummaryReview, VersionLabel } from "./SummaryReview"
import { Button } from "../../ui/button"

const strategies = {
  summary: "context_full_summary_label",
  message_summary: "context_message_summary_label",
  retrieval_window: "context_retrieval_window_label",
  state_first: "context_state_first_label",
} as const

type Props = { sessionId: string; running: boolean; onRevealSource?: (session: string, id: string) => void }

export function CompactionHistoryPanel(props: Props) {
  const text = createUiText()
  const enabled = createExternalSnapshot(onBackendFeatures, () => backendSupports("session_compaction_history"))
  const [open, setOpen] = createSignal(false)
  return <Show when={enabled()}>
    <details class="inspector-row min-w-0" data-summary-history="" onToggle={e => setOpen(e.currentTarget.open)}>
      <summary class="cursor-pointer select-none text-xs font-medium text-muted-foreground">
        <History class="size-4" aria-hidden="true" />{text("summary_history_title")}
      </summary>
      <Show when={open() && props.sessionId} keyed>
        {id => <HistoryBody sessionId={id} running={props.running} onRevealSource={props.onRevealSource} />}
      </Show>
    </details>
  </Show>
}

// A request can outlive the Inspector that issued it. A new visit must read
// history after the receipt, without repeating the write or retaining its data.
const reviewWrites = new Map<string, Promise<void>>()

function HistoryBody(props: Props) {
  const backend = getBackendStorageScope()
  const reviewKey = JSON.stringify([backend, props.sessionId])
  const reviewing = createObservableCell(false)
  const text = createUiText()
  const locale = createUiLocale()
  const [history, setHistory] = createSignal<CompactionHistory>()
  const [refresh, request] = createSignal(0)
  const [loading, setLoading] = createSignal(true)
  const [saving, setSaving] = createSignal(false)
  const [failed, setFailed] = createSignal(false)
  const [updated, setUpdated] = createSignal(false)
  const [confirm, setConfirm] = createSignal(false)
  const [unsaved, setUnsaved] = createSignal<string | null>(null)
  const [draft, setDraft] = createSignal<string | null>(null)
  const unavailable = () => loading() || saving() || failed()
  const locked = () => unavailable() || props.running || reviewing.current
  const date = (iso: string) => new Date(iso).toLocaleString(locale())
  const reload = () => {
    setConfirm(false)
    request(n => n + 1)
  }
  const refreshAfterFailure = () => {
    if (failed() && draft() !== null) {
      setUnsaved(draft())
      setDraft(null)
    }
    reload()
  }
  let visit: AbortSignal | undefined
  createEffect(refresh, () => {
    const read = new AbortController()
    visit = read.signal
    setLoading(true)
    setFailed(false)
    const load = async () => {
      const pending = reviewWrites.get(reviewKey)
      if (pending) await pending
      if (read.signal.aborted) return
      if (backend !== getBackendStorageScope()) throw new Error("Backend changed")
      return agentClient.getCompactionHistory(props.sessionId, read.signal)
    }
    void load().then(value => {
      if (!read.signal.aborted) setHistory(value)
    }).catch(() => {
      if (!read.signal.aborted) setFailed(true)
    }).finally(() => {
      if (!read.signal.aborted) setLoading(false)
    })
    return () => read.abort()
  })
  createEffect(() => props.running, (running, previous) => {
    if (!running && previous && draft() === null && !saving()) reload()
  })

  async function submitReview(review: ModelReviewState) {
    const snapshot = history()
    const scope = visit
    if (snapshot?.model_review !== review || !scope || scope.aborted || unavailable() || reviewing.current
      || backend !== getBackendStorageScope() || reviewWrites.has(reviewKey)) return
    const attempt = review.status === "running" ? review.attempt : null
    if (!attempt && (review.status === "running" || props.running)) return
    reviewing.current = true
    try {
      const write = attempt
        ? agentClient.cancelSummaryReview(props.sessionId, attempt)
        : agentClient.startSummaryReview(props.sessionId, snapshot.revision, review)
      reviewWrites.set(reviewKey, write)
      await write
      if (!scope.aborted) reload()
    } finally {
      reviewWrites.delete(reviewKey)
      reviewing.current = false
    }
  }

  async function submit(change: HistoryChange) {
    const snapshot = history()
    const scope = visit
    if (!snapshot || !scope || scope.aborted || locked() || !snapshot.capabilities[change.action]) return
    const id = props.sessionId
    const before = tokenBudgetRevision(appStore.getState, id)
    setSaving(true)
    setUpdated(false)
    try {
      await agentClient.changeCompactionHistory(props.sessionId, snapshot.revision, change)
      if (scope.aborted) return
      const after = tokenBudgetRevision(appStore.getState, id)
      if (before.usage === after.usage) appStore.getState().clearTokenUsageValue(id)
      if (before.truncation === after.truncation) appStore.getState().clearTruncationInfo(id)
      // Composer and Inspector fall back to the loaded snapshot. Mirror only
      // live values that survived the revision checks, without a metadata PATCH.
      appStore.setState(state => ({
        chats: state.chats.map(chat => chat.id !== id ? chat : {
          ...chat,
          config: {
            ...chat.config,
            tokenUsage: state.tokenUsages[id],
            truncationOccurred: state.truncationOccurred[id],
            segmentsRemoved: state.segmentsRemoved[id],
          },
        }),
      }))
      if (change.action === "edit") setUnsaved(null)
      setDraft(null)
      setUpdated(true)
      reload()
    } catch {
      if (!scope.aborted) setFailed(true)
    } finally {
      if (!scope.aborted) setSaving(false)
    }
  }

  return <div class="mt-3 space-y-3 text-xs [overflow-wrap:anywhere]">
    <div class="flex items-center justify-between gap-2">
      <span role="status" class="text-muted-foreground">
        {saving() ? text("summary_history_working") : loading() ? text("loading_4927a53b")
          : failed() ? text("summary_history_failed") : updated() ? text("summary_history_changed") : ""}
      </span>
      <Button variant="outline" size="sm" disabled={loading() || saving() || reviewing.current || (draft() !== null && !failed())} onClick={refreshAfterFailure}>{text("refresh_aee88743")}</Button>
    </div>
    <Show when={unsaved() && draft() === null}>
      <div class="space-y-1 rounded border p-2">
        <p>{text("summary_history_unsaved")}</p>
        <p class="max-h-36 overflow-auto whitespace-pre-wrap select-text">{unsaved()}</p>
        <Button variant="outline" size="sm" onClick={() => setUnsaved(null)}>{text("cancel_2cd0f3be")}</Button>
      </div>
    </Show>
    <Show when={history()}>{data => <>
      <Show when={data().current}>{current => (
        <div class="space-y-2">
          <VersionLabel info={current().info} />
          <div class="text-muted-foreground">{date(current().updated_at)} · {current().tokens} tokens</div>
          <Show when={draft() !== null} fallback={<>
            <p class="max-h-48 overflow-auto whitespace-pre-wrap select-text">{current().content}</p>
            <Show when={!loading() && !failed() && data().review}>{review =>
              <SemanticReview report={review()} content={current().content} disabled={saving()}
                reveal={props.onRevealSource ? id => props.onRevealSource?.(props.sessionId, id) : undefined} />
            }</Show>
            <Show when={!unavailable() && data().model_review} keyed>{review =>
              <ModelReview sessionId={props.sessionId} chatRunning={props.running} busy={reviewing.current}
                review={review} submit={() => submitReview(review)} reload={reload}
                reveal={props.onRevealSource ? id => props.onRevealSource?.(props.sessionId, id) : undefined} />
            }</Show>
            <Show when={data().capabilities.edit}>
              <Button size="sm" variant="outline" disabled={locked()} onClick={() => setDraft(unsaved() ?? current().content)}>{text("summary_history_edit")}</Button>
            </Show>
          </>}>
            <textarea class="min-h-32 w-full rounded-md border bg-background p-2 text-sm" aria-label={text("summary_history_edit")}
              value={draft() ?? ""} disabled={saving()} onInput={e => setDraft(e.currentTarget.value)} />
            <div class="flex gap-2">
              <Button size="sm" disabled={locked() || !draft()?.trim() || draft()?.trim() === current().content.trim()}
                onClick={() => void submit({ action: "edit", content: draft() ?? "" })}>{text("save_a3030bf8")}</Button>
              <Button size="sm" variant="outline" disabled={saving()} onClick={() => setDraft(null)}>{text("cancel_2cd0f3be")}</Button>
            </div>
          </Show>
        </div>
      )}</Show>
      <Show when={draft() === null}>
        <Show when={data().versions.length > 0 && data().current}>{current =>
          <details><summary class="cursor-pointer">{text("summary_history_earlier")}</summary>
            <For each={data().versions}>{item => <EarlierVersion item={item} current={current()} locked={locked()}
              restore={data().capabilities.restore ? () => void submit({ action: "restore", version: item.version }) : undefined} />
            }</For>
          </details>
        }</Show>
        <Show when={!data().events.length}><p>{text("summary_history_empty")}</p></Show>
        <For each={data().events} keyed={event => event.id}>{(event, index) => (
          <details class="border-t pt-2" open={index() === 0}>
            <summary class="cursor-pointer font-medium">{text(strategies[event().strategy])} · {date(event().created_at)}</summary>
            <div class="my-2 text-muted-foreground">{text("summary_history_stats", {
              count: event().messages, input: event().source_tokens, output: event().summary_tokens, time: event().latency_ms,
            })}</div>
            <SummaryReview event={event()} disabled={saving() || loading() || failed()}
              reveal={props.onRevealSource ? id => props.onRevealSource?.(props.sessionId, id) : undefined} />
            <Show when={event().first} fallback={<p>{text("summary_history_stats_only")}</p>}>
              <For each={event().parts}>{(part, number) => (
                <div class="my-1 space-y-1 rounded bg-muted p-2">
                  <div>{text("summary_history_part", { number: number() + 1 })} · {text(part.reused ? "summary_history_reused" : "summary_history_generated")} · {part.tokens} tokens</div>
                  <code class="block select-text text-muted-foreground">{part.first} → {part.last}</code>
                  <Show when={index() === 0 && data().capabilities.rebuild}>
                    <Button size="sm" variant="outline" disabled={locked()} onClick={() => void submit({ action: "rebuild", key: part.key })}>{text("summary_history_retry")}</Button>
                  </Show>
                </div>
              )}</For>
              <details class="mt-2">
                <summary class="cursor-pointer">{text("summary_history_sources")}</summary>
                <code class="block select-text text-muted-foreground">{event().first} → {event().last}</code>
                <Show when={event().strategy === "retrieval_window"}><p>{text("summary_history_preview")}</p></Show>
                <For each={data().sources.filter(source => source.event === event().id)}>{source => (
                  <div class="mt-2 space-y-1">
                    <span class="text-muted-foreground">{text(source.role === "user" ? "user_0d0e1a86" : "assistant_e5ce5f6d")} · {source.id}</span>
                    <p class="whitespace-pre-wrap select-text">{source.preview}{source.truncated ? "…" : ""}</p>
                    <Show when={props.onRevealSource}>
                      <Button size="sm" variant="ghost" disabled={saving() || loading() || failed()}
                        onClick={() => props.onRevealSource?.(props.sessionId, source.id)}>{text("summary_history_reveal")}</Button>
                    </Show>
                    <Show when={data().capabilities.pin && source.can_pin && source.role === "user"}>
                      <Button size="sm" variant="outline" disabled={locked()} onClick={() => void submit({ action: "pin", source: source.id, pinned: !source.pinned })}>
                        {text(source.pinned ? "summary_history_unpin" : "summary_history_pin")}
                      </Button>
                    </Show>
                  </div>
                )}</For>
              </details>
            </Show>
          </details>
        )}</For>
        <Show when={data().capabilities.reopen}>
          <Show when={confirm()} fallback={<Button size="sm" variant="outline" disabled={locked()} onClick={() => setConfirm(true)}>{text("summary_history_reopen")}</Button>}>
            <p>{text("summary_history_confirm")}</p>
            <div class="flex flex-wrap gap-2">
              <Button size="sm" disabled={locked()} onClick={() => void submit({ action: "reopen" })}>{text("summary_history_proceed")}</Button>
              <Button size="sm" variant="outline" disabled={saving()} onClick={() => setConfirm(false)}>{text("cancel_2cd0f3be")}</Button>
            </div>
          </Show>
        </Show>
      </Show>
    </>}</Show>
  </div>
}
