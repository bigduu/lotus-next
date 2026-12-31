import type { BoardAssignment } from "./assignmentTypes"
import type { Assignment, AssignmentState, PendingRequest, Work, WorkState, WorkView } from "./types"

// Both the Web and Native Supervisor views prioritize outstanding requests,
// then group tickets by their actual business state.
export const stages = {
  pending: "ticket_pending_999a459c",
  submitted: "ticket_awaiting_acceptance_3aabdf81",
  blocked: "ticket_blocked_9059acb4",
  waiting: "supervisor_timeline_waiting",
  active: "supervisor_timeline_execution",
  accepted: "supervisor_timeline_delivered",
  cancelled: "cancelled_a37778f1",
} as const

export type Stage = keyof typeof stages

export function timelineStage(state: WorkState, pending: boolean): Stage {
  if (pending) return "pending"
  return state === "ready" || state === "draft" ? "waiting" : state
}

export function currentRequest(
  ticket: Pick<Work, "archived" | "state" | "id" | "generation" | "contract_revision">,
  request: PendingRequest,
) {
  return request.status === "open" && !ticket.archived && ticket.state !== "cancelled" &&
    ticket.id === request.work_id && ticket.generation === request.generation && ticket.contract_revision === request.contract_revision
}

type Evidence = Pick<BoardAssignment, "id" | "work_id" | "generation" | "contract_revision" | "state" | "runtime" | "process_stopped"> & { role?: unknown }
type ExecutionView<A extends Evidence> = Pick<WorkView, "submissions" | "sections"> & {
  assignments?: readonly A[]
  ticket: Pick<Work, "id" | "generation" | "contract_revision" | "active_assignment" | "current_submission"> &
    Partial<Pick<Work, "accepted_submission">>
}

export const executionLabels = {
  planned: "work_execution_planned", dispatch_pending: "work_execution_dispatch_pending",
  admitted: "work_execution_admitted", running: "running_1f0eb99b",
  submitted: "work_execution_submitted", blocked: "ticket_blocked_9059acb4",
  failed: "failed_28384d7a", cancelling: "work_execution_cancelling",
  cancelled: "cancelled_a37778f1", outcome_unknown: "work_execution_unknown",
} as const satisfies Record<AssignmentState, string>

const workerStates: ReadonlySet<string> = new Set<AssignmentState>([
  "admitted", "running", "submitted", "blocked", "failed", "cancelling", "cancelled", "outcome_unknown",
])

export function workExecutionRecord<A extends Evidence = Assignment>(view: ExecutionView<A>) {
  const work = view.ticket
  const matches = (item: Pick<Evidence, "work_id" | "generation" | "contract_revision">) => item.work_id === work.id
    && Number.isSafeInteger(item.generation) && Number.isSafeInteger(item.contract_revision)
    && item.generation === work.generation && item.contract_revision === work.contract_revision
  const result = view.submissions.find((submission) => !submission.stale && matches(submission)
    && submission.id === (work.accepted_submission ?? work.current_submission))
  const id = work.active_assignment ?? result?.assignment_id
  const included = view.sections?.includes("assignments") === true && Array.isArray(view.assignments)
  // Resolve the ID before matching the revision. An ambiguous identity cannot
  // establish a worker even when just one of the copies has current metadata.
  const rows = included && id ? view.assignments?.filter(item => item.id === id) : undefined
  const assignment = rows?.length === 1 && matches(rows[0]) ? rows[0] : undefined
  const receipt = assignment?.runtime
  const runtime = typeof receipt?.session_id === "string" && receipt.session_id.trim() &&
    typeof receipt.run_id === "string" && receipt.run_id.trim() ? receipt : undefined
  // Keep recorded IDs visible even for pending dispatch. Only label an
  // execution role for a recognized attempt, without implying it is live.
  const worker = Boolean(runtime && assignment && workerStates.has(assignment.state)
    && (assignment.role === undefined || assignment.role === "executor"))
  return { id, included, assignment, runtime, worker }
}
