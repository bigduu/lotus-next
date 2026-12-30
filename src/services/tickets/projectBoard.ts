import { validActions, type ScopedAction } from "@services/scopedActions"
import { apiClient } from "@services/api"
import { uiText } from "@shared/i18n/text"
import { submissionOperation } from "./ownerControlReceipts"
import type { Cursor, ReadEnvelope, ScopeBinding, SnapshotRef, Submission, TicketScope, Work, WorkPriority, WorkView } from "./types"
import type { SprintFilter } from "./sprints"

export type BoardStage = "todo" | "doing" | "testing" | "done"
export interface OwnerTicket extends Work {
  scope_id: string
  draft_brief?: { open_questions: string[] } | null
  contract: Work["contract"] & { allowed_tools?: string[] }
  required_new_files?: string[]
  expected_artifact_sha256?: string | null
  paused?: boolean
}
export interface ProjectBoardTicket extends OwnerTicket {
  depends_on: string[]
}
// Project context is an immutable backend-owned reference, not a second Work state.
export interface ProjectBoardRow {
  ticket: ProjectBoardTicket
  stage: BoardStage | null
  context: ProjectContext | null
  // Absent on older backends. Only the server can authorize pending adoption.
  pending_context?: ProjectContext | null
  adopted_context: ProjectContext | null
}
export interface ProjectContext {
  project_id: string
  project_revision: number
  resource_revision: number
  workspace_binding: { path: string; label?: string | null; git_common_dir?: string | null }
  contract_revision: number
  contract: Work["contract"]
  sources: Record<string, string>
}
export interface ProjectBoardData {
  project_id: string
  counts: Record<BoardStage | "blocked" | "cancelled" | "total", number>
  rows: ProjectBoardRow[]
}
export type ProjectBoardPage = ReadEnvelope<ProjectBoardData> & {
  project_board_planning_v1?: boolean
  project_run_v1?: boolean
  ticket_owner_actions_v1?: boolean
  scoped_actions_v2?: Record<string, ScopedAction[]>
  owner_actions?: Record<string, string[]>
  codex_handoff_available?: boolean
  bind_execution_session_available?: boolean
}
export type ProjectBoardOrder = "updated" | "priority" | "expected_completion"
export interface ProjectBoardPlanningQuery {
  order?: ProjectBoardOrder
  priority?: WorkPriority
  overdue_as_of?: string
}
export interface WorkPlanningCommand {
  operation_id: string
  binding: ScopeBinding
  expected_seq: number
  expected_epoch: number
  operations: [{
    op: "set_planning_metadata"
    ticket_id: string
    expected_record_revision: number
    priority: WorkPriority
    expected_completion_at: string | null
  }]
}
export class ProjectBoardPlanningUnavailable extends Error {
  constructor() { super(uiText("project_work_planning_unsupported")) }
}

export interface WorkExecutionSession {
  id: string
  title: string
  createdAt: string
  projectId: string
}

export interface BindWorkSessionRequest {
  operation_id: string
  project_id: string
  work_id: string
  expected_record_revision: number
  session_id: string
  session_created_at: string
}
export interface BoardAssignment {
  id: string
  state: string
  // Existing inspector facts. Legacy backends may omit them; do not infer.
  work_id?: string
  generation?: number
  authority_epoch?: number
  contract_revision?: number
  process_stopped?: boolean
  runtime: { session_id: string; run_id: string } | null
  awaiting_request?: string | null
  workspace: { repo: string; branch: string; worktree: string; base_commit: string } | null
}
export interface BoardWorkView extends Omit<WorkView, "assignments"> {
  assignments: BoardAssignment[]
  managed_admissions?: Record<string, { target_session_id: string; target_created_at: string; run_id: string }>
  // Only reconciled assignments whose writer epoch changed have an override.
  dispatch_authority_epochs?: Record<string, number>
}

export interface WorkAcceptanceRead {
  binding: ScopeBinding
  submission: Submission
  unsettledEffects: boolean
  processStopped: boolean
}

export function submissionProof(ticket: OwnerTicket, binding: ScopeBinding | null,
  view: Pick<WorkView, "controls" | "sections" | "ticket" | "submissions">): WorkAcceptanceRead | null {
  const { controls, sections, ticket: inspected } = view
  const submission = view.submissions.find((item) => item.id === ticket.current_submission)
  // The active slot can already be clear while the source Assignment is still running.
  if (!binding || !sections?.includes("controls") || !sections.includes("submissions")
    || controls?.accept_requires_stopped_assignment !== true || typeof controls.process_stopped !== "boolean"
    || inspected.id !== ticket.id || inspected.kind !== "work" || inspected.state !== "submitted" || inspected.archived || inspected.active_assignment !== null
    || inspected.record_revision !== ticket.record_revision || inspected.generation !== ticket.generation
    || inspected.contract_revision !== ticket.contract_revision || inspected.current_submission !== ticket.current_submission
    || !submission || submission.stale !== false || submission.work_id !== ticket.id
    || submission.generation !== ticket.generation || submission.contract_revision !== ticket.contract_revision
    || controls.submission_id !== submission.id || !submission.assignment_id
    || controls.assignment_id !== submission.assignment_id || !submission.effects
    || typeof submission.effects !== "object" || Array.isArray(submission.effects)) return null
  const unsettledEffects = Object.values(submission.effects).some((effect) =>
    effect?.state !== "planned" && effect?.state !== "succeeded" && effect?.state !== "failed_before_effect")
  return { binding, submission, unsettledEffects, processStopped: controls.process_stopped }
}

function validateSnapshot(actual: SnapshotRef, expected: SnapshotRef) {
  if (actual.commit !== expected.commit || actual.seq !== expected.seq || actual.authority_epoch !== expected.authority_epoch
    || !actual.commit || !Number.isSafeInteger(actual.seq) || actual.seq < 0
    || !Number.isSafeInteger(actual.authority_epoch) || actual.authority_epoch < 1) {
    throw new Error(uiText("ticket_the_ticket_snapshot_is_inconsistent_refresh_a_4e2cb547"))
  }
}
function ownerBindingAt(scope: TicketScope, scopeId: string, snapshot: SnapshotRef): ScopeBinding | null {
  const binding = scope?.binding
  const observed = scope?.overview?.snapshot
  if (scope?.available !== true || (scope.health !== undefined && scope.health !== "writable") || scope.readable !== true || scope.mutation_enabled !== true
    || !binding || !scopeId || binding.scope_id !== scopeId || !binding.supervisor_session_id
    || !Number.isSafeInteger(binding.binding_revision) || binding.binding_revision < 1
    || !observed || observed.commit !== snapshot.commit || observed.seq !== snapshot.seq
    || observed.authority_epoch !== snapshot.authority_epoch) return null
  return binding
}
export function boardCountsKnown(page: ProjectBoardPage) {
  // The board computes full counts before paginating rows. Bamboo marks
  // remaining rows as truncated/omitted even when its next cursor is valid.
  const ordinaryPagination = page.next_cursor !== null
  return ["complete", "authoritative_scope"].includes(page.coverage)
    && (ordinaryPagination || (!page.truncated && page.omitted_count === 0))
    && page.index_seq >= page.snapshot.seq
}
export const projectBoardClient = {
  async page(projectId: string, includeCancelled: boolean, previous?: ProjectBoardPage, signal?: AbortSignal,
    sprintFilter?: SprintFilter | null, planning?: ProjectBoardPlanningQuery,
  ): Promise<ProjectBoardPage> {
    const result = await apiClient.post<ProjectBoardPage>("tickets/project-board", {
      project_id: projectId, include_cancelled: includeCancelled, include_archived: false,
      limit: 100, cursor: previous?.next_cursor ?? null, fixed_commit: previous?.snapshot.commit ?? null,
      ...(sprintFilter ? { sprint_filter: sprintFilter } : {}),
      ...planning,
    }, { signal })
    if (planning && result.project_board_planning_v1 !== true) throw new ProjectBoardPlanningUnavailable()
    validateSnapshot(result.snapshot, previous?.snapshot ?? result.snapshot)
    if (["todo", "doing", "testing", "done", "blocked", "cancelled", "total"].some((key) => { const value = result.data.counts[key as keyof ProjectBoardData["counts"]]; return !Number.isSafeInteger(value) || value < 0 })
      || result.data.project_id !== projectId || result.data.rows.some((row) => !row.ticket.id)
      || new Set(result.data.rows.map((row) => row.ticket.id)).size !== result.data.rows.length) {
      throw new Error(uiText("project_work_inconsistent"))
    }
    const actions = result.scoped_actions_v2
    if ((previous && (actions === undefined) !== (previous.scoped_actions_v2 === undefined)) ||
        (actions !== undefined && (!actions || typeof actions !== "object" || Array.isArray(actions) ||
          Object.entries(actions).some(([id, list]) => {
            const ticket = result.data.rows.find(row => row.ticket.id === id)?.ticket
            return !ticket || !validActions(list) || list.some(item =>
              item.target_kind !== "ticket" || item.target_id !== id || item.revision !== ticket.record_revision)
          })))) throw new Error(uiText("project_work_inconsistent"))
    const cursor: Cursor | null = result.next_cursor
    if (cursor && (cursor.commit !== result.snapshot.commit || !Number.isSafeInteger(cursor.offset)
      || cursor.offset <= (previous?.next_cursor?.offset ?? 0)
      || (previous?.next_cursor && cursor.query_hash !== previous.next_cursor.query_hash))) throw new Error(uiText("project_work_inconsistent"))
    if (!previous) return result
    if (Object.keys(previous.data.counts).some((key) => result.data.counts[key as keyof ProjectBoardData["counts"]] !== previous.data.counts[key as keyof ProjectBoardData["counts"]])
      || result.data.rows.some((row) => previous.data.rows.some((old) => old.ticket.id === row.ticket.id))) throw new Error(uiText("project_work_inconsistent"))
    return { ...result, scoped_actions_v2: actions && { ...previous.scoped_actions_v2, ...actions },
      owner_actions: previous.owner_actions && result.owner_actions
      ? { ...previous.owner_actions, ...result.owner_actions } : undefined,
      data: { ...result.data, rows: [...previous.data.rows, ...result.data.rows] } }
  },
  async bindExecutionSession(request: BindWorkSessionRequest): Promise<
    { status: "dispatched" } | { status: "committed"; error: string }
  > {
    const result = await apiClient.post<{
      status: string
      receipt: { operation_id: string; ids: { assignment?: string } }
      errors: { reason: string }[]
      runtime: { observation: { status: string; reason?: string; session_id?: string; receipt?: { session_id: string } } }[]
    }>("tickets/bind-work-session", request)
    if (result.status !== "accepted_for_dispatch"
      || result.receipt?.operation_id !== ("bind-work-session/" + request.operation_id)
      || !result.receipt.ids?.assignment) throw new Error(uiText("project_work_inconsistent"))
    const failure = result.errors?.[0]
    if (failure) return { status: "committed", error: failure.reason }
    const observation = result.runtime?.[0]?.observation
    if (observation?.status === "outcome_unknown") {
      return { status: "committed", error: observation.reason ?? uiText("project_work_inconsistent") }
    }
    if ((observation?.receipt?.session_id ?? observation?.session_id) !== request.session_id) {
      return { status: "committed", error: uiText("project_work_inconsistent") }
    }
    return { status: "dispatched" }
  },
  async inspect(id: string, snapshot: SnapshotRef, signal?: AbortSignal,
    sections: NonNullable<WorkView["sections"]> = ["assignments", "requests", "submissions"],
  ): Promise<BoardWorkView> {
    const result = await apiClient.post<ReadEnvelope<BoardWorkView[]>>("tickets/inspect", {
      ids: [id], sections, depth: 0,
      budget_bytes: 65536, fixed_commit: snapshot.commit,
    }, { signal })
    validateSnapshot(result.snapshot, snapshot)
    if (!["complete", "authoritative_scope"].includes(result.coverage) || result.index_seq < snapshot.seq || result.truncated || result.omitted_count || result.data.length !== 1 || result.data[0].ticket.id !== id) throw new Error(uiText("project_work_inconsistent"))
    return result.data[0]
  },
  async acceptanceBinding(scopeId: string, snapshot: SnapshotRef, signal?: AbortSignal): Promise<ScopeBinding | null> {
    const scope = await apiClient.getOnce<TicketScope>("tickets/scope", { signal, cache: "no-store" })
    return ownerBindingAt(scope, scopeId, snapshot)
  },
  async planningBinding(scopeId: string, snapshot: SnapshotRef, signal?: AbortSignal): Promise<ScopeBinding | null> {
    const scope = await apiClient.getOnce<TicketScope>("tickets/scope", { signal, cache: "no-store" })
    const overview = scope?.overview
    if (scope?.health !== "writable" || scope.capabilities?.ticket_scope_v1 !== true || !overview
      || !["complete", "authoritative_scope"].includes(overview.coverage) || overview.truncated !== false
      || overview.omitted_count !== 0 || !Number.isSafeInteger(overview.index_seq) || overview.index_seq < snapshot.seq) return null
    return ownerBindingAt(scope, scopeId, snapshot)
  },
  async setPlanningMetadata(command: WorkPlanningCommand): Promise<{ operationId: string; committedSeq: number }> {
    const receipt = await apiClient.postOnce<{ operation_id: string; principal: string; committed_seq: number }>("tickets/update", command)
    if (receipt?.operation_id !== command.operation_id || typeof receipt.principal !== "string" || !receipt.principal.startsWith("user:")
      || !Number.isSafeInteger(receipt.committed_seq) || receipt.committed_seq <= command.expected_seq) {
      throw new Error(uiText("project_work_inconsistent"))
    }
    return { operationId: receipt.operation_id, committedSeq: receipt.committed_seq }
  },
  async readAcceptance(ticket: OwnerTicket, snapshot: SnapshotRef, signal: AbortSignal): Promise<WorkAcceptanceRead | null> {
    if (ticket.kind !== "work" || ticket.state !== "submitted" || ticket.archived
      || ticket.active_assignment !== null || !ticket.current_submission) return null
    const [binding, view] = await Promise.all([
      projectBoardClient.acceptanceBinding(ticket.scope_id, snapshot, signal),
      projectBoardClient.inspect(ticket.id, snapshot, signal, ["submissions", "controls"]),
    ])
    const proof = submissionProof(ticket, binding, view)
    return proof?.processStopped ? proof : null
  },
  async acceptSubmission(
    workId: string, submissionId: string, operationId: string, binding: ScopeBinding, snapshot: SnapshotRef,
  ): Promise<{ operationId: string }> {
    const receipt = await apiClient.postOnce<{ operation_id: string; principal: string; committed_seq: number }>("tickets/update", {
      operation_id: operationId, binding, expected_seq: snapshot.seq, expected_epoch: snapshot.authority_epoch,
      operations: [submissionOperation(workId, { kind: "accept", submissionId })],
    })
    if (receipt?.operation_id !== operationId || typeof receipt.principal !== "string" || !receipt.principal.startsWith("user:")
      || !Number.isSafeInteger(receipt.committed_seq) || receipt.committed_seq <= snapshot.seq) {
      throw new Error(uiText("project_work_inconsistent"))
    }
    return { operationId: receipt.operation_id }
  },
}
