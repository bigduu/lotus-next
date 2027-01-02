import { ChevronRight, Circle, CircleCheck, CircleDashed, CircleDot, FileText, GitPullRequest, Kanban, List, RefreshCw } from "@lucide/solid"
import { createEffect, createMemo, createSignal, For, Show } from "solid-js"
import { Dynamic } from "@solidjs/web"

import "@/lib/project-work/ProjectWorkBoard.css"
import { isCommandComposing } from "@/lib/commandComposition"
import type { WorkCommandContext, WorkPlanningQuery } from "@/lib/project-work/projectWorkControls"
import { ticketWorkLabels } from "@services/tickets/ticketWorkLabels"
import type { ProjectManifest } from "@services/project"
import { isSubmission } from "@services/tickets/ownerControlReceipts"
import { boardCountsKnown, projectBoardClient, type BindWorkSessionRequest, type BoardStage, type ProjectBoardPlanningQuery, type ProjectBoardRow, type WorkExecutionSession } from "@services/tickets/projectBoard"
import { getBackendStorageScope, getErrorMessage, isApiError } from "@services/api"
import type { SprintFilter } from "@services/tickets/sprints"
import type { SnapshotRef } from "@services/tickets/types"
import { clearWorkSessionBinding, readWorkSessionBinding, rememberWorkSessionBinding } from "@services/tickets/workSessionBindingReceipt"

import { createUiLocale, createUiText } from "../shell/uiText"
import { Button } from "../ui/button"
import { createProjectScan } from "./createProjectScan"
import { createProjectWorkBoard } from "./createProjectWorkBoard"
import { createWorkPlanning } from "./createWorkPlanning"
import { bindingBlockedByControl, pendingOwnerControl, type ControlResult } from "./ownerControlState"
import { ProjectSources, type SourceActions } from "./ProjectSources"
import { ProjectUsage, type OpenProjectSettings } from "./ProjectUsage"
import { ProjectScanSummary } from "./ProjectScanSummary"
import { ProjectDelivery } from "./ProjectDelivery"
import { ProjectSprintPanel } from "./ProjectSprintPanel"
import { ProjectWorkOwnerControls, ProjectWorkPlanningControls, ProjectWorkQueryFields, WorkRequestFeedback, type ProjectWorkOwnerControlsProps, type ProjectWorkPlanningControlsProps } from "./ProjectWorkControls"
import { ProjectWorkPlanningRead } from "./ProjectWorkPlanningRead"
import { ProjectTicketActions } from "./ProjectTicketActions"
import { TicketSubmissionDecision } from "./TicketSubmissionDecision"
import { projectWorkControlsCopy } from "./projectWorkControlsCopy"
import { ContextRevision, WorkDetails, type OpenWorkSession } from "./WorkDetails"

export type { OpenWorkSession } from "./WorkDetails"
export interface ProjectWorkBoardControls {
  planning?: Omit<ProjectWorkPlanningControlsProps, "copy"> | null
  owner?: Omit<ProjectWorkOwnerControlsProps, "copy"> | null
}

export interface ProjectWorkBoardProps extends SourceActions {
  project: ProjectManifest
  ownerAccess: boolean
  controls?: ProjectWorkBoardControls
  onOpenSession?: OpenWorkSession
  onSettings?: OpenProjectSettings
  initialTicketId?: string
  executionSession?: WorkExecutionSession
}

interface WorkBindingAttempt {
  request: BindWorkSessionRequest
  status: "sending" | "dispatched" | "failed" | "uncertain" | "stale"
  committed?: boolean
  error?: string
  rejectedSnapshot?: SnapshotRef
}

const stages = {
  todo: { label: "project_work_todo", icon: Circle },
  doing: { label: "project_work_doing", icon: CircleDot },
  testing: { label: "project_work_testing", icon: CircleDashed },
  done: { label: "project_work_done", icon: CircleCheck },
} as const
const stageNames = Object.keys(stages) as BoardStage[]

function matchesSelectedWork(work: ProjectWorkPlanningControlsProps["work"], row: ProjectBoardRow) {
  return work.id === row.ticket.id && work.generation === row.ticket.generation
    && work.recordRevision === row.ticket.record_revision && work.state === row.ticket.state
}

function commandAtSnapshot(command: WorkCommandContext | null | undefined, row: ProjectBoardRow, snapshot: SnapshotRef) {
  return command?.binding?.scope_id === row.ticket.scope_id && command.expectedSeq === snapshot.seq
    && command.expectedEpoch === snapshot.authority_epoch ? command : null
}

export function ProjectWorkBoard(props: ProjectWorkBoardProps) {
  const text = createUiText()
  const locale = createUiLocale()
  const localTime = createMemo(() => new Intl.DateTimeFormat(locale(), { dateStyle: "medium", timeStyle: "short" }))
  const [mode, setMode] = createSignal<"list" | "board" | "delivery">("board")
  const [deliveryLimit, setDeliveryLimit] = createSignal(12)
  const canViewDelivery = () => props.ownerAccess && props.project.status === "active" && !props.executionSession
  const delivery = () => mode() === "delivery" && canViewDelivery()
  const [cancelled, setCancelled] = createSignal(false)
  const [selectedId, setSelectedId] = createSignal<string | null>(null)
  const [filter, setFilter] = createSignal<SprintFilter | null>(null)
  const [planningOpen, setPlanningOpen] = createSignal(false)
  const [planningQuery, setPlanningQuery] = createSignal<WorkPlanningQuery>({
    order: null, priority: null, deadline: "any", asOf: new Date().toISOString(),
  })
  const planningRequest = createMemo<ProjectBoardPlanningQuery | undefined>(() => {
    const { order, priority, deadline, asOf } = planningQuery()
    const overdue = deadline === "overdue" ? asOf : null
    if (!order && !priority && !overdue) return undefined
    return { ...(order && { order }), ...(priority && { priority }), ...(overdue && { overdue_as_of: overdue }) }
  })
  const changePlanningQuery = (next: WorkPlanningQuery) => {
    setSelectedId(null)
    setPlanningOpen(false)
    const startingOverdue = next.deadline === "overdue" && planningQuery().deadline !== "overdue"
    setPlanningQuery({ ...next, asOf: startingOverdue ? new Date().toISOString() : next.asOf })
  }
  const [viewBinding, setBinding] = createSignal<WorkBindingAttempt>()
  const restoredBinding = createMemo(() => {
    const session = props.ownerAccess ? props.executionSession : undefined
    const request = session && readWorkSessionBinding(session)
    return request ? { request, status: "uncertain" as const } : undefined
  })
  const binding = (): WorkBindingAttempt | undefined => {
    const session = props.executionSession, attempt = viewBinding()
    const request = attempt?.request
    return session && request?.session_id === session.id && request.session_created_at === session.createdAt
      && request.project_id === session.projectId ? attempt : restoredBinding()
  }
  const [usageRevision, setUsageRevision] = createSignal(1)
  const scan = createProjectScan(() => props.ownerAccess && props.project.status === "active" ? props.project.id : "")
  const board = createProjectWorkBoard(
    () => props.project.id, cancelled, filter, () => props.ownerAccess,
    (displayed) => {
      const id = selectedId(), attempt = binding()
      const boundDetail = (attempt?.committed || attempt?.status === "uncertain") && attempt.request.work_id === id
      return !planningOpen() && (!id || boundDetail || !displayed.data.rows.some((row) => row.ticket.id === id))
    },
    planningRequest,
  )
  createEffect(board.supportsPlanning, (supported) => {
    if (supported === false && planningRequest()) {
      changePlanningQuery({ ...planningQuery(), order: null, priority: null, deadline: "any" })
    }
  })
  const page = board.page
  const rows = () => page()?.data.rows ?? []
  const unplaced = createMemo(() => rows().filter((row) => row.stage === null))
  const selected = createMemo(() => rows().find((row) => row.ticket.id === selectedId()))
  const workPlanning = createWorkPlanning(
    () => props.project.id, page, selected,
    () => props.ownerAccess && !props.controls?.planning, () => props.project.status === "active",
    board.busy, () => board.refreshLoaded(() => props.ownerAccess),
  )
  const scoped = (row: ProjectBoardRow) => {
    const current = page()
    if (!props.ownerAccess || !current || current.data.project_id !== props.project.id) return []
    const { id, record_revision } = row.ticket
    return (current.scoped_actions_v2?.[id] ?? []).filter(item =>
      item.target_kind === "ticket" && item.target_id === id && item.revision === record_revision)
  }
  const ownerAction = (row: ProjectBoardRow) => scoped(row)
    .filter(item => item.allowed && !item.reason && item.responsible === "user").map(item => item.action)
  const deliveryScope = createMemo(() => {
    const data = page()
    if (!data || !delivery() || board.error() || data.data.project_id !== props.project.id) return
    const decisions = new Set(data.data.rows.filter(row => data.scoped_actions_v2 !== undefined
      ? ownerAction(row).some(action => action === "accept" || action === "resolve_draft_questions")
      : row.ticket.state === "submitted" && row.ticket.current_submission && row.ticket.contract.user_acceptance_required)
      .map(row => row.ticket.id))
    return { page: data, decisions, manager: props.project.project_manager_session_id, revision: props.project.revision }
  })
  const actions = () => {
    const row = selected()
    if (!row) return []
    if (page()?.scoped_actions_v2 !== undefined) return ownerAction(row)
    const available = page()?.owner_actions?.[row.ticket.id]
    return Array.isArray(available) ? available : []
  }
  const legacy = () => page()?.scoped_actions_v2 === undefined && !page()?.owner_actions
  const actionLabel = (row: ProjectBoardRow) => {
    const available = ownerAction(row)
    if (available.includes("accept")) return text("org_owner_review")
    if (available.includes("resolve_draft_questions")) return text("org_owner_input")
    if (scoped(row).some(item => item.action === "start" && item.reason === "dispatch_blocked"))
      return text("org_dispatch_blocked")
  }
  // Capture board identity at send time. Closing details must not lose a
  // committed dispatch, and a different Project must never adopt its result.
  const refreshAfterCommand = () => {
    const project = props.project.id, snapshot = page()?.snapshot, target = selected()?.ticket
    const sameProject = () => props.ownerAccess && props.project.id === project
      && page()?.snapshot.authority_epoch === snapshot?.authority_epoch
    return async (includeCancelled = false) => {
      // Keep the initiating detail visible while a cancelled Ticket's
      // Assignment can still be awaiting runtime confirmation.
      if (includeCancelled && !cancelled() && sameProject() && target && target.id === selectedId()
        && target.generation === selected()?.ticket.generation && target.scope_id === selected()?.ticket.scope_id) {
        linkedTicket = target.id
        requestedOffset = 0
        setCancelled(true)
      } else await board.refreshLoaded(sameProject)
    }
  }
  const pendingControl = createMemo(() => {
    const ticket = selected()?.ticket, snapshot = page()?.snapshot
    return props.ownerAccess && !props.controls?.owner && ticket?.kind === "work" && snapshot
      ? pendingOwnerControl(ticket, snapshot) : null
  })
  // Snapshot changes and a new action list remount the form. Keep the result
  // with the same owner, project, ticket and generation across that readback.
  const resultKey = createMemo(() => {
    const ticket = selected()?.ticket
    return props.ownerAccess && ticket && JSON.stringify([getBackendStorageScope(), props.project.id,
      ticket.scope_id, page()?.snapshot.authority_epoch, ticket.id, ticket.generation])
  })
  const [feedback, setFeedback] = createSignal<{ key: string; result: ControlResult }>()
  const reportResult = () => {
    const key = resultKey()
    return (result?: ControlResult) => {
      if (key && key === resultKey()) setFeedback(result && { key, result })
    }
  }
  const currentResult = () => feedback()?.key === resultKey() ? feedback()?.result : undefined
  const nativeTarget = () => {
    const ticket = selected()?.ticket
    return props.ownerAccess && props.project.status === "active" && !props.executionSession && !bindingToRecover()
      && (page()?.project_run_v1 === true || page()?.ticket_owner_actions_v1 === true)
      && ticket?.kind === "work" && !ticket.archived && (actions().length > 0 || pendingControl())
  }
  const pendingDecision = () => {
    const item = pendingControl()
    return !!item && item !== "unreadable" && isSubmission(item)
  }
  const acceptanceTarget = createMemo(() => {
    const ticket = selected()?.ticket
    if (props.controls?.owner || !props.ownerAccess || props.project.status !== "active" || ticket?.kind !== "work") return null
    // After a lost Reject the Work may already be Ready. Keep the receipt
    // accessible even though the original form has left the action list.
    if (ticket.state !== "submitted" && ticket.state !== "accepted" && !pendingDecision()) return null
    return JSON.stringify([resultKey(), ticket.contract_revision, ticket.current_submission])
  })
  const bindingTarget = () => {
    const session = props.executionSession
    return props.ownerAccess && props.project.status === "active"
      && session?.projectId === props.project.id && page()?.bind_execution_session_available === true ? session : undefined
  }
  const matchingBinding = () => {
    const attempt = binding(), target = bindingTarget()
    return attempt && target && attempt.request.work_id === selectedId()
      && attempt.request.session_id === target.id && attempt.request.session_created_at === target.createdAt
      ? attempt : undefined
  }
  const retryableBinding = () => {
    const attempt = matchingBinding()
    return attempt?.status === "failed" && !attempt.committed ? attempt : undefined
  }
  const bindingToRecover = () => {
    const attempt = binding()
    return attempt?.status === "uncertain" || (attempt?.status === "failed" && attempt.committed) ? attempt : undefined
  }
  const bindingBlocked = (workId: string) => {
    const snapshot = page()?.snapshot
    return !snapshot || bindingBlockedByControl(workId, rows().find(row => row.ticket.id === workId)?.ticket, snapshot)
  }
  const canBind = () => {
    const ticket = selected()?.ticket
    const active = binding(), attempt = matchingBinding()
    if (!bindingTarget() || active?.status === "dispatched" || bindingToRecover() || !ticket || bindingBlocked(ticket.id)) return false
    return Boolean(retryableBinding()) || (ticket?.kind === "work" && !ticket.active_assignment
        && !ticket.paused && !ticket.archived && (ticket.state === "draft" || ticket.state === "ready")
        && (attempt?.status !== "stale" || page()?.snapshot !== attempt.rejectedSnapshot))
  }
  const refreshBinding = (request: BindWorkSessionRequest) => void board.refreshLoaded(() => {
    const target = props.executionSession, id = selectedId()
    return target?.id === request.session_id && target.createdAt === request.session_created_at
      && target.projectId === request.project_id && (!id || id === request.work_id)
  })
  const sendBinding = async (target: WorkExecutionSession, request: BindWorkSessionRequest, attempt?: WorkBindingAttempt) => {
    if (board.busy() || binding()?.status === "sending" || !navigator.onLine || bindingBlocked(request.work_id)) return
    const committed = attempt?.committed
    rememberWorkSessionBinding(target, request)
    setBinding({ request, status: "sending", committed })
    try {
      const result = await projectBoardClient.bindExecutionSession(request)
      if (result.status === "dispatched") clearWorkSessionBinding(target, request)
      if (binding()?.request === request) {
        setBinding(result.status === "dispatched"
          ? { request, status: "dispatched", committed: true }
          : { request, status: "failed", committed: true, error: result.error })
        refreshBinding(request)
      }
    } catch (failure) {
      if (binding()?.request !== request) return
      const message = getErrorMessage(failure)
      if (!committed && isApiError(failure) && failure.status === 409 && message === "revision_conflict") {
        // Bamboo rejected the stale card before committing this operation.
        clearWorkSessionBinding(target, request)
        setBinding({ request, status: "stale", error: text("project_work_bind_revision_conflict"), rejectedSnapshot: page()?.snapshot })
        refreshBinding(request)
      } else {
        const uncertain = !committed && (attempt?.status === "uncertain"
          || !isApiError(failure) || failure.status === 408 || failure.status >= 500)
        if (!committed && !uncertain) clearWorkSessionBinding(target, request)
        setBinding({ request, status: uncertain ? "uncertain" : "failed", committed, error: message })
        if (committed || uncertain) refreshBinding(request)
      }
    }
  }
  const bindSession = () => {
    const target = bindingTarget(), ticket = selected()?.ticket
    if (!target || !ticket || !canBind()) return
    const attempt = retryableBinding()
    const request = attempt?.request ?? {
      operation_id: crypto.randomUUID(), project_id: target.projectId, work_id: ticket.id,
      expected_record_revision: ticket.record_revision, session_id: target.id, session_created_at: target.createdAt,
    }
    void sendBinding(target, request, attempt)
  }
  const retryBinding = () => {
    const target = bindingTarget(), attempt = bindingToRecover()
    if (target && attempt) void sendBinding(target, attempt.request, attempt)
  }
  const detailKey = createMemo(() => {
    const item = selected()?.ticket
    const snapshot = page()?.snapshot
    return item && snapshot ? JSON.stringify([
      props.project.id, props.project.revision, snapshot.commit, snapshot.seq, snapshot.authority_epoch, item.id, item.generation,
      item.active_assignment, item.record_revision,
    ]) : null
  })
  const planning = createMemo(() => {
    const row = selected(), controls = props.controls?.planning
    return row && controls && matchesSelectedWork(controls.work, row) ? controls : null
  })
  const ownerControls = createMemo(() => {
    const row = selected(), controls = props.controls?.owner
    return row && controls && matchesSelectedWork(controls.work, row)
      && controls.work.contractRevision === row.ticket.contract_revision
      && controls.work.currentSubmissionId === row.ticket.current_submission ? controls : null
  })
  const staleControls = () => {
    const id = selected()?.ticket.id
    return id && ((props.controls?.planning?.work.id === id && !planning()) || (props.controls?.owner?.work.id === id && !ownerControls()))
  }
  const ownerCommands = createMemo(() => {
    const commands = ownerControls()?.commands, row = selected(), snapshot = page()?.snapshot
    return commands && row && snapshot
      ? Object.fromEntries(Object.entries(commands).filter(([, command]) => commandAtSnapshot(command, row, snapshot))) : {}
  })
  const count = (key: keyof NonNullable<ReturnType<typeof page>>["data"]["counts"]) => {
    const current = page()
    return current && boardCountsKnown(current) ? current.data.counts[key] : "?"
  }
  const stageLabel = (stage: BoardStage) => text(stages[stage].label)
  const workStatus = (row: ProjectBoardRow) => { locale(); return ticketWorkLabels[row.ticket.state] }
  const controlsCopy = createMemo(() => projectWorkControlsCopy(text))
  const editorCopy = createMemo(() => ({
    ...controlsCopy(),
    requestSent: text("project_work_controls_submitting"),
    savePlanning: text("project_work_planning_save"),
    acknowledged: text("project_work_planning_saved"),
    conflict: text("project_work_planning_conflict"),
    outcomeUnknown: text("project_work_planning_uncertain"),
    reconcile: text("project_work_planning_retry_same"),
  }))
  const reconcilePlanning = (id: string) => { void workPlanning.reconcile(id) }
  const bindings = () => props.project.workspace_bindings ?? []
  let root: HTMLDivElement | undefined
  let linkedTicket = props.initialTicketId
  let requestedOffset = 0
  const openDetails = (id: string) => {
    linkedTicket = undefined
    setSelectedId(id)
    const attempt = matchingBinding()
    if (attempt?.status === "stale" && page()?.snapshot === attempt.rejectedSnapshot
      || (attempt?.committed || attempt?.status === "uncertain") && selected()?.ticket.record_revision === attempt.request.expected_record_revision) {
      refreshBinding(attempt.request)
    }
    requestAnimationFrame(() => {
      if (selectedId() === id && root?.isConnected) {
        root.querySelector<HTMLElement>("[data-project-work-task-detail]")?.focus()
      }
    })
  }
  // The board can have advanced since Inspector read its snapshot. Follow
  // its own validated cursor until the requested card is present or the
  // snapshot ends. A manual choice supersedes a pending link.
  createEffect(() => board.busy() || board.error() ? null : page(), (loaded) => {
    const id = linkedTicket
    if (!id || !loaded || !props.ownerAccess || loaded.data.project_id !== props.project.id) return
    const row = loaded.data.rows.find((item) => item.ticket.id === id)
    if (row || !loaded.next_cursor) {
      linkedTicket = undefined
      if (row?.ticket.kind === "work" && !row.ticket.archived) openDetails(id)
    } else if (loaded.next_cursor.offset > requestedOffset) {
      // Never automatically retry an expired cursor in a refresh loop.
      requestedOffset = loaded.next_cursor.offset
      void board.loadMore()
    }
  })
  const closeDetails = () => {
    const id = selectedId()
    setSelectedId(null)
    if (id) requestAnimationFrame(() => {
      if (selectedId() || !root?.isConnected) return
      const cardId = `project-work-${id}`
      const card = Array.from(root.querySelectorAll<HTMLButtonElement>("button[data-testid]"))
        .find((button) => button.dataset.testid === cardId)
      card?.focus()
    })
  }
  const cards = (items: () => ProjectBoardRow[]) => (
    <div class="grid min-w-0 divide-y">
      <For each={items()} keyed={(row) => row.ticket.id}>{(row) => (
        <button type="button" aria-pressed={selectedId() === row().ticket.id ? "true" : "false"}
          onClick={() => openDetails(row().ticket.id)}
          class="min-w-0 w-full py-3 text-start hover:bg-accent focus-visible:bg-accent"
          data-testid={`project-work-${row().ticket.id}`}>
          <span class="flex items-start justify-between gap-1.5">
            <span class="line-clamp-3 min-w-0 text-sm leading-snug font-semibold wrap-anywhere" title={row().ticket.contract.title}>{row().ticket.contract.title}</span>
            <ChevronRight class="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          </span>
          <span class="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
            <span class="project-work-status" data-state={row().ticket.state}>{workStatus(row())}</span>
            <Show when={actionLabel(row())}>{label => <span class="project-work-status" data-ticket-action>{label()}</span>}</Show>
            <Show when={row().ticket.paused}><span class="project-work-status" data-state="paused">{text("project_work_paused")}</span></Show>
            <Show when={row().ticket.active_assignment && (row().ticket.paused || row().ticket.state === "cancelled")}>
              <span class="project-work-status">{text("work_execution_cancelling")}</span>
            </Show>
          </span>
          <ProjectWorkPlanningRead ticket={row().ticket} supported={board.supportsPlanning() === true}
            asOf={planningQuery().asOf} copy={controlsCopy()} compact />
          <Show when={row().ticket.blocked}>{(blocked) => (
            <span class="mt-1.5 block text-xs text-muted-foreground wrap-anywhere">{blocked().reason}</span>
          )}</Show>
          <Show when={row().pending_context}><span class="mt-1.5 block text-xs text-muted-foreground">{text("project_work_pending")}</span></Show>
          <span class="mt-2 flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 text-[11px] leading-tight text-muted-foreground">
            <span class="min-w-0 truncate font-mono" title={row().ticket.id}>{row().ticket.id}</span>
            <Show when={row().ticket.current_submission || row().ticket.accepted_submission}>
              <span class="inline-flex items-center gap-1">
                <FileText class="size-3 shrink-0" aria-hidden="true" />{text("project_work_evidence_pending")}
              </span>
            </Show>
          </span>
        </button>
      )}</For>
    </div>
  )
  return (
    <div ref={(element) => { root = element }} class="project-work-board min-h-0 flex-1 overflow-y-auto overscroll-contain px-3.5 pt-3 pb-4"
      data-testid="project-work-board">
      <div class="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2">
        <div class="inline-flex max-w-full flex-wrap rounded-lg bg-muted/70 p-0.5">
          <For each={["board", "list"] as const}>{(choice) => (
            <Button type="button" size="sm" variant="ghost" aria-pressed={mode() === choice ? "true" : "false"}
              class="h-7 px-2 text-xs text-muted-foreground aria-pressed:bg-background aria-pressed:text-foreground"
              onClick={() => { setSelectedId(null); setMode(choice) }}>
              <Dynamic component={choice === "board" ? Kanban : List} class="size-3.5" aria-hidden="true" />
              {text(choice === "list" ? "project_work_list" : "project_work_board")}
            </Button>
          )}</For>
          <Show when={canViewDelivery()}>
            <Button type="button" size="sm" variant="ghost" aria-pressed={delivery() ? "true" : "false"}
              class="h-7 px-2 text-xs text-muted-foreground aria-pressed:bg-background aria-pressed:text-foreground"
              onClick={() => { setSelectedId(null); setMode("delivery") }}>
              <GitPullRequest class="size-3.5" aria-hidden="true" />{text("delivery_tab")}
            </Button>
          </Show>
        </div>
        <label class="flex items-center gap-1.5 text-xs text-muted-foreground">
          <input type="checkbox" checked={cancelled()} onChange={(event) => { setSelectedId(null); setCancelled(event.currentTarget.checked) }} />
          {text("project_work_cancelled")}
        </label>
        <Button type="button" size="sm" variant="ghost" class="ms-auto text-xs text-muted-foreground aria-disabled:opacity-50"
          aria-disabled={board.busy() ? "true" : undefined} disabled={!props.ownerAccess} onClick={() => {
            if (board.busy()) return
            setPlanningQuery((query) => ({ ...query, asOf: new Date().toISOString() }))
            board.refresh()
            scan.refresh()
            setUsageRevision(value => value + 1)
          }}><RefreshCw class="size-3.5" aria-hidden="true" />{text("refresh_aee88743")}</Button>
      </div>
      <Show when={workPlanning.otherAttempt()}>{(attempt) => (
        <div class="mb-4 space-y-1 text-sm">
          <p class="break-words font-medium">{attempt().title}</p>
          <WorkRequestFeedback status={attempt().status} copy={editorCopy()}
            onReconcile={attempt().status.phase === "outcome_unknown" && workPlanning.canReconcile() ? reconcilePlanning : undefined} />
        </div>
      )}</Show>
      <Show when={props.executionSession && page() && !binding()?.committed && !bindingToRecover()}>{(_ready) => (
        <p class="mb-3 text-sm text-muted-foreground">
          {bindingTarget()
            ? text("project_work_select_binding", { session: props.executionSession!.title })
            : text("project_work_bind_unavailable")}
        </p>
      )}</Show>
      <Show when={bindingTarget() && bindingToRecover()}>{(pending) => (
        <div class="mb-3 grid gap-2 text-sm">
          <p>{text("project_work_bind_retry_first", { work: rows().find((row) => row.ticket.id === pending().request.work_id)
            ?.ticket.contract.title ?? pending().request.work_id })}</p>
          <Button type="button" class="justify-self-start" disabled={board.busy() || bindingBlocked(pending().request.work_id)} onClick={retryBinding}>
            {text("project_work_bind_retry")}
          </Button>
          <Show when={pending().error}>{(error) => (
            <p role="alert" class="text-destructive">{error()}</p>
          )}</Show>
        </div>
      )}</Show>
      <Show when={!matchingBinding() && binding()?.status === "stale" && binding()?.error}>{(error) => (
        <p role="alert" class="mb-3 text-sm text-destructive">{error()}</p>
      )}</Show>
      <Show when={!matchingBinding() && binding()?.status === "dispatched"}>
        <p role="status" class="mb-3 text-sm">{text("project_work_bind_dispatched")}</p>
      </Show>
      <Show when={props.ownerAccess && props.project.status === "active"}>
        <ProjectScanSummary scan={scan} />
      </Show>
      <div class="mb-3 flex flex-wrap items-start gap-x-4 gap-y-1">
        <Show when={props.ownerAccess && props.project.status === "active"}>
          <Show when={!props.executionSession}>
            <ProjectSources project={props.project} page={board.error() ? null : page()} open={openDetails}
              sourceSession={props.sourceSession} sourceBirth={props.sourceBirth} onPreviewSource={props.onPreviewSource}
              onReuseSource={props.onReuseSource} onOpenSession={props.onOpenSession} />
          </Show>
          <ProjectUsage project={props.project} scan={scan} page={page()} revision={usageRevision()} onSettings={props.onSettings} />
        </Show>
        <ProjectSprintPanel projectId={props.project.id} projectActive={props.project.status === "active"} snapshot={page()?.snapshot ?? null}
          owner={props.ownerAccess} filter={filter()} onRefresh={board.refresh}
          planningOpen={planningOpen()} onPlanningToggle={setPlanningOpen}
          onFilterChange={(next) => { setSelectedId(null); setPlanningOpen(false); setFilter(next) }} />
        <details class="min-w-0 text-xs text-muted-foreground open:w-full">
          <summary class="w-fit cursor-pointer rounded py-1.5 hover:text-foreground">{text("project_work_context")}</summary>
          <p class="mt-1"><ContextRevision context={{ project_id: props.project.id, project_revision: props.project.revision, resource_revision: props.project.resource_revision }} /></p>
          <p class="mt-2 font-medium">{text("project_work_repos")}</p>
          <ul>
            <Show when={props.project.project_path && !bindings().some((binding) => binding.path === props.project.project_path)}>
              <li class="break-all">{props.project.project_path}</li>
            </Show>
            <For each={bindings()} keyed={(binding) => binding.path}>{(binding) => (
              <li class="break-all">{binding().label ? `${binding().label}: ` : ""}{binding().path}</li>
            )}</For>
          </ul>
        </details>
      </div>
      <Show when={board.supportsPlanning() === true}>
        <div class="mb-3 space-y-1.5">
          <ProjectWorkQueryFields query={planningQuery()} copy={controlsCopy()}
            defaultOrderLabel={text("project_work_order_default")} onChange={changePlanningQuery} />
          <Show when={planningQuery().asOf}>{(instant) => (
            <p class="text-xs text-muted-foreground">{text("project_work_deadline_as_of")} · <time datetime={instant()} title={instant()}>{localTime().format(new Date(instant()))}</time></p>
          )}</Show>
        </div>
      </Show>
      <Show when={board.supportsPlanning() === false && !delivery()}>
        <p role="status" class="mb-3 text-xs text-muted-foreground" data-testid="project-work-planning-unsupported">
          {text("project_work_planning_unsupported")}
        </p>
      </Show>
      <Show when={!props.ownerAccess}><p role="status">{text("project_work_access")}</p></Show>
      <Show when={board.error()}><p role="alert" class="mb-3 text-sm text-destructive">{board.error()}</p></Show>
      <Show when={page()}>{(current) => (
        <>
          <Show when={!boardCountsKnown(current())}>
            <p role="status" class="mb-3 text-sm">{text("project_work_partial")}</p>
          </Show>
          <Show when={!detailKey()}>
            <p class="mb-2 border-t pt-3 text-xs text-muted-foreground tabular-nums">
              {text("total_76e547a8")} {count("total")} · {text("ticket_blocked_9059acb4")} {count("blocked")} · {text("cancelled_a37778f1")} {count("cancelled")}
            </p>
          </Show>
        </>
      )}</Show>
      <div hidden={Boolean(detailKey())}>
        <Show when={page()}>
          <Show when={deliveryScope()} keyed>{scope =>
            <ProjectDelivery page={scope.page} decisions={scope.decisions} manager={scope.manager} onOpenSession={props.onOpenSession}
              limit={deliveryLimit()} more={() => setDeliveryLimit(n => n + 12)}
              current={() => deliveryScope() === scope} open={openDetails} />
          }</Show>
          <Show when={mode() === "list"}>{cards(rows)}</Show>
          <Show when={!delivery() && mode() !== "list"}>
            <div class="project-work-stages grid gap-2" data-empty={!rows().length ? "" : undefined} role="group" aria-label={text("project_work_board")} tabindex={0}>
              <For each={stageNames}>{(stage) => {
                const items = createMemo(() => rows().filter((row) => row.stage === stage))
                return (
                  <section aria-label={stageLabel(stage)} data-stage={stage} class="min-w-0 rounded-lg bg-muted/50 p-1.5 [&_button]:px-1.5">
                    <h3 class="flex min-h-8 min-w-0 items-center gap-1.5 px-1.5 pb-1 text-xs font-semibold">
                      <Dynamic component={stages[stage].icon} class="project-work-stage-icon size-3.5 shrink-0" aria-hidden="true" />
                      <span class="min-w-0 flex-1">{stageLabel(stage)}</span>
                      <span class="shrink-0 font-normal text-muted-foreground tabular-nums">{count(stage)}</span>
                    </h3>
                    <Show when={items().length > 0} fallback={
                      <Show when={rows().length > 0 && count(stage) === 0}>
                        <p class="px-1.5 py-4 text-center text-xs text-muted-foreground">{text("project_work_empty_stage")}</p>
                      </Show>
                    }>{cards(items)}</Show>
                  </section>
                )
              }}</For>
            </div>
            <Show when={unplaced().length}>
              <section class="mt-3">
                <h3 class="mb-2 text-xs font-semibold">{text("project_work_other")}</h3>
                {cards(unplaced)}
              </section>
            </Show>
          </Show>
          <Show when={!rows().length && !board.busy() && !page()?.next_cursor}>
            <div class="mx-auto max-w-sm px-2 py-6 text-center text-sm text-muted-foreground">
              <Kanban class="mx-auto mb-2 size-6" aria-hidden="true" />
              <p class="font-medium text-foreground">{text("project_work_empty")}</p>
              <Show when={count("total") === 0 && !filter() && !planningQuery().priority && planningQuery().deadline === "any"}>
                <p class="mt-1 leading-relaxed">{text("project_work_empty_hint")}</p>
              </Show>
            </div>
          </Show>
          <Show when={page()?.next_cursor}>
            <Button class="mt-3" variant="outline" disabled={board.busy()} onClick={() => void board.loadMore()}>{text("project_work_more")}</Button>
          </Show>
        </Show>
      </div>
      <Show when={board.busy()}><p role="status" class="mt-3 text-sm">{text("project_work_loading")}</p></Show>
      <Show when={!!detailKey()}>
        <div class="min-w-0 space-y-6 pt-2" data-project-work-task-detail="" role="group" aria-label={selected()!.ticket.contract.title}
          tabindex={-1} onKeyDown={(event) => {
          if (event.key === "Escape" && !event.defaultPrevented && !isCommandComposing(event)) {
            event.preventDefault()
            event.stopPropagation()
            closeDetails()
          }
        }}>
          <Show when={currentResult()}>{(result) => (
            <div role={["project_work_change_sent", "project_work_rejected", "project_work_acceptance_recorded"].includes(result().message) ? "status" : "alert"} class="break-words text-sm">
              <p>{text(result().message)}</p>
              <Show when={result().operationId}>{(id) =>
                <p class="break-all text-xs">{text("project_work_controls_operation")} · {id()}</p>
              }</Show>
            </div>
          )}</Show>
          <Show when={props.executionSession && pendingControl()}>
            <p role="status" class="text-sm">{text("project_work_control_before_bind")}</p>
          </Show>
          <Show when={detailKey()} keyed>{(_scope) => (
            <>
              <Show when={!bindingToRecover() && (canBind() || matchingBinding())}>
                <div class="mb-3 grid gap-2">
                  <Show when={matchingBinding()?.status === "dispatched"} fallback={
                    <Show when={canBind()}>
                      <Button type="button" class="justify-self-start" disabled={board.busy() || binding()?.status === "sending"} onClick={bindSession}>
                        {text(retryableBinding() ? "retry_b8784c8d" : "project_work_bind_and_start")}
                      </Button>
                    </Show>
                  }>
                    <p role="status" class="text-sm">{text("project_work_bind_dispatched")}</p>
                  </Show>
                  <Show when={matchingBinding()?.error}>{(error) => (
                    <p role="alert" class="text-sm text-destructive">{error()}</p>
                  )}</Show>
                </div>
              </Show>
              <Show when={nativeTarget()}>
                <ProjectTicketActions projectId={props.project.id} ticket={selected()!.ticket} snapshot={page()!.snapshot}
                  canRun={page()?.project_run_v1 === true && actions().includes("start")}
                  canClarify={page()?.ticket_owner_actions_v1 === true && actions().includes("resolve_draft_questions")}
                  canConfigure={page()?.ticket_owner_actions_v1 === true && actions().includes("set_artifact_verification")}
                  maintenance={page()?.ticket_owner_actions_v1 && !props.controls?.owner ? actions() : []}
                  boardBusy={board.busy()} onRefresh={refreshAfterCommand()} onResult={reportResult()} />
              </Show>
              <WorkDetails owner={props.ownerAccess && props.project.status === "active" && !props.executionSession} row={selected()!} snapshot={page()!.snapshot} projectId={props.project.id}
                canHandoff={props.ownerAccess && !pendingControl() && props.project.status === "active" && page()?.codex_handoff_available === true
                  && (legacy() || actions().includes("start"))}
                onOpenSession={props.onOpenSession} onClose={closeDetails} />
            </>
          )}</Show>
          <Show when={acceptanceTarget()} keyed>{(_workId) => (
            <TicketSubmissionDecision ticket={selected()!.ticket} snapshot={page()!.snapshot} boardBusy={board.busy()} onResult={reportResult()}
              canReject={page()?.ticket_owner_actions_v1 === true && actions().includes("reject")}
              canAccept={legacy() || actions().includes("accept")} onRefresh={refreshAfterCommand()} />
          )}</Show>
          <Show when={detailKey()} keyed>{(_scope) => (
            <>
              <ProjectWorkPlanningRead ticket={selected()!.ticket} supported={board.supportsPlanning() === true}
                asOf={planningQuery().asOf} copy={controlsCopy()} />
              <Show when={staleControls()}>
                <p role="status" class="text-sm text-muted-foreground">{text("project_work_controls_unavailable_context")}</p>
              </Show>
              <Show when={planning()}>{(controls) => (
                <ProjectWorkPlanningControls {...controls()} owner={props.ownerAccess && controls().owner}
                  command={commandAtSnapshot(controls().command, selected()!, page()!.snapshot)} copy={controlsCopy()} />
              )}</Show>
              <Show when={ownerControls()}>{(controls) => (
                <ProjectWorkOwnerControls {...controls()} owner={props.ownerAccess && controls().owner} commands={ownerCommands()} copy={controlsCopy()} />
              )}</Show>
            </>
          )}</Show>
          <Show when={workPlanning.target()}>{(current) => (
            <ProjectWorkPlanningControls editorOnly owner reviewDraft={workPlanning.staleDraft()}
              work={{ id: current().ticket.id, generation: current().ticket.generation, state: current().ticket.state,
                recordRevision: current().ticket.record_revision }}
              current={current().value} draft={workPlanning.draft()!} query={planningQuery()}
              editCapability={workPlanning.staleDraft() ? { available: false, reason: editorCopy().conflict } : { available: true }}
              queryCapability={{ available: true }} command={workPlanning.command()} request={workPlanning.request()}
              copy={editorCopy()} onDraftChange={workPlanning.changeDraft} onDraftPatch={workPlanning.changeDraft} onQueryChange={changePlanningQuery}
              onSavePlanning={workPlanning.save} onReload={() => { void workPlanning.reload() }}
              onReconcile={workPlanning.request().phase === "outcome_unknown" && workPlanning.canReconcile() ? reconcilePlanning : undefined} />
          )}</Show>
        </div>
      </Show>
    </div>
  )
}
