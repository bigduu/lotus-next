import { createEffect, createMemo, createSignal, onCleanup, onSettled, Show } from "solid-js"

import type { WorkAcceptanceConfirmation, WorkCommandContext, WorkOwnerIntent, WorkRequestStatus } from "@/lib/project-work/projectWorkControls"
import { getErrorMessage, isApiError } from "@services/api"
import { projectBoardClient, type OwnerTicket, type WorkAcceptanceRead } from "@services/tickets/projectBoard"
import { updateTicket } from "@services/tickets/projectRun"
import type { SnapshotRef } from "@services/tickets/types"

import { createUiText } from "../shell/uiText"
import { Button } from "../ui/button"
import { ProjectWorkOwnerControls } from "./ProjectWorkControls"
import { projectWorkControlsCopy } from "./projectWorkControlsCopy"

type Rework = { kind: "reject"; submissionId: string; generation: number; contractRevision: number; reason: string }

const unavailable = { available: false } as const

export function TicketSubmissionDecision(props: {
  ticket: OwnerTicket
  snapshot: SnapshotRef
  boardBusy: boolean
  canReject?: boolean
  canAccept: boolean
  // Supervisor already inspected this submission at the same pinned commit.
  inspected?: WorkAcceptanceRead
  onRefresh: () => Promise<void>
}) {
  const text = createUiText()
  const [returned, setReturned] = createSignal(false)
  const copy = createMemo(() => ({
    ...projectWorkControlsCopy(text),
    ...(props.inspected ? { acceptanceConfirmation: text("ticket_decision_confirm") } : {}),
    acknowledged: text(returned() ? "project_work_rejected" : "project_work_acceptance_recorded"),
  }))
  const [online, setOnline] = createSignal(navigator.onLine)
  const [reloads, reload] = createSignal(0)
  const [reason, setReason] = createSignal("")
  const [confirmation, setConfirmation] = createSignal<WorkAcceptanceConfirmation | null>(null)
  const [request, setRequest] = createSignal<WorkRequestStatus>({ phase: "idle" })
  const [sending, setSending] = createSignal(false)
  const [acknowledged, setAcknowledged] = createSignal<(WorkAcceptanceConfirmation & { authorityEpoch: number }) | null>(null)
  let inFlight = false
  let alive = true
  onCleanup(() => { alive = false })
  onSettled(() => {
    const update = () => setOnline(navigator.onLine)
    window.addEventListener("online", update)
    window.addEventListener("offline", update)
    return () => {
      window.removeEventListener("online", update)
      window.removeEventListener("offline", update)
    }
  })

  const target = createMemo(() => ({ ticket: props.ticket, snapshot: props.snapshot, online: online(), reload: reloads() }))
  const [read, setRead] = createSignal<{ target: ReturnType<typeof target>; value: WorkAcceptanceRead } | null>(null)
  createEffect(target, (captured) => {
    // The embedded inspector keys the entire form by the exact review identity.
    if (props.inspected) return
    setRead(null)
    setReason("")
    setConfirmation(null)
    if (!captured.online || captured.ticket.state !== "submitted") return
    const controller = new AbortController()
    void projectBoardClient.readAcceptance(captured.ticket, captured.snapshot, controller.signal)
      .then((value) => {
        if (value && !controller.signal.aborted && target() === captured) setRead({ target: captured, value })
      })
      .catch(() => { /* Missing or unreadable control facts keep acceptance unavailable. */ })
    return () => controller.abort()
  })
  const current = () => {
    if (props.inspected) return props.inspected
    const result = read()
    return result?.target === target() ? result.value : null
  }
  const command = createMemo<WorkCommandContext | null>(() => {
    const proof = current()
    if (!proof || (proof.unsettledEffects && !props.inspected)) return null
    return {
      operationId: crypto.randomUUID(), workId: props.ticket.id, generation: props.ticket.generation,
      recordRevision: props.ticket.record_revision, binding: proof.binding,
      expectedSeq: props.snapshot.seq, expectedEpoch: props.snapshot.authority_epoch,
    }
  })
  const available = () => !!command() && !props.boardBusy && online() && !sending()
  const acceptance = createMemo(() => {
    const proof = current()
    if (!proof) return null
    const { submission, unsettledEffects } = proof
    return {
      submissionId: submission.id, generation: submission.generation, contractRevision: submission.contract_revision,
      stale: submission.stale, stopGuardEnforced: true, processStopped: proof.processStopped,
      evidence: submission.evidence, unverifiedItems: unsettledEffects ? [text("project_work_acceptance_unsettled")] : [],
    }
  })
  const acceptedByUser = () => {
    const { accepted_submission, current_submission, contract, generation, contract_revision, state } = props.ticket
    const receipt = acknowledged()
    return state === "accepted" && !!accepted_submission && accepted_submission === current_submission && (contract.user_acceptance_required === true
      || (receipt?.submissionId === accepted_submission && receipt.generation === generation
        && receipt.contractRevision === contract_revision && receipt.authorityEpoch === props.snapshot.authority_epoch))
  }

  const refresh = async () => {
    await props.onRefresh()
    if (alive) {
      setRequest({ phase: "idle" })
      reload((number) => number + 1)
    }
  }
  const decide = async (intent: WorkOwnerIntent | Rework, context: WorkCommandContext) => {
    const selected = target(), evidence = acceptance()
    if (inFlight || !available() || context !== command() || (intent.kind !== "accept" && intent.kind !== "reject") || !evidence
      || intent.submissionId !== evidence.submissionId || intent.generation !== evidence.generation
      || intent.contractRevision !== evidence.contractRevision) throw new Error(copy().unavailableContext)
    const operationId = intent.kind === "reject" ? crypto.randomUUID() : context.operationId
    if (intent.kind === "accept" && (!props.canAccept || !evidence.processStopped || current()?.unsettledEffects)) throw new Error(copy().unavailableContext)
    const { ticket, snapshot } = selected, refreshBoard = props.onRefresh
    let sent = false
    inFlight = true
    setSending(true)
    try {
      // Recheck the live binding after the user confirms. The update also uses
      // the inspected sequence and epoch as its atomic compare-and-set fence.
      const binding = await projectBoardClient.acceptanceBinding(ticket.scope_id, snapshot)
      if (!alive || target() !== selected || context !== command() || (intent.kind === "accept" && !props.canAccept) || props.boardBusy || !online() || binding?.binding_revision !== context.binding.binding_revision
        || binding.supervisor_session_id !== context.binding.supervisor_session_id) {
        if (alive) setRequest({ phase: "conflict", operationId })
        throw new Error(copy().conflict)
      }
      if (intent.kind === "reject") {
        if (!props.canReject) throw new Error(copy().unavailableContext)
        sent = true
        await updateTicket(ticket, binding, snapshot, { kind: "reject", submissionId: intent.submissionId, reason: intent.reason }, operationId)
        if (alive) {
          setReturned(true)
          setRequest({ phase: "acknowledged", operationId })
        }
        return { operationId }
      }
      sent = true
      const receipt = await projectBoardClient.acceptSubmission(ticket.id, intent.submissionId, operationId, binding, snapshot)
      if (alive) {
        setReturned(false)
        setAcknowledged({ submissionId: intent.submissionId, generation: intent.generation,
          contractRevision: intent.contractRevision, authorityEpoch: snapshot.authority_epoch })
        setRequest({ phase: "acknowledged", operationId })
      }
      return receipt
    } catch (failure) {
      if (alive && request().phase !== "conflict") {
        const status = isApiError(failure) ? failure.status : null
        const phase = status === 409 ? "conflict" : status === 401 || status === 403 ? "denied"
          : status !== null && status >= 400 && status < 500 && status !== 408 ? "failed" : "outcome_unknown"
        setRequest({ phase, operationId, detail: getErrorMessage(failure) })
      }
      throw failure
    } finally {
      inFlight = false
      if (alive) setSending(false)
      if (alive || sent) void refreshBoard()
    }
  }

  const reject = () => {
    const evidence = acceptance(), context = command(), feedback = reason().trim()
    if (!props.canReject || !context || !evidence || !feedback || request().phase !== "idle") return
    void decide({ kind: "reject", reason: feedback, submissionId: evidence.submissionId, generation: evidence.generation,
      contractRevision: evidence.contractRevision }, context).catch(() => { /* request state carries the failure */ })
  }
  return <><ProjectWorkOwnerControls acceptanceOnly owner embedded={!!props.inspected} showAcceptance={!props.inspected || props.canAccept}
    work={{
      id: props.ticket.id, state: props.ticket.state, generation: props.ticket.generation,
      recordRevision: props.ticket.record_revision, contractRevision: props.ticket.contract_revision,
      currentSubmissionId: props.ticket.current_submission, paused: props.ticket.paused ?? null,
    }}
    capabilities={{ pause: unavailable, resume: unavailable, cancel: unavailable, accept: { available: available() && props.canAccept !== false } }}
    commands={command() ? { accept: command()! } : {}}
    request={props.ticket.state === "accepted" ? { phase: "idle" } : request()}
    acceptance={acceptance()} acceptanceConfirmation={confirmation()} acceptedByUser={acceptedByUser()}
    copy={copy()} onAcceptanceConfirmationChange={setConfirmation} onRequestAction={decide} onReload={() => void refresh()} />
    <Show when={props.canReject && command() && request().phase === "idle"}>
      <details class="mt-2 text-sm">
        <summary class="cursor-pointer">{text("project_work_reject")}</summary>
        <label class="my-2 grid gap-1">{text("project_work_reject_reason")}
          <textarea class="min-w-0 rounded border p-2" maxlength={512} value={reason()} disabled={!available()}
            onInput={(e) => setReason(e.currentTarget.value)} />
        </label>
        <Button type="button" variant="outline" disabled={!available() || !reason().trim()} onClick={reject}>
          {text("project_work_reject_confirm")}
        </Button>
      </details>
    </Show>
  </>
}
