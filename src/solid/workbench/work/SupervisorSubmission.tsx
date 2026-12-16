import { createMemo, For, Show } from "solid-js"
import { submissionProof } from "@services/tickets/projectBoard"
import type { WorkView } from "@services/tickets/types"
import { TicketSubmissionDecision } from "../../project-work/TicketSubmissionDecision"
import { createUiText } from "../../shell/uiText"
import type { TicketWorkController } from "./createTicketWork"

export function SupervisorSubmission(props: { view: WorkView; controller: TicketWorkController }) {
  const text = createUiText()
  const decision = createMemo(() => {
    const view = props.view, state = props.controller.state?.current
    const binding = state?.scope.binding, scopeId = view.ticket.scope_id
    // A partial reload can keep older cards in the overview for reference.
    if (!state || !binding || !scopeId || scopeId !== binding.scope_id || !state.views.includes(view)
      || !props.controller.canDecideSubmission || !view.ownerDecisions?.length) return null
    const ticket = { ...view.ticket, scope_id: scopeId }
    const proof = submissionProof(ticket, binding, view)
    if (!proof) return null
    const allowed = (name: string) => view.ownerDecisions?.some(action => action.action === name
      && action.responsible === "user" && action.allowed && action.reason === null) === true
    const canAccept = allowed("accept") && proof.processStopped && !proof.unsettledEffects
    const canReject = allowed("reject")
    return canAccept || canReject ? { ticket, proof, canAccept, canReject, snapshot: state.snapshot } : null
  }, {
    // A no-change poll renews the scope object. Preserve an in-progress
    // review only while the inspected view and revision remain identical.
    equals: (a, b) => a === b || !!a && !!b && a.snapshot === b.snapshot
      && a.proof.submission === b.proof.submission && a.canAccept === b.canAccept && a.canReject === b.canReject,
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
  return <div class="mt-3 min-w-0 space-y-2 rounded-lg bg-muted/50 p-3">
    <p role="status" class="text-sm font-medium">{explanation()}</p>
    <Show when={decision()}>{(current) => <>
      <Show when={current().ticket.contract.acceptance.length}>
        <p class="text-xs font-medium">{text("ticket_decision_criteria")}</p>
        <ul class="list-inside list-disc break-words text-xs">
          <For each={current().ticket.contract.acceptance}>{(item) => <li>{item}</li>}</For>
        </ul>
      </Show>
      <TicketSubmissionDecision ticket={current().ticket} snapshot={current().snapshot} inspected={current().proof}
        boardBusy={!props.controller.canDecideSubmission} canAccept={current().canAccept} canReject={current().canReject}
        onRefresh={() => props.controller.refresh()} />
    </>}</Show>
  </div>
}
