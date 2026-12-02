import { apiClient } from "@services/api"
import { uiText } from "@shared/i18n/text"
import type { Cursor, ReadEnvelope, SnapshotRef, Work, WorkView } from "./types"
import type { SprintFilter } from "./sprints"

export type BoardStage = "todo" | "doing" | "testing" | "done"
export interface ProjectBoardTicket extends Work {
  scope_id: string
  depends_on: string[]
  paused?: boolean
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
  codex_handoff_available?: boolean
  bind_execution_session_available?: boolean
}

export const WORK_SESSION_BINDING_FEATURE = "work_session_binding"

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
export interface BoardWorkView extends Omit<WorkView, "assignments"> { assignments: BoardAssignment[] }

function validateSnapshot(actual: SnapshotRef, expected: SnapshotRef) {
  if (actual.commit !== expected.commit || actual.seq !== expected.seq || actual.authority_epoch !== expected.authority_epoch
    || !actual.commit || !Number.isSafeInteger(actual.seq) || actual.seq < 0
    || !Number.isSafeInteger(actual.authority_epoch) || actual.authority_epoch < 1) {
    throw new Error(uiText("ticket_the_ticket_snapshot_is_inconsistent_refresh_a_4e2cb547"))
  }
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
  async page(projectId: string, includeCancelled: boolean, previous?: ProjectBoardPage, signal?: AbortSignal, sprintFilter?: SprintFilter | null): Promise<ProjectBoardPage> {
    const result = await apiClient.post<ProjectBoardPage>("tickets/project-board", {
      project_id: projectId, include_cancelled: includeCancelled, include_archived: false,
      limit: 100, cursor: previous?.next_cursor ?? null, fixed_commit: previous?.snapshot.commit ?? null,
      ...(sprintFilter ? { sprint_filter: sprintFilter } : {}),
    }, { signal })
    validateSnapshot(result.snapshot, previous?.snapshot ?? result.snapshot)
    if (["todo", "doing", "testing", "done", "blocked", "cancelled", "total"].some((key) => { const value = result.data.counts[key as keyof ProjectBoardData["counts"]]; return !Number.isSafeInteger(value) || value < 0 })
      || result.data.project_id !== projectId || result.data.rows.some((row) => !row.ticket.id)
      || new Set(result.data.rows.map((row) => row.ticket.id)).size !== result.data.rows.length) {
      throw new Error(uiText("project_work_inconsistent"))
    }
    const cursor: Cursor | null = result.next_cursor
    if (cursor && (cursor.commit !== result.snapshot.commit || !Number.isSafeInteger(cursor.offset)
      || cursor.offset <= (previous?.next_cursor?.offset ?? 0)
      || (previous?.next_cursor && cursor.query_hash !== previous.next_cursor.query_hash))) throw new Error(uiText("project_work_inconsistent"))
    if (!previous) return result
    if (Object.keys(previous.data.counts).some((key) => result.data.counts[key as keyof ProjectBoardData["counts"]] !== previous.data.counts[key as keyof ProjectBoardData["counts"]])
      || result.data.rows.some((row) => previous.data.rows.some((old) => old.ticket.id === row.ticket.id))) throw new Error(uiText("project_work_inconsistent"))
    return { ...result, data: { ...result.data, rows: [...previous.data.rows, ...result.data.rows] } }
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
  async inspect(id: string, snapshot: SnapshotRef, signal?: AbortSignal): Promise<BoardWorkView> {
    const result = await apiClient.post<ReadEnvelope<BoardWorkView[]>>("tickets/inspect", {
      ids: [id], sections: ["assignments", "requests", "submissions"], depth: 0,
      budget_bytes: 65536, fixed_commit: snapshot.commit,
    }, { signal })
    validateSnapshot(result.snapshot, snapshot)
    if (!["complete", "authoritative_scope"].includes(result.coverage) || result.index_seq < snapshot.seq || result.truncated || result.omitted_count || result.data.length !== 1 || result.data[0].ticket.id !== id) throw new Error(uiText("project_work_inconsistent"))
    return result.data[0]
  },
}
