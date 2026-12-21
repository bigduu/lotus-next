import { createMemo, createSignal, onCleanup } from "solid-js"
import { getBackendStorageScope, getErrorMessage, isApiError } from "@services/api"
import { clearControl, isMaintenance, lookupControl, readPendingControl, reserveControl, sameControlTarget,
  type MaintenanceDecision, type PendingControl } from "@services/tickets/ownerControlReceipts"
import { projectBoardClient, type OwnerTicket } from "@services/tickets/projectBoard"
import { updateTicket } from "@services/tickets/projectRun"
import type { SnapshotRef } from "@services/tickets/types"
import { createUiText } from "../shell/uiText"
import { controlChanged, controlSending, pendingOwnerControl, setControlSending, type ControlResult } from "./ownerControlState"

type MaintenanceControl = PendingControl<MaintenanceDecision>

// The parent keys the form by the selected Ticket and pinned board snapshot.
export function createTicketMaintenance(props: {
  ticket: OwnerTicket
  snapshot: SnapshotRef
  maintenance: string[]
  boardBusy: boolean
  onRefresh: (cancelled?: boolean) => Promise<void>
  onResult: (result?: ControlResult) => void
}) {
  const text = createUiText()
  const controller = new AbortController()
  onCleanup(() => controller.abort())
  const backend = getBackendStorageScope()
  const pending = createMemo(() => pendingOwnerControl(props.ticket, props.snapshot))
  const item = () => {
    const current = pending()
    return current && current !== "unreadable" && isMaintenance(current) ? current : null
  }
  const [checking, setChecking] = createSignal(false)
  const [until, setUntil] = createSignal(0)
  const [error, setError] = createSignal("")
  const [retry, setRetry] = createSignal<MaintenanceControl | null>(null)
  const available = () => !controller.signal.aborted && navigator.onLine && !props.boardBusy && backend === getBackendStorageScope()
  const inFlight = () => controlSending(item()?.operationId)
  const canRetry = () => {
    const previous = item()
    return previous && retry() === previous && props.maintenance.includes(previous.decision.kind)
      && sameControlTarget(props.ticket, props.snapshot, previous) ? previous : null
  }
  let active = false
  const run = async (decision?: MaintenanceDecision, repeat?: MaintenanceControl) => {
    if (active || inFlight() || controller.signal.aborted || props.boardBusy) return
    if (!available()) { setError(text("assignment_health_stale_hint")); return }
    const { ticket, snapshot, onRefresh, onResult } = props, { signal } = controller
    const original = item()
    if (decision && (repeat ? repeat !== canRetry() : pending() !== null)) return
    if (!decision && !original) return
    active = true
    if (!decision) setRetry(null)
    setChecking(true)
    setError("")
    onResult()
    let sent: MaintenanceControl | undefined
    let refresh = false
    let revealCancelled = false
    try {
      const binding = await projectBoardClient.acceptanceBinding(ticket.scope_id, snapshot, signal)
      if (!available() || !binding || original !== item()
        || JSON.stringify(readPendingControl(ticket, snapshot)) !== JSON.stringify(original) || (original && (
        binding.scope_id !== original.binding.scope_id || binding.supervisor_session_id !== original.binding.supervisor_session_id
        || binding.binding_revision !== original.binding.binding_revision))) {
        refresh = true
        if (!signal.aborted) onResult({ message: "project_work_controls_conflict", operationId: original?.operationId })
        return
      }
      if (!decision && original) {
        const observed = await lookupControl(original, signal)
        if (!available() || original !== item()) return
        if (observed.observed_seq < snapshot.seq) throw new Error(text("project_work_inconsistent"))
        if (observed.committed_seq === null && observed.observed_seq === original.snapshot.seq) {
          // A missing receipt is a point-in-time read. Require new explicit
          // consent before retrying, even when the Host still offers the action.
          if (sameControlTarget(ticket, snapshot, original)) setRetry(original)
          return
        }
        setUntil(observed.observed_seq)
        onResult({ operationId: original.operationId,
          message: observed.committed_seq === null ? "project_work_control_superseded" : "project_work_change_sent" })
        clearControl(ticket, original)
        controlChanged()
        revealCancelled = observed.committed_seq !== null && original.decision.kind === "cancel"
        refresh = true
        return
      }
      if (!decision || !props.maintenance.includes(decision.kind) || (repeat && repeat !== canRetry())) return
      sent = repeat ?? reserveControl(ticket, snapshot, binding, decision, crypto.randomUUID())
      setControlSending(sent.operationId, true)
      refresh = true
      revealCancelled = decision.kind === "cancel"
      const receipt = await updateTicket(ticket, binding, snapshot, decision, sent.operationId)
      if (!signal.aborted) setUntil(receipt.committed_seq)
      if (backend === getBackendStorageScope()) clearControl(ticket, sent)
      onResult({ operationId: sent.operationId, message: "project_work_change_sent" })
    } catch (failure) {
      const status = isApiError(failure) ? failure.status : null
      // A failed lookup or retry cannot disprove delivery of the first request.
      if (status !== null && status >= 400 && status < 500 && status !== 408) {
        if (sent && !repeat) {
          if (backend === getBackendStorageScope()) clearControl(ticket, sent)
          revealCancelled = false
        }
        onResult({ operationId: (sent ?? original)?.operationId, message: status === 409 ? "project_work_controls_conflict"
          : status === 401 || status === 403 ? "project_work_controls_denied" : "project_work_controls_failed" })
      } else if (!signal.aborted) setError(getErrorMessage(failure))
    } finally {
      active = false
      if (sent) setControlSending(sent.operationId, false)
      if (!signal.aborted) setChecking(false)
      if (refresh && (!signal.aborted || sent || original)) void onRefresh(revealCancelled)
    }
  }
  return {
    pending, item, checking, error, inFlight, canRetry,
    awaitingReadback: () => props.snapshot.seq < until(),
    send: (decision: MaintenanceDecision) => run(decision),
    reconcile: () => run(),
    retry: (original: MaintenanceControl) => run(original.decision, original),
  }
}
