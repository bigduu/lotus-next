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

type ExecutionView = Pick<WorkView, "submissions" | "assignments" | "sections"> & {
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

const workerStates = new Set<Assignment["state"]>([
  "admitted", "running", "submitted", "blocked", "failed", "cancelling", "cancelled", "outcome_unknown",
])

export function workExecutionRecord(view: ExecutionView) {
  const work = view.ticket
  const matches = (item: Pick<Assignment, "work_id" | "generation" | "contract_revision">) => item.work_id === work.id
    && item.generation === work.generation && item.contract_revision === work.contract_revision
  const result = view.submissions.find((submission) => !submission.stale && matches(submission)
    && submission.id === (work.accepted_submission ?? work.current_submission))
  const id = work.active_assignment ?? result?.assignment_id
  const included = view.sections?.includes("assignments") === true && Array.isArray(view.assignments)
  const assignment = included ? view.assignments?.find((item) => item.id === id && matches(item)) : undefined
  const receipt = assignment?.runtime
  const runtime = typeof receipt?.session_id === "string" && receipt.session_id.trim() &&
    typeof receipt.run_id === "string" && receipt.run_id.trim() ? receipt : undefined
  // Keep recorded IDs visible even for pending dispatch. Only label an
  // execution role for a recognized attempt, without implying it is live.
  const worker = Boolean(runtime && assignment && workerStates.has(assignment.state))
  return { id, included, assignment, runtime, worker }
}
