import type { PendingRequest, ResponseCommand, ScopeBinding } from "../../src/services/tickets/types"
import type { BoardPage, Details, Ticket, TicketScope } from "./ProjectTickets"
import { ensure } from "./ProjectService"

export type RequestDecision = { request: PendingRequest; reply: "approve" | "deny" | "answer"; answer: string }
export function approval(request: PendingRequest) {
  return request.kind?.kind === "approval" ? request.kind.action : undefined
}
export function reviewable(scope: TicketScope, ticket: Ticket, req: PendingRequest) {
  if (
    scope.capabilities?.multi_pending_v1 !== true ||
    scope.capabilities.precise_request_response_v1 !== true ||
    ticket.archived !== false ||
    ticket.state === "cancelled" ||
    ticket.kind !== "work" ||
    req.status !== "open" ||
    !req.id ||
    !req.prompt ||
    req.work_id !== ticket.id ||
    ticket.generation !== req.generation ||
    ticket.contract_revision !== req.contract_revision ||
    !Number.isSafeInteger(req.prompt_revision) ||
    !Number.isSafeInteger(req.updated_seq) ||
    !(req.assignment_id === null || !!req.assignment_id)
  )
    return false
  if (req.kind?.kind === "question") return true
  const a = approval(req)
  return !!(
    req.kind?.kind === "approval" &&
    req.kind.fingerprint &&
    a?.kind &&
    a.target &&
    a.data_hash &&
    a.risk &&
    Array.isArray(a.permissions) &&
    a.permissions.every((p) => typeof p === "string")
  )
}
export function reviewCommand(
  board: Pick<BoardPage, "snapshot">,
  binding: ScopeBinding,
  inspected: Details,
  scope: TicketScope,
  decision: RequestDecision,
): ResponseCommand {
  const { request: req, reply, answer } = decision
  const current = inspected.requests.find((r) => r.id === req.id)
  ensure(current && reviewable(scope, inspected.ticket, current) && JSON.stringify(current) === JSON.stringify(req))
  const question = req.kind.kind === "question"
  ensure(question ? reply === "answer" && answer.trim() : reply === "approve" || reply === "deny")
  return {
    operation_id: crypto.randomUUID(),
    binding,
    expected_seq: board.snapshot.seq,
    expected_epoch: board.snapshot.authority_epoch,
    target: {
      request_id: req.id,
      work_id: req.work_id,
      assignment_id: req.assignment_id,
      generation: req.generation,
      contract_revision: req.contract_revision,
      prompt_revision: req.prompt_revision,
    },
    decision:
      req.kind.kind === "question"
        ? { kind: "question", answer: answer.trim() }
        : { kind: "approval", fingerprint: req.kind.fingerprint, approve: reply === "approve" },
  }
}
export function provenSubmission(t: Ticket, view?: Details) {
  const controls = view?.controls,
    s = view?.submissions.find((a) => a.id === t.current_submission)
  const seen = view?.ticket
  if (
    !view?.sections?.includes("controls") ||
    !view.sections.includes("submissions") ||
    !seen ||
    seen.kind !== "work" ||
    seen.state !== "submitted" ||
    seen.archived !== false ||
    seen.active_assignment !== null ||
    seen.id !== t.id ||
    seen.record_revision !== t.record_revision ||
    seen.generation !== t.generation ||
    seen.contract_revision !== t.contract_revision ||
    seen.current_submission !== t.current_submission ||
    !t.current_submission ||
    !s ||
    s.stale !== false ||
    s.generation !== t.generation ||
    s.contract_revision !== t.contract_revision ||
    s.work_id !== t.id ||
    controls?.accept_requires_stopped_assignment !== true ||
    controls.process_stopped !== true ||
    controls.submission_id !== s.id ||
    !s.assignment_id ||
    controls.assignment_id !== s.assignment_id ||
    !s.effects ||
    typeof s.effects !== "object" ||
    Array.isArray(s.effects) ||
    Object.values(s.effects).some((effect) => !["planned", "succeeded", "failed_before_effect"].includes(effect?.state))
  )
    return
  return s
}
