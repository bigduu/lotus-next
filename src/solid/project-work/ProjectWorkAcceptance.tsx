import { createEffect, createMemo, createSignal, onCleanup, onSettled } from "solid-js"

import type { WorkAcceptanceConfirmation, WorkCommandContext, WorkOwnerIntent, WorkRequestStatus } from "@/lib/project-work/projectWorkControls"
import { getErrorMessage, isApiError } from "@services/api"
import { projectBoardClient, type ProjectBoardTicket, type WorkAcceptanceRead } from "@services/tickets/projectBoard"
import type { SnapshotRef } from "@services/tickets/types"

import { createUiText } from "../shell/uiText"
import { ProjectWorkOwnerControls } from "./ProjectWorkControls"
import { projectWorkControlsCopy } from "./projectWorkControlsCopy"

const unavailable = { available: false } as const

export function ProjectWorkAcceptance(props: {
  ticket: ProjectBoardTicket
  snapshot: SnapshotRef
  boardBusy: boolean
  onRefresh: () => Promise<void>
}) {
  const text = createUiText()
  const copy = createMemo(() => ({
    ...projectWorkControlsCopy(text),
    acknowledged: text("project_work_acceptance_recorded"),
  }))
  const [online, setOnline] = createSignal(navigator.onLine)
  const [reloads, reload] = createSignal(0)
  const [confirmation, setConfirmation] = createSignal<WorkAcceptanceConfirmation | null>(null)
  const [request, setRequest] = createSignal<WorkRequestStatus>({ phase: "idle" })
  const [sending, setSending] = createSignal(false)
  const [acknowledged, setAcknowledged] = createSignal<(WorkAcceptanceConfirmation & { authorityEpoch: number }) | null>(null)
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
    setRead(null)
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
    const result = read()
    return result?.target === target() ? result.value : null
  }
  const command = createMemo<WorkCommandContext | null>(() => {
    const proof = current()
    if (!proof || proof.unsettledEffects) return null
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
      stale: submission.stale, stopGuardEnforced: true, processStopped: true,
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
  const accept = async (intent: WorkOwnerIntent, context: WorkCommandContext) => {
    const selected = target(), evidence = acceptance()
    if (!available() || context !== command() || intent.kind !== "accept" || !evidence
      || intent.submissionId !== evidence.submissionId || intent.generation !== evidence.generation
      || intent.contractRevision !== evidence.contractRevision) throw new Error(copy().unavailableContext)
    const { operationId } = context
    const { ticket, snapshot } = selected
    setSending(true)
    try {
      // Recheck the live binding after the user confirms. The update also uses
      // the inspected sequence and epoch as its atomic compare-and-set fence.
      const binding = await projectBoardClient.acceptanceBinding(ticket.scope_id, snapshot)
      if (!alive || target() !== selected || props.boardBusy || !online() || binding?.binding_revision !== context.binding.binding_revision
        || binding.supervisor_session_id !== context.binding.supervisor_session_id) {
        if (alive) setRequest({ phase: "conflict", operationId })
        throw new Error(copy().conflict)
      }
      const receipt = await projectBoardClient.acceptSubmission(ticket.id, intent.submissionId, operationId, binding, snapshot)
      if (alive) {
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
      if (alive) {
        setSending(false)
        void props.onRefresh()
      }
    }
  }

  return <ProjectWorkOwnerControls acceptanceOnly owner
    work={{
      id: props.ticket.id, state: props.ticket.state, generation: props.ticket.generation,
      recordRevision: props.ticket.record_revision, contractRevision: props.ticket.contract_revision,
      currentSubmissionId: props.ticket.current_submission, paused: props.ticket.paused ?? null,
    }}
    capabilities={{ pause: unavailable, resume: unavailable, cancel: unavailable, accept: { available: available() } }}
    commands={command() ? { accept: command()! } : {}}
    request={props.ticket.state === "accepted" ? { phase: "idle" } : request()}
    acceptance={acceptance()} acceptanceConfirmation={confirmation()} acceptedByUser={acceptedByUser()}
    copy={copy()} onAcceptanceConfirmationChange={setConfirmation} onRequestAction={accept} onReload={() => void refresh()} />
}
