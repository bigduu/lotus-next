import { ArrowLeft, Check, ChevronRight, Inbox, RefreshCw, Target } from "@lucide/solid"
import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js"
import type { GoalAction, ProjectReports } from "@services/projectGoals"
import { createUiLocale, createUiText } from "../shell/uiText"
import { ResponsiveDialogDescription, ResponsiveDialogTitle } from "../ui/responsive-dialog"
import { EvidenceSummary, GoalControls } from "./GoalControls"
import { createGoalController, goalScope } from "./controller"
import type { GoalPanel } from "./launcher"
import "../followups/followups.css"
import "./projectGoals.css"
import "./reportList.css"

const reportLabels = {
  progress: "goals_progress", blocked: "goals_blocked", review: "goals_review",
  completed: "followups_status_completed", dispatched: "goals_dispatched", stopped: "goals_stopped",
} as const

type DialogProps = { panel: GoalPanel; onWriting: (writing: boolean) => void }
type ViewProps = DialogProps & { projectId: string | null; scope: string; navigate: (id: string | null) => void }

type ReportFilter = "all" | "unread"

function Reports(props: ViewProps & {
  data: ProjectReports
  apply: (action: GoalAction) => void
  date: (at: string) => string
  filter: ReportFilter
  onFilter: (filter: ReportFilter) => void
}) {
  const text = createUiText()
  const inbox = props.projectId === null
  const reports = createMemo(() => props.data.reports.filter(report => props.panel.project(report.project_id)))
  const unread = createMemo(() => reports().filter(report => !report.read))
  const visible = () => props.filter === "unread" ? unread() : reports()
  return <Show when={reports().length} fallback={
    <Show when={inbox}><div class="fu-empty" tabindex={-1} data-report-empty=""><Inbox aria-hidden="true" /><p>{text("goals_no_reports")}</p></div></Show>
  }>
    <div class="goal-reports" onKeyDown={event => {
      // Focus can advance to a new action before the original key is released.
      if (inbox && event.key === "Enter" && event.repeat) event.preventDefault()
    }}>
      <div class="fu-line goal-report-tools">
        <Show when={!inbox}><strong>{text("followups_reports")}</strong></Show>
        <div class="goal-report-filters" role="group" aria-label={text("followups_reports")}>
          <button type="button" data-report-action="all" aria-pressed={props.filter === "all" ? "true" : "false"} onClick={() => props.onFilter("all")}>
            {text("goals_all_reports")}<span aria-hidden="true">{reports().length}</span>
          </button>
          <button type="button" data-report-action="unread" aria-pressed={props.filter === "unread" ? "true" : "false"} onClick={() => props.onFilter("unread")}>
            {text("goals_unread_only")}<span aria-hidden="true">{unread().length}</span>
          </button>
        </div>
        <Show when={unread().length > 1}>
          <button type="button" data-report-action="ack-all" class="goal-report-ack" onClick={() => props.apply({ action: "ack", ids: unread().map(item => item.id) })}>
            <Check aria-hidden="true" />{text("followups_read_all")}
          </button>
        </Show>
      </div>
      <For each={visible()} fallback={<p role="status" class="fu-empty">{text("goals_no_unread")}</p>}>{report =>
        <article class="goal-report" data-report-id={report.id} data-unread={String(!report.read)}>
          <div class="fu-line goal-report-heading">
            <Show when={inbox}><strong dir="auto">{props.panel.project(report.project_id)?.name}</strong></Show>
            <span class="goal-report-kind" data-kind={report.kind}>{text(reportLabels[report.kind])}</span>
            <Show when={report.origin}>{origin =>
              <small>{text(origin() === "manager" ? "goals_manager" : "goals_host")}</small>
            }</Show>
            <time datetime={report.created_at}>{props.date(report.created_at)}</time>
          </div>
          <p class="fu-report" dir="auto">{report.text}</p>
          <EvidenceSummary evidence={report.evidence} date={props.date} />
          <Show when={inbox || !report.read}>
            <div class="fu-line goal-report-actions">
              <Show when={!report.read}>
                <button type="button" data-report-action="ack" onClick={() => props.apply({ action: "ack", ids: [report.id] })}>
                  <Check aria-hidden="true" />{text("followups_read")}
                </button>
              </Show>
              <Show when={inbox}>
                <button type="button" data-report-action="open" class="goal-report-open" onClick={() => props.navigate(report.project_id)}>
                  {text("goals_open")}<ChevronRight aria-hidden="true" />
                </button>
              </Show>
            </div>
          </Show>
        </article>
      }</For>
    </div>
  </Show>
}

// A snapshot owns its actions and revision. Carry only focus coordinates
// across replacements, and resolve them against the newly authorized rows.
function inboxFocus(body: () => HTMLDivElement) {
  const rows = () => Array.from(body().querySelectorAll<HTMLElement>("[data-report-id]"))
  let pending: { order: string[]; action: string; top: number } | undefined
  function capture() {
    const active = document.activeElement
    if (!(active instanceof HTMLButtonElement) || !body().contains(active)) return
    const action = active.dataset.reportAction
    if (!action) return
    const list = rows()
    const index = list.findIndex(row => row.contains(active))
    const order = index < 0 ? [] : [...list.slice(index), ...list.slice(0, index).reverse()]
    pending = { order: order.map(row => row.dataset.reportId!), action, top: body().scrollTop }
    // The disabled fieldset cannot hold focus while an acknowledgement is pending.
    body().focus({ preventScroll: true })
  }
  function restore() {
    const saved = pending
    pending = undefined
    if (!saved || document.activeElement !== body() || !body().isConnected) return
    const byId = new Map(rows().map(row => [row.dataset.reportId, row]))
    const row = saved.order.map(id => byId.get(id)).find(Boolean)
    const actions = (root: HTMLElement) => Array.from(root.querySelectorAll<HTMLButtonElement>("button[data-report-action]:enabled"))
    const available = actions(row ?? body())
    const next = available.find(button => button.dataset.reportAction === saved.action)
      ?? (row ? available[0] : undefined)
      ?? body().querySelector<HTMLElement>(".goal-report-filters [aria-pressed=true], [data-report-empty]")
    body().scrollTop = saved.top
    next?.focus({ preventScroll: true })
    next?.scrollIntoView({ block: "nearest" })
  }
  return { capture, restore }
}

function View(props: ViewProps) {
  const text = createUiText()
  const locale = createUiLocale()
  const id = props.projectId
  const c = createGoalController(props.panel, id, props.scope)
  const [filter, setFilter] = createSignal<ReportFilter>("all")
  let body!: HTMLDivElement
  const focus = id === null ? inboxFocus(() => body) : undefined
  createEffect(() => [c.snapshot(), c.busy()] as const, ([, busy]) => {
    if (!busy && props.panel.current()) focus?.restore()
  })
  // The Personal Bot dialog can outlive a project archived during a write.
  createEffect(c.writing, writing => {
    if (!writing) return
    props.onWriting(true)
    return () => { props.onWriting(false) }
  })
  const date = (at: string) => new Date(at).toLocaleString(locale(), { dateStyle: "medium", timeStyle: "short" })
  return <>
    <header class="fu-header">
      <div class="fu-line">
        <Show when={id !== null && props.panel.projectId === null} fallback={
          <span class="fu-icon"><Show when={id} fallback={<Inbox aria-hidden="true" />}><Target aria-hidden="true" /></Show></span>
        }>
          <button type="button" aria-label={text("goals_reports")} disabled={c.busy()} onClick={() => props.navigate(null)}>
            <ArrowLeft aria-hidden="true" />
          </button>
        </Show>
        <ResponsiveDialogTitle class="leading-tight">
          {text(id ? "goals_title" : "goals_reports")}
          <Show when={id}>{projectId => <span class="goal-project" dir="auto">{props.panel.project(projectId())?.name}</span>}</Show>
        </ResponsiveDialogTitle>
        <button type="button" class="fu-refresh" aria-label={text("followups_reload")} title={text("followups_reload")}
          disabled={c.busy() || c.error() === "goals_denied"} onClick={c.refresh}>
          <RefreshCw aria-hidden="true" />
        </button>
      </div>
      <ResponsiveDialogDescription>{text(id ? "goals_lifetime" : "goals_reports_hint")}</ResponsiveDialogDescription>
    </header>
    <div ref={el => { body = el }} class="fu-body" tabindex={id === null ? -1 : undefined} data-view={id === null ? "inbox" : "project"} aria-busy={c.busy() ? "true" : "false"}>
      <Show when={c.error()}>{error => <p role="alert" class="fu-warning">{text(error())}</p>}</Show>
      <Show when={c.loading()}><p role="status">{text("loading_4927a53b")}</p></Show>
      <Show when={c.writing() || c.saved()}>
        <p role="status" class="fu-receipt">{text(c.writing() ? "followups_saving" : "followups_updated")}</p>
      </Show>
      <Show when={c.snapshot()} keyed>{data => {
        if (focus) onCleanup(() => {
          if (props.panel.current() && c.snapshot() && c.snapshot() !== data) focus.capture()
        })
        const apply = (action: GoalAction) => {
          if (action.action !== "ack") body.scrollTop = 0
          else if (c.snapshot() === data && !c.busy()) focus?.capture()
          void c.apply(data, action)
        }
        return <fieldset class="goal-content" disabled={c.busy()}>
          {"project_id" in data && <GoalControls c={c} apply={apply} date={date} data={data} />}
          <Reports {...props} data={data} apply={apply} date={date} filter={filter()} onFilter={setFilter} />
        </fieldset>
      }}</Show>
    </div>
  </>
}

export function ProjectGoalDialog(props: DialogProps) {
  const text = createUiText()
  // Changing projects tears down the old reader, form, and private report content.
  const [projectId, navigate] = createSignal(props.panel.projectId)
  return <Show when={goalScope(props.panel, projectId())} keyed fallback={<div class="grid gap-3 p-5">
    <ResponsiveDialogTitle>{text("goals_title")}</ResponsiveDialogTitle>
    <p role="alert">{text("goals_denied")}</p>
  </div>}>
    {scope => <View {...props} projectId={projectId()} scope={scope} navigate={navigate} />}
  </Show>
}
