import { DEFAULT_SUPERVISOR_SESSION_ID } from "@/lib/supervisor"
import { hasPendingTicketDecision } from "@services/tickets/decisionReceipts"

// Only the Host can rule out a non-default Work binding. Preserve negotiation
// for unresolved deliveries across reloads and Host upgrades.
export function needsTicketScope(id: string, supervisorOnly: boolean, pending: () => boolean) {
  return id === DEFAULT_SUPERVISOR_SESSION_ID || !supervisorOnly || pending() || hasPendingTicketDecision(id)
}

// Chat and Project requests share one initialization gate even when the chat
// entry is retried under a fresh URL. Scope data stays with each controller.
export const initializingSessions = new Set<string>()
export const initializationListeners = new Set<() => void>()
export function notifyInitialization() {
  for (const listener of initializationListeners) listener()
}
