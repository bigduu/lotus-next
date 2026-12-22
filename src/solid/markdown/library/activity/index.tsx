import { createMemo, createSignal, For, Match, Show, Switch } from "solid-js"
import type { Message } from "@shared/types/chatMessages"
import type { MarkdownText } from "../../text"
import type { ActivityBlock } from "../schema"
import { turnActivity, type Command, type ToolEvent } from "./evidence"
import { testRuns, type Counts } from "./reports"
import "./activity.css"

export type ActivityProps = {
  block: ActivityBlock
  text: MarkdownText
  sources: Message[][]
  runningCallIds?: readonly (ReadonlySet<string> | undefined)[]
  totalTokens?: number
  durationMs?: number
  onDraft?: (value: string) => void
  onStop?: () => void
}

const status = {
  completed: "completed_f28461bb", error: "failed_28384d7a", pending: "activity_pending",
  running: "activity_observed", unknown: "unknown_state_93e474c6",
} as const

function duration(ms: number, text: MarkdownText) {
  return ms < 1000 ? text("activity_ms", { v0: String(Math.round(ms)) })
    : text("activity_seconds", { v0: (ms / 1000).toLocaleString(undefined, { maximumFractionDigits: 2 }) })
}

function State(props: { event: Command | ToolEvent; text: MarkdownText }) {
  const code = () => "exitCode" in props.event ? props.event.exitCode : undefined
  return <span class="lv-status" data-outcome={props.event.state}>
    {props.text(status[props.event.state])}
    <Show when={code() !== undefined}> · {props.text("activity_exit", { v0: String(code()) })}</Show>
  </span>
}

function CountsRow(props: { counts: Counts; text: MarkdownText }) {
  const labels = { passed: "activity_passed", failed: "failed_28384d7a", skipped: "activity_skipped", errors: "activity_errors" } as const
  return <div class="lv-summary">
    <For each={Object.keys(labels) as (keyof Counts)[]}>{key =>
      <Show when={props.counts[key] !== undefined}>
        <span data-outcome={props.counts[key] ? key : undefined}>{props.text(labels[key])} <strong>{props.counts[key]}</strong></span>
      </Show>}
    </For>
  </div>
}

function CommandRow(props: {
  command: Command; text: MarkdownText; report: boolean; counts?: Counts; onDraft?: ActivityProps["onDraft"]
}) {
  const canDraft = () => props.onDraft && !props.command.truncated &&
    (props.command.state === "completed" || props.command.state === "error")
  return <div class="lv-command">
    <div class="lv-summary">
      <span class="lv-invocation" dir="ltr">{props.command.command}</span>
      <State event={props.command} text={props.text} />
    </div>
    <Show when={props.report}>
      <Show when={props.counts} fallback={<small>{props.text("activity_no_totals")}</small>}>
        {counts => <CountsRow counts={counts()} text={props.text} />}
      </Show>
    </Show>
    <details open={!props.report}>
      <summary>{props.text("activity_output")}
        <Show when={props.command.truncated}> · {props.text("truncated_4fb9aa6e")}</Show>
      </summary>
      <pre tabindex="0" dir="ltr">{props.command.output || props.text("activity_blank")}</pre>
    </details>
    <Show when={canDraft()}>
      <button type="button" onClick={() => props.onDraft?.(props.text("activity_rerun", { v0: JSON.stringify(props.command.command) }))}>
        {props.text("activity_draft")}
      </button>
    </Show>
  </div>
}

function Dashboard(props: { events: ToolEvent[]; text: MarkdownText; totalTokens?: number; durationMs?: number }) {
  const tokens = () => Number.isSafeInteger(props.totalTokens) && props.totalTokens! >= 0
  const elapsed = () => Number.isFinite(props.durationMs) && props.durationMs! >= 0
  const tools = createMemo(() => {
    const counts = new Map<string, number>()
    for (const event of props.events) counts.set(event.tool, (counts.get(event.tool) ?? 0) + 1)
    return [...counts.entries()].sort((a, b) => b[1] - a[1])
  })
  return <Show when={props.events.length || tokens() || elapsed()} fallback={<small>{props.text("activity_no_data")}</small>}>
    <div class="lv-metrics">
      <Show when={props.events.length}>
        <span>{props.text("tool_calls_a8ca3c13")}<strong>{props.events.length}</strong></span>
        <span>{props.text("failed_28384d7a")}<strong>{props.events.filter(e => e.state === "error").length}</strong></span>
      </Show>
      <Show when={tokens()}><span>{props.text("workflow_run_tokens")}<strong>{props.totalTokens?.toLocaleString()}</strong></span></Show>
      <Show when={elapsed()}><span>{props.text("duration_e77e3d58")}<strong>{duration(props.durationMs!, props.text)}</strong></span></Show>
    </div>
    <Show when={tools().length}>
      <details>
        <summary>{props.text("activity_breakdown")}</summary>
        <For each={tools()}>{([tool, count]) =>
          <div class="lv-bar"><span>{tool}</span><progress aria-label={tool} max={props.events.length} value={count} /><span>{count}</span></div>}
        </For>
      </details>
    </Show>
  </Show>
}

function TimelineRow(props: { event: ToolEvent; text: MarkdownText }) {
  const time = () => Date.parse(props.event.time)
  return <div class="lv-summary lv-event">
    <Show when={Number.isFinite(time())}><time datetime={props.event.time}>{new Date(time()).toLocaleTimeString()}</time></Show>
    <strong>{props.event.tool}</strong>
    <Show when={props.event.elapsedMs !== undefined}><small>{duration(props.event.elapsedMs!, props.text)}</small></Show>
    <State event={props.event.shell ?? props.event} text={props.text} />
  </div>
}

/** History owns the activity groups and any live actions. Layout JSON supplies neither. */
export function ActivityView(props: ActivityProps) {
  const data = createMemo(() => turnActivity(props.sources, props.runningCallIds))
  const [query, setQuery] = createSignal("")
  const [failures, setFailures] = createSignal(false)
  const timeline = () => props.block.type === "timeline"
  const report = () => props.block.type === "testReport"
  const current = () => props.block.source === "session.commands"
  const empty = () => timeline() ? "activity_no_events" : report() ? "activity_no_tests"
    : current() ? "activity_no_current_command" : "activity_no_command"
  const needle = () => query().trim().toLowerCase()
  const match = (value: string) => !needle() || value.toLowerCase().includes(needle())
  const events = createMemo(() => data().events.filter(e => (!failures() || e.state === "error") && match(e.tool)))
  const rows = createMemo<{ command: Command; counts?: Counts }[]>(() =>
    report() ? testRuns(data().commands) : data().commands.map(command => ({ command })))
  const visible = createMemo(() => rows().filter(({ command, counts }) =>
    (!failures() || command.state === "error" || counts?.failed || counts?.errors) &&
    (match(command.command) || match(command.output))))
  return <div class="lv-activity" data-activity={props.block.type}>
    <Show when={data().limited}><small>{props.text("activity_limit")}</small></Show>
    <Switch>
      <Match when={props.block.type === "dashboard"}>
        <Dashboard text={props.text} events={data().events} totalTokens={props.totalTokens} durationMs={props.durationMs} />
      </Match>
      <Match when={timeline() ? data().events.length : rows().length}>
        <div class="lv-tools">
          <input type="search" aria-label={props.text("search_44ce7ae9")} placeholder={props.text("search_44ce7ae9")}
            maxlength="128" value={query()} onInput={e => setQuery(e.currentTarget.value)} />
          <label><input type="checkbox" checked={failures()} onChange={e => setFailures(e.currentTarget.checked)} />
            {props.text("activity_failures")}</label>
          <Show when={current() && props.onStop}>
            <button type="button" onClick={() => props.onStop?.()}>{props.text("stop_generation_9ad0aac3")}</button>
          </Show>
        </div>
        <div class="lv-scroll">
          <Show when={timeline()} fallback={
            <For each={visible()} keyed={row => row.command.id} fallback={<small>{props.text("activity_no_matches")}</small>}>
              {row => <CommandRow command={row().command} text={props.text} counts={row().counts} report={report()} onDraft={props.onDraft} />}
            </For>
          }>
            <For each={events()} keyed={event => event.id} fallback={<small>{props.text("activity_no_matches")}</small>}>
              {event => <TimelineRow event={event()} text={props.text} />}
            </For>
          </Show>
        </div>
      </Match>
      <Match when={true}><small>{props.text(empty())}</small></Match>
    </Switch>
  </div>
}
