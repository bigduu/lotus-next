import ChevronRight from "@lucide/solid/icons/chevron-right"
import CircleDot from "@lucide/solid/icons/circle-dot"
import FileText from "@lucide/solid/icons/file-text"
import { createMemo, createSignal, For, Show } from "solid-js"
import type { PendingRequest } from "@services/tickets/types"
import { effectiveStatus } from "@services/tickets/state"
import { ticketWorkStatusLabel } from "@services/tickets/ticketWorkLabels"
import { createUiLocale, createUiText } from "../../shell/uiText"
import { Button } from "../../ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "../../ui/popover"
import type { TicketWorkController } from "./createTicketWork"
import { RequestBadge } from "./RequestBadge"
import { recentWork } from "./conversationTicket"

type RequestKind = PendingRequest["kind"]["kind"]

const rowStyle = "flex min-h-10 w-full items-center gap-2.5 rounded-lg px-2 py-2 text-left text-sm hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
const heading = "mx-2 mb-1 mt-3 text-xs font-medium text-muted-foreground"

export function SupervisorOverview(props: {
  controller: TicketWorkController
  name?: string
  running: boolean
  onSelectWork: (workId: string | null) => void
}) {
  const text = createUiText()
  const name = () => props.name || text("personal_bot_title")
  const overviewLabel = () => text("supervisor_overview_open", { name: name() })
  const locale = createUiLocale()
  const [open, setOpen] = createSignal(false)
  let navigating = false
  const state = () => props.controller.state
  const overview = () => state()?.current.scope.overview.data
  const attention = () => {
    const counts = overview()
    return counts ? counts.open_questions + counts.open_approvals + counts.needs_acceptance : 0
  }
  const ready = () => props.controller.connected && !props.controller.error && state()?.current.complete === true
  const works = createMemo(() => recentWork(props.controller))
  const rows = createMemo(() => {
    const current = state()
    const pending = new Map<string, Set<RequestKind>>()
    if (current && ready()) {
      for (const request of Object.values(current.requests)) {
        if (effectiveStatus(current, request) !== "open") continue
        const kinds = pending.get(request.work_id) ?? new Set<RequestKind>()
        kinds.add(request.kind.kind)
        pending.set(request.work_id, kinds)
      }
    }
    const decisions = works().filter(view => pending.has(view.ticket.id)).slice(0, 5)
    const recent = works().filter(view => !pending.has(view.ticket.id)).slice(0, 5 - decisions.length)
    return [...decisions, ...recent].map((view, index) => ({
      view, kinds: pending.get(view.ticket.id), firstRecent: index === decisions.length,
    }))
  })
  const outputs = createMemo(() => {
    const artifacts = works().flatMap(({ ticket, submissions }) => {
      const published = submissions.filter((submission) => !submission.stale
        && (submission.id === ticket.accepted_submission || submission.id === ticket.current_submission))
      return published.flatMap((submission) => submission.artifacts.map((artifact, index) => ({
        key: JSON.stringify([ticket.id, submission.id, artifact.sha256, index]),
        ticket, number: index + 1,
      })))
    })
    return artifacts.slice(0, 3)
  })
  const label = () => `${text("ticket_work_count", { count: overview()?.work_count ?? 0 })} · ${text("supervisor_work_attention", { count: attention() })}`
  const statusLabel = (view: Parameters<typeof ticketWorkStatusLabel>[0]) => {
    locale()
    return ticketWorkStatusLabel(view)
  }
  const status = () => {
    if (!props.controller.connected) return "supervisor_work_connection_attention"
    if (props.controller.error) return "supervisor_work_status_attention"
    if (props.running) return "supervisor_overview_running"
    return attention() > 0 || !state()?.current.complete || (overview()?.states.active ?? 0) > 0
      ? "supervisor_work_status_attention" : "supervisor_overview_idle"
  }

  const select = (id: string | null) => {
    navigating = true
    setOpen(false)
    props.onSelectWork(id)
  }

  return (
    <Popover open={open()} onOpenChange={(next) => { if (next) navigating = false; setOpen(next) }}
      placement="bottom-end" gutter={10} overflowPadding={12}>
      <PopoverTrigger as={Button} type="button" size="icon" variant="ghost" class="relative shrink-0"
        data-testid="ticket-work-status" aria-label={`${overviewLabel()} · ${label()}`}>
        <CircleDot aria-hidden="true" />
        <span class="sr-only">{label()}</span>
        <Show when={attention() > 0}>
          <span aria-hidden="true" class="absolute -right-1 -top-1 min-w-4 rounded-full bg-primary px-1 text-xs leading-4 text-primary-foreground">
            {attention() > 99 ? "99+" : attention()}
          </span>
        </Show>
      </PopoverTrigger>
      <PopoverContent aria-label={overviewLabel()} data-testid="supervisor-overview"
        style={{ "max-height": "min(32rem, var(--kb-popper-content-available-height, calc(100dvh - 1.5rem)))", width: "min(22rem, calc(100vw - 1.5rem))" }}
        class="overflow-y-auto rounded-2xl p-2.5 shadow-lg [overflow-wrap:anywhere]"
        onCloseAutoFocus={(event) => { if (navigating) event.preventDefault() }}>
        <div class="flex flex-wrap items-center gap-2 border-b px-2 pb-3 pt-1">
          <div class="min-w-0 flex-1">
            <strong class="flex items-center gap-2 text-sm"><CircleDot class="size-4 shrink-0 text-primary" aria-hidden="true" /><span class="truncate">{name()}</span></strong>
            <p class="mt-1 text-xs text-muted-foreground">{text(status())}</p>
          </div>
          <div class="text-right text-xs tabular-nums text-muted-foreground">
            <span>{text("ticket_work_count", { count: overview()?.work_count ?? 0 })}</span>
            <Show when={attention() > 0}>
              <p class="mt-1 font-medium text-primary">{text("supervisor_work_attention", { count: attention() })}</p>
            </Show>
          </div>
        </div>
        <Show when={!state()?.current.complete}>
          <p role="status" class="mt-2 text-xs text-muted-foreground">{text("ticket_only_some_work_is_shown_other_work_may_still__ee267ea7")}</p>
        </Show>
        <Show when={!props.controller.connected}>
          <p role="status" class="mt-2 text-xs text-muted-foreground">{text("ticket_the_connection_is_not_confirmed_answers_and_a_aaac8c0d")}</p>
        </Show>
        <Show when={props.controller.error}>
          <p role="alert" class="mt-2 break-words text-xs text-destructive">{text("supervisor_work_status_attention")}</p>
        </Show>
        <Show when={rows()[0]?.kinds}>
          <h2 class={heading}>{text("ticket_pending_999a459c")}</h2>
        </Show>
        <For each={rows()} keyed={(row) => row.view.ticket.id} fallback={
          <p class="px-2 py-2 text-xs text-muted-foreground">{text(ready() ? "supervisor_overview_empty" : "supervisor_overview_pending")}</p>
        }>{(row) => <>
          <Show when={row().firstRecent}><h2 class={heading}>{text("supervisor_overview_recent")}</h2></Show>
          <button type="button" class={rowStyle} onClick={() => select(row().view.ticket.id)}>
            <Show when={row().kinds} fallback={<CircleDot class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />}>{(kinds) =>
              <span class="flex max-w-1/2 shrink-0 flex-wrap gap-1 text-xs font-medium">
                <Show when={kinds().has("question")}><RequestBadge kind="question" /></Show>
                <Show when={kinds().has("approval")}><RequestBadge kind="approval" /></Show>
              </span>
            }</Show>
            <span class="min-w-0 flex-1 truncate font-medium" title={row().view.ticket.contract.title}>{row().view.ticket.contract.title}</span>
            <span class="max-w-1/2 text-right text-xs text-muted-foreground">{statusLabel(row().view)}</span>
          </button>
        </>}</For>
        <h2 class={heading + " border-t pt-3"}>{text("supervisor_overview_outputs")}</h2>
        <For each={outputs()} keyed={(output) => output.key} fallback={
          <p class="px-2 py-2 text-xs text-muted-foreground">{text(ready() ? "supervisor_overview_no_outputs" : "supervisor_overview_pending")}</p>
        }>{(output) => (
          <button type="button" class={rowStyle} onClick={() => select(output().ticket.id)}>
            <FileText class="size-4 shrink-0 text-primary" aria-hidden="true" />
            <span class="min-w-0 flex-1 truncate" title={output().ticket.contract.title}>{output().ticket.contract.title}</span>
            <span class="max-w-1/2 text-xs text-primary">{text("ticket_artifact_label", { number: output().number })}</span>
          </button>
        )}</For>
        <button type="button" onClick={() => select(null)}
          class="mt-3 flex w-full items-center justify-center gap-2 rounded-xl bg-primary px-3 py-2.5 text-sm font-medium text-primary-foreground hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          {text("supervisor_overview_all")}<ChevronRight class="size-4" aria-hidden="true" />
        </button>
      </PopoverContent>
    </Popover>
  )
}
