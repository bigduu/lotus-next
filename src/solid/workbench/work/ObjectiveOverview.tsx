import { createEffect, createMemo, createSignal, For, Show } from "solid-js"
import ArrowLeft from "@lucide/solid/icons/arrow-left"
import Target from "@lucide/solid/icons/target"
import { executionLabels } from "@services/tickets/ticketWorkLabels"
import { isApiError } from "@services/api"
import { readObjectives, StaleObjectives, type ObjectivePage, type ObjectiveRow, type Selection } from "@services/tickets/objectives"
import type { SnapshotRef } from "@services/tickets/types"
import type { TicketState } from "@services/tickets/state"
import { createUiText } from "../../shell/uiText"

interface Props {
  state: TicketState
  refresh: () => Promise<void>
  onSelectWork?: (id: string) => void
}

const link = "inline-flex min-h-8 items-center gap-1 rounded-lg bg-primary/10 px-2.5 py-1 text-xs font-medium text-primary hover:bg-primary/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
const controls = "flex flex-wrap gap-2"
const headings = { global: "objectives_title", objective: "objectives_outcomes", focus: "objectives_dependencies" } as const

const actions = {
  await: "objectives_verifying", verify: "objectives_verify", reconcile: "objectives_reconcile",
  correct: "objectives_correct", review: "objectives_review", await_owner: "objectives_acceptance",
  complete: "objectives_complete",
} as const
const ideas = {
  unowned: "objectives_unowned", unblocked: "objectives_unblocked",
  reverify: "objectives_reverify", shared_blocker: "objectives_shared",
} as const

// Guidance from the current Ticket facts. A suggestion cannot authorize a start
// or turn a count of submitted statements into verified delivery.
function guidance(row: ObjectiveRow) {
  if (row.archived) return "objectives_archived"
  if (row.complete) return "objectives_complete"
  if (row.paused) return "objectives_paused"
  if (row.state === "cancelled") return "cancelled_a37778f1"
  if (row.open_approvals || row.open_questions) return "objectives_decision"
  if (!row.dependencies_ready) return "objectives_wait"
  if (row.blocked || row.state === "blocked") return "objectives_blocked"
  if (row.verification?.reason === "awaiting_stop") return "objectives_stop"
  if (row.verification) return actions[row.verification.action]
  if (row.kind === "goal") return row.outcomes && row.outcomes === row.completed_outcomes
    ? "objectives_goal_review" : "objectives_explore"
  if (row.attempt?.state === "outcome_unknown") return "work_execution_unknown"
  if (row.attempt?.state === "cancelling") return "work_execution_cancelling"
  if (row.evidence?.artifact_verification === "failed") return "objectives_failed"
  if (row.evidence?.artifact_verification === "pending") return "objectives_verifying"
  if (row.state === "submitted") return row.user_acceptance_required ? "objectives_acceptance" : "objectives_review"
  if (row.state === "draft") return "objectives_draft"
  if (row.state === "ready") return "objectives_ready"
  return row.attempt?.process_stopped ? "work_execution_stopped" : "objectives_check"
}

function readDismissals(key: string): string[] {
  try {
    const value: unknown = JSON.parse(sessionStorage.getItem(key) ?? "[]")
    if (Array.isArray(value) && value.length <= 128 && value.every((id) => typeof id === "string" && id.length <= 256)) return value
  } catch { /* Storage is optional for advisory hints. */ }
  return []
}

export function ObjectiveOverview(props: Props) {
  const scopeKey = () => {
    const { scope: { binding }, snapshot } = props.state.current
    return "lotus-next.objectives.dismissed." + JSON.stringify([
      binding.supervisor_session_id, binding.scope_id, binding.binding_revision, snapshot.authority_epoch,
    ])
  }
  return <Show when={scopeKey()} keyed>{(key) => {
    const [dismissed, setDismissed] = createSignal<string[]>(readDismissals(key))
    const dismiss = (id: string) => {
      const next = [...dismissed().filter((item) => item !== id).slice(-127), id]
      setDismissed(next)
      try { sessionStorage.setItem(key, JSON.stringify(next)) } catch { /* Keep this panel's dismissals. */ }
    }
    return <BoundObjectives {...props} dismissed={dismissed()} dismiss={dismiss} />
  }}</Show>
}

interface BoundProps extends Props {
  dismissed: string[]
  dismiss: (id: string) => void
}

function BoundObjectives(props: BoundProps) {
  const stamp = createMemo(() => props.state.current.snapshot, {
    equals: (a, b) => a.commit === b.commit && a.seq === b.seq && a.authority_epoch === b.authority_epoch,
  })
  return <Show when={stamp()} keyed>{(snapshot) =>
    <ObjectiveBrowser {...props} snapshot={snapshot} />
  }</Show>
}

function ObjectiveBrowser(props: BoundProps & { snapshot: SnapshotRef }) {
  const text = createUiText()
  const [path, setPath] = createSignal<Selection[]>([{ view: "global" }])
  const current = () => path()[path().length - 1]
  const [result, setResult] = createSignal<ObjectivePage | "denied" | "stale" | "error" | null>(null)
  const page = () => {
    const value = result()
    return typeof value === "object" ? value : null
  }
  createEffect(current, (selection) => {
    const read = new AbortController()
    setResult(null)
    void readObjectives(props.snapshot, selection, read.signal).then((value) => {
      if (!read.signal.aborted) setResult(value)
    }, (error: unknown) => {
      if (read.signal.aborted) return
      if (error instanceof StaleObjectives || (isApiError(error) && error.status === 410)) {
        setResult("stale")
        void props.refresh()
      } else {
        setResult(isApiError(error) && [401, 403].includes(error.status) ? "denied" : "error")
      }
    })
    return () => read.abort()
  })
  const visit = (next: Selection) => setPath((history) => [...history, next])
  // A goal and one or more descendants can carry the same recommendation.
  // Prefer the actual Work when it is visible on this page.
  const suggestions = createMemo(() => {
    const owners = new Map<string, string>()
    for (const row of page()?.data.rows ?? []) {
      const hint = row.opportunity
      if (!hint || row.archived || row.paused || row.state === "cancelled" || props.dismissed.includes(hint.id)) continue
      if (hint.work_id === row.id || !owners.has(hint.id)) owners.set(hint.id, row.id)
    }
    return owners
  })
  const canSelect = (row: ObjectiveRow) => {
    const work = props.state.works[row.id]?.ticket
    return !!props.onSelectWork && !row.archived && work?.id === row.id && work.record_revision === row.record_revision && !work.archived
  }

  return <section class="my-4 min-w-0 text-sm [overflow-wrap:anywhere]" data-testid="supervisor-objectives">
    <header class="mb-2 flex flex-wrap items-center justify-between gap-2">
      <h3 class="flex items-center gap-2 font-semibold"><Target aria-hidden="true" class="size-4 text-primary" />{text(headings[current().view])}</h3>
      <Show when={page()}>{(response) =>
        <span class="text-xs tabular-nums text-muted-foreground">{text("objectives_slots", { slots: response().data.occupied_slots })}</span>
      }</Show>
      <Show when={path().length > 1}>
        <button type="button" class={link} onClick={() => setPath((history) => history.slice(0, -1))}><ArrowLeft aria-hidden="true" class="size-3.5" />{text("objectives_back")}</button>
      </Show>
    </header>
    <Show when={page()} fallback={
      <p role="status" class="my-2 text-xs text-muted-foreground">
        {text(!result() ? "loading_4927a53b" : result() === "denied" ? "objectives_denied"
          : result() === "stale" ? "objectives_stale" : "objectives_error")}
        <Show when={result() === "error" || result() === "stale"}>
          <button type="button" class={link + " ml-2"} onClick={() => setPath([{ view: "global" }])}>{text("retry_b8784c8d")}</button>
        </Show>
      </p>
    }>{(response) => <>
      <Show when={!response().data.total}><p class="my-2 text-xs">{text("objectives_none")}</p></Show>
      <ul class="divide-y divide-border rounded-xl border bg-card px-3 empty:hidden">
        <For each={response().data.rows} keyed={(row) => row.id}>{(row) =>
          <li class="min-w-0 space-y-2 py-3">
            <div class="flex flex-wrap items-baseline justify-between gap-x-2">
              <span class="min-w-0 font-medium">
                <Show when={row().priority === "critical" || row().priority === "high"}>
                  <span class="mr-1.5 rounded-md bg-muted px-1.5 py-0.5 text-xs">{text(row().priority === "critical" ? "task_priority_critical" : "task_priority_high")}</span>
                </Show>
                {row().title}
              </span>
              <Show when={row().outcomes > 0}>
                <span class="text-xs tabular-nums text-muted-foreground">{text("objectives_accepted", {
                  done: row().completed_outcomes, total: row().outcomes,
                })}</span>
              </Show>
            </div>
            <Show when={row().outcomes > 1}>
              <progress class="block h-1.5 w-full appearance-none overflow-hidden rounded-full bg-muted [&::-webkit-progress-bar]:bg-transparent [&::-webkit-progress-value]:bg-[var(--workspace-accent,var(--primary))] [&::-moz-progress-bar]:bg-[var(--workspace-accent,var(--primary))]" aria-label={row().title} value={row().completed_outcomes} max={row().outcomes} />
            </Show>
            <p class="text-[13px] leading-5">{text(guidance(row()))}</p>
            <div class="flex flex-wrap gap-x-3 gap-y-1 text-xs leading-5 text-muted-foreground empty:hidden">
              <Show when={row().blocked}>{(reason) => <p class="w-full">{reason()}</p>}</Show>
              <Show when={row().open_questions > 0}><p>{text("ticket_question_count", { count: row().open_questions })}</p></Show>
              <Show when={row().open_approvals > 0}><p>{text("ticket_approval_count", { count: row().open_approvals })}</p></Show>
              <Show when={row().attempt}>{(attempt) => <>
                <p>{text("work_execution_record")} · {text(Object.hasOwn(executionLabels, attempt().state) ? executionLabels[attempt().state] : "work_execution_unknown")}</p>
                <Show when={attempt().process_stopped}><p>{text("work_execution_stopped")}</p></Show>
                <p>{text("objectives_steps", { done: attempt().completed_steps, total: attempt().steps })}</p>
                <Show when={attempt().session_id && attempt().run_id}>
                  <p class="w-full">{text("work_execution_worker_session")} · {attempt().session_id}</p>
                </Show>
              </>}</Show>
              <Show when={row().evidence}>{(evidence) => <>
                <p>{text("objectives_evidence", { checks: evidence().checks, files: evidence().artifacts })}</p>
                <Show when={evidence().artifact_verification === "passed"}><p>{text("objectives_verified")}</p></Show>
              </>}</Show>
              <Show when={row().preview_truncated}><p>{text("objectives_clipped")}</p></Show>
            </div>
            <Show when={row().opportunity}>{(suggestion) =>
              <Show when={suggestions().get(suggestion().id) === row().id}>
                <div class="rounded-lg bg-muted/60 p-2.5 text-xs leading-5">
                  <p>{text(ideas[suggestion().kind], { affected: suggestion().affected })}</p>
                  <div class={controls + " mt-1"}>
                    <Show when={row().id !== suggestion().work_id && current().view !== "focus"}>
                      <button type="button" class={link} onClick={() => visit({ view: "focus", id: suggestion().work_id })}>
                        {text("objectives_suggestion_work")}
                      </button>
                    </Show>
                    <button type="button" class={link} onClick={() => props.dismiss(suggestion().id)}>{text("objectives_dismiss")}</button>
                  </div>
                </div>
              </Show>
            }</Show>
            <div class={controls}>
              <Show when={row().kind === "goal" && current().view === "global"}>
                <button type="button" class={link} onClick={() => visit({ view: "objective", id: row().id })}>{text("objectives_outcomes")}</button>
              </Show>
              <Show when={current().view !== "focus" && row().depends_on.length + row().omitted_dependencies > 0}>
                <button type="button" class={link} onClick={() => visit({ view: "focus", id: row().id })}>{text("objectives_dependencies")}</button>
              </Show>
              <Show when={canSelect(row())}>
                <button type="button" class={link} onClick={() => { if (canSelect(row())) props.onSelectWork?.(row().id) }}>{text("objectives_open")}</button>
              </Show>
            </div>
          </li>
        }</For>
      </ul>
      <Show when={response().next_cursor}>{(cursor) =>
        <button type="button" class={link + " mt-2 w-full justify-center py-2"} onClick={() => visit({ ...current(), cursor: cursor() })}>
          {text("objectives_more", { remaining: response().omitted_count })}
        </button>
      }</Show>
    </>}</Show>
  </section>
}
