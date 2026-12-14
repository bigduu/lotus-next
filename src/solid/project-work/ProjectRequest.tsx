import { createMemo, createSignal, onCleanup, Show } from "solid-js"
import { projectBoardClient, type ProjectBoardTicket } from "@services/tickets/projectBoard"
import type { PendingRequest, ScopeBinding, SnapshotRef } from "@services/tickets/types"
import { effectiveStatus } from "@services/tickets/state"
import { createUiText } from "../shell/uiText"
import { RequestCard } from "../workbench/work/RequestCard"
import { createTicketWork } from "../workbench/work/createTicketWork"

// Mount the shared owner controls only after an explicit click and a fresh
// scope check. The board itself may be showing an immutable older snapshot.
export function ProjectRequest(props: { owner: boolean, ticket: ProjectBoardTicket, snapshot: SnapshotRef, request: PendingRequest }) {
  const text = createUiText()
  const [binding, setBinding] = createSignal<ScopeBinding | null>()
  const [busy, setBusy] = createSignal(false)
  const abort = new AbortController()
  onCleanup(() => abort.abort())
  const open = async () => {
    if (busy() || !props.owner) return
    setBusy(true)
    const current = await projectBoardClient.acceptanceBinding(props.ticket.scope_id, props.snapshot, abort.signal).catch(() => null)
    if (abort.signal.aborted) return
    setBinding(current)
    setBusy(false)
  }
  return <Show when={binding()} keyed fallback={<>
    <button class="mt-2 rounded-md border px-2 py-1 text-sm text-primary" type="button" disabled={busy()}
      onClick={() => void open()}>{text("project_review_request")}</button>
    <Show when={binding() === null}><p role="alert">{text("project_stale_request")}</p></Show>
  </>}>
    {(authority) => <BoundRequest {...props} binding={authority} />}
  </Show>
}

function BoundRequest(props: { owner: boolean, ticket: ProjectBoardTicket, snapshot: SnapshotRef, request: PendingRequest, binding: ScopeBinding }) {
  const text = createUiText()
  const controller = createTicketWork({
    sessionId: () => props.binding.supervisor_session_id,
    ownerAccess: () => props.owner,
    authorityKey: () => JSON.stringify([props.binding, props.snapshot.authority_epoch]),
  })
  const selected = createMemo(() => {
    const state = controller.state, expected = props.request
    if (!controller.connected || !state?.current.complete) return null
    const { scope, snapshot } = state.current
    const request = state.requests[expected.id]
    if (scope.binding.scope_id !== props.ticket.scope_id || scope.binding.binding_revision !== props.binding.binding_revision
      || snapshot.authority_epoch !== props.snapshot.authority_epoch || snapshot.seq < props.snapshot.seq
      || !request || request.work_id !== props.ticket.id || request.assignment_id !== expected.assignment_id
      || request.generation !== expected.generation || request.contract_revision !== expected.contract_revision
      || request.prompt_revision !== expected.prompt_revision || request.kind.kind !== expected.kind.kind
      || request.prompt !== expected.prompt || effectiveStatus(state, request) === "superseded"
      || (expected.kind.kind === "approval" && (request.kind.kind !== "approval"
        || request.kind.fingerprint !== expected.kind.fingerprint))) return null
    return { state, request }
  })
  return <>
    <Show when={controller.error}>{(error) => <p role="alert">{error()}</p>}</Show>
    <Show when={selected()} fallback={<p role="status">{text(controller.refreshing ? "project_work_loading" : "project_stale_request")}</p>}>
      {(current) => <RequestCard controller={controller} state={current().state} request={current().request} />}
    </Show>
  </>
}
