import { ArrowLeft, ChevronRight, Pause, Pencil, Play, Repeat2, Target, Trash2 } from "@lucide/solid"
import { createEffect, createMemo, createSignal, onCleanup, Show, untrack } from "solid-js"
import type { GoldConfig, GoalState } from "@services/chat/AgentService"
import { sessionGoal } from "../../chat/status/goalStatusLabel"
import type { SessionFeaturePage, SessionFeatureTools } from "../../chat/status/sessionFeatures"
import { loopLabels } from "../../chat/status/SessionFeatureStatus"
import { createUiText } from "../../shell/uiText"
import { Button } from "../../ui/button"
import { Switch } from "../../ui/switch"
import { revealPanel } from "../../ui/panelMotion"
import { LoopSettings } from "./LoopSettings"
import "./session-plans.css"

type FeatureProps = {
  sessionId: string
  tools: SessionFeatureTools
  goldConfig?: GoldConfig | null
  goalState?: GoalState | null
}

export function GoalSection(props: FeatureProps & { request?: { section: SessionFeaturePage | "usage" } }) {
  const text = createUiText()
  const goal = createMemo(() => sessionGoal(props.goldConfig, props.goalState))
  const loop = () => props.tools.loop.snapshot?.loop
  const [page, setPage] = createSignal<SessionFeaturePage>("guide")
  let details!: HTMLDetailsElement
  let heading!: HTMLElement
  let body!: HTMLDivElement
  createEffect(() => props.request, request => {
    if (!request || request.section === "usage") return
    details.open = true
    setPage(request.section)
    const frame = requestAnimationFrame(() => {
      heading.focus({ preventScroll: true })
      details.scrollIntoView({ block: "nearest" })
    })
    return () => cancelAnimationFrame(frame)
  })
  createEffect(page, () => revealPanel(body, "fade"))
  function navigate(next: SessionFeaturePage) {
    setPage(next)
    heading.focus({ preventScroll: true })
    heading.scrollIntoView({ block: "nearest" })
  }
  return <section class="inspector-row">
    <details class="inspector-goal" ref={el => { details = el }}>
      <summary ref={el => { heading = el }}><Target aria-hidden="true" />{text("plans_title")}</summary>
      <div ref={el => { body = el }} class="session-plans" data-plan-page={page()}>
        <Show when={page() === "guide"} fallback={<>
          <button type="button" class="plan-back" aria-label={text("plans_back")} onClick={() => navigate("guide")}>
            <ArrowLeft aria-hidden="true" />
            {text(page() === "goal" ? "plans_goal" : "plans_loop")}
          </button>
          <Show when={page() === "goal"} fallback={
            <LoopSettings sessionId={props.sessionId} tools={props.tools} />
          }>
            <GoalSettings {...props} onCancel={() => navigate("guide")} />
          </Show>
        </>}>
          <button type="button" class="plan-choice" onClick={() => navigate("goal")}>
            <Target aria-hidden="true" />
            <span><strong>{text("plans_goal")}</strong>
              <small>{goal()?.objective || text("plans_goal_hint")}</small></span>
            <Show when={goal()}>{current => <em>{text(current().status)}</em>}</Show>
            <ChevronRight aria-hidden="true" />
          </button>
          <button type="button" class="plan-choice" onClick={() => navigate("loop")}>
            <Repeat2 aria-hidden="true" />
            <span><strong>{text("plans_loop")}</strong>
              <small>{loop()?.inbox_attention === "blocked_activation"
                ? text("plans_loop_inbox_blocked") : loop()?.prompt || text("plans_loop_hint")}</small></span>
            <Show when={loop()}>{current => <em>{text(props.tools.loop.snapshot?.stale
              ? "session_loop_status_unconfirmed" : loopLabels[current().state])}</em>}</Show>
            <ChevronRight aria-hidden="true" />
          </button>
          <p class="plan-note">{text("plans_independent")}</p>
        </Show>
      </div>
    </details>
  </section>
}

function GoalSettings(props: FeatureProps & { onCancel: () => void }) {
  const text = createUiText()
  const goal = createMemo(() => sessionGoal(props.goldConfig, props.goalState))
  const [editing, setEditing] = createSignal(false)
  const [draft, setDraft] = createSignal("")
  const [auto, setAuto] = createSignal(false)
  const [timeouts, setTimeouts] = createSignal(false)
  const [restart, setRestart] = createSignal(false)
  const [clearing, setClearing] = createSignal(false)
  const [saving, setSaving] = createSignal(false)
  const [failed, setFailed] = createSignal(false)
  const disabled = () => saving() || props.tools.commands.featureBlocked
  const paused = () => Boolean(goal() && !props.goldConfig?.enabled)
  const supportsRestart = () => typeof props.goldConfig?.resume_after_restart === "boolean"
  const recovery = () => {
    const policy = props.goldConfig?.recovery
    return policy && policy.max_attempts > 0 ? policy : { max_attempts: 3, max_elapsed_seconds: 900 }
  }
  const reason = () => {
    const state = props.goalState
    if (!state || !goal() || paused() || state.objective !== goal()?.objective) return null
    if (state.status === "need_input") return text("plans_need_input")
    if (state.stop_reason === "continuation_budget") return text("goal_stopped_at_continuation_limit")
    if (state.stop_reason === "no_progress") return text("goal_stopped_without_progress")
    if (state.stop_reason === "verification_unavailable") return text("goal_verification_unavailable")
    return null
  }
  const edit = () => {
    setDraft(goal()?.objective ?? "")
    setAuto(props.goldConfig?.auto_continue_enabled ?? false)
    setTimeouts((props.goldConfig?.recovery?.max_attempts ?? 0) > 0)
    setRestart(props.goldConfig?.resume_after_restart ?? false)
    setFailed(false)
    setEditing(true)
  }
  let mounted = true
  onCleanup(() => { mounted = false })
  if (!untrack(goal)) edit()
  const save = async (config: GoldConfig) => {
    if (disabled() || props.tools.sessionId !== props.sessionId) return
    setSaving(true)
    setFailed(false)
    const saved = await props.tools.commands.saveGoal(props.sessionId, config)
    if (!mounted) return
    setSaving(false)
    if (!saved) { setFailed(true); return }
    setClearing(false)
    setEditing(false)
    if (!config.goal && !config.evaluation_prompt) props.onCancel()
  }
  const submit = () => {
    const objective = draft().trim()
    if (!objective) return
    void save({
      ...props.goldConfig, enabled: !paused(), goal: objective,
      auto_continue_enabled: auto(),
      ...(supportsRestart() ? { resume_after_restart: auto() && restart() } : {}),
      recovery: timeouts() && auto() ? recovery() : { max_attempts: 0, max_elapsed_seconds: 0 },
    })
  }
  return <div class="plan-editor">
    <Show when={editing() || !goal()} fallback={
      <Show when={goal()}>{current => <>
        <p class="plan-task">{current().objective}</p>
        <p role="status" class="plan-caption">{text(current().status)} · {text(paused() ? "plans_paused" :
          props.goldConfig?.auto_continue_enabled ? "plans_auto" : "plans_manual")}</p>
        <Show when={reason()}>{message => <p class="plan-caption">{message()}</p>}</Show>
        <Show when={!clearing()} fallback={<>
          <p role="alert">{text("plans_confirm_clear")}</p>
          <div class="plan-actions">
            <Button size="sm" variant="ghost" disabled={saving()} onClick={() => setClearing(false)}>{text("cancel_2cd0f3be")}</Button>
            <Button size="sm" variant="destructive" disabled={disabled()} onClick={() => void save({
              ...props.goldConfig, enabled: false, goal: null, evaluation_prompt: null, auto_continue_enabled: false,
              auto_answer_enabled: false, recovery: { max_attempts: 0, max_elapsed_seconds: 0 },
              ...(supportsRestart() ? { resume_after_restart: false } : {}),
            })}>{text("plans_clear")}</Button>
          </div>
        </>}>
          <div class="plan-actions">
            <Button size="sm" variant="ghost" class="mr-auto" title={text("plans_clear")} aria-label={text("plans_clear")}
              disabled={saving()} onClick={() => setClearing(true)}><Trash2 aria-hidden="true" /></Button>
            <Button size="sm" variant="ghost" disabled={disabled()} onClick={() => void save({ ...props.goldConfig, enabled: paused() })}>
              <Show when={paused()} fallback={<Pause aria-hidden="true" />}><Play aria-hidden="true" /></Show>
              {text(paused() ? "plans_enable" : "plans_pause")}
            </Button>
            <Button size="sm" variant="secondary" disabled={saving()} onClick={edit}><Pencil aria-hidden="true" />{text("edit_05183656")}</Button>
          </div>
        </Show>
      </>}</Show>
    }>
      <label class="plan-field">{text("plans_goal_question")}
        <textarea rows={3} value={draft()} placeholder={text("plans_goal_example")} disabled={saving()}
          onInput={e => { setDraft(e.currentTarget.value); setFailed(false) }} />
      </label>
      <div class="plan-setting">
        <span>{text("plans_auto")}</span>
        <Switch checked={auto()} disabled={saving()} onCheckedChange={setAuto} aria-label={text("plans_auto")} />
      </div>
      <p class="plan-caption">{text(auto() ? "plans_auto_help" : "plans_manual_help")}</p>
      <Show when={auto()}>
        <details class="plan-options">
          <summary>{text("plans_recovery")}</summary>
          <label><input type="checkbox" checked={timeouts()} disabled={saving()} onChange={e => setTimeouts(e.currentTarget.checked)} />
            {text("attempt_recovery_after_an_output_timeout_227c0054")}</label>
          <Show when={timeouts()}><p class="plan-caption">{text("plans_timeout_limit", {
            count: Math.min(recovery().max_attempts, 10), minutes: Math.min(recovery().max_elapsed_seconds, 3600) / 60,
          })}</p></Show>
          <Show when={supportsRestart()}><label><input type="checkbox" checked={restart()} disabled={saving()}
            onChange={e => setRestart(e.currentTarget.checked)} />{text("goal_resume_after_restart")}</label></Show>
        </details>
      </Show>
      <p class="plan-note">{text(paused() ? "plans_save_paused" : "plans_save_note")}</p>
      <div class="plan-actions">
        <Button size="sm" variant="ghost" disabled={saving()} onClick={() => {
          if (goal()) { setEditing(false); setFailed(false) } else props.onCancel()
        }}>{text("cancel_2cd0f3be")}</Button>
        <Button size="sm" disabled={disabled() || !draft().trim()} onClick={submit}>{text("plans_save")}</Button>
      </div>
    </Show>
    <Show when={failed()}><p role="alert">{text("could_not_save_goal_please_try_again_46d0ad3b")}</p></Show>
    <Show when={!saving() && props.tools.commands.featureBlocked}><p class="plan-caption">{text("plans_wait")}</p></Show>
  </div>
}
