import { Orchestration } from "./Orchestration"
import { createEffect, createMemo, createSignal, For, Show } from "solid-js"
import type { JSX } from "@solidjs/web"
import type { ChatItem } from "@shared/types/chatMessages"
import { appStore } from "@shared/store/appStore/state"
import { isDefaultSupervisor } from "@/lib/supervisor"
import { boardCountsKnown, projectBoardClient, type ProjectBoardPage } from "@services/tickets/projectBoard"
import { ticketWorkLabels, ticketWorkStatusLabel, workExecutionRecord } from "@services/tickets/ticketWorkLabels"
import type { Work, WorkView } from "@services/tickets/types"
import type { TicketWorkController } from "../work/createTicketWork"
import { createStoreSelector } from "../../state/createStoreSelector"
import { createUiLocale, createUiText } from "../../shell/uiText"

export interface OrganizationActions {
  managerProjectId?: string | null
  onProjectBoard?: (opener: HTMLElement, ticketId?: string) => void
  onProjectSession?: (id: string, projectId: string) => void
  supervisorTickets?: Pick<TicketWorkController, "state" | "connected" | "error">
  onSupervisorTicket?: (id: string | null) => void
}

const rowClass = "flex w-full min-w-0 items-start gap-2 rounded-md px-1.5 py-2 text-start hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
const linkClass = "shrink-0 rounded px-1 py-1 text-xs font-medium text-primary hover:underline focus-visible:ring-2 focus-visible:ring-ring"

function activity(chat: ChatItem): Parameters<ReturnType<typeof createUiText>>[0] | null {
  switch (chat.activity) {
    case "waiting_children": return "org_wait_children"
    case "waiting_user": return "org_wait_user"
    case "waiting_bash": return "org_wait_tool"
    case "running": return "running_1f0eb99b"
    case "terminal": return chat.lastRunStatus === "error" ? "failed_28384d7a" : "org_activity_ended"
    case "idle": return "org_activity_idle"
    default: return chat.isRunning ? "running_1f0eb99b" : null
  }
}

function role(chat: ChatItem, manager: boolean) {
  if (isDefaultSupervisor(chat)) return "org_supervisor"
  if (manager) return "project_manager_chat"
  if (chat.kind === "child") return "org_child"
  if (chat.workerOrigin === "project_manager") return "org_worker_manager"
  if (chat.workerOrigin === "supervisor") return "org_worker_supervisor"
  return "org_root"
}

function priority(ticket: Work) {
  return ticket.blocked || ticket.state === "blocked" ? 0 : ticket.state === "submitted" ? 1 : ticket.state === "active" ? 2 : 3
}

function TicketRows(props: {
  rows: { ticket: Work, view?: WorkView }[]
  onSelect: (id: string, source: HTMLElement) => void
}) {
  const locale = createUiLocale()
  const preview = createMemo(() => props.rows.filter(({ ticket }) => ticket.kind === "work" && !ticket.archived)
    .sort((a, b) => priority(a.ticket) - priority(b.ticket) || b.ticket.updated_seq - a.ticket.updated_seq).slice(0, 4))
  return <ul class="min-w-0 text-xs"><For each={preview()} keyed={(row) => row.ticket.id}>{(row) => {
    const ticket = () => row().ticket
    const label = () => {
      locale()
      const view = row().view
      return view ? ticketWorkStatusLabel(view) : ticketWorkLabels[ticket().state]
    }
    const runtime = () => {
      const view = row().view
      if (!view || !view.ticket.active_assignment) return
      return workExecutionRecord(view).runtime
    }
    return <li><button type="button" class={rowClass} onClick={(event) => props.onSelect(ticket().id, event.currentTarget)}>
      <span class="min-w-0 flex-1">
        <span class="block truncate font-medium" title={ticket().contract.title}>{ticket().contract.title || ticket().id}</span>
        <Show when={ticket().blocked?.reason}>{(reason) => <span class="mt-1 block line-clamp-2 text-destructive">{reason()}</span>}</Show>
        <Show when={runtime()}>{(run) => <span class="mt-1 block truncate font-mono text-muted-foreground"
          title={run().session_id + " · " + run().run_id}>{run().session_id} · {run().run_id}</span>}</Show>
      </span>
      <span class="inspector-ticket-status text-muted-foreground">{label()}</span>
    </button></li>
  }}</For></ul>
}

function ProjectOrganization(props: OrganizationActions & { id: string, sessionId: string }) {
  const text = createUiText()
  const [version, refresh] = createSignal(0)
  const [page, setPage] = createSignal<ProjectBoardPage | undefined>()
  const [failed, setFailed] = createSignal(false)
  const chats = createStoreSelector(appStore, (state) => state.chats)
  const workers = createMemo(() => chats().filter((item) => item.kind === "root" && !item.parentSessionId &&
    item.id !== props.sessionId && item.workerOrigin === "project_manager" && item.config.projectId === props.id))
  createEffect(version, () => {
    const request = new AbortController()
    const id = props.id
    setPage(undefined)
    setFailed(false)
    void projectBoardClient.page(id, false, undefined, request.signal).then((next) => {
      if (request.signal.aborted) return
      if (next.data.project_id !== id || !boardCountsKnown(next)) setFailed(true)
      else setPage(next)
    }).catch(() => { if (!request.signal.aborted) setFailed(true) })
    return () => request.abort()
  })
  return <div data-manager-organization>
    <div class="flex flex-wrap items-center justify-between gap-1">
      <h4 class="text-xs font-semibold">{text("org_tickets")}</h4>
      <button type="button" class={linkClass} onClick={(e) => props.onProjectBoard?.(e.currentTarget)}>{text("org_board_open")}</button>
    </div>
    <Show when={page()} fallback={<p role="status" class="text-xs text-muted-foreground">
      {text(failed() ? "org_board_error" : "project_work_loading")}
      <Show when={failed()}><button type="button" class={linkClass} onClick={() => refresh(v => v + 1)}>{text("retry_b8784c8d")}</button></Show>
    </p>}>{(snapshot) => <>
      <div class="flex flex-wrap items-center justify-between gap-1 text-xs text-muted-foreground">
        <span>{text("org_snapshot")} · {snapshot().data.counts.total ? text("org_ticket_counts", {
          active: snapshot().data.counts.doing, blocked: snapshot().data.counts.blocked,
        }) : text("org_no_tickets")}</span>
        <button type="button" class={linkClass} onClick={() => refresh(v => v + 1)}>{text("refresh_aee88743")}</button>
      </div>
      <TicketRows rows={snapshot().data.rows} onSelect={(id, opener) => props.onProjectBoard?.(opener, id)} />
    </>}</Show>
    <Show when={workers().length}>
      <div class="mt-3 flex flex-wrap items-center justify-between gap-1 text-xs">
        <h4 class="font-semibold">{text("sessions_c980de33")}</h4>
        <span class="text-muted-foreground">{text("session_worker_role")} · {workers().length}</span>
      </div>
      <ul class="mt-1 max-h-40 overflow-y-auto text-xs"><For each={workers()} keyed={(worker) => worker.id}>{(worker) => (
        <li><button type="button" class={rowClass} onClick={() => props.onProjectSession?.(worker().id, props.id)}>
          <span class="min-w-0 flex-1 truncate">{worker().title || worker().id}</span>
          <span class="shrink-0 font-medium">{text("session_worker_role")}</span>
          <Show when={activity(worker())}>{(status) => <span class="text-muted-foreground">{text(status())}</span>}</Show>
        </button></li>
      )}</For></ul>
    </Show>
  </div>
}

export function Organization(props: OrganizationActions & {
  session: ChatItem
  header?: (role: string, activity?: string) => JSX.Element
}) {
  const text = createUiText()
  const projects = createStoreSelector(appStore, (state) => state.projects)
  const project = createMemo(() => {
    const id = props.session.config.projectId
    return id ? projects()[id] : undefined
  })
  const manager = createMemo(() => {
    const chat = props.session, scope = project()
    return !isDefaultSupervisor(chat) && chat.kind === "root" && !chat.parentSessionId &&
      scope?.status === "active" && scope.id === props.managerProjectId && scope.project_manager_session_id === chat.id ? scope.id : null
  })
  const supervisor = createMemo(() => {
    const controller = props.supervisorTickets
    const state = controller?.state
    return isDefaultSupervisor(props.session) && controller?.connected && !controller.error &&
      state?.current.complete && state.current.scope.binding.supervisor_session_id === props.session.id ? state : null
  })
  const roleLabel = createMemo(() => text(role(props.session, Boolean(manager()))))
  const activityLabel = createMemo(() => {
    const status = activity(props.session)
    return status ? text(status) : undefined
  })
  return <section class="inspector-row space-y-2" aria-label={text("org_scope")} data-organization>
    {props.header ? props.header(roleLabel(), activityLabel()) : (
      <div class="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <h3 class="text-sm font-semibold">{roleLabel()}</h3>
        <Show when={activityLabel()}>{(status) => <span class="text-xs text-muted-foreground">{status()}</span>}</Show>
      </div>
    )}
    <Show when={project()?.name}>{(name) => <p class="truncate text-xs text-muted-foreground">{name()}</p>}</Show>
    <Show when={props.session.kind === "child" && props.session.parentSessionId}>{(id) =>
      <p class="truncate text-xs text-muted-foreground" title={id()}>{text("org_parent")} · {id()}</p>
    }</Show>
    <Show when={props.session.runningChildCount}>{(count) =>
      <p class="text-xs text-muted-foreground">{text("org_child_count", { count: count() })}</p>
    }</Show>
    <Show when={!props.session.localTextChat}>
      <Orchestration session={props.session} projectId={manager()} onProjectBoard={props.onProjectBoard} onProjectSession={props.onProjectSession} />
    </Show>
    <Show when={manager() && JSON.stringify([manager(), props.session.id, props.session.createdAtExact ?? props.session.createdAt])} keyed>{(_binding) =>
      <ProjectOrganization id={manager()!} sessionId={props.session.id} onProjectBoard={props.onProjectBoard} onProjectSession={props.onProjectSession} />
    }</Show>
    <Show when={supervisor()}>{(state) => <>
      <div class="flex flex-wrap items-center justify-between gap-1">
        <h4 class="text-xs font-semibold">{text("org_tickets")} · {state().current.scope.overview.data.work_count}</h4>
        <button type="button" class={linkClass} onClick={() => props.onSupervisorTicket?.(null)}>{text("org_board_open")}</button>
      </div>
      <TicketRows rows={Object.values(state().works).map((view) => ({ ticket: view.ticket, view }))}
        onSelect={(id) => props.onSupervisorTicket?.(id)} />
    </>}</Show>
  </section>
}
