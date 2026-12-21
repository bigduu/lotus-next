import { apiClient, getBackendStorageScope } from "@services/api"
import { uiText } from "@shared/i18n/text"
import type { OwnerTicket } from "./projectBoard"
import type { ScopeBinding, SnapshotRef } from "./types"

export type Maintenance = "pause" | "resume" | "cancel" | "reopen"
export type MaintenanceDecision = { kind: Maintenance; reason: string }
export type SubmissionDecision = { kind: "accept"; submissionId: string }
  | { kind: "reject"; submissionId: string; reason: string }
type Decision = MaintenanceDecision | SubmissionDecision

export function submissionOperation(workId: string, decision: SubmissionDecision) {
  const target = { work_id: workId, submission_id: decision.submissionId }
  return decision.kind === "accept"
    ? { op: "accept", ...target, evidence: ["The User reviewed and accepted this exact submission."] }
    : { op: "reject", ...target, reason: decision.reason.trim() }
}

export function maintenanceOperation(workId: string, { kind, reason }: MaintenanceDecision) {
  return { op: kind === "resume" ? "ready" : kind, work_id: workId,
    ...(kind === "pause" ? { reason: reason.trim() } : {}) }
}

export interface PendingControl<D extends Decision = Decision> {
  operationId: string
  binding: ScopeBinding
  snapshot: SnapshotRef
  workId: string
  generation: number
  contractRevision: number
  recordRevision: number
  assignmentId: string | null
  decision: D
}

export function isSubmission(item: PendingControl): item is PendingControl<SubmissionDecision> {
  return item.decision.kind === "accept" || item.decision.kind === "reject"
}

export function isMaintenance(item: PendingControl): item is PendingControl<MaintenanceDecision> {
  return !isSubmission(item)
}

function inconsistent(): never { throw new Error(uiText("project_work_inconsistent")) }
function prefix(workId: string, snapshot: SnapshotRef) {
  return "lotus-next.owner-control." + JSON.stringify([getBackendStorageScope(), snapshot.authority_epoch, workId]) + "."
}
function key(ticket: OwnerTicket, snapshot: SnapshotRef) {
  return prefix(ticket.id, snapshot) + JSON.stringify([ticket.scope_id, ticket.generation])
}

// A retained session binding can refer to a card outside the loaded pages.
export function pendingOutsidePage(workId: string, snapshot: SnapshotRef) {
  const start = prefix(workId, snapshot)
  return Object.keys(sessionStorage).some(name => name.startsWith(start))
}
const validId = (value: unknown) => typeof value === "string" && !!value.trim() && value.length <= 512
const revision = (value: number, min = 1) => Number.isSafeInteger(value) && value >= min

function validDecision(decision: Decision) {
  if (!decision) return false
  if (decision.kind === "accept") return validId(decision.submissionId)
  if (typeof decision.reason !== "string" || decision.reason.length > 512) return false
  if (decision.kind === "reject") return validId(decision.submissionId) && !!decision.reason.trim()
  return decision.kind === "pause" ? !!decision.reason.trim()
    : ["resume", "cancel", "reopen"].includes(decision.kind) && !decision.reason
}

// A tab can lose an HTTP response while the Host still has the command.
// Only the exact original control is retained. No snapshot or stored input grants write access.
export function readPendingControl(ticket: OwnerTicket, snapshot: SnapshotRef): PendingControl | null {
  const raw = sessionStorage.getItem(key(ticket, snapshot))
  if (raw === null) return null
  if (raw.length > 16384) inconsistent()
  const item = JSON.parse(raw) as PendingControl
  if (!item || !validId(item.operationId) || item.workId !== ticket.id || item.generation !== ticket.generation
    || item.binding?.scope_id !== ticket.scope_id || !validId(item.binding.supervisor_session_id)
    || !revision(item.binding.binding_revision) || item.snapshot?.authority_epoch !== snapshot.authority_epoch
    || !revision(item.snapshot.seq, 0) || !validId(item.snapshot.commit) || !revision(item.generation, 0)
    || !revision(item.recordRevision) || !revision(item.contractRevision)
    || !(item.assignmentId === null || validId(item.assignmentId))
    || !validDecision(item.decision)) inconsistent()
  return item
}

export function reserveControl<D extends Decision>(ticket: OwnerTicket, snapshot: SnapshotRef, binding: ScopeBinding,
  decision: D, operationId: string) {
  if (!validDecision(decision) || readPendingControl(ticket, snapshot) || binding.scope_id !== ticket.scope_id) inconsistent()
  const item: PendingControl<D> = {
    operationId, binding, snapshot, workId: ticket.id, generation: ticket.generation,
    recordRevision: ticket.record_revision, contractRevision: ticket.contract_revision,
    assignmentId: ticket.active_assignment, decision,
  }
  const name = key(ticket, snapshot), raw = JSON.stringify(item)
  if (raw.length > 16384) inconsistent()
  try { sessionStorage.setItem(name, raw) } catch { throw new Error(uiText("project_work_control_storage")) }
  if (sessionStorage.getItem(name) !== raw) inconsistent()
  return item
}

export function clearControl(ticket: OwnerTicket, item: PendingControl) {
  const name = key(ticket, item.snapshot)
  if (sessionStorage.getItem(name) === JSON.stringify(item)) sessionStorage.removeItem(name)
}

export function sameControlTarget(ticket: OwnerTicket, snapshot: SnapshotRef, item: PendingControl) {
  return ticket.id === item.workId && ticket.scope_id === item.binding.scope_id
    && snapshot.authority_epoch === item.snapshot.authority_epoch && snapshot.seq === item.snapshot.seq
    && snapshot.commit === item.snapshot.commit && ticket.generation === item.generation
    && ticket.record_revision === item.recordRevision && ticket.contract_revision === item.contractRevision
    && ticket.active_assignment === item.assignmentId
    && (!isSubmission(item) || ticket.current_submission === item.decision.submissionId)
}

// Never use the mutation endpoint to discover whether the original operation committed.
export async function lookupControl(item: PendingControl, signal: AbortSignal) {
  const { operationId, snapshot, decision, workId } = item
  const { scope_id, supervisor_session_id, binding_revision } = item.binding
  const result = await apiClient.postOnce<{
    operation_id: string; authority_epoch: number; observed_seq: number; committed_seq: number | null
  }>("tickets/control-receipt", {
    operation_id: operationId, binding: { scope_id, supervisor_session_id, binding_revision },
    expected_seq: snapshot.seq, expected_epoch: snapshot.authority_epoch,
    operations: [decision.kind === "accept" || decision.kind === "reject"
      ? submissionOperation(workId, decision) : maintenanceOperation(workId, decision)],
  }, { signal })
  if (result?.operation_id !== operationId || result.authority_epoch !== snapshot.authority_epoch
    || !revision(result.observed_seq, snapshot.seq) || (result.committed_seq !== null
      && (!revision(result.committed_seq, snapshot.seq + 1) || result.committed_seq > result.observed_seq))) inconsistent()
  return result
}
