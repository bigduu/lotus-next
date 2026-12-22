import { createSignal, For, onCleanup, onSettled, Show } from "solid-js"
import { getBackendStorageScope } from "@services/api"
import {
  agentClient, HISTORY_PAGE_SIZE, SOURCE_PAGE_SIZE, type CompactionHistory, type HistoryChange,
} from "@services/chat/AgentService"
import { createObservableCell } from "../../chat/snapshots"
import { createUiLocale, createUiText } from "../../shell/uiText"
import { Button } from "../../ui/button"
import { SummaryReview } from "./SummaryReview"

const strategies = {
  summary: "context_full_summary_label",
  message_summary: "context_message_summary_label",
  retrieval_window: "context_retrieval_window_label",
  state_first: "context_state_first_label",
} as const

type Props = {
  history: CompactionHistory
  backend: string
  locked: boolean
  saving: boolean
  submit: (action: HistoryChange) => Promise<void>
  onRevealSource?: (session: string, id: string) => void
}

type Page<T> = { rows: T[]; next: string | null }

// Each list lives for one history snapshot. Older servers return a single
// window with inline excerpts, which we reveal locally in the same batches.
function createPages<T extends { id: string }>(
  backend: string, initial: T[], size: number, cursor: string | null | undefined,
  read: (signal: AbortSignal, cursor?: string) => Promise<Page<T>>,
) {
  const [rows, setRows] = createSignal(initial.slice(0, size))
  const [next, setNext] = createSignal(cursor)
  const pending = createObservableCell(false)
  const [failed, setFailed] = createSignal(false)
  const lifetime = new AbortController()
  onCleanup(() => lifetime.abort())
  const more = () => rows().length < initial.length || next() != null
  async function load() {
    if (pending.current || lifetime.signal.aborted) return
    if (rows().length < initial.length) {
      setRows(initial.slice(0, rows().length + size))
      return
    }
    pending.current = true
    setFailed(false)
    try {
      if (backend !== getBackendStorageScope()) throw new Error("Backend changed")
      const page = await read(lifetime.signal, next() ?? undefined)
      if (lifetime.signal.aborted) return
      const seen = new Set(rows().map(row => row.id))
      if (backend !== getBackendStorageScope() || page.rows.some(row => seen.has(row.id))) {
        throw new Error("Invalid history continuation")
      }
      setRows([...rows(), ...page.rows])
      setNext(page.next)
    } catch {
      if (!lifetime.signal.aborted) setFailed(true)
    } finally {
      if (!lifetime.signal.aborted) pending.current = false
    }
  }
  return { rows, pending: () => pending.current, failed, more, load }
}

function LoadMore(props: {
  pages: ReturnType<typeof createPages>
  label: "summary_history_older" | "summary_history_more_sources"
  disabled: boolean
}) {
  const text = createUiText()
  return <Show when={props.pages.more() || props.pages.pending() || props.pages.failed()}>
    <div class="mt-2">
      <Show when={props.pages.failed()}><p role="alert">{text("summary_history_page_failed")}</p></Show>
      <Button size="sm" variant="ghost" disabled={props.disabled || props.pages.pending()} onClick={() => void props.pages.load()}>
        {text(props.pages.pending() ? "loading_4927a53b" : props.label)}
      </Button>
    </div>
  </Show>
}

export function CompactionEvents(props: Props) {
  const text = createUiText()
  const locale = createUiLocale()
  const date = (iso: string) => new Date(iso).toLocaleString(locale())
  const data = props.history
  const pages = createPages(props.backend, data.events, HISTORY_PAGE_SIZE, data.next_cursor,
    (signal, cursor) => agentClient.getCompactionEvents(data.session_id, data.revision, cursor!, signal))
  return <div>
    <Show when={!pages.rows().length}><p>{text("summary_history_empty")}</p></Show>
    <For each={pages.rows()}>{(event, index) => {
      const [expanded, setExpanded] = createSignal(index() === 0)
      const [sources, setSources] = createSignal(false)
      return <details data-compaction-event="" open={index() === 0} onToggle={e => setExpanded(e.currentTarget.open)}>
        <summary class="cursor-pointer font-medium">{text(strategies[event.strategy])} · {date(event.created_at)}</summary>
        <Show when={expanded()}>
          <div class="my-2 text-muted-foreground">{text("summary_history_stats", {
            count: event.messages, input: event.source_tokens, output: event.summary_tokens, time: event.latency_ms,
          })}</div>
          <SummaryReview event={event} disabled={props.saving}
            reveal={props.onRevealSource ? id => props.onRevealSource?.(data.session_id, id) : undefined} />
          <Show when={event.first} fallback={<p>{text("summary_history_stats_only")}</p>}>
            <For each={event.parts}>{(part, number) => (
              <div class="my-1 space-y-1 py-2">
                <div>{text("summary_history_part", { number: number() + 1 })} · {text(part.reused ? "summary_history_reused" : "summary_history_generated")} · {part.tokens} tokens</div>
                <code class="block select-text text-muted-foreground">{part.first} → {part.last}</code>
                <Show when={index() === 0 && data.capabilities.rebuild}>
                  <Button size="sm" variant="outline" disabled={props.locked} onClick={() => void props.submit({ action: "rebuild", key: part.key })}>{text("summary_history_retry")}</Button>
                </Show>
              </div>
            )}</For>
            <details class="mt-2" open={sources()} onToggle={e => setSources(e.currentTarget.open)}>
              <summary class="cursor-pointer">{text("summary_history_sources")}</summary>
              <code class="block select-text text-muted-foreground">{event.first} → {event.last}</code>
              <Show when={event.strategy === "retrieval_window"}><p>{text("summary_history_preview")}</p></Show>
              <Show when={sources()}><Excerpts {...props} event={event.id} /></Show>
            </details>
          </Show>
        </Show>
      </details>
    }}</For>
    <LoadMore pages={pages} label="summary_history_older" disabled={props.saving} />
  </div>
}

function Excerpts(props: Props & { event: string }) {
  const text = createUiText()
  const data = props.history
  const inline = data.next_cursor === undefined
  const initial = inline ? data.sources.filter(source => source.event === props.event) : []
  const pages = createPages(props.backend, initial, SOURCE_PAGE_SIZE, undefined,
    (signal, cursor) => agentClient.getCompactionSources(data.session_id, data.revision, props.event, signal, cursor))
  onSettled(() => { if (!inline) void pages.load() })
  return <>
    <For each={pages.rows()}>{source => (
      <div class="mt-2 space-y-1">
        <span class="text-muted-foreground">{text(source.role === "user" ? "user_0d0e1a86" : "assistant_e5ce5f6d")} · {source.id}</span>
        <p class="whitespace-pre-wrap select-text">{source.preview}{source.truncated ? "…" : ""}</p>
        <Show when={props.onRevealSource}>
          <Button size="sm" variant="ghost" disabled={props.saving}
            onClick={() => props.onRevealSource?.(data.session_id, source.id)}>{text("summary_history_reveal")}</Button>
        </Show>
        <Show when={data.capabilities.pin && source.can_pin && source.role === "user"}>
          <Button size="sm" variant="outline" disabled={props.locked} onClick={() => void props.submit({ action: "pin", source: source.id, pinned: !source.pinned })}>
            {text(source.pinned ? "summary_history_unpin" : "summary_history_pin")}
          </Button>
        </Show>
      </div>
    )}</For>
    <Show when={!pages.rows().length && !pages.pending() && !pages.failed()}>
      <p class="text-muted-foreground">{text("summary_history_no_sources")}</p>
    </Show>
    <LoadMore pages={pages} label="summary_history_more_sources" disabled={props.saving} />
  </>
}
