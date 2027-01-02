import { signal } from "nsh"
import type { PendingRequest, ResponseCommand, ScopeBinding, SnapshotRef } from "../../src/services/tickets/types"
import { ensure, ProjectAccessLost, type ProjectClient } from "./ProjectService"
import type { TicketScope } from "./ProjectTickets"

// A project and the Supervisor can show the same request. Keep one operation ID
// in this process if the response is lost. Do not write answers to disk, or
// disclose them to a new connection just because it uses the same URL.
type Attempt = {
  id: string
  seq: number
  prompt: string
  decision: string
  action: "approve" | "deny" | "answer"
  sending: boolean
}
const pending = new Map<string, Attempt>()
// Keep the operation marker across views, but only the originating visit
// may hold a reply. Never use a reusable HTTP client as a text cache.
export type ReplyVisit = {
  edits?: Map<string, string>
  last?: { binding: ScopeBinding; epoch: number }
}
const answers = new WeakMap<ReplyVisit, WeakMap<Attempt, string>>()
export function clearReplyTexts(visit?: ReplyVisit) {
  if (!visit) return
  visit.last = undefined
  visit.edits?.clear()
  if (answers.delete(visit)) changed()
}
export const sameBinding = (a: ScopeBinding, b: ScopeBinding) =>
  a.scope_id === b.scope_id &&
  a.supervisor_session_id === b.supervisor_session_id &&
  a.binding_revision === b.binding_revision

// A temporary read failure is not a new authority. Call only after a
// verified scope read, and clear explicitly on a denied or disabled scope.
// Return true when a dialog holding a copy must also retire its decision.
export function checkReplyAuthority(visit: ReplyVisit | undefined, previous: TicketScope | undefined, next: TicketScope) {
  if (!visit) return false
  const last = visit.last
  const retired = next.mutation_enabled !== true || next.health !== "writable" || !next.binding || !next.overview ||
      next.capabilities?.precise_request_response_v1 !== true || next.capabilities.multi_pending_v1 !== true ||
      (previous && (!previous.binding || !sameBinding(previous.binding, next.binding) ||
        previous.overview?.snapshot.authority_epoch !== next.overview.snapshot.authority_epoch)) ||
      (last && (!sameBinding(last.binding, next.binding) || last.epoch !== next.overview.snapshot.authority_epoch))
  if (retired) clearReplyTexts(visit)
  if (next.binding && next.overview)
    visit.last = { binding: next.binding, epoch: next.overview.snapshot.authority_epoch }
  return !!retired
}

const revision = signal(0)
const changed = () => revision.update(n => n + 1)
const digest = (data: unknown) => crypto.createHash("sha256").update(JSON.stringify(data)).digest("hex")
export const draftQuestion = (binding: ScopeBinding, epoch: number, request: PendingRequest) =>
  digest([binding.scope_id, binding.supervisor_session_id, binding.binding_revision, epoch, request])
// A receipt can precede the read model by several refreshes. Keep only a
// sequence floor per authority, including when closing or switching panels.
const confirmed = new Map<string, number>()
const authority = (origin: string, binding: ScopeBinding, epoch: number) =>
  digest([origin, binding.scope_id, binding.supervisor_session_id, binding.binding_revision, epoch])
// A submission and a reply share the same read model. Closing the workbench
// must not let a slower conversation refresh revive an accepted submission.
export function rememberTicketCommit(origin: string, binding: ScopeBinding, epoch: number, seq: number) {
  const target = authority(origin, binding, epoch)
  confirmed.set(target, Math.max(seq, confirmed.get(target) ?? 0))
  changed()
}
export function behindReply(origin: string, scope: TicketScope, snapshot: SnapshotRef) {
  revision()
  return !!scope.binding && snapshot.seq < (confirmed.get(authority(origin, scope.binding, snapshot.authority_epoch)) ?? 0)
}
const key = (origin: string, binding: ScopeBinding, epoch: number, r: PendingRequest) =>
  JSON.stringify([origin, binding.scope_id, binding.supervisor_session_id, binding.binding_revision, epoch,
    r.work_id, r.id, r.generation, r.contract_revision, r.prompt_revision])

export function pendingReply(api: ProjectClient, origin: string, scope: TicketScope, request: PendingRequest, visit?: ReplyVisit) {
  revision()
  if (!scope.binding || !scope.overview || request.status !== "open") return
  const k = key(origin, scope.binding, scope.overview.snapshot.authority_epoch, request)
  const previous = pending.get(k)
  if (!previous) return
  const answer = visit && api.admitted() ? answers.get(visit)?.get(previous) : undefined
  return {
    blocked: previous.sending || previous.prompt !== digest(request) || previous.seq > scope.overview.snapshot.seq ||
      (previous.action === "answer" && !answer),
    action: previous.action,
    answer: answer ?? "",
  }
}

// Absence from a partial search is not a delivery receipt. Only retire the
// marker after reading a closed revision from the same binding.
export function reconcileReplies(origin: string, scope: TicketScope, requests: PendingRequest[]) {
  if (!scope.binding || !scope.overview || !pending.size) return
  const snapshot = scope.overview.snapshot
  for (const r of requests) {
    if (!["answered", "approved", "denied", "consumed", "expired", "superseded"].includes(r.status)) continue
    const k = key(origin, scope.binding, snapshot.authority_epoch, r)
    const attempt = pending.get(k)
    if (attempt && !attempt.sending && snapshot.seq > attempt.seq && r.updated_seq > attempt.seq &&
      r.updated_seq <= snapshot.seq && pending.delete(k)) changed()
  }
}

export async function postReply(api: ProjectClient, origin: string, request: PendingRequest, next: ResponseCommand, visit?: ReplyVisit) {
  const k = key(origin, next.binding, next.expected_epoch, request)
  const target = authority(origin, next.binding, next.expected_epoch)
  if (next.expected_seq < (confirmed.get(target) ?? 0)) throw Error("conflict")
  const previous = pending.get(k)
  const prompt = digest(request), decision = digest(next.decision)
  const action = next.decision.kind === "question" ? "answer" : next.decision.approve ? "approve" : "deny"
  if (previous) {
    if (previous.sending || previous.prompt !== prompt || previous.decision !== decision || next.expected_seq < previous.seq)
      throw Error("conflict")
  } else ensure(pending.size < 256 && new TextEncoder().encode(JSON.stringify(next)).length <= 32768)
  const command = previous ? { ...next, operation_id: previous.id, expected_seq: previous.seq } : next
  const attempt: Attempt = { id: command.operation_id, seq: command.expected_seq, prompt, decision, action, sending: true }
  pending.set(k, attempt)
  let keepEdit = false
  if (visit && next.decision.kind === "question") {
    // The pending marker blocks editing during dispatch. Leave the untrimmed
    // edit in its visit until the result so revocation can still clear it.
    if (!answers.has(visit)) answers.set(visit, new WeakMap())
    answers.get(visit)!.set(attempt, next.decision.answer)
  }
  changed()
  try {
    const result = await api.call<{ operation_id: string; principal: string; committed_seq: number }>("tickets/requests/respond", "POST", command)
    ensure(result.operation_id === command.operation_id && Number.isSafeInteger(result.committed_seq) &&
      result.committed_seq > command.expected_seq && typeof result.principal === "string" &&
      result.principal.startsWith("user:") && !!result.principal.slice(5).trim())
    pending.delete(k)
    rememberTicketCommit(origin, next.binding, next.expected_epoch, result.committed_seq)
    return result.committed_seq
  } catch (error) {
    // Retain the operation ID unless this attempt itself was refused.
    if (error instanceof Error && error.message === "forbidden") clearReplyTexts(visit)
    if (!previous && error instanceof Error && !(error instanceof ProjectAccessLost) &&
      ["conflict", "forbidden", "rejected"].includes(error.message)) {
      pending.delete(k)
      keepEdit = error.message !== "forbidden"
    } else attempt.sending = false
    throw error
  } finally {
    if (!keepEdit && next.decision.kind === "question")
      visit?.edits?.delete(draftQuestion(next.binding, next.expected_epoch, request))
    changed()
  }
}
