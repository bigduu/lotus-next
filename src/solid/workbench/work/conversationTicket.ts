import { effectiveStatus } from "@services/tickets/state"
import type { TicketWorkController } from "./createTicketWork"

type SnapshotSource = Pick<TicketWorkController, "state" | "connected" | "error">

export function recentWork(controller: SnapshotSource) {
  return Object.values(controller.state?.works ?? {})
    .filter(view => view.ticket.kind === "work" && !view.ticket.archived)
    .sort((a, b) => b.ticket.updated_seq - a.ticket.updated_seq)
}

/** Board recency alone cannot connect a result to the current turn. */
export function conversationTicket(controller: SnapshotSource) {
  const state = controller.state
  if (!controller.connected || controller.error || !state?.current.complete) return
  const pending = new Set(Object.values(state.requests)
    .filter(request => effectiveStatus(state, request) === "open")
    .map(request => request.work_id))
  return recentWork(controller).find(({ ticket, submissions, ownerDecisions }) =>
    pending.has(ticket.id) || (ticket.state === "submitted"
      && submissions.some(result => !result.stale && result.id === ticket.current_submission)
      && ownerDecisions?.some(item => (item.action === "accept" || item.action === "reject")
        && item.responsible === "user" && item.allowed && item.reason === null)))
}
