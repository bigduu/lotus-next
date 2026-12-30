import { Check, Circle, CircleAlert, CircleCheck, CircleDot, CirclePause, Clock3, Play } from "@lucide/solid"
import { createSignal, For, Show } from "solid-js"
import { canDecidePlan, validTickets, type GoalAction, type GoalEvidence, type GoalMode, type ProjectGoal, type ProjectGoals } from "@services/projectGoals"
import { createUiLocale, createUiText } from "../shell/uiText"
import type { GoalController } from "./controller"
import type { GoalDraft } from "./launcher"

type Apply = (action: GoalAction) => void
type GoalProps = {
  data: ProjectGoals
  c: GoalController
  apply: Apply
  date: (at: string) => string
}

const statuses = {
  active: "followups_status_active", paused: "followups_status_paused", proposed: "followups_status_proposed",
  completed: "followups_status_completed", expired: "followups_status_expired", failed: "followups_status_failed",
  blocked: "goals_blocked", review: "goals_review", stopped: "goals_stopped",
} as const
const reasons = {
  budget: "followups_reason_budget", model: "followups_reason_model", source: "followups_reason_source",
  owner: "followups_reason_owner", permission: "goals_permission", busy: "goals_busy",
  stale: "goals_stale", capacity: "goals_capacity", cooldown: "goals_cooldown", changes: "goals_changes",
} as const

function Consent(props: { submit: (mode: GoalMode, language: string) => void; dispatchEnabled: boolean; disabled?: boolean }) {
  const text = createUiText()
  const locale = createUiLocale()
  // A new approval or revision always starts read-only. Never persist delegation with the draft.
  const [manage, setManage] = createSignal(false)
  const mode = (): GoalMode => props.dispatchEnabled && manage() ? "manage" : "observe"
  return <>
    <p class="fu-consent">{text("goals_consent")}</p>
    <Show when={props.dispatchEnabled} fallback={<p>{text("goals_dispatch_off")}</p>}>
      <label class="goal-consent">
        <input type="checkbox" checked={manage()} onChange={event => setManage(event.currentTarget.checked)} />
        <span>{text("goals_opt_in")}<small>{text("goals_manage_hint")}</small></span>
      </label>
    </Show>
    <button type="button" class="fu-primary" disabled={props.disabled} onClick={() => props.submit(mode(), locale())}>
      <Play aria-hidden="true" />{text(mode() === "manage" ? "goals_start_manage" : "goals_start_observe")}
    </button>
  </>
}

const fits = (value: string, max: number) => !!value.trim() && [...value.trim()].length <= max
export function goalTickets(draft: GoalDraft) {
  const ids = draft.tickets.split(/\r?\n/).map(s => s.trim()).filter(Boolean)
  if (draft.tickets.length && !ids.length) return
  if (validTickets(ids)) return ids
}

function StartGoal(props: { c: GoalController; apply: Apply; dispatchEnabled: boolean }) {
  const text = createUiText()
  const [draft, setDraft] = createSignal<GoalDraft>(props.c.draft() ?? { objective: "", acceptance: "", tickets: "" })
  const update = (change: Partial<GoalDraft>) => {
    const next = { ...draft(), ...change }
    setDraft(next)
    props.c.saveDraft(next)
  }
  const valid = () => fits(draft().objective, 500) && fits(draft().acceptance, 1000) && !!goalTickets(draft())
  return <div class="goal-form">
    <div class="goal-fields">
      <label>{text("goals_objective")}
        <textarea rows="2" dir="auto" value={draft().objective} placeholder={text("goals_example")}
          onInput={event => update({ objective: event.currentTarget.value })} />
      </label>
      <label>{text("goals_acceptance")}
        <textarea rows="2" dir="auto" value={draft().acceptance} placeholder={text("goals_acceptance_example")}
          onInput={event => update({ acceptance: event.currentTarget.value })} />
      </label>
      <label>{text("goals_tickets")}
        <textarea rows="2" dir="auto" spellcheck={false} value={draft().tickets}
          onInput={event => update({ tickets: event.currentTarget.value })} />
      </label>
      <small>{text("goals_ticket_hint")}</small>
      <Show when={[...draft().objective.trim()].length > 500 || [...draft().acceptance.trim()].length > 1000 || !goalTickets(draft())}>
        <p role="alert" class="fu-warning">{text("goals_invalid")}</p>
      </Show>
    </div>
    <div class="goal-permissions">
      <Consent dispatchEnabled={props.dispatchEnabled} disabled={!valid()} submit={(mode, language) => {
        const ticket_ids = goalTickets(draft())
        if (valid() && ticket_ids) props.apply({ action: "start", objective: draft().objective.trim(),
          acceptance: draft().acceptance.trim(), ticket_ids, mode, language })
      }} />
    </div>
  </div>
}

function GoalActions(props: { goal: ProjectGoal; paused: boolean; apply: Apply; dispatchEnabled: boolean }) {
  const text = createUiText()
  const { id, status, mode } = props.goal
  const [confirm, setConfirm] = createSignal<"stop" | "complete">()
  const resumes = ["paused", "blocked", "review", "failed", "expired"].includes(status)
  const dispatchRevoked = mode === "manage" && !props.dispatchEnabled
  return <>
    <Show when={status === "proposed" && !props.paused}>
      <Consent dispatchEnabled={props.dispatchEnabled} submit={(mode, language) => props.apply({ action: "approve", id, mode, language })} />
    </Show>
    <Show when={resumes && dispatchRevoked}><p>{text("goals_dispatch_off")}</p></Show>
    <Show when={resumes && !props.paused && mode === "manage" && props.dispatchEnabled}><small>{text("goals_manage_hint")}</small></Show>
    <Show when={confirm()} fallback={<div class="fu-line">
      <Show when={status === "review"}>
        <button type="button" class="fu-primary" onClick={() => setConfirm("complete")}>
          <Check aria-hidden="true" />{text("goals_complete")}
        </button>
      </Show>
      <Show when={status === "active" || status === "blocked"}>
        <button type="button" onClick={() => props.apply({ action: "pause", id })}>
          <CirclePause aria-hidden="true" />{text("followups_pause")}
        </button>
      </Show>
      <Show when={resumes && !props.paused}>
        <button type="button" disabled={dispatchRevoked} onClick={() => props.apply({ action: "resume", id })}>
          <Play aria-hidden="true" />{text(status === "expired" ? "goals_renew" : "followups_resume")}
        </button>
      </Show>
      <button type="button" class="fu-danger" onClick={() => setConfirm("stop")}>
        {text(status === "proposed" ? "goals_discard" : "goals_stop")}
      </button>
    </div>}>{action => <>
      <p>{text(action() === "complete" ? "goals_complete_hint" : "goals_stop_hint")}</p>
      <div class="fu-line">
        <button type="button" class={action() === "complete" ? "fu-primary" : "fu-danger"}
          onClick={() => props.apply({ action: action(), id })}>
          {text(action() === "complete" ? "goals_confirm_complete" : "goals_confirm_stop")}
        </button>
        <button type="button" onClick={() => setConfirm(undefined)}>{text("goals_cancel")}</button>
      </div>
    </>}</Show>
  </>
}

export function EvidenceSummary(props: { evidence?: GoalEvidence | null; date: (at: string) => string }) {
  const text = createUiText()
  return <Show when={props.evidence} keyed>{e => {
    const verified = () => text("goals_verified", { total: e.ticket_count, accepted: e.accepted_count })
    return <section class="goal-evidence">
      <div class="fu-line">
        <strong>{text("goals_snapshot")}</strong>
        <time datetime={e.observed_at}>{props.date(e.observed_at)}</time>
      </div>
      <Show when={e.ticket_count > 0}>
        <progress value={e.accepted_count} max={e.ticket_count} aria-label={verified()} />
      </Show>
      <div class="fu-line">
        <span>{verified()}</span>
        <span>{text("goals_workers", { workers: e.worker_count })}</span>
      </div>
      <Show when={e.pending || e.needs_attention}><div class="fu-line">
        <Show when={e.pending}><small>{text("goals_pending")}</small></Show>
        <Show when={e.needs_attention}><strong>{text("goals_attention")}</strong></Show>
      </div></Show>
    </section>
  }}</Show>
}

function CurrentWork(props: { goal: ProjectGoal; paused: boolean; date: GoalProps["date"] }) {
  const text = createUiText()
  const g = props.goal
  const next = !props.paused && (g.status === "active" || g.status === "blocked") && g.next_check_at
  const waiting = !props.paused && g.status === "active" && g.next_check_at === null
  const reviewing = g.status === "active" && !!g.proposed_plan?.length
  const reason = (g.reason === "changes" && !waiting) || (reviewing && g.reason === "owner") ? null : g.reason
  const blocker = reviewing ? null : g.blocker
  return <Show when={blocker || next || reason || g.progress || g.steps?.length}>
    <div class="goal-now">
      <Show when={blocker}><div class="goal-blocker">
        <CircleAlert aria-hidden="true" /><div><strong>{text("goals_blocked")}</strong><p class="fu-report" dir="auto">{blocker}</p></div>
      </div></Show>
      <Show when={next}>{at =>
        <div class="goal-next"><Clock3 aria-hidden="true" /><div>
          <strong>{text("followups_next", { time: props.date(at()) })}</strong>
          <Show when={g.next_reason}><p dir="auto">{g.next_reason}</p></Show>
        </div></div>
      }</Show>
      <Show when={reason}>{key => <p class="goal-reason">{text(reasons[key()])}</p>}</Show>
      <Show when={g.progress}><div class="goal-progress">
        <strong>{text("goals_manager")}</strong><p class="fu-report" dir="auto">{g.progress}</p>
      </div></Show>
      <Show when={g.steps?.length}>
        <div class="goal-plan">
          <strong>{text("goals_plan")}</strong>
          <ol class="goal-steps" aria-label={text("goals_plan")}>
            <For each={g.steps}>{step => <li data-status={step.status}>
              <Show when={step.status === "done"} fallback={
                <Show when={step.status === "doing"} fallback={<Circle aria-hidden="true" />}><CircleDot aria-hidden="true" /></Show>
              }><CircleCheck aria-hidden="true" /></Show>
              <span dir="auto">{step.text}</span><small>{text(`goals_step_${step.status}`)}</small>
            </li>}</For>
          </ol>
        </div>
      </Show>
    </div>
  </Show>
}

function TicketPlan(props: GoalProps & { goal: ProjectGoal }) {
  const text = createUiText()
  const g = props.goal
  return <>
    <Show when={g.proposed_plan && g.status !== "stopped" && g.status !== "completed"}>
      <section class="goal-ticket-plan" aria-label={text("goals_ticket_plan")}>
        <h4>{text("goals_ticket_plan")}</h4>
        <ol>
          <For each={g.proposed_plan}>{(item, index) =>
            <li>
              <span class="goal-order">{index() + 1}</span>
              <div>
                <div class="fu-line">
                  <strong dir="auto">{item.title}</strong>
                  <Show when={item.depends_on.length}><small>
                    {text("goals_requires", { items: item.depends_on.map(n => "#" + n).join(", ") })}
                  </small></Show>
                </div>
                <p dir="auto">{item.objective}</p>
                <p class="goal-criterion"><span>{text("goals_acceptance")}</span> <bdi>{item.acceptance}</bdi></p>
              </div>
            </li>
          }</For>
        </ol>
        <Show when={canDecidePlan(props.data)}>
          <p class="fu-consent">{text("goals_ticket_hint_approval")}</p>
          <div class="fu-line">
            <button type="button" class="fu-primary" onClick={() => props.apply({ action: "approve_plan", id: g.id })}>
              <Check aria-hidden="true" />{text("goals_create_tickets", { total: g.proposed_plan!.length })}
            </button>
            <button type="button" onClick={() => props.apply({ action: "reject_plan", id: g.id })}>
              {text("goals_reject_plan")}
            </button>
          </div>
        </Show>
      </section>
    </Show>
    <Show when={g.planned_tickets}>
      <section class="goal-created">
        <strong>{text("goals_created_tickets")}</strong>
        <div class="fu-line">
          <For each={g.planned_tickets}>{(id, index) =>
            <button type="button" title={id} onClick={() => props.c.openTicket(props.data, id)}>
              {text("goals_open_ticket", { index: index() + 1 })}<bdi>{id.slice(0, 8)}</bdi>
            </button>
          }</For>
        </div>
      </section>
    </Show>
  </>
}

export function GoalControls(props: GoalProps) {
  const text = createUiText()
  const { goal, activity } = props.data
  const paused = activity.paused || activity.needs_resume
  const dispatchEnabled = props.data.dispatch_enabled !== false
  // Resuming a project re-authorizes only its active goal. A paused goal stays paused.
  const activeDispatchRevoked = goal?.status === "active" && goal.mode === "manage" && !dispatchEnabled
  const ended = goal?.status === "completed" || goal?.status === "stopped"
  const [creating, setCreating] = createSignal(!goal || !!props.c.draft())
  const activityBanner = <div class="fu-banner" data-paused={String(paused)}>
    <div>
      <strong>{text(activity.needs_resume ? "goals_restart" : paused ? "goals_paused" : "goals_enabled")}</strong>
      <p>{text(paused ? "goals_resume_hint" : "goals_activity_hint")}</p>
      <Show when={paused}><p>{text(activity.scan_enabled ? "goals_scan_on" : "goals_scan_off")}</p></Show>
      <Show when={paused && activeDispatchRevoked}>
        <p class="fu-warning">{text("goals_dispatch_off")} {text("goals_pause_first")}</p>
      </Show>
    </div>
    <button type="button" class={paused ? "fu-primary" : ""} disabled={paused && activeDispatchRevoked}
      onClick={() => props.apply({ action: paused ? "resume_activity" : "pause_activity" })}>
      <Show when={paused} fallback={<CirclePause aria-hidden="true" />}><Play aria-hidden="true" /></Show>
      {text(paused ? "goals_resume_activity" : "goals_pause_activity")}
    </button>
  </div>
  return <>
    {paused && activityBanner}
    <Show when={goal}>{item => {
      const g = item()
      const proposal = g.status === "proposed"
      return <article class="goal-overview" data-status={g.status}>
        <div class="goal-heading">
          <h3 class="goal-objective" dir="auto">{g.objective}</h3>
          <div class="fu-line">
            <Show when={!paused || g.status !== "active"}><span class="fu-tag">{text(statuses[g.status])}</span></Show>
            <Show when={!proposal && !ended}><small>{text(g.mode === "manage" ? "goals_manage" : "goals_observe")}</small></Show>
          </div>
          <Show when={!paused && activeDispatchRevoked}><p class="fu-warning">{text("goals_dispatch_off")}</p></Show>
        </div>
        <TicketPlan {...props} goal={g} />
        <div class="goal-columns">
          <Show when={!proposal}><CurrentWork goal={g} paused={paused} date={props.date} /></Show>
          <div class="goal-facts">
            <EvidenceSummary evidence={g.evidence} date={props.date} />
            <div class="goal-acceptance"><small>{text("goals_acceptance")}</small><p class="fu-report" dir="auto">{g.acceptance}</p></div>
            <div class="goal-scope"><small>{text("goals_scope")}</small><p dir="auto">{g.ticket_ids.length ? g.ticket_ids.join(" · ") : text("goals_board")}</p></div>
            <Show when={g.last_check_at || (g.expires_at && !ended)}><div class="fu-line goal-times">
              <Show when={g.last_check_at}>{at => <small>{text("followups_last", { time: props.date(at()) })}</small>}</Show>
              <Show when={!ended && g.expires_at}>{at => <small>{text("followups_expiry", { time: props.date(at()) })}</small>}</Show>
            </div></Show>
          </div>
          <Show when={!ended}><div class={proposal ? "goal-actions goal-permissions" : "goal-actions"}>
            <GoalActions goal={g} paused={paused} apply={props.apply} dispatchEnabled={dispatchEnabled} />
          </div></Show>
        </div>
      </article>
    }}</Show>
    <Show when={!paused && (!goal || ended)}>
      <Show when={creating()} fallback={<button type="button" class="fu-primary" onClick={() => setCreating(true)}>
        {text("goals_new")}
      </button>}>
        <StartGoal c={props.c} apply={props.apply} dispatchEnabled={dispatchEnabled} />
      </Show>
    </Show>
    {!paused && activityBanner}
  </>
}
