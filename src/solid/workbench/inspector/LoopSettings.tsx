import { CalendarClock, Clock3, Play, Square } from "@lucide/solid"
import { createEffect, createMemo, createSignal, onCleanup, onSettled, Show } from "solid-js"
import type { SessionLoopCommand, SessionLoopStatus } from "@services/chat/sessionLoop"
import { loopLabels } from "../../chat/status/SessionFeatureStatus"
import type { SessionFeatureTools } from "../../chat/status/sessionFeatures"
import { createUiLocale, createUiText } from "../../shell/uiText"
import { Button } from "../../ui/button"

type Schedule = Extract<SessionLoopCommand, { prompt: string }>

function intervalUnit(seconds: number) {
  return seconds % 3600 === 0 ? 3600 : seconds % 60 === 0 ? 60 : 1
}

export function LoopSettings(props: { sessionId: string; tools: SessionFeatureTools }) {
  const text = createUiText()
  const locale = createUiLocale()
  const status = () => props.tools.loop.snapshot
  const loop = () => status()?.loop
  const confirmed = () => Boolean(status() && !status()?.stale && !props.tools.loop.readFailed)
  const [pending, setPending] = createSignal(false)
  const [error, setError] = createSignal(false)
  const [draft, setDraft] = createSignal("")
  const [adaptive, setAdaptive] = createSignal(false)
  const [amount, setAmount] = createSignal("15")
  const [unit, setUnit] = createSignal(60)
  const seconds = () => Number(amount()) * unit()
  const valid = () => adaptive() || (/^\d+$/.test(amount()) && seconds() >= 60 && seconds() <= 86_400)
  const tooLong = createMemo(() => new TextEncoder().encode(draft().trim()).length > 16_384)
  const disabled = () => pending() || props.tools.commands.featureBlocked || !confirmed()
  const active = () => loop()?.state === "paused" || loop()?.state === "scheduled"
  const time = (value: string) => new Intl.DateTimeFormat(locale(), {
    month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
  }).format(new Date(value))
  const repeat = (interval: number) => {
    const divisor = intervalUnit(interval)
    return new Intl.NumberFormat(locale(), { style: "unit", unitDisplay: "long",
      unit: divisor === 3600 ? "hour" : divisor === 60 ? "minute" : "second" }).format(interval / divisor)
  }
  let mounted = true
  onCleanup(() => { mounted = false })
  onSettled(() => { if (!confirmed()) props.tools.loop.inspect() })
  const keepTask = (previous: SessionLoopStatus["loop"]) => {
    if (!previous) return
    if (previous.prompt !== undefined) setDraft(previous.prompt)
    if (previous.mode) setAdaptive(previous.mode === "adaptive")
    const interval = previous.interval_seconds
    if (interval && previous.mode !== "adaptive") {
      const divisor = intervalUnit(interval)
      setUnit(divisor)
      setAmount(String(interval / divisor))
    }
  }
  // Seed a newly opened form from a live receipt, including stops made in chat.
  // Later status reads must leave the user's unsaved changes alone.
  let initialized = false
  createEffect(() => confirmed() ? status() : null, current => {
    if (!current) return
    const previous = current.loop
    if (previous?.state === "scheduled" || previous?.state === "paused") {
      initialized = false
      return
    }
    if (!initialized) keepTask(previous)
    initialized = true
  })
  const apply = async (command: Schedule | "resume" | "stop") => {
    if (disabled() || props.tools.sessionId !== props.sessionId) return
    if (typeof command === "string" ? !active() || (command === "resume" && loop()?.state !== "paused") : active()) return
    setPending(true)
    setError(false)
    if (command === "stop") keepTask(loop() ?? null)
    const { sessionId, tools } = props
    const ok = typeof command === "string"
      ? await tools.commands.controlLoop(sessionId, command)
      : await tools.commands.scheduleLoop(sessionId, command)
    if (!ok) tools.loop.recheck(sessionId)
    if (!mounted) return
    setPending(false)
    setError(!ok)
  }
  const start = () => {
    const prompt = draft().trim()
    if (!valid() || tooLong() || !prompt) return
    void apply(adaptive() ? { action: "start_adaptive", prompt } : { action: "start", interval_seconds: seconds(), prompt })
  }
  return <div class="plan-editor">
    <Show when={confirmed()} fallback={
      <Show when={props.tools.loop.readFailed} fallback={<p role="status">{text("loading_4927a53b")}</p>}>
        <p role="alert">{text("plans_loop_unavailable")}</p>
        <Button size="sm" variant="secondary" onClick={() => props.tools.loop.inspect()}>{text("retry_b8784c8d")}</Button>
      </Show>
    }>
      <Show when={active()} fallback={<>
        <Show when={loop()}>{previous => <p class="plan-caption" role="status">{text(loopLabels[previous().state])}</p>}</Show>
        <Show when={loop()?.inbox_attention === "blocked_activation"}>
          <p role="status" class="text-sm text-amber-700 dark:text-amber-400">{text("plans_loop_inbox_blocked")}</p>
        </Show>
        <label class="plan-field">{text("plans_loop_question")}
          <textarea rows={3} placeholder={text("plans_loop_example")} value={draft()} disabled={pending()}
            onInput={e => { setDraft(e.currentTarget.value); setError(false) }} />
        </label>
        <Show when={tooLong()}><p role="alert">{text("plans_too_long")}</p></Show>
        <div class="plan-modes">
          <button type="button" aria-pressed={adaptive() ? "false" : "true"} disabled={pending()} onClick={() => setAdaptive(false)}>
            <Clock3 aria-hidden="true" />{text("plans_fixed")}</button>
          <button type="button" aria-pressed={adaptive() ? "true" : "false"} disabled={pending()} onClick={() => setAdaptive(true)}>
            <CalendarClock aria-hidden="true" />{text("plans_adaptive")}</button>
        </div>
        <Show when={!adaptive()}>
          <div class="plan-interval">
            <label>{text("plans_every")}
              <input type="number" min={unit() === 1 ? 60 : 1} step="1" max={86400 / unit()} inputmode="numeric" aria-label={text("plans_interval")}
                value={amount()} disabled={pending()} aria-invalid={valid() ? "false" : "true"} onInput={e => setAmount(e.currentTarget.value)} />
            </label>
            <select aria-label={text("plans_unit")} value={String(unit())} onChange={e => setUnit(Number(e.currentTarget.value))} disabled={pending()}>
              <option value="60">{text("plans_minutes")}</option>
              <option value="3600">{text("plans_hours")}</option>
              <option value="1">{text("seconds_9dcdc2b2")}</option>
            </select>
          </div>
        </Show>
        <Show when={valid()} fallback={<p role="alert">{text("plans_range")}</p>}>
          <p class="plan-caption" aria-live="polite">{adaptive() ? text("plans_adaptive_help") :
            text("plans_fixed_help", { interval: repeat(seconds()) })}</p>
        </Show>
        <div class="plan-actions">
          <Button size="sm" disabled={disabled() || !draft().trim() || tooLong() || !valid()} onClick={start}>
            {text("plans_start_loop")}</Button>
        </div>
      </>}>
        <Show when={loop()}>{current => <>
          <Show when={current().prompt}>{task => <p class="plan-task">{task()}</p>}</Show>
          <p class="plan-caption" role="status">{text(loopLabels[current().state])}
            <Show when={current().mode === "adaptive"}> · {text("plans_adaptive")}</Show>
            <Show when={current().mode !== "adaptive" && current().interval_seconds}>{interval =>
              <> · {text("plans_cadence", { interval: repeat(interval()) })}</>}</Show>
          </p>
          <Show when={current().state === "scheduled" && current().next_fire_at}>{at =>
            <p class="plan-time"><Clock3 aria-hidden="true" />{text("session_loop_indicator_next", { time: time(at()) })}</p>}</Show>
          <Show when={current().expires_at}>{at =>
            <p class="plan-time plan-caption"><CalendarClock aria-hidden="true" />{text("plans_expires", { time: time(at()) })}</p>}</Show>
          <p class="plan-note">{text("plans_stop_help")}</p>
          <div class="plan-actions">
            <Button size="sm" variant="secondary" disabled={disabled()} onClick={() => void apply("stop")}>
              <Square aria-hidden="true" />{text("session_loop_stop_label")}</Button>
            <Show when={current().state === "paused"}>
              <Button size="sm" disabled={disabled()} onClick={() => void apply("resume")}>
                <Play aria-hidden="true" />{text("session_loop_resume_label")}</Button>
            </Show>
          </div>
        </>}</Show>
      </Show>
      <Show when={error()}><p role="alert">{text("session_loop_control_unconfirmed")}</p></Show>
      <Show when={!pending() && props.tools.commands.featureBlocked}><p class="plan-caption">{text("plans_wait")}</p></Show>
    </Show>
  </div>
}
