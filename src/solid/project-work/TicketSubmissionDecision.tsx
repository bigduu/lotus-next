import { createEffect, createMemo, createSignal, onCleanup, onSettled, Show } from "solid-js"

import type { WorkAcceptanceConfirmation, WorkCommandContext, WorkOwnerIntent } from "@/lib/project-work/projectWorkControls"
import { getErrorMessage, isApiError } from "@services/api"
import { projectBoardClient, type OwnerTicket, type WorkAcceptanceRead } from "@services/tickets/projectBoard"
import { updateTicket } from "@services/tickets/projectRun"
import type { SnapshotRef } from "@services/tickets/types"

import { createUiText } from "../shell/uiText"
import { Button } from "../ui/button"
import { createSubmissionReceipt } from "./createSubmissionReceipt"
import type { ControlResult } from "./ownerControlState"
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
  onReinspect?: () => Promise<boolean>
  onRefresh: () => Promise<void>
  onResult?: (result?: ControlResult) => void
}) {
  const text = createUiText()
  const [online, setOnline] = createSignal(navigator.onLine)
  const [reloads, reload] = createSignal(0)
  const [reason, setReason] = createSignal("")
  const [confirmation, setConfirmation] = createSignal<WorkAcceptanceConfirmation | null>(null)
  const recovery = createSubmissionReceipt(props, async () => {
    setReason("")
    setConfirmation(null)
    if (props.inspected) return (await props.onReinspect?.()) === true
    // Invalidates current() synchronously. The board cannot offer a command
    // until readAcceptance returns proof for this exact target again.
    reload(n => n + 1)
    return true
  })
  const { request, setRequest } = recovery
  const copy = createMemo(() => ({
    ...projectWorkControlsCopy(text),
    ...(props.inspected ? { acceptanceConfirmation: text("ticket_decision_confirm") } : {}),
    requestSent: text("project_work_controls_submitting"),
    acknowledged: text(recovery.recorded()?.decision.kind === "reject" ? "project_work_rejected" : "project_work_acceptance_recorded"),
  }))
  const [sending, setSending] = createSignal(false)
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
      operationId: recovery.retry()?.operationId ?? crypto.randomUUID(), workId: props.ticket.id, generation: props.ticket.generation,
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
    const receipt = recovery.recorded()
    return state === "accepted" && !!accepted_submission && accepted_submission === current_submission && (contract.user_acceptance_required === true
      || (receipt?.decision.kind === "accept" && receipt.decision.submissionId === accepted_submission && receipt.generation === generation
        && receipt.workId === props.ticket.id && receipt.binding.scope_id === props.ticket.scope_id
        && receipt.contractRevision === contract_revision && receipt.snapshot.authority_epoch === props.snapshot.authority_epoch
        && receipt.snapshot.seq < props.snapshot.seq))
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
    const operationId = context.operationId
    if (!recovery.allowed(intent.kind)) throw new Error(copy().unavailableContext)
    if (intent.kind === "accept" && (!props.canAccept || !evidence.processStopped || current()?.unsettledEffects)) throw new Error(copy().unavailableContext)
    const { ticket, snapshot } = selected, refreshBoard = props.onRefresh, report = props.onResult
    report?.()
    let attempt: ReturnType<typeof recovery.begin> | undefined
    let definitive = false
    inFlight = true
    setSending(true)
    try {
      // Recheck the live binding after the user confirms. The update also uses
      // the inspected sequence and epoch as its atomic compare-and-set fence.
      const binding = await projectBoardClient.acceptanceBinding(ticket.scope_id, snapshot)
      if (!alive || target() !== selected || context !== command() || (intent.kind === "accept" && !props.canAccept)
        || props.boardBusy || !online() || binding?.scope_id !== ticket.scope_id || binding.binding_revision !== context.binding.binding_revision
        || binding.supervisor_session_id !== context.binding.supervisor_session_id) {
        if (alive) setRequest({ phase: "conflict", operationId })
        throw new Error(copy().conflict)
      }
      if (intent.kind === "reject" && !props.canReject) throw new Error(copy().unavailableContext)
      const decision = intent.kind === "reject"
        ? { kind: "reject" as const, submissionId: intent.submissionId, reason: intent.reason }
        : { kind: "accept" as const, submissionId: intent.submissionId }
      attempt = recovery.begin(decision, operationId, binding)
      if (decision.kind === "reject") await updateTicket(ticket, binding, snapshot, decision, operationId)
      else await projectBoardClient.acceptSubmission(ticket.id, decision.submissionId, operationId, binding, snapshot)
      // A detached form cannot hand its accepted-by-User proof to the new
      // view. Keep the exact command available there for a read-only check.
      definitive = alive
      if (decision.kind === "reject") report?.({ operationId, message: "project_work_rejected" })
      if (alive) recovery.acknowledge(attempt.sent)
      return { operationId }
    } catch (failure) {
      const status = isApiError(failure) ? failure.status : null
      // A refusal on retry cannot disprove the original command.
      definitive = !attempt?.repeat && status !== null && status >= 400 && status < 500 && status !== 408
      if (alive && request().phase !== "conflict") {
        const phase = status === 409 ? "conflict" : status === 401 || status === 403 ? "denied"
          : !attempt || (status !== null && status >= 400 && status < 500 && status !== 408) ? "failed" : "outcome_unknown"
        setRequest({ phase, operationId, detail: getErrorMessage(failure) })
      }
      throw failure
    } finally {
      if (attempt) recovery.finish(ticket, attempt.sent, definitive)
      inFlight = false
      if (alive) setSending(false)
      if (alive || attempt) void refreshBoard()
    }
  }

  const reject = () => {
    const evidence = acceptance(), context = command(), feedback = rejectionReason().trim()
    if (!props.canReject || !context || !evidence || !feedback || request().phase !== "idle") return
    void decide({ kind: "reject", reason: feedback, submissionId: evidence.submissionId, generation: evidence.generation,
      contractRevision: evidence.contractRevision }, context).catch(() => { /* request state carries the failure */ })
  }
  const rejectionReason = () => {
    const decision = recovery.retry()?.decision
    return decision?.kind === "reject" ? decision.reason : reason()
  }
  return <>
    <Show when={props.inspected && recovery.unreadable()}><p role="alert">{text("project_work_control_storage")}</p></Show>
    <Show when={recovery.round()} keyed>{(_round) => (
      <ProjectWorkOwnerControls acceptanceOnly owner embedded={!!props.inspected}
        showAcceptance={props.ticket.state === "submitted" && (!props.inspected || props.canAccept)}
        work={{
          id: props.ticket.id, state: props.ticket.state, generation: props.ticket.generation,
          recordRevision: props.ticket.record_revision, contractRevision: props.ticket.contract_revision,
          currentSubmissionId: props.ticket.current_submission, paused: props.ticket.paused ?? null,
        }}
        capabilities={{ pause: unavailable, resume: unavailable, cancel: unavailable,
          accept: { available: available() && props.canAccept && recovery.allowed("accept") } }}
        commands={command() ? { accept: command()! } : {}} request={recovery.status()}
        acceptance={acceptance()} acceptanceConfirmation={confirmation()} acceptedByUser={acceptedByUser()}
        copy={copy()} onAcceptanceConfirmationChange={setConfirmation} onRequestAction={decide} onReload={() => void refresh()}
        onReconcile={recovery.item() && !recovery.checking() ? recovery.reconcile : undefined} />
    )}</Show>
    <Show when={request().phase === "idle" && recovery.retry()}>{(original) =>
      <div class="space-y-1 text-sm">
        <p role="status">{text("project_work_control_missing")}</p>
        <p class="break-all text-xs">{text("project_work_control_retry", {
          action: original().decision.kind === "accept" ? copy().accept : text("project_work_reject"),
        })} · {original().operationId}</p>
        <Button type="button" variant="outline" disabled={props.boardBusy || recovery.checking()}
          onClick={() => void recovery.reconcile(original().operationId)}>{copy().reconcile}</Button>
      </div>
    }</Show>
    <Show when={props.canReject && command() && request().phase === "idle" && recovery.allowed("reject")}>
      <details class="mt-2 text-sm">
        <summary class="cursor-pointer">{text("project_work_reject")}</summary>
        <label class="my-2 grid gap-1">{text("project_work_reject_reason")}
          <textarea class="min-w-0 rounded border p-2" maxlength={512} value={rejectionReason()} readonly={!!recovery.retry()} disabled={!available()}
            onInput={(e) => setReason(e.currentTarget.value)} />
        </label>
        <Button type="button" variant="outline" disabled={!available() || !rejectionReason().trim()} onClick={reject}>
          {text("project_work_reject_confirm")}
        </Button>
      </details>
    </Show>
  </>
}
