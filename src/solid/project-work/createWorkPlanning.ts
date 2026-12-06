import { createEffect, createMemo, createSignal, onCleanup, onSettled, untrack, type Accessor } from "solid-js"
import { getErrorMessage, isApiError } from "@services/api"
import { boardCountsKnown, projectBoardClient, type ProjectBoardPage, type ProjectBoardRow, type WorkPlanningCommand } from "@services/tickets/projectBoard"
import { workPriorities, type ScopeBinding, type SnapshotRef } from "@services/tickets/types"
import type { WorkCommandContext, WorkPlanningDraft, WorkPlanningValue, WorkRequestStatus } from "@/lib/project-work/projectWorkControls"
import { createUiText } from "../shell/uiText"

type PlanningStatus = Exclude<WorkRequestStatus, { phase: "idle" }>
type Attempt = {
  command: WorkPlanningCommand
  draft: Draft
  title: string
  status: PlanningStatus
  committedSeq?: number
}
type Draft = {
  key: string
  generation: number
  recordRevision: number
  snapshot: SnapshotRef
  initial: WorkPlanningDraft
  value: WorkPlanningDraft
}

// Keep the exact operation available when the Project Work pane is reopened.
// As with Sprint commands, the browser journal lasts for the current tab.
const journal = new Map<string, Map<string, Attempt>>()
const changed = "lotus-work-planning-changed"
const idle = { phase: "idle" } as const
const sameSnapshot = (a: SnapshotRef, b: SnapshotRef) =>
  a.commit === b.commit && a.seq === b.seq && a.authority_epoch === b.authority_epoch
const sameBinding = (a: ScopeBinding | null, b: ScopeBinding) =>
  a?.scope_id === b.scope_id && a.supervisor_session_id === b.supervisor_session_id && a.binding_revision === b.binding_revision
const asDraft = (value: WorkPlanningValue): WorkPlanningDraft =>
  ({ priority: value.priority, expectedCompletionAt: value.expectedCompletionAt ?? "" })

function unresolved(attempts: ReadonlyMap<string, Attempt> | undefined) {
  for (const value of attempts?.values() ?? []) {
    if (value.status.phase === "requested" || value.status.phase === "outcome_unknown") return value
  }
}

function failedPhase(error: unknown): PlanningStatus["phase"] {
  const status = isApiError(error) ? error.status : null
  if (status === 409) return "conflict"
  if (status === 401 || status === 403) return "denied"
  return status !== null && status >= 400 && status < 500 && status !== 408 ? "failed" : "outcome_unknown"
}

export function createWorkPlanning(
  projectId: Accessor<string>, page: Accessor<ProjectBoardPage | null>, selected: Accessor<ProjectBoardRow | undefined>,
  owner: Accessor<boolean>, active: Accessor<boolean>, boardBusy: Accessor<boolean>, refresh: () => Promise<void>,
) {
  const text = createUiText()
  const [version, bump] = createSignal(0)
  const [online, setOnline] = createSignal(navigator.onLine)
  const [drafts, setDrafts] = createSignal(new Map<string, Draft>())
  const [loading, setLoading] = createSignal(false)
  let alive = true
  onCleanup(() => { alive = false })
  onSettled(() => {
    const changedOutcome = () => bump((value) => value + 1)
    const changedConnection = () => setOnline(navigator.onLine)
    window.addEventListener(changed, changedOutcome)
    window.addEventListener("online", changedConnection)
    window.addEventListener("offline", changedConnection)
    changedOutcome()
    return () => {
      window.removeEventListener(changed, changedOutcome)
      window.removeEventListener("online", changedConnection)
      window.removeEventListener("offline", changedConnection)
    }
  })
  const publish = (project: string, work: string, value?: Attempt) => {
    const attempts = new Map(journal.get(project))
    attempts.delete(work)
    if (value) attempts.set(work, value)
    if (attempts.size) journal.set(project, attempts)
    else journal.delete(project)
    window.dispatchEvent(new Event(changed))
  }
  const attempts = createMemo(() => { version(); return owner() ? journal.get(projectId()) : undefined })
  const pending = createMemo(() => unresolved(attempts()))
  const unseenReceipt = createMemo(() => {
    const displayed = page()
    if (displayed?.data.project_id !== projectId()) return
    return Array.from(attempts()?.values() ?? []).find((previous) => previous.status.phase === "acknowledged"
      && displayed.snapshot.authority_epoch === previous.command.expected_epoch && displayed.snapshot.seq < previous.committedSeq!)
  })
  createEffect(unseenReceipt, (receipt) => { if (receipt) void untrack(refresh) })
  const board = createMemo(() => {
    const displayed = page()
    return owner() && active() && displayed?.data.project_id === projectId()
      && displayed.project_board_planning_v1 === true ? displayed : null
  })
  const retryBoard = (previous: Attempt) => {
    const displayed = board()
    return displayed && boardCountsKnown(displayed) && displayed.snapshot.authority_epoch === previous.command.expected_epoch
      ? displayed : null
  }
  const feedback = (previous: Attempt) => {
    if (previous.status.phase !== "outcome_unknown" || !page() || retryBoard(previous)) return previous
    return { ...previous, status: { ...previous.status, detail: text("project_work_planning_retry_unavailable") } }
  }
  const target = createMemo(() => {
    const row = selected(), displayed = board()
    if (!row || !displayed || !displayed.data.rows.includes(row)) return null
    const ticket = row.ticket
    const priority = ticket.priority ?? "medium"
    const expectedCompletionAt = ticket.expected_completion_at ?? null
    if (ticket.kind !== "work" || ticket.archived !== false || !workPriorities.includes(priority)
      || !Number.isSafeInteger(ticket.generation) || ticket.generation < 0
      || !Number.isSafeInteger(ticket.record_revision) || ticket.record_revision < 1
      || (expectedCompletionAt !== null && typeof expectedCompletionAt !== "string")) return null
    return {
      ticket, key: JSON.stringify([ticket.scope_id, ticket.id]), snapshot: displayed.snapshot,
      value: { priority, expectedCompletionAt },
    }
  })
  const query = createMemo(() => {
    const displayed = board()
    return online() && displayed && boardCountsKnown(displayed) ? target() : null
  })
  const [proof, setProof] = createSignal<{ target: NonNullable<ReturnType<typeof query>>; binding: ScopeBinding } | null>(null)
  createEffect(query, (requested) => {
    setProof(null)
    if (!requested) return
    const controller = new AbortController()
    void projectBoardClient.planningBinding(requested.ticket.scope_id, requested.snapshot, controller.signal).then((binding) => {
      if (binding && !controller.signal.aborted && query() === requested) setProof({ target: requested, binding })
    }).catch(() => { /* Unreadable owner scope keeps planning read-only. */ })
    return () => controller.abort()
  })

  const attempt = createMemo(() => {
    const current = target()
    return current ? attempts()?.get(current.key) : undefined
  })
  const request = () => {
    const previous = attempt()
    if (previous?.status.phase === "acknowledged" && drafts().has(previous.draft.key)) return idle
    return previous ? feedback(previous).status : idle
  }
  const updateDraft = (key: string, update: (saved?: Draft) => Draft | undefined) => setDrafts((old) => {
    const existing = old.get(key), saved = update(existing)
    if (existing === saved) return old
    const next = new Map(old)
    if (saved) next.set(key, saved)
    else next.delete(key)
    return next
  })
  const edit = () => {
    const key = target()?.key, previous = attempt()
    if (!key) return
    const saved = drafts().get(key)
    if (saved) return saved
    if (previous?.draft.key === key && previous.status.phase !== "acknowledged") return previous.draft
  }
  const staleDraft = createMemo(() => {
    const current = target(), saved = edit()
    return !!(current && saved && (current.ticket.generation !== saved.generation
      || current.ticket.record_revision !== saved.recordRevision || !sameSnapshot(current.snapshot, saved.snapshot)))
  })
  const currentDraft = () => edit()?.value ?? (target() ? asDraft(target()!.value) : undefined)
  const writable = createMemo(() => {
    const current = query(), known = proof(), previous = attempt()
    if (!current || known?.target !== current || boardBusy() || loading() || staleDraft()) return false
    return !pending() && !unseenReceipt() && (!previous || previous.status.phase === "acknowledged")
  })
  const command = createMemo<WorkCommandContext | null>(() => {
    if (!writable()) return null
    const current = query()!, operationId = globalThis.crypto?.randomUUID?.()
    if (!operationId) return null
    return {
      operationId, binding: proof()!.binding, workId: current.ticket.id, generation: current.ticket.generation,
      recordRevision: current.ticket.record_revision, expectedSeq: current.snapshot.seq, expectedEpoch: current.snapshot.authority_epoch,
    }
  })
  const changeDraft = (patch: Partial<WorkPlanningDraft>) => {
    const current = target()
    if (!current || !command()) return
    const initial = asDraft(current.value)
    updateDraft(current.key, (previous) => ({
      key: current.key, generation: current.ticket.generation, recordRevision: current.ticket.record_revision, snapshot: current.snapshot,
      initial, value: { ...(previous?.value ?? initial), ...patch },
    }))
  }

  const reload = async () => {
    const project = projectId(), before = board(), previous = attempt(), saved = edit()
    if (loading() || boardBusy()) return
    setLoading(true)
    try {
      await refresh()
      if (!alive || project !== projectId() || !board() || board() === before) return
      const current = target()
      if (saved && current?.key === saved.key && edit() === saved && previous?.status.phase !== "outcome_unknown"
        && previous?.status.phase !== "requested") {
        const latest = asDraft(current.value)
        updateDraft(saved.key, () => ({
          key: current.key, snapshot: current.snapshot, generation: current.ticket.generation,
          recordRevision: current.ticket.record_revision, initial: latest,
          value: {
            priority: saved.value.priority === saved.initial.priority ? latest.priority : saved.value.priority,
            expectedCompletionAt: saved.value.expectedCompletionAt === saved.initial.expectedCompletionAt
              ? latest.expectedCompletionAt : saved.value.expectedCompletionAt,
          },
        }))
      }
      if (previous && attempt() === previous && ["conflict", "denied", "failed"].includes(previous.status.phase)) {
        publish(project, previous.draft.key)
      }
    } finally {
      if (alive) setLoading(false)
    }
  }
  const execute = async (project: string, sent: Attempt, verifyReplayScope?: () => Promise<boolean>) => {
    const operationId = sent.command.operation_id
    try {
      const receipt = await projectBoardClient.setPlanningMetadata(sent.command)
      if (alive) updateDraft(sent.draft.key, (current) => current === sent.draft ? undefined : current)
      publish(project, sent.draft.key, { ...sent, status: { phase: "acknowledged", operationId }, committedSeq: receipt.committedSeq })
      return receipt
    } catch (error) {
      let phase = failedPhase(error)
      // Bamboo checks for an existing receipt before comparing revisions in the same scope and epoch.
      if (verifyReplayScope && (!isApiError(error) || error.status !== 409 || error.message !== "revision_conflict"
        || !await verifyReplayScope())) phase = "outcome_unknown"
      publish(project, sent.draft.key, { ...sent, status: { phase, operationId, detail: getErrorMessage(error) } })
      throw error
    }
  }
  const save = async (value: WorkPlanningValue, supplied: WorkCommandContext) => {
    const current = target(), project = projectId(), pendingDraft = edit()
    if (!current || !pendingDraft || !navigator.onLine || command() !== supplied || unresolved(journal.get(project))) {
      throw new Error("Stale planning command")
    }
    const sent: Attempt = {
      title: current.ticket.contract.title,
      draft: pendingDraft,
      command: {
        operation_id: supplied.operationId, binding: { ...supplied.binding }, expected_seq: supplied.expectedSeq, expected_epoch: supplied.expectedEpoch,
        operations: [{
          op: "set_planning_metadata", ticket_id: supplied.workId, expected_record_revision: supplied.recordRevision,
          priority: value.priority, expected_completion_at: value.expectedCompletionAt,
        }],
      },
      status: { phase: "requested", operationId: supplied.operationId },
    }
    publish(project, current.key, sent)
    return execute(project, sent)
  }
  const canReconcile = createMemo(() => {
    const previous = pending()
    return online() && !boardBusy() && !loading() && previous?.status.phase === "outcome_unknown" && !!retryBoard(previous)
  })
  const reconcile = async (operationId: string) => {
    const previous = pending(), project = projectId()
    if (!canReconcile() || !navigator.onLine || previous?.status.phase !== "outcome_unknown" || previous.command.operation_id !== operationId
      || journal.get(project)?.get(previous.draft.key) !== previous) return
    const sent: Attempt = { ...previous, status: { phase: "requested", operationId } }
    publish(project, sent.draft.key, sent)
    const verifyScope = async () => {
      if (!alive || projectId() !== project) return false
      try {
        // A lost response can leave the board behind a committed operation.
        await refresh()
        const displayed = retryBoard(previous)
        if (!alive || projectId() !== project || !displayed) return false
        const binding = await projectBoardClient.planningBinding(sent.command.binding.scope_id, displayed.snapshot)
        return alive && projectId() === project && board() === displayed && navigator.onLine && sameBinding(binding, sent.command.binding)
      } catch {
        return false
      }
    }
    if (!await verifyScope()) {
      publish(project, previous.draft.key, { ...previous, status: { ...previous.status, detail: text("project_work_planning_retry_unavailable") } })
      return
    }
    await execute(project, sent, verifyScope).catch(() => { /* The operation's result remains visible. */ })
  }
  return {
    target, draft: currentDraft, changeDraft, staleDraft, request, command, reload, save, canReconcile, reconcile,
    otherAttempt: () => {
      const previous = pending() ?? Array.from(attempts()?.values() ?? []).at(-1)
      return previous && previous !== attempt() ? feedback(previous) : undefined
    },
  }
}
