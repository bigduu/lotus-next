import { createMemo, createSignal, For, Show } from "solid-js"
import { getBackendStorageScope } from "@services/api"
import { isSubmission } from "@services/tickets/ownerControlReceipts"
import { submissionProof, type OwnerTicket } from "@services/tickets/projectBoard"
import type { SnapshotRef, WorkView } from "@services/tickets/types"
import { createSubmissionReceipt } from "../../project-work/createSubmissionReceipt"
import { pendingOwnerControl, type ControlResult } from "../../project-work/ownerControlState"
import { WorkRequestFeedback } from "../../project-work/ProjectWorkControls"
import { projectWorkControlsCopy } from "../../project-work/projectWorkControlsCopy"
import { TicketSubmissionDecision } from "../../project-work/TicketSubmissionDecision"
import { createUiText } from "../../shell/uiText"
import type { TicketWorkController } from "./createTicketWork"

// No actionable Submission remains after a successful Accept or Reject.
// Keep the lookup separate from the form so this path cannot issue a write.
function DecisionReadback(props: {
  ticket: OwnerTicket
  snapshot: SnapshotRef
  boardBusy: boolean
  onRefresh: () => Promise<void>
  onResult: (result?: ControlResult) => void
}) {
  const text = createUiText()
  const recovery = createSubmissionReceipt(props)
  return <WorkRequestFeedback status={recovery.status()} copy={{ ...projectWorkControlsCopy(text),
    requestSent: text("project_work_controls_submitting") }}
    onReconcile={!recovery.checking() ? recovery.reconcile : undefined} />
}

export function SupervisorSubmission(props: { view: WorkView; controller: TicketWorkController }) {
  const text = createUiText()
  const target = createMemo(() => {
    const view = props.view, state = props.controller.state?.current
    const binding = state?.scope.binding, scopeId = view.ticket.scope_id
    // A partial reload can keep older cards in the overview for reference.
    if (!state || !binding || !scopeId || scopeId !== binding.scope_id
      || !props.controller.canDecideSubmission) return null
    const ticket = { ...view.ticket, scope_id: scopeId }
    const key = JSON.stringify([getBackendStorageScope(), binding.scope_id, binding.supervisor_session_id,
      binding.binding_revision, state.snapshot.authority_epoch, ticket.id, ticket.generation])
    return { view, binding, ticket, snapshot: state.snapshot, key, currentView: () => state.views.includes(view) }
  })
  const decision = createMemo(() => {
    const current = target()
    if (!current || current.ticket.state !== "submitted" || !current.view.ownerDecisions?.length || !current.currentView()) return null
    const { view, binding, ticket, snapshot } = current
    const proof = submissionProof(ticket, binding, view)
    if (!proof) return null
    const allowed = (name: string) => view.ownerDecisions?.some(action => action.action === name
      && action.responsible === "user" && action.allowed && action.reason === null) === true
    const canAccept = allowed("accept") && proof.processStopped && !proof.unsettledEffects
    const canReject = allowed("reject")
    return canAccept || canReject ? { ticket, proof, canAccept, canReject, snapshot } : null
  }, {
    // The scope poll renews its object even on an unchanged commit. Keep
    // the pending command anchored to that immutable inspection.
    equals: (a, b) => a === b || !!a && !!b && a.snapshot.commit === b.snapshot.commit
      && a.snapshot.seq === b.snapshot.seq && a.snapshot.authority_epoch === b.snapshot.authority_epoch
      && a.proof.binding.binding_revision === b.proof.binding.binding_revision
      && a.proof.binding.supervisor_session_id === b.proof.binding.supervisor_session_id
      && a.proof.binding.scope_id === b.proof.binding.scope_id && a.ticket.id === b.ticket.id
      && a.ticket.record_revision === b.ticket.record_revision && a.proof.submission.id === b.proof.submission.id
      && a.canAccept === b.canAccept && a.canReject === b.canReject,
  })
  // Retain edits through a focus refresh or an unrelated Ticket update.
  // A replaced submission, authority or Ticket revision gets fresh controls.
  const reviewKey = createMemo(() => {
    const value = decision()
    if (!value) return null
    const { ticket, snapshot, proof: { binding, submission } } = value
    return JSON.stringify([binding.scope_id, binding.supervisor_session_id, binding.binding_revision,
      snapshot.authority_epoch, ticket.id, ticket.record_revision, ticket.generation, ticket.contract_revision,
      submission.id, submission.assignment_id, submission.updated_seq, value.canAccept, value.canReject])
  })
  const explanation = () => {
    const view = props.view
    const accept = view.ownerDecisions?.find(item => item.action === "accept")
    if (decision()?.canAccept) return text("ticket_decision_owner")
    if (accept?.responsible === "supervisor") return text("ticket_decision_supervisor")
    if (accept?.reason === "artifact_unverified") return text("ticket_decision_verify")
    if (accept?.reason === "await_stop" || view.controls?.process_stopped === false) return text("ticket_decision_stopping")
    if (decision()?.proof.unsettledEffects || accept?.reason === "unsettled_effects") return text("project_work_acceptance_unsettled")
    return text(accept ? "ticket_decision_blocked" : "ticket_decision_unavailable")
  }
  const [feedback, setFeedback] = createSignal<{ key: string; result: ControlResult }>()
  const reinspect = async () => {
    const inspected = decision()
    const latest = await props.controller.reinspectSubmission()
    return !!inspected && !!latest?.complete && latest.views.includes(props.view)
      && decision() === inspected && props.controller.canDecideSubmission
  }
  const report = () => {
    const key = target()?.key
    return (result?: ControlResult) => {
      if (key && key === target()?.key) setFeedback(result && { key, result })
    }
  }
  const pendingRead = createMemo(() => {
    const current = target()
    if (!current || decision()) return null
    const item = pendingOwnerControl(current.ticket, current.snapshot)
    return item && item !== "unreadable" && isSubmission(item) && current.currentView()
      && item.binding.supervisor_session_id === current.binding.supervisor_session_id
      && item.binding.binding_revision === current.binding.binding_revision ? item.operationId : null
  })
  const outcome = () => {
    const entry = feedback(), current = target()
    return entry && current && current.key === entry.key && current.currentView() ? entry.result : undefined
  }
  return <>
    <Show when={props.view.ticket.state === "submitted"}><div class="mt-3 min-w-0 space-y-2 rounded-lg bg-muted/50 p-3">
      <p role="status" class="text-sm font-medium">{explanation()}</p>
      <Show when={reviewKey()} keyed>{(_review) => <>
        <Show when={decision()!.ticket.contract.acceptance.length}>
          <p class="text-xs font-medium">{text("ticket_decision_criteria")}</p>
          <ul class="list-inside list-disc break-words text-xs">
            <For each={decision()!.ticket.contract.acceptance}>{(item) => <li>{item}</li>}</For>
          </ul>
        </Show>
        <TicketSubmissionDecision ticket={decision()!.ticket} snapshot={decision()!.snapshot} inspected={decision()!.proof}
          boardBusy={!props.controller.canDecideSubmission} canAccept={decision()!.canAccept} canReject={decision()!.canReject}
          onResult={report()} onRefresh={() => props.controller.refresh()} onReinspect={reinspect} />
      </>}</Show>
    </div></Show>
    <Show when={pendingRead()} keyed>{(_operation) =>
      <DecisionReadback ticket={target()!.ticket} snapshot={target()!.snapshot} boardBusy={!props.controller.canDecideSubmission}
        onRefresh={() => props.controller.refresh()} onResult={report()} />
    }</Show>
    <Show when={!decision() && !pendingRead() && outcome()}>{(result) =>
      <p role="status" class="break-all text-sm">{text(result().message)} · {result().operationId}</p>
    }</Show>
  </>
}
