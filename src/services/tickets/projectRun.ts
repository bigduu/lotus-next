import { apiClient, getBackendStorageScope } from "@services/api"
import { uiText } from "@shared/i18n/text"
import { maintenanceOperation, submissionOperation, type MaintenanceDecision } from "./ownerControlReceipts"
import type { OwnerTicket } from "./projectBoard"
import type { ScopeBinding, SnapshotRef } from "./types"
import { acceptedRun, codingIdentity, runRequest, validRunOptions,
  type RunOptions, type RunReceipt, type RunTarget } from "./projectRunProtocol"

export type { RunOptions, RunTarget } from "./projectRunProtocol"
function inconsistent(): never { throw new Error(uiText("project_work_inconsistent")) }

export async function runOptions(target: RunTarget, signal: AbortSignal) {
  const result = await apiClient.post<RunOptions>("tickets/project-run", { target }, { signal })
  if (!validRunOptions(result, target)) inconsistent()
  return result
}

// Remember only the retry identity. Reopening the form must always require
// fresh, explicit consent, including when the previous response was lost.
export function codingOperation(plan: RunOptions, path: string, section: string) {
  const identity = codingIdentity(plan, path, section)
  if (!identity) inconsistent()
  const key = "lotus-next.coding-run." + JSON.stringify([getBackendStorageScope(), ...identity])
  try {
    const saved = sessionStorage.getItem(key)
    const operationId = saved ?? crypto.randomUUID()
    if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(operationId)) inconsistent()
    if (!saved) sessionStorage.setItem(key, operationId)
    if (sessionStorage.getItem(key) !== operationId) inconsistent()
    return operationId
  } catch { throw new Error(uiText("project_work_control_storage")) }
}

export async function runInBamboo(plan: RunOptions, path: string, section: string, operationId: string, coding?: "allow_host_commands") {
  const request = runRequest(plan, path, section, operationId, coding)
  if (!request) inconsistent()
  const result = await apiClient.postOnce<RunReceipt>("tickets/project-run", request, { redirect: "error" })
  if (!acceptedRun(result, operationId, plan.target.work_id)) inconsistent()
  return { assignmentId: result.assignment_id, launchFailed: result.errors.length > 0 }
}

export function validOutputs(files: string[]) {
  return files.length > 0 && files.length <= 16
    && new Set(files.map((path) => path.normalize("NFC").toUpperCase().normalize("NFC"))).size === files.length
    && files.every((path) => new TextEncoder().encode(path).length <= 256 && !/[\\:]/.test(path)
      && !Array.from(path).some((c) => c.charCodeAt(0) < 32 || (c.charCodeAt(0) >= 127 && c.charCodeAt(0) < 160))
      && path.split("/").every((part) => !["", ".", "..", ".git", ".bamboo"].includes(part.toLowerCase())))
}

type Decision = { kind: "clarify"; resolution: string } | MaintenanceDecision | { kind: "outputs"; files: string[] } | { kind: "reject"; reason: string; submissionId: string }
export async function updateTicket(ticket: OwnerTicket, binding: ScopeBinding, snapshot: SnapshotRef,
  decision: Decision, operationId: string) {
  if (ticket.kind !== "work" || ticket.archived || ticket.scope_id !== binding.scope_id) inconsistent()
  const operations: object[] = []
  if (decision.kind === "clarify") {
    const resolution = decision.resolution.trim()
    if (!ticket.draft_brief?.open_questions?.length || ticket.generation !== 0 || ticket.active_assignment || ticket.current_submission
      || !["draft", "ready"].includes(ticket.state) || ticket.paused || ticket.blocked
      || !resolution || new TextEncoder().encode(resolution).length > 2048) inconsistent()
    operations.push({ op: "resolve_draft_questions", work_id: ticket.id, expected_record_revision: ticket.record_revision, resolution })
  } else if (decision.kind === "outputs") {
    if (ticket.active_assignment || !validOutputs(decision.files) || !["draft", "ready"].includes(ticket.state) || ticket.paused || ticket.blocked
      || ticket.current_submission || !ticket.contract.allowed_tools?.every((tool) => ["Task", "Read", "Write"].includes(tool))) inconsistent()
    operations.push({ op: "set_artifact_verification", work_id: ticket.id,
      expected_sha256: ticket.expected_artifact_sha256 ?? null, required_new_files: decision.files })
    operations.push({ op: "update_contract", work_id: ticket.id,
      contract: { ...ticket.contract, allowed_tools: ["Task", "Read", "Write"], user_acceptance_required: true } })
  } else if (decision.kind === "reject") {
    if (ticket.active_assignment || ticket.state !== "submitted" || !decision.submissionId || decision.submissionId !== ticket.current_submission
      || !decision.reason.trim() || decision.reason.length > 512) inconsistent()
    operations.push(submissionOperation(ticket.id, decision))
  } else {
    const { kind, reason } = decision
    if ((kind === "pause" && (!reason.trim() || ticket.paused || !["draft", "ready", "blocked", "active"].includes(ticket.state)))
      || (kind === "resume" && (!ticket.paused || ticket.active_assignment))
      || (kind === "reopen" && (ticket.state !== "cancelled" || ticket.active_assignment))
      || (kind === "cancel" && ["cancelled", "accepted"].includes(ticket.state))) inconsistent()
    operations.push(maintenanceOperation(ticket.id, decision))
  }
  const result = await apiClient.postOnce<{ operation_id: string; principal: string; committed_seq: number }>("tickets/update", {
    operation_id: operationId, binding, expected_seq: snapshot.seq, expected_epoch: snapshot.authority_epoch, operations,
  })
  if (result?.operation_id !== operationId || !result.principal?.startsWith("user:")
    || !Number.isSafeInteger(result.committed_seq) || result.committed_seq <= snapshot.seq) inconsistent()
  return result
}
