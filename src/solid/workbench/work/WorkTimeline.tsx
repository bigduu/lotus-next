import ArrowUpRight from "@lucide/solid/icons/arrow-up-right"
import ChevronRight from "@lucide/solid/icons/chevron-right"
import MessageSquareQuote from "@lucide/solid/icons/message-square-quote"
import { createMemo, createSignal, For, onSettled, Show } from "solid-js"
import { effectiveStatus, type TicketState } from "@services/tickets/state"
import { executionLabels, ticketWorkStatusLabel, workExecutionRecord } from "@services/tickets/ticketWorkLabels"
import type { PendingRequest, WorkView } from "@services/tickets/types"
import { createUiLocale, createUiText } from "../../shell/uiText"
import type { TicketWorkController } from "./createTicketWork"
import { RequestBadge } from "./RequestBadge"
import { RequestCard, type HoldDecisionFocus } from "./RequestCard"
import { SupervisorSubmission } from "./SupervisorSubmission"

function ExecutionRecord(props: { view: WorkView }) {
  const text = createUiText()
  const record = createMemo(() => workExecutionRecord(props.view))
  const session = () => {
    const value = record().assignment?.runtime?.session_id
    return typeof value === "string" ? value.trim() : ""
  }
  return <dl class="mt-1.5 grid supervisor-execution gap-x-2 gap-y-1 text-xs text-muted-foreground">
    <dt>{text(record().worker ? "work_execution_worker_session" : "work_execution_session")}</dt>
    <dd class="break-all">{session() || text(record().included && !record().id ? "work_execution_none" : "work_execution_unconfirmed")}</dd>
    <Show when={record().assignment}>{(assignment) => <>
      <dt>{text("work_execution_record")}</dt>
      <dd>{text(Object.hasOwn(executionLabels, assignment().state) ? executionLabels[assignment().state] : "work_execution_unknown")}</dd>
    </>}</Show>
    <Show when={record().assignment?.process_stopped === true}><dd class="col-span-2">{text("work_execution_stopped")}</dd></Show>
  </dl>
}

function WorkRecord(props: { view: WorkView; focused: boolean; controller: TicketWorkController; onDownload: TimelineProps["onDownload"] }) {
  const text = createUiText()
  const view = () => props.view
  return <>
    <Show when={view().ticket.blocked}><p class="mt-1 text-muted-foreground">{view().ticket.blocked?.reason}</p></Show>
    <For each={view().submissions.filter((submission) => submission.id === view().ticket.accepted_submission || submission.id === view().ticket.current_submission)} keyed={(submission) => submission.id}>{(submission) =>
      <div class="mt-2">
        <p>{text(submission().stale ? "ticket_previous_submission_for_reference_only_8540a39f" : submission().id === view().ticket.accepted_submission ? "ticket_accepted_submission_a269d4af" : "ticket_submitted_awaiting_acceptance_14447588")}</p>
        <p class="mt-1 text-xs text-muted-foreground">{text("supervisor_work_result_count", { count: submission().artifacts.length })}</p>
        <div class="flex flex-wrap gap-2">
          <For each={submission().artifacts} keyed={(artifact) => artifact.sha256}>{(artifact, index) =>
            <button type="button" class="min-w-0 text-left text-primary underline" onClick={() => void props.onDownload(artifact().sha256, artifact().uri)}>
              {props.focused
                ? text("supervisor_work_result_link", { number: index() + 1, title: view().ticket.contract.title })
                : text("ticket_artifact_label", { number: index() + 1 })}
            </button>
          }</For>
        </div>
        <details class="mt-2 text-xs text-muted-foreground">
          <summary class="cursor-pointer">{text("supervisor_work_submission_diagnostics")}</summary>
          <p class="mt-1 break-all font-mono">{submission().id}</p>
          <For each={submission().evidence} keyed={false}>{(line) => <p class="break-words">{line()}</p>}</For>
        </details>
      </div>
    }</For>
    <Show when={view().ticket.kind === "work"}>
      <SupervisorSubmission view={view()} controller={props.controller} />
    </Show>
    <p class="mt-2 whitespace-pre-wrap break-words">{view().ticket.contract.objective}</p>
    <details class="mt-2 text-xs text-muted-foreground">
      <summary class="cursor-pointer">{text("supervisor_work_diagnostics")}</summary>
      <p class="mt-1 break-all font-mono">{view().ticket.id}</p>
      <ExecutionRecord view={view()} />
    </details>
  </>
}

const stages = {
  pending: "ticket_pending_999a459c",
  submitted: "ticket_awaiting_acceptance_3aabdf81",
  blocked: "ticket_blocked_9059acb4",
  waiting: "supervisor_timeline_waiting",
  active: "supervisor_timeline_execution",
  accepted: "supervisor_timeline_delivered",
  cancelled: "cancelled_a37778f1",
} as const

type Stage = keyof typeof stages
type Row = { view: WorkView; requests: PendingRequest[] }
interface TimelineProps {
  state: TicketState
  controller: TicketWorkController
  selectedId?: string
  onSelectWork?: (id: string) => void
  onReference?: (request: PendingRequest) => void
  onDownload: (hash: string, uri: string) => Promise<void>
}

// The next focus target can be a retry, another approval or the Goal link.
// A held key from the previous decision must not activate it.
function preventRepeatedEnter(event: KeyboardEvent) {
  if (event.key === "Enter" && event.repeat) event.preventDefault()
}

function buildTimeline(state: TicketState, linkGoal: boolean) {
  const pending = new Map<string, PendingRequest[]>()
  for (const request of Object.values(state.requests)) {
    if (effectiveStatus(state, request) !== "open") continue
    const list = pending.get(request.work_id) ?? []
    list.push(request)
    pending.set(request.work_id, list)
  }
  const views = Object.values(state.works).filter(view => !view.ticket.archived)
  const goals = views.filter(view => view.ticket.kind === "goal")
  const goal = linkGoal && state.current.complete && goals.length === 1
    && !pending.has(goals[0].ticket.id) && goals[0].ticket.state !== "submitted" ? goals[0] : null
  const buckets = new Map((Object.keys(stages) as Stage[]).map(stage => [stage, [] as Row[]]))
  for (const view of views) {
    if (view === goal) continue
    const requests = pending.get(view.ticket.id) ?? []
    const status = view.ticket.state
    const stage = requests.length ? "pending" : status === "ready" || status === "draft" ? "waiting" : status
    buckets.get(stage)!.push({ view, requests })
  }
  const groups = Array.from(buckets, ([stage, rows]) => ({ stage, count: rows.length })).filter(group => group.count)
  const rows = groups.flatMap(({ stage, count }) => buckets.get(stage)!.map((row, index) => ({
    ...row, stage, count, first: index === 0, last: index === count - 1,
  })))
  return { goal, groups, rows }
}

export function WorkTimeline(props: TimelineProps) {
  const text = createUiText()
  const timeline = createMemo(() => buildTimeline(props.state, !!props.onSelectWork))
  const counts = () => props.state.current.scope.overview.data
  const goal = () => timeline().goal
  const locale = createUiLocale()
  let summary: HTMLButtonElement | undefined
  let selectedGoal: HTMLDivElement | undefined
  let pendingFocus: AbortController | undefined
  onSettled(() => () => pendingFocus?.abort())

  const holdFocus: HoldDecisionFocus = (card, request) => {
    const source = document.activeElement
    const row = card.closest<HTMLElement>(".work-row")
    if (!row || !(source instanceof HTMLElement) || !card.contains(source)) return

    // The submitter is about to become disabled. Keep a focus stop inside
    // the request while its exact receipt and the canonical refresh settle.
    const workId = request.work_id
    const selected = props.selectedId
    const cards = () => Array.from(row.querySelectorAll<HTMLElement>(".work-inline .request-card"))
    const index = cards().indexOf(card)
    pendingFocus?.abort()
    card.focus({ preventScroll: true })
    const owner = new AbortController()
    pendingFocus = owner
    const cancel = () => owner.abort()
    const options = { signal: owner.signal, capture: true }
    document.addEventListener("focusin", cancel, options)
    document.addEventListener("pointerdown", cancel, options)
    document.addEventListener("visibilitychange", cancel, options)
    window.addEventListener("blur", cancel, { signal: owner.signal })

    // Reconcile only after the keyed rows and the Goal summary have rendered.
    return () => requestAnimationFrame(() => {
      if (owner.signal.aborted) return
      cancel()
      if (props.selectedId !== selected || document.visibilityState === "hidden") return
      if (document.activeElement !== card && (card.isConnected || document.activeElement !== document.body)) return

      // Keep a failed decision on its original control or its explicit retry.
      const remaining = cards()
      const next = card.isConnected ? card : remaining[Math.min(index, remaining.length - 1)]
      const control = next?.querySelector<HTMLElement>("input:enabled, button:enabled")
      if (source.isConnected && source.matches(":enabled")) source.focus()
      else if (goal()?.ticket.id === workId) {
        if (selected) selectedGoal?.querySelector<HTMLElement>(".work-row-title")?.focus()
        else summary?.focus()
      } else {
        const destination = control ?? row.querySelector<HTMLElement>(".work-row-title")
        destination?.focus()
      }
    })
  }
  const goalStatus = (item: WorkView) => { locale(); return ticketWorkStatusLabel(item) }
  return <>
    <Show when={!props.selectedId && (goal() || timeline().groups.length)}>
      <div class="work-summary">
        <Show when={goal()} fallback={<h3>{text("supervisor_timeline_title")}</h3>}>{(item) =>
          <button ref={element => { summary = element }} onKeyDown={preventRepeatedEnter} type="button" aria-label={text("objectives_open") + " · " + item().ticket.contract.title}
            onClick={() => props.onSelectWork?.(item().ticket.id)}>
            <span>{item().ticket.contract.title}</span><small>{goalStatus(item())}</small><ArrowUpRight class="size-4 shrink-0" aria-hidden="true" />
          </button>
        }</Show>
        <div class="work-distribution" aria-hidden="true">
          <For each={timeline().groups} keyed={group => group.stage}>{group =>
            <span data-stage={group().stage} style={{ "flex-grow": group().count }} />
          }</For>
        </div>
        <ul>
          <For each={timeline().groups} keyed={group => group.stage}>{group =>
            <li data-stage={group().stage}>{text(stages[group().stage])} {group().count}</li>
          }</For>
        </ul>
        <span class="sr-only">
          {text("ticket_work_count", { count: counts().work_count })} · {text("ticket_question_count", { count: counts().open_questions })} · {text("ticket_approval_count", { count: counts().open_approvals })} · {text("ticket_acceptance_count", { count: counts().needs_acceptance })}
        </span>
      </div>
    </Show>
    <Show when={goal() && goal()?.ticket.id === props.selectedId ? goal() : null}>{item =>
      <div ref={element => { selectedGoal = element }} class="mt-3">
        <WorkRow row={{ view: item(), requests: [] }} timeline={props} holdFocus={holdFocus} />
      </div>
    }</Show>
    <For each={timeline().rows} keyed={row => row.view.ticket.id}>{row =>
      <div class={props.selectedId ? "mt-3" : "work-stage"} data-stage={row().stage}
        data-first={row().first ? "" : undefined} data-last={row().last ? "" : undefined}
        hidden={!!props.selectedId && props.selectedId !== row().view.ticket.id}>
        <Show when={!props.selectedId && row().first}>
          <h3>{text(stages[row().stage])}<span>{row().count}</span></h3>
        </Show>
        <WorkRow row={row()} timeline={props} holdFocus={holdFocus} />
      </div>
    }</For>
  </>
}

function WorkRow(props: { row: Row; timeline: TimelineProps; holdFocus: HoldDecisionFocus }) {
  const text = createUiText()
  const locale = createUiLocale()
  const [expanded, setExpanded] = createSignal(false)
  const timeline = props.timeline
  const ticket = () => props.row.view.ticket
  const requests = () => props.row.requests
  const focused = () => timeline.selectedId === ticket().id
  const status = () => { locale(); return ticketWorkStatusLabel(props.row.view) }
  const openLabel = () => text("objectives_open") + " · " + ticket().contract.title
  const kinds = createMemo(() => [...new Set(requests().map(request => request.kind.kind))])
  return <section data-testid={"ticket-work-" + ticket().id} class="work-row" onKeyDown={preventRepeatedEnter}>
    <Show when={!focused()} fallback={
      <div class="work-row-title" tabindex={-1}><span class="work-state">{status()}</span><strong>{ticket().contract.title}</strong></div>
    }>
      <div class="work-heading">
        <button type="button" class="work-row-title" aria-expanded={expanded() ? "true" : "false"} onClick={() => setExpanded(value => !value)}>
          <Show when={requests().length && ticket().state === "blocked"} fallback={<span class="work-state">{status()}</span>}>
            <span class="work-kinds">
              <For each={kinds()} keyed={false}>{kind => <RequestBadge kind={kind()} />}</For>
            </span>
          </Show>
          <strong>{ticket().contract.title}</strong>
          <Show when={requests().length > 1}><span class="text-xs text-muted-foreground">{requests().length}</span></Show>
          <ChevronRight aria-hidden="true" class="size-4 shrink-0 text-muted-foreground" />
        </button>
        <Show when={timeline.onSelectWork}>
          <button type="button" class="work-focus" aria-label={openLabel()} title={openLabel()} onClick={() => timeline.onSelectWork?.(ticket().id)}>
            <ArrowUpRight aria-hidden="true" class="size-4" />
          </button>
        </Show>
      </div>
    </Show>
    <div hidden={!focused() && !expanded()}>
      <Show when={focused() && requests().length}>
        <h3 class="px-3 text-xs text-muted-foreground">{text("ticket_pending_999a459c")} · {requests().length}</h3>
      </Show>
      <For each={requests()} keyed={request => request.id}>{request =>
        <div class="work-inline relative min-w-0">
          <RequestCard holdFocus={props.holdFocus} controller={timeline.controller} state={timeline.state} request={request()}
            inline={focused() || requests().length > 1 || ticket().state !== "blocked" ? "labeled" : "compact"} />
          <Show when={timeline.onReference}>
            <button type="button" class="absolute right-2 top-2 flex size-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-primary focus-visible:ring-2 focus-visible:ring-ring"
              title={text("ticket_reference_this_request_in_the_message_box_b3e84d5b")}
              onClick={() => timeline.onReference?.(request())}>
              <MessageSquareQuote class="size-4" aria-hidden="true" />
              <span class="sr-only">{text("ticket_reference_this_request_in_the_message_box_b3e84d5b")}</span>
            </button>
          </Show>
        </div>
      }</For>
      <div class="work-record" hidden={!focused() && !!timeline.onSelectWork && requests().length > 0
        && ticket().state === "blocked" && !ticket().current_submission && !ticket().accepted_submission}>
        <Show when={focused() && ticket().state === "accepted" && !requests().length
          && timeline.state.current.complete && timeline.controller.connected && !timeline.controller.error}>
          <p class="text-sm text-muted-foreground">{text("supervisor_work_no_decision")}</p>
        </Show>
        <WorkRecord view={props.row.view} focused={focused()} controller={timeline.controller} onDownload={timeline.onDownload} />
      </div>
    </div>
  </section>
}
