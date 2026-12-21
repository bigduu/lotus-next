import { createMemo, createSignal, onCleanup } from "solid-js"
import type { WorkRequestStatus } from "@/lib/project-work/projectWorkControls"
import { getBackendStorageScope, getErrorMessage, isApiError } from "@services/api"
import { clearControl, isSubmission, lookupControl, readPendingControl, reserveControl, sameControlTarget,
  type PendingControl, type SubmissionDecision } from "@services/tickets/ownerControlReceipts"
import { projectBoardClient, type OwnerTicket } from "@services/tickets/projectBoard"
import type { ScopeBinding, SnapshotRef } from "@services/tickets/types"
import { createUiText } from "../shell/uiText"
import { controlChanged, controlSending, pendingOwnerControl, setControlSending, type ControlResult } from "./ownerControlState"

type Review = PendingControl<SubmissionDecision>
type DecisionKind = SubmissionDecision["kind"]

function sameOwner(binding: ScopeBinding | null, item: Review) {
  return binding?.scope_id === item.binding.scope_id && binding.supervisor_session_id === item.binding.supervisor_session_id
    && binding.binding_revision === item.binding.binding_revision
}

// This journal remembers a request, never a checked box or permission to send it.
// Only the live form can approve a new decision or an exact retry.
export function createSubmissionReceipt(props: {
  ticket: OwnerTicket
  snapshot: SnapshotRef
  boardBusy: boolean
  onRefresh: () => Promise<void>
  onResult?: (result?: ControlResult) => void
}, reviewAgain?: () => Promise<boolean>) {
  const text = createUiText()
  const backend = getBackendStorageScope()
  const controller = new AbortController()
  const { signal } = controller
  onCleanup(() => controller.abort())
  const pending = createMemo(() => pendingOwnerControl(props.ticket, props.snapshot), {
    // A Supervisor poll can create new objects for the same immutable view.
    // Compare the complete reservation, including its original command.
    equals: (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b),
  })
  const item = () => {
    const value = pending()
    return value && value !== "unreadable" && isSubmission(value) ? value : null
  }
  const [request, setRequest] = createSignal<WorkRequestStatus>({ phase: "idle" })
  const [retrying, setRetrying] = createSignal<Review | null>(null)
  const [checking, setChecking] = createSignal(false)
  const [recorded, setRecorded] = createSignal<Review | null>(null)
  const [round, setRound] = createSignal(1)
  const retry = () => {
    const value = item()
    return value && value === retrying() && sameControlTarget(props.ticket, props.snapshot, value) ? value : null
  }
  const busy = () => signal.aborted || checking() || props.boardBusy || backend !== getBackendStorageScope()
    || !navigator.onLine || controlSending(item()?.operationId)
  const allowed = (kind: DecisionKind) => !busy() && (!pending() || retry()?.decision.kind === kind)
  const status = (): WorkRequestStatus => {
    const value = item()
    if (!value) return props.ticket.state === "accepted" ? { phase: "idle" } : request()
    const operationId = value.operationId
    if (controlSending(operationId)) return { phase: "requested", operationId }
    const local = request()
    if (local.phase !== "idle" && local.operationId === operationId) return local
    return retry() ? { phase: "idle" } : { phase: "outcome_unknown", operationId }
  }
  const begin = (decision: SubmissionDecision, operationId: string, binding: ScopeBinding) => {
    const { ticket, snapshot } = props
    const repeat = retry()
    if (!allowed(decision.kind) || (repeat && (repeat.operationId !== operationId || !sameOwner(binding, repeat)
      || repeat.decision.submissionId !== decision.submissionId
      || (decision.kind === "reject" && (repeat.decision.kind !== "reject" || decision.reason !== repeat.decision.reason))
      || JSON.stringify(readPendingControl(ticket, snapshot)) !== JSON.stringify(repeat)))) {
      throw new Error(text("project_work_controls_conflict"))
    }
    const sent = repeat ?? reserveControl(ticket, snapshot, binding, decision, operationId)
    setRetrying(null)
    setControlSending(operationId, true)
    return { sent, repeat: !!repeat }
  }
  const acknowledge = (sent: Review) => {
    setRecorded(sent)
    setRequest({ phase: "acknowledged", operationId: sent.operationId })
  }
  const finish = (ticket: OwnerTicket, sent: Review, definitive: boolean) => {
    try {
      if (definitive && backend === getBackendStorageScope()) clearControl(ticket, sent)
    } finally { setControlSending(sent.operationId, false) }
  }
  const reconcile = async (operationId: string) => {
    const original = item()
    if (!original || operationId !== original.operationId || busy()) return
    const { ticket, snapshot, onRefresh, onResult } = props
    const current = () => !signal.aborted && item() === original && !props.boardBusy && backend === getBackendStorageScope()
      && props.snapshot.commit === snapshot.commit && props.snapshot.seq === snapshot.seq
      && props.snapshot.authority_epoch === snapshot.authority_epoch && props.ticket.record_revision === ticket.record_revision
      && props.ticket.scope_id === ticket.scope_id && props.ticket.id === ticket.id && props.ticket.generation === ticket.generation
      && props.ticket.contract_revision === ticket.contract_revision && props.ticket.current_submission === ticket.current_submission
    setChecking(true)
    setRetrying(null)
    try {
      const binding = await projectBoardClient.acceptanceBinding(ticket.scope_id, snapshot, signal)
      if (!current()) return
      if (!sameOwner(binding, original) || JSON.stringify(readPendingControl(ticket, snapshot)) !== JSON.stringify(original)) {
        setRequest({ phase: "conflict", operationId })
        void onRefresh()
        return
      }
      const receipt = await lookupControl(original, signal)
      if (!current()) return
      if (receipt.observed_seq < snapshot.seq) throw new Error(text("project_work_inconsistent"))
      if (receipt.committed_seq === null && receipt.observed_seq === original.snapshot.seq) {
        if (!reviewAgain) {
          setRequest({ phase: "outcome_unknown", operationId, detail: text("project_work_control_missing") })
          return
        }
        if (!sameControlTarget(ticket, snapshot, original)) {
          setRequest({ phase: "conflict", operationId })
          return
        }
        // The first write can still be in transit. Reset the per-attempt guard
        // and require a new inspection and confirmation, keeping the CAS and ID.
        const reviewed = await reviewAgain()
        if (!current()) return
        if (!reviewed) {
          setRequest({ phase: "outcome_unknown", operationId, detail: text("project_work_controls_unavailable_context") })
          return
        }
        setRequest({ phase: "idle" })
        setRound(n => n + 1)
        setRetrying(original)
        return
      }
      if (receipt.committed_seq === null) {
        onResult?.({ operationId, message: "project_work_control_superseded" })
        setRequest({ phase: "conflict", operationId })
      } else {
        acknowledge(original)
        onResult?.({ operationId, message: original.decision.kind === "reject"
          ? "project_work_rejected" : "project_work_acceptance_recorded" })
      }
      clearControl(ticket, original)
      controlChanged()
      void onRefresh()
    } catch (failure) {
      if (!current()) return
      const code = isApiError(failure) ? failure.status : null
      setRequest({ phase: code === 401 || code === 403 ? "denied" : code === 409 ? "conflict" : "outcome_unknown",
        operationId, detail: getErrorMessage(failure) })
    } finally { if (!signal.aborted) setChecking(false) }
  }
  return { item, round, status, request, setRequest, retry, recorded, allowed, checking,
    begin, acknowledge, finish, reconcile, unreadable: () => pending() === "unreadable" }
}
