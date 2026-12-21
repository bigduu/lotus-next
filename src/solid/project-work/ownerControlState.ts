import { createSignal } from "solid-js"
import { pendingOutsidePage, readPendingControl } from "@services/tickets/ownerControlReceipts"
import type { OwnerTicket } from "@services/tickets/projectBoard"
import type { SnapshotRef } from "@services/tickets/types"

// A response can outlive the originating pane. Both owner views observe the
// same per-tab reservation and must wait while its first request is in flight.
const [revision, bump] = createSignal(0)
const sending = new Set<string>()
export const controlChanged = () => bump(n => n + 1)

export function setControlSending(operationId: string, active: boolean) {
  if (active) sending.add(operationId)
  else sending.delete(operationId)
  controlChanged()
}

export function controlSending(operationId?: string) {
  revision()
  return !!operationId && sending.has(operationId)
}

export function pendingOwnerControl(ticket: OwnerTicket, snapshot: SnapshotRef) {
  revision()
  try { return readPendingControl(ticket, snapshot) }
  catch { return "unreadable" as const }
}

export function bindingBlockedByControl(workId: string, ticket: OwnerTicket | undefined, snapshot: SnapshotRef) {
  revision()
  try { return ticket ? !!pendingOwnerControl(ticket, snapshot) : pendingOutsidePage(workId, snapshot) }
  catch { return true }
}

export type ControlResult = {
  operationId?: string
  message: "project_work_change_sent" | "project_work_control_superseded" | "project_work_controls_conflict"
    | "project_work_controls_denied" | "project_work_controls_failed" | "project_work_rejected" | "project_work_acceptance_recorded"
}
