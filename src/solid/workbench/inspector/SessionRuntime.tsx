import { ArrowLeft, ChevronRight, Clock3, Timer } from "@lucide/solid"
import { createEffect, createMemo, createSignal, For, Show } from "solid-js"
import { createUiLocale, createUiText } from "../../shell/uiText"
import type { InspectorMetrics } from "./inspectorMetrics"
import "./session-runtime.css"

export function SessionRuntime(props: {
  metrics: InspectorMetrics
  currentTask?: string
  usageRequest?: object
  goalRequest?: object
}) {
  const text = createUiText()
  const locale = createUiLocale()
  const { active, elapsed, records, phase, now, detail, failed, refresh } = props.metrics
  const [expanded, setExpanded] = createSignal(false)
  const session = () => detail()?.session
  const count = createMemo(() => new Intl.NumberFormat(locale()))
  const showCount = (value?: number) => value != null && Number.isSafeInteger(value) && value >= 0 ? count().format(value) : "—"
  const formatTime = (value: number) => new Date(value).toLocaleString(locale(), { dateStyle: "short", timeStyle: "medium" })
  const duration = (ms?: number) => {
    if (ms === undefined) return "—"
    const seconds = Math.floor(ms / 1000)
    const minutes = Math.floor(seconds / 60)
    const space = /^(zh|ja)/.test(locale()) ? "" : " "
    const hours = minutes >= 60 ? text("inspector_runtime_hours", { n: Math.floor(minutes / 60) }) : ""
    const mins = minutes ? text("inspector_runtime_minutes", { n: minutes % 60 }) : ""
    const secs = minutes < 60 ? text("inspector_runtime_seconds", { n: seconds % 60 }) : ""
    return [hours, mins, secs].filter(Boolean).join(space)
  }
  const gap = createMemo(() => {
    const wall = elapsed()
    const run = active()
    return wall !== undefined && run !== undefined && run <= wall ? wall - run : undefined
  })
  const rows = createMemo(() => (records()?.rounds ?? []).map((round, index) => ({
    ...round, index: index + 1,
    length: () => Math.max(0, (round.live ? now() : round.to) - round.from),
  })).reverse())
  const latest = createMemo(() => rows().find(row => row.live))
  const maximum = createMemo(() => rows().reduce((max, row) => Math.max(max, row.length()), 1))
  const label = () => phase() === "waiting" ? text("inspector_runtime_waiting")
    : phase() === "running" ? text("running_1f0eb99b") : text("inspector_runtime_ended")

  let toggle: HTMLButtonElement | undefined
  const navigate = (open: boolean) => {
    setExpanded(open)
    requestAnimationFrame(() => {
      if (!toggle?.isConnected) return
      toggle.closest(".inspector-content")?.scrollTo({ top: 0 })
      toggle.focus({ preventScroll: true })
    })
  }
  const selectedId = createMemo(() => session()?.session_id)
  createEffect(() => [props.goalRequest, props.usageRequest, selectedId()], () => { setExpanded(false) })

  return <Show when={session()} fallback={
    <Show when={failed()}>
      <button type="button" class="runtime-retry" onClick={refresh}>{text("session_metrics_load_failed")} {text("retry_b8784c8d")}</button>
    </Show>
  }>{(data) =>
    <Show when={expanded()} fallback={
      <button type="button" class="runtime-strip" onClick={() => navigate(true)} ref={el => { toggle = el }}>
        <span class="sr-only">{text("inspector_runtime_title")}</span>
        <span>{text("inspector_runtime_elapsed")}<strong>{duration(elapsed())}</strong></span>
        <span>{text("inspector_runtime_active")}<strong>{duration(active())}</strong></span>
        <span>{text("inspector_runtime_rounds")}<strong>{showCount(data().total_rounds)}</strong></span>
        <span>{text("inspector_runtime_tools")}<strong>{showCount(data().tool_call_count)}</strong></span>
        <ChevronRight aria-hidden="true" />
      </button>
    }>
      <section class="runtime-details" aria-label={text("inspector_runtime_title")}>
        <h3>
          <button type="button" class="runtime-back" ref={el => { toggle = el }}
            aria-label={text("inspector_runtime_back")} onClick={() => navigate(false)}>
            <ArrowLeft aria-hidden="true" />{text("inspector_runtime_title")}
          </button>
        </h3>
        <div class="runtime-overview">
          <span><Clock3 aria-hidden="true" />{text("inspector_runtime_elapsed")}</span>
          <span class="runtime-phase" data-phase={phase()}>{label()}</span>
          <strong>{duration(elapsed())}</strong>
          <Show when={Number.isFinite(records()?.start)}>
            <span>{text("inspector_runtime_start")} {formatTime(records()!.start)}</span>
          </Show>
          <Show when={phase() === "idle" && Number.isFinite(records()?.end)}>
            <span>{text("inspector_runtime_end")} {formatTime(records()!.end)}</span>
          </Show>
        </div>
        <Show when={gap() !== undefined}>
          <div class="runtime-bar" aria-hidden="true"><span style={{ width: `${100 * active()! / (elapsed() || 1)}%` }} /></div>
        </Show>
        <div class="runtime-legend">
          <span>{text("inspector_runtime_active")} <b>{duration(active())}</b></span>
          <span>{text("inspector_runtime_gap")} <b>{duration(gap())}</b></span>
        </div>
        <p>{text("inspector_runtime_explanation")}</p>
        <Show when={rows().length > 0}>
          <h4>{text("inspector_runtime_history")} <span>{text("inspector_runtime_rounds")} {showCount(data().total_rounds)} · {text("inspector_runtime_tools")} {showCount(data().tool_call_count)}</span></h4>
          <table>
            <thead><tr><th scope="col">{text("round_4890584b")}</th><th scope="col" colspan={2}>{text("inspector_runtime_duration")}</th><th scope="col">{text("inspector_runtime_tools")}</th></tr></thead>
            <tbody><For each={rows()} keyed={row => row.index}>{(row) =>
              <tr data-live={row().live ? "true" : undefined}>
                <th scope="row">{text("inspector_runtime_round", { round: row().index })}</th>
                <td><div class="runtime-bar" aria-hidden="true"><span style={{ width: `${100 * row().length() / maximum()}%` }} /></div></td>
                <td>{duration(row().length())}</td>
                <td>{showCount(row().tools)}</td>
              </tr>
            }</For></tbody>
          </table>
          <Show when={latest()}>{row =>
            <div class="runtime-current"><Timer aria-hidden="true" />
              <span>{text("inspector_runtime_live", { duration: duration(row().length()) })}
                <Show when={props.currentTask}> · {props.currentTask}</Show>
              </span>
            </div>
          }</Show>
        </Show>
      </section>
    </Show>
  }</Show>
}
