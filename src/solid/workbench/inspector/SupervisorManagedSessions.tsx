import { createEffect, createMemo, createSignal, For, onCleanup, Show, untrack } from "solid-js"
import { Dynamic } from "@solidjs/web"
import { ChevronRight, CircleAlert, FolderClosed, MessagesSquare, Plus, RefreshCw, ShieldAlert, ShieldCheck, Unlink, UserRound } from "@lucide/solid"
import type { ManagedSessionSelection, ManagedSessionsResponse } from "@services/supervisorScope/managedSessions"
import type { ScopeProblem } from "@services/supervisorScope/types"

import { createUiText } from "../../shell/uiText"
import { Button } from "../../ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../../ui/dialog"
import { createSupervisorManagedSessions, type ManagedSessionsDependencies } from "./createSupervisorManagedSessions"
import { SupervisorProjectScopeDialog } from "./SupervisorProjectScopeDialog"

type Controller = ReturnType<typeof createSupervisorManagedSessions>
type View = ReturnType<Controller["view"]>
type Row = ReturnType<Controller["rows"]>[number]
type ConfirmedOpen = (row: Row, observation: ManagedSessionsResponse, current?: () => boolean) => void | Promise<void>

function createPagingFocus(controller: Controller) {
  let more: HTMLButtonElement | null = null
  let fallback: HTMLButtonElement | null = null
  let pending: { button: HTMLButtonElement; listener: AbortController } | null = null
  const cancel = () => {
    pending?.listener.abort()
    pending = null
  }
  const restore = () => { fallback?.focus({ preventScroll: true }) }
  onCleanup(cancel)
  createEffect(() => {
    const view = controller.view()
    return view.loadingMore ? "loading" : view.nextAfter !== null || view.nextOffset !== null ? "more" : "done"
  }, (state) => {
    const request = pending
    if (state === "loading" || !request) return
    if (state === "more") { cancel(); return }

    // The final page can settle before Solid has detached the focused button.
    const frame = requestAnimationFrame(() => {
      if (pending !== request) return
      cancel()
      const document = request.button.ownerDocument
      if (!request.button.isConnected && document.activeElement === document.body && fallback?.isConnected) restore()
    })
    return () => cancelAnimationFrame(frame)
  })
  return {
    more: (element: HTMLButtonElement) => { more = element },
    fallback: (element: HTMLButtonElement) => { fallback = element },
    restore,
    loadMore: () => {
      const view = controller.view()
      if (view.loadingMore || view.loading || view.submitting || view.problem) return
      cancel()
      const button = more
      if (button && button.ownerDocument.activeElement === button) {
        const document = button.ownerDocument
        const listener = new AbortController()
        pending = { button, listener }
        document.addEventListener("focusin", (event) => {
          if (event.target !== button && event.target !== document.body) cancel()
        }, { signal: listener.signal })
      }
      void controller.loadMore()
    },
  }
}

const sessionStatus = {
  current_user: { label: "supervisor_sessions_current_user_status", icon: UserRound, tone: "bg-muted text-muted-foreground" },
  authorized: { label: "supervisor_sessions_authorized", icon: ShieldCheck, tone: "bg-primary/10 text-primary" },
  reconfirm: { label: "supervisor_sessions_reconfirm", icon: ShieldAlert, tone: "bg-amber-500/10 text-amber-800 dark:text-amber-300" },
  detached: { label: "supervisor_sessions_detached", icon: Unlink, tone: "bg-muted text-muted-foreground" },
  available: { label: "supervisor_sessions_available", icon: Plus, tone: "bg-primary/10 text-primary" },
  unavailable: { label: "supervisor_sessions_unverified", icon: CircleAlert, tone: "bg-destructive/10 text-destructive" },
} as const
const problemKeys = { unsupported: "supervisor_sessions_unsupported", missing: "supervisor_sessions_missing", authentication: "supervisor_scope_access_required", forbidden: "supervisor_scope_forbidden",
  conflict: "supervisor_sessions_conflict", unavailable: "supervisor_sessions_unavailable", invalid: "supervisor_sessions_invalid", error: "supervisor_sessions_read_failed" } as const
const problemTextKey = (problem: ScopeProblem) => problem.kind === "error" && problem.code === "project_unavailable"
  ? "supervisor_sessions_project_unavailable" : problemKeys[problem.kind]
const noticeKeys = { saved: "supervisor_sessions_saved", unknown: "supervisor_sessions_unknown", conflict: "supervisor_sessions_conflict", rejected: "supervisor_sessions_rejected" } as const
const lastKnown = (view: View) => view.observation !== null && view.problem?.kind === "unavailable"
const keepRowFocus = (view: View) => view.observation?.owner_authorization.available === true
  && (view.loading || view.loadingMore || lastKnown(view))
const pagingBlocked = (view: View) => view.loading || view.loadingMore || view.submitting || Boolean(view.problem)

function RefreshStatus(props: { view: View }) {
  const text = createUiText()
  return <span role="status" class="min-w-0 truncate text-[11px] leading-none text-muted-foreground empty:hidden"
    title={lastKnown(props.view) ? text("supervisor_sessions_unavailable") : undefined}>
    {props.view.observation ? props.view.loading ? text("supervisor_sessions_refreshing")
      : lastKnown(props.view) ? text("supervisor_sessions_last_known") : "" : ""}
  </span>
}

function StateMessages(props: { controller: Controller }) {
  const text = createUiText()
  const view = () => props.controller.view()
  return <>
    <Show when={!view().observation && !view().problem}><p role="status" class="text-xs text-muted-foreground">{text("supervisor_sessions_loading")}</p></Show>
    <Show when={!lastKnown(view()) && view().problem}>{(problem) => <p role="alert" class="text-xs text-destructive">{text(problemTextKey(problem()))}</p>}</Show>
    <Show when={view().notice}>{(notice) => <p role={notice() === "saved" ? "status" : "alert"} class="text-xs text-muted-foreground">{text(noticeKeys[notice()])}</p>}</Show>
    <Show when={view().catalogError}><p role="alert" class="text-xs text-muted-foreground">{text("supervisor_sessions_catalog_failed")}</p></Show>
    <Show when={view().observation && !view().observation?.owner_authorization.available}><p role="status" class="text-xs text-muted-foreground">{text("supervisor_scope_access_required")}</p></Show>
    <Show when={props.controller.currentUser() && view().observation?.capabilities.current_user_bound_history_v1 !== true}>
      <p role="status" class="text-xs text-muted-foreground">{text("supervisor_sessions_bound_history_unsupported")}</p>
    </Show>
  </>
}

function SessionLabel(props: { row: Row }) {
  const text = createUiText()
  const status = () => sessionStatus[props.row.status]
  const progress = () => props.row.summary?.is_running ? text("supervisor_sessions_running") : props.row.summary?.last_run_status
  return <div class="min-w-0 flex-[1_1_9rem] space-y-1 [overflow-wrap:anywhere]">
    <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
      <span class={`inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-xs leading-4 ${status().tone}`}>
        <Dynamic component={status().icon} class="size-3.5 shrink-0" aria-hidden="true" />{text(status().label)}
      </span>
      <p class="text-sm font-semibold">{props.row.summary?.title || props.row.session_id}</p>
    </div>
    <div class="flex flex-wrap gap-x-2 gap-y-0.5 text-xs leading-4 text-muted-foreground empty:hidden">
      <Show when={props.row.link?.kind}>{(kind) => <span>{kind() === "root" ? "Root" : "Child"}</span>}</Show>
      <Show when={props.row.summary?.worker}><span>{text("session_worker_role")}</span></Show>
      <Show when={progress()}>{(value) => <span>{text("supervisor_sessions_progress", { progress: value() })}</span>}</Show>
      <Show when={props.row.summary?.model}>{(model) => <span>{text("supervisor_sessions_model", { model: model() })}</span>}</Show>
    </div>
  </div>
}

function canOpen(view: View, currentUser: boolean) {
  return !pagingBlocked(view) && !view.writeBlocked && Boolean(view.observation?.owner_authorization.available)
    && (!currentUser || view.observation?.capabilities.current_user_bound_history_v1 === true)
}

export function SupervisorManagedSessionsDialog(props: {
  open: boolean
  onOpenChange: (open: boolean) => void
  returnFocus?: () => void
  dependencies?: ManagedSessionsDependencies
  onOpenSession?: ConfirmedOpen
  opening?: boolean
  openFailed?: boolean
}) {
  const text = createUiText()
  const controller = createSupervisorManagedSessions(() => props.open, untrack(() => props.dependencies))
  const view = controller.view
  const paging = createPagingFocus(controller)
  const openBlocked = () => props.opening || !canOpen(view(), true)
  const refreshBlocked = () => view().loading || view().submitting
  const [scopeOpen, setScopeOpen] = createSignal(false)
  let scopeTrigger: HTMLButtonElement | undefined
  let closingTimer: ReturnType<typeof setTimeout> | undefined
  const restoreScopeTrigger = () => scopeTrigger?.focus({ preventScroll: true })
  onCleanup(() => { if (closingTimer !== undefined) clearTimeout(closingTimer) })
  const onScopeChange = (next: boolean) => {
    if (!next) closingTimer = setTimeout(() => { closingTimer = undefined }, 0)
    setScopeOpen(next)
    if (!next) void controller.refresh()
  }
  const reviewed = () => controller.rows().find((row) => row.session_id === view().review?.target_session_id)
  return <>
    <Dialog open={props.open} onOpenChange={(next) => { if (!view().submitting && !scopeOpen() && closingTimer === undefined) props.onOpenChange(next) }}>
      {/* The force-mounted Workbench can register above this portal in Kobalte's layer stack. */}
      <DialogContent class={`z-[60] max-h-[90dvh] grid-cols-1 gap-0 overflow-y-auto rounded-xl p-0 sm:max-w-xl ${scopeOpen() ? "pointer-events-none!" : "pointer-events-auto!"}`}
        dismissable={!view().submitting && !scopeOpen()}
        onOpenAutoFocus={(event: Event) => {
          const content = event.currentTarget
          if (content instanceof HTMLElement && content.contains(content.ownerDocument.activeElement)) event.preventDefault()
        }}
        onEscapeKeyDown={(event: KeyboardEvent) => { if (closingTimer !== undefined) event.preventDefault() }}
        onCloseAutoFocus={(event: Event) => { if (props.returnFocus) { event.preventDefault(); props.returnFocus() } }}>
        <DialogHeader class="border-b p-4 text-start sm:px-5">
          <DialogTitle class="flex items-center gap-2 pe-6 text-base"><MessagesSquare class="size-4 text-primary" aria-hidden="true" />{text("supervisor_sessions_title")}</DialogTitle>
          <DialogDescription class="text-[13px] leading-5">{text(controller.currentUser() ? "supervisor_sessions_current_user_description" : "supervisor_sessions_description")}</DialogDescription>
        </DialogHeader>
        <div class="space-y-3 bg-muted/30 p-4 [overflow-wrap:anywhere] sm:px-5" data-testid="supervisor-managed-sessions">
          <StateMessages controller={controller} />
          <Show when={props.openFailed}><p role="alert" class="text-xs text-destructive">{text("supervisor_sessions_open_failed")}</p></Show>
          <Button ref={(element) => { scopeTrigger = element }} variant="outline" size="sm" class="h-auto max-w-full whitespace-normal text-start text-[13px]" disabled={view().submitting}
            onClick={() => { controller.cancelReview(); setScopeOpen(true) }}>
            <FolderClosed class="size-4 text-muted-foreground" aria-hidden="true" />
            {text(controller.currentUser() ? "supervisor_scope_current_user_title" : "supervisor_scope_title")}
            <ChevronRight class="size-3.5 text-muted-foreground" aria-hidden="true" />
          </Button>
          <Show when={controller.currentUser()} fallback={
            <Show when={view().observation?.scope.allowed_projects.length === 0}><p class="text-xs text-muted-foreground">{text("supervisor_sessions_no_scope")}</p></Show>
          }><p class="text-xs text-muted-foreground">{text("supervisor_sessions_legacy_links", { count: Object.keys(view().observation?.legacy_links ?? {}).length })}</p></Show>
          <Show when={view().review} fallback={<>
            <Show when={view().observation && !controller.rows().length}>
              <p class="text-sm text-muted-foreground">{text(controller.currentUser() ? "supervisor_sessions_current_user_empty" : "supervisor_sessions_empty")}</p>
            </Show>
            <ul class="divide-y rounded-xl border bg-card text-card-foreground empty:hidden"><For each={controller.rows()} keyed={(row) => row.session_id}>{(row) => <li data-managed-session={row().session_id} class="flex flex-wrap items-center gap-2 p-3 focus-within:bg-muted/40">
              <SessionLabel row={row()} />
              <Show when={!controller.currentUser()} fallback={
                <Show when={props.onOpenSession}>
                  <Button size="sm" variant="ghost" class="aria-disabled:opacity-50"
                    disabled={openBlocked() && !keepRowFocus(view())} aria-disabled={openBlocked() ? "true" : undefined} onClick={() => {
                    if (openBlocked()) return
                    const observation = view().observation
                    if (observation) void props.onOpenSession?.(row(), observation, controller.navigationGuard())
                  }}>{text("supervisor_sessions_open")}</Button>
                </Show>
              }><div class="ms-auto flex max-w-full flex-col gap-1">
                <Show when={!row().link?.authorized}>
                  <Button size="sm" variant="outline" class="h-auto whitespace-normal text-[13px] aria-disabled:opacity-50"
                    disabled={(!controller.canManage() || !row().canEnable || view().catalogError) && !keepRowFocus(view())}
                    aria-disabled={!controller.canManage() || !row().canEnable || view().catalogError ? "true" : undefined}
                    onClick={() => controller.reviewTarget(row().session_id, true)}>{text(row().status === "reconfirm" ? "supervisor_sessions_reconfirm_action" : "supervisor_sessions_attach")}</Button>
                </Show>
                <Show when={row().link?.enabled}><Button size="sm" variant="ghost" class="h-auto whitespace-normal text-[13px] text-muted-foreground aria-disabled:opacity-50"
                  disabled={!controller.canManage() && !keepRowFocus(view())} aria-disabled={!controller.canManage() ? "true" : undefined}
                  onClick={() => controller.reviewTarget(row().session_id, false)}>{text("supervisor_sessions_detach")}</Button></Show>
              </div></Show>
            </li>}</For></ul>
            <Show when={view().nextOffset !== null || view().nextAfter !== null}>
              <Button ref={paging.more} size="sm" variant="outline"
                aria-disabled={pagingBlocked(view()) ? "true" : undefined} class="w-full aria-disabled:opacity-50"
                onClick={paging.loadMore}>{text("supervisor_sessions_more")}</Button>
            </Show>
          </>}>{(intent) => <section class="space-y-3 rounded-xl border bg-card p-4 text-card-foreground" data-testid="managed-session-review">
            <p class="flex items-start gap-2 text-sm font-semibold"><ShieldAlert class="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
              {text(intent().enabled ? "supervisor_sessions_review_attach" : "supervisor_sessions_review_detach", { title: reviewed()?.summary?.title || intent().target_session_id })}</p>
            <p class="text-[13px] leading-5 text-muted-foreground">{text("supervisor_sessions_context_preserved")}</p>
            <div class="flex flex-wrap justify-end gap-2"><Button variant="outline" disabled={view().submitting} onClick={controller.cancelReview}>{text("cancel_2cd0f3be")}</Button>
              <Button class="h-auto max-w-full whitespace-normal" disabled={!controller.canManage()} onClick={() => void controller.confirm()}>{text(view().submitting ? "supervisor_sessions_saving" : "supervisor_sessions_confirm")}</Button></div>
          </section>}</Show>
        </div>
        <DialogFooter class="flex-row flex-wrap items-center justify-between border-t px-4 py-3 sm:justify-between sm:px-5">
          <div class="flex min-w-0 items-center gap-2">
            <RefreshStatus view={view()} />
            <Button ref={paging.fallback} variant="ghost" class="text-[13px] aria-disabled:opacity-50"
              aria-disabled={refreshBlocked() ? "true" : undefined} onClick={() => {
                if (!refreshBlocked()) void controller.refresh()
              }}><RefreshCw aria-hidden="true" class={view().loading ? "motion-safe:animate-spin" : undefined} />{text("supervisor_scope_refresh")}</Button>
          </div>
          <Button variant="outline" disabled={view().submitting} onClick={() => props.onOpenChange(false)}>{text("supervisor_scope_close")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    <Show when={scopeOpen()}><SupervisorProjectScopeDialog open onOpenChange={onScopeChange} returnFocus={restoreScopeTrigger} /></Show>
  </>
}

export function SupervisorManagedSessionsPanel(props: {
  active: boolean
  onSelectSession: (id: string, selection?: ManagedSessionSelection, current?: () => boolean) => void | Promise<boolean>
  dependencies?: ManagedSessionsDependencies
}) {
  const text = createUiText()
  const controller = createSupervisorManagedSessions(() => props.active, untrack(() => props.dependencies))
  const view = controller.view
  const paging = createPagingFocus(controller)
  const [managing, setManaging] = createSignal(false)
  const [opening, setOpening] = createSignal<string | null>(null)
  const [openFailed, setOpenFailed] = createSignal(false)
  const openBlocked = () => opening() !== null || !canOpen(view(), controller.currentUser())
  let openingNow = false
  let alive = true
  onCleanup(() => { alive = false })
  const rows = createMemo(() => controller.rows().filter((row) => Boolean(row.link)))
  const open: ConfirmedOpen = async (row, observation, sourceCurrent) => {
    if (openingNow || !alive || !props.active) return
    const target = row.link?.current_user_target
    const panelCurrent = controller.navigationGuard(!sourceCurrent)
    const current = () => alive && props.active && panelCurrent() && (!sourceCurrent || sourceCurrent())
    if (!current() || observation.management_access && (!observation.owner_authorization.available || !target
      || observation.capabilities.current_user_bound_history_v1 !== true)) { setOpenFailed(true); return }
    openingNow = true
    setOpening(row.session_id)
    setOpenFailed(false)
    try {
      const result = target && observation.management_access
        ? await props.onSelectSession(row.session_id, { target, supervisor: observation.scope.supervisor }, current)
        : await props.onSelectSession(row.session_id, undefined, current)
      if (alive && result === false) setOpenFailed(true)
    } catch { if (alive) setOpenFailed(true) }
    finally { openingNow = false; if (alive) setOpening(null) }
  }
  return <section class="inspector-row py-3" data-testid="supervisor-managed-panel" aria-busy={view().loading ? "true" : "false"}>
    <div class="mb-2 flex items-center justify-between gap-2">
      <h3 class="flex shrink-0 items-center gap-2 text-sm font-semibold"><MessagesSquare class="size-4" aria-hidden="true" />{text("supervisor_sessions_title")}</h3>
      <div class="flex min-w-0 items-center gap-2">
        <RefreshStatus view={view()} />
        <Button size="icon" variant="ghost" class="size-8 text-muted-foreground aria-disabled:opacity-50" aria-disabled={view().loading ? "true" : undefined}
          aria-label={text("supervisor_sessions_refresh")} onClick={() => { if (!view().loading) void controller.refresh() }}>
          <RefreshCw aria-hidden="true" class={view().loading ? "motion-safe:animate-spin" : undefined} />
        </Button>
      </div>
    </div>
    <p class="mb-3 text-xs leading-relaxed text-muted-foreground">{text(controller.currentUser() ? "supervisor_sessions_current_user_description" : "supervisor_sessions_panel_description")}</p>
    <StateMessages controller={controller} />
    <Show when={openFailed()}><p role="alert" class="text-xs text-destructive">{text("supervisor_sessions_open_failed")}</p></Show>
    <Show when={view().observation && !rows().length}>
      <p class="mb-3 text-xs text-muted-foreground">{text(controller.currentUser() ? "supervisor_sessions_current_user_empty"
        : view().observation?.scope.allowed_projects.length ? "supervisor_sessions_none_attached" : "supervisor_sessions_no_scope")}</p>
    </Show>
    <ul class="max-h-64 divide-y overflow-y-auto rounded-xl border bg-card text-card-foreground empty:hidden"><For each={rows()} keyed={(row) => row.session_id}>{(row) => <li class="flex items-center gap-2 px-3 py-2.5 focus-within:bg-muted/40" data-managed-session={row().session_id}>
      <SessionLabel row={row()} />
      <Button size="sm" variant="ghost" class="gap-1 px-1.5 text-[13px] text-primary has-[>svg]:px-1.5 aria-disabled:opacity-50"
        disabled={openBlocked() && !keepRowFocus(view())} aria-disabled={openBlocked() ? "true" : undefined} onClick={() => {
        if (openBlocked()) return
        const observation = view().observation
        if (observation) void open(row(), observation)
      }}>{text("supervisor_sessions_open")}<ChevronRight class="size-3.5" aria-hidden="true" /></Button>
    </li>}</For></ul>
    <Show when={controller.currentUser() && view().nextAfter !== null}>
      <Button ref={paging.more} size="sm" variant="outline"
        aria-disabled={pagingBlocked(view()) ? "true" : undefined} class="mt-2 w-full aria-disabled:opacity-50"
        onClick={paging.loadMore}>{text("supervisor_sessions_more")}</Button>
    </Show>
    <Button ref={paging.fallback} variant="secondary" size="sm" class="mt-2 h-auto w-full whitespace-normal text-[13px]" onClick={() => setManaging(true)}>
      {text(controller.currentUser() ? "supervisor_sessions_browse" : "supervisor_sessions_manage")}
      <ChevronRight class="size-3.5" aria-hidden="true" />
    </Button>
    <Show when={managing()}><SupervisorManagedSessionsDialog open dependencies={props.dependencies} onOpenSession={open}
      opening={opening() !== null} openFailed={openFailed()} onOpenChange={(next) => { setManaging(next); if (!next) void controller.refresh() }}
      returnFocus={paging.restore} /></Show>
  </section>
}
