import { ArrowUpRight, ChevronRight, GitMerge, GitPullRequest, MessagesSquare } from "@lucide/solid"
import { createEffect, createMemo, createSignal, For, onCleanup, onSettled, Show } from "solid-js"

import { deliveryFacts, deliveryOrder, needsInspection, nextExpiry, projectChanges, repositoryFor, type CheckResult } from "@/lib/project-work/delivery"
import { getBackendStorageScope } from "@services/api"
import { orchestrationClient, type Orchestration } from "@services/chat/orchestration"
import { readAssignmentSessionAccess } from "@services/tickets/assignmentSessions"
import { boardCountsKnown, projectBoardClient, type ProjectBoardPage, type ProjectBoardTicket } from "@services/tickets/projectBoard"
import { ticketWorkLabels } from "@services/tickets/ticketWorkLabels"
import { worktreeService, type ProjectWorktrees } from "@services/workspace/WorktreeService"

import { ExternalLinkDialog } from "../shell/ExternalLinkDialog"
import { createUiLocale, createUiText } from "../shell/uiText"
import { Button } from "../ui/button"
import { SubmissionReport } from "./SubmissionReport"
import type { OpenWorkSession } from "./WorkDetails"

type Facts = NonNullable<ReturnType<typeof deliveryFacts>>
type Session = NonNullable<Facts["session"]>
type Change = ReturnType<typeof projectChanges<ProjectBoardTicket>>[number]
const states = { satisfied: "delivery_pass", failed: "org_failed", pending: "org_pending", unknown: "org_unavailable" } as const

function Result(props: { title: string; state: CheckResult }) {
  const text = createUiText()
  return <span class="delivery-result" data-result={props.state}>
    <span class="text-muted-foreground">{props.title}</span> <strong>{text(states[props.state])}</strong>
  </span>
}

function ChangeRow(props: {
  change: Change
  open: (ticket: ProjectBoardTicket) => void
  canOpen: (ticket: ProjectBoardTicket) => boolean
  current: () => boolean
}) {
  const text = createUiText()
  const locale = createUiLocale()
  const [confirm, setConfirm] = createSignal<string>()
  const title = () => props.change.repository + (props.change.gitlab ? " !" : " #") + props.change.number
  const time = () => new Date(props.change.at ?? "")
  return <li class="delivery-change">
    <div class="min-w-0">
      <div class="flex items-center gap-1.5">
        <Show when={props.change.merged} fallback={<GitPullRequest aria-hidden="true" class="size-4 shrink-0" />}>
          <GitMerge class="size-4 shrink-0 text-[var(--work-done)]" aria-label={text("delivery_merged")} />
        </Show>
        <Show when={props.change.url} fallback={<b dir="ltr">{title()}</b>}>
          <button type="button" class="delivery-link font-semibold" dir="ltr"
            onClick={() => { if (props.current()) setConfirm(props.change.url) }}>
            {title()} <ArrowUpRight class="inline size-3.5" aria-hidden="true" />
          </button>
        </Show>
      </div>
      <div class="mt-1 flex flex-wrap gap-x-2 text-xs text-muted-foreground">
        <span dir="ltr" class="font-mono" title={props.change.head}>{props.change.head.slice(0, 8)} → {props.change.base}</span>
        <Show when={Number.isFinite(time().getTime())}>
          <time datetime={props.change.at} title={props.change.at}>{time().toLocaleString(locale(), { dateStyle: "short", timeStyle: "short" })}</time>
        </Show>
      </div>
      <Show when={props.change.ticket}>{ticket =>
        <button type="button" class="delivery-link mt-1 text-xs" disabled={!props.canOpen(ticket())}
          onClick={() => props.open(ticket())}>{ticket().contract.title}</button>
      }</Show>
    </div>
    <div class="flex flex-wrap gap-x-3 gap-y-1 text-xs">
      <Result title="CI" state={props.change.tests} />
      <Result title={text("workbench_review")} state={props.change.review} />
    </div>
    <Show when={confirm() && confirm() === props.change.url && props.change.url}>
      {url => <ExternalLinkDialog url={url()} onClose={() => setConfirm(undefined)} />}
    </Show>
  </li>
}

// Mounted only for an owner viewing one immutable board page. The board owns
// pagination, refresh and all mutations. This view never starts a Manager.
export function ProjectDelivery(props: {
  page: ProjectBoardPage
  decisions: Set<string>
  limit: number
  more: () => void
  manager?: string | null
  open: (id: string) => void
  onOpenSession?: OpenWorkSession
  current: () => boolean
}) {
  const text = createUiText()
  const locale = createUiLocale()
  const backend = getBackendStorageScope()
  const controller = new AbortController()
  const { signal } = controller
  const project = props.page.data.project_id
  const snapshot = props.page.snapshot
  const order = deliveryOrder(props.page.data.rows)
  const tickets = order.map(row => row.ticket)
  const byId = new Map(tickets.map(t => [t.id, t]))
  const valid = boardCountsKnown(props.page)
  const limit = () => Math.min(props.limit, order.length)
  const [records, setRecords] = createSignal(new Map<string, Facts | null>())
  const [inventory, setInventory] = createSignal<ProjectWorktrees>()
  const [summary, setSummary] = createSignal<Orchestration | null>()
  const [offline, setOffline] = createSignal(!navigator.onLine)
  const [elapsed, setElapsed] = createSignal(0)
  const [unavailable, setUnavailable] = createSignal<string>()
  const [opening, setOpening] = createSignal(false)
  const current = () => !signal.aborted && !offline() && navigator.onLine
    && backend === getBackendStorageScope() && valid && props.current()
  const changes = createMemo(() => {
    const manager = summary()
    return manager && current() ? projectChanges(manager, tickets, elapsed()) : []
  })
  const canOpen = (t: ProjectBoardTicket) => current() && !t.archived && byId.get(t.id) === t &&
    (!needsInspection(t) || !!records().get(t.id))
  const open = (t: ProjectBoardTicket) => { if (canOpen(t)) props.open(t.id) }
  const sessionAccess = async (session: Session) =>
    (await readAssignmentSessionAccess(session, project, signal, session.createdAt)).access === "accessible"
  const openSession = async (session: Session) => {
    if (!props.onOpenSession || !current() || opening()) return
    setOpening(true)
    try {
      if (!await props.onOpenSession(session.session_id, () => sessionAccess(session), current) && current())
        setUnavailable(session.assignment_id)
    } catch { if (current()) setUnavailable(session.assignment_id) }
    finally { if (!signal.aborted) setOpening(false) }
  }
  const waiting = (t: ProjectBoardTicket) => !t.archived && (props.decisions.has(t.id) || records().get(t.id)?.waiting)
  const decisionsLabel = createMemo(() => {
    const partial = !!props.page.next_cursor || tickets.some(t => needsInspection(t) && !props.decisions.has(t.id)
      && records().get(t.id)?.waiting === undefined)
    return text(partial ? "delivery_owner_partial" : "delivery_owner", { count: tickets.filter(waiting).length })
  })

  // Only inspect rows that can actually have an execution or submission.
  // Limit concurrent reads and allow a user to page through a large board.
  let cursor = 0, readers = 0
  const inspect = async () => {
    readers++
    try {
      while (current() && cursor < limit()) {
        const t = order[cursor++].ticket
        if (!needsInspection(t)) continue
        let result: Facts | undefined
        try {
          const view = await projectBoardClient.inspect(t.id, snapshot, signal)
          if (!current()) return
          result = deliveryFacts(t, view, snapshot.authority_epoch)
          if (result?.session && !await sessionAccess(result.session)) result.session = undefined
        } catch { result = undefined }
        if (current()) setRecords(previous => new Map(previous).set(t.id, result ?? null))
      }
    } finally { readers-- }
  }
  createEffect(limit, () => queueMicrotask(() => {
    for (let i = readers; i < 3 && cursor < limit(); i++) void inspect()
  }))
  onCleanup(() => controller.abort())
  onSettled(() => {
    if (!current()) return
    const loseAccess = () => { controller.abort(); setOffline(true) }
    window.addEventListener("offline", loseAccess)
    const started = Date.now()
    let timer: number | undefined
    const age = (data: Orchestration) => {
      if (!current()) return
      const ms = Date.now() - started
      setElapsed(ms)
      const next = nextExpiry(data, ms)
      if (Number.isFinite(next)) timer = window.setTimeout(() => age(data), next)
    }
    if (props.manager) {
      const manager = props.manager
      void orchestrationClient.read(manager, signal).then(data => {
        if (!current()) return
        if (data?.session_id !== manager || data.scoped_actions_v2?.project_id !== project
          || (data.wait_routes && data.wait_routes.project_id !== project)) return setSummary(null)
        age(data)
        setSummary(data)
      }).catch(() => { if (current()) setSummary(null) })
    } else setSummary(null)
    if (tickets.some(needsInspection)) {
      void worktreeService.list(project).then(data => {
        if (current() && data?.project_id === project && Array.isArray(data.repositories)
          && data.repositories.every(r => Array.isArray(r?.worktrees))) setInventory(data)
      }).catch(() => { /* Older Hosts may omit the inventory. */ })
    }
    return () => { window.clearTimeout(timer); window.removeEventListener("offline", loseAccess) }
  })
  const label = (t: ProjectBoardTicket) => { locale(); return t.paused ? text("project_work_paused") : ticketWorkLabels[t.state] }
  return <section class="project-delivery" aria-label={text("delivery_tab")} data-testid="project-delivery">
    <Show when={valid && !offline()} fallback={<p role="status" class="text-sm text-muted-foreground">{text("delivery_unavailable")}</p>}>
      <h3>{text("delivery_changes")}</h3>
      <Show when={changes().length} fallback={
        <p class="py-2 text-xs text-muted-foreground">{text(summary() === undefined ? "delivery_loading" :
          props.manager && !summary() ? "delivery_unavailable" : "delivery_no_changes")}</p>
      }>
        <ul class="divide-y"><For each={changes()}>{change =>
          <ChangeRow change={change} current={current} canOpen={canOpen} open={open} />
        }</For></ul>
      </Show>
      <Show when={order.length}>
        <div class="mt-4 flex flex-wrap items-center justify-between gap-1 border-t pt-3">
          <h3>{text("delivery_order")}</h3>
          <span class="text-xs font-medium text-[var(--work-review)]">{decisionsLabel()}</span>
        </div>
        <p class="mt-1 mb-3 text-xs text-muted-foreground">{text("delivery_order_hint")}</p>
        <Show when={props.page.next_cursor}><p class="mb-2 text-xs">{text("delivery_partial")}</p></Show>
        <ol class="grid min-w-0 gap-2">
          <For each={order.slice(0, limit())}>{({ ticket: t, step }) => {
            const facts = () => records().get(t.id)
            const checkout = () => facts()?.attempt?.workspace
            return <li class="delivery-item" data-delivery-ticket={t.id}>
              <div class="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                <span class="delivery-step">{typeof step === "number" ? text("delivery_step", { step }) :
                  text(step === "closed" ? "delivery_closed" : "delivery_unknown_order")}</span>
                <span class="project-work-status" data-state={t.state}>{label(t)}</span>
                <Show when={waiting(t)}><span class="font-semibold text-[var(--work-review)]">{text("delivery_decision")}</span></Show>
              </div>
              <button type="button" class="delivery-ticket" data-testid={"project-work-" + t.id}
                disabled={!canOpen(t)} title={t.id} onClick={() => open(t)}>
                <span>{t.contract.title}</span><ChevronRight class="size-4 shrink-0" aria-hidden="true" />
              </button>
              <Show when={t.depends_on?.length}>
                <div class="flex flex-wrap gap-x-2 gap-y-1 text-xs">
                  <span class="text-muted-foreground">{text("delivery_after")}</span>
                  <For each={t.depends_on}>{id => {
                    const dep = byId.get(id)
                    return dep && dep.scope_id === t.scope_id && !dep.archived
                      ? <button type="button" class="delivery-link" disabled={!canOpen(dep)} onClick={() => open(dep)}>{dep.contract.title} · {label(dep)}</button>
                      : <span>{text("org_unavailable")}</span>
                  }}</For>
                </div>
              </Show>
              <Show when={needsInspection(t) && !facts()}>
                <p class="text-xs text-muted-foreground">{text(facts() === null ? "delivery_unavailable" : "delivery_loading")}</p>
              </Show>
              <Show when={checkout()}>{w => <p class="font-mono text-xs text-muted-foreground" dir="ltr" title={w().worktree}>
                {repositoryFor(inventory(), project, w().worktree, w().branch) ?? w().worktree} · {w().branch}
              </p>}</Show>
              <Show when={facts()?.attempt?.runtime?.session_id}>{id =>
                <Show when={props.onOpenSession && facts()?.session} fallback={
                  <p class="text-xs text-muted-foreground">{text("work_execution_worker_session")} · {text("org_unavailable")}</p>
                }>{session =>
                  <button type="button" class="delivery-link justify-self-start text-xs" title={id()}
                    disabled={!current() || opening() || unavailable() === session().assignment_id}
                    onClick={() => void openSession(session())}>
                    <MessagesSquare class="inline size-3.5" aria-hidden="true" /> {text("work_execution_worker_session")} · {id().slice(0, 12)}
                    <Show when={unavailable() === session().assignment_id}> · {text("org_unavailable")}</Show>
                  </button>
                }</Show>
              }</Show>
              <Show when={current() && facts()?.submission}>{submission =>
                <For each={submission().artifacts.filter(a => a && /^[a-f0-9]{64}$/.test(a.sha256) && a.uri === "artifact://ticket/" + a.sha256)}>
                  {artifact => <SubmissionReport hash={artifact.sha256} />}
                </For>
              }</Show>
            </li>
          }}</For>
        </ol>
        <Show when={limit() < order.length}>
          <Button size="sm" variant="outline" class="mt-3" onClick={props.more}>
            {text("delivery_more", { count: order.length - limit() })}
          </Button>
        </Show>
      </Show>
    </Show>
  </section>
}
