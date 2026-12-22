import type { TicketWorkController } from "./createTicketWork"

type SnapshotSource = Pick<TicketWorkController, "state" | "connected" | "error">

export function recentWork(controller: SnapshotSource) {
  return Object.values(controller.state?.works ?? {})
    .filter(view => view.ticket.kind === "work" && !view.ticket.archived)
    .sort((a, b) => b.ticket.updated_seq - a.ticket.updated_seq)
}

/** One direct destination, only while the bound snapshot is authoritative. */
export function conversationTicket(controller: SnapshotSource) {
  if (!controller.connected || controller.error || !controller.state?.current.complete) return
  const works = recentWork(controller)
  return works.find(({ ticket }) => ticket.state === "submitted" || ticket.state === "blocked")
    ?? works.find(({ ticket }) => ticket.state === "active")
    ?? works.find(({ ticket, submissions }) => ticket.state === "accepted" && submissions.some(
      result => !result.stale && result.id === ticket.accepted_submission && result.artifacts.length > 0,
    ))
}
