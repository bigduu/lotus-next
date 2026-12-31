import { postReply } from "./TicketReplies"
import type { Cursor, IngressPreview, ScopeBinding } from "../../src/services/tickets/types"
import { validActions, type ScopedAction } from "../../src/services/scopedActions"
import { ensure, safeId, type ProjectClient } from "./ProjectService"
import {
  complete,
  matching,
  valid,
  validTicket,
  workUnavailable,
  type Details,
  type Envelope,
  type TicketScope,
} from "./ProjectTickets"
import { provenSubmission, reviewCommand, type RequestDecision } from "./ProjectReview"

export type WorkScope = TicketScope & Required<Pick<TicketScope, "overview" | "binding">>
export type Summary = { id: string; kind: string; state?: string }
export type Inspection = { view: Details; grants: string[] }
export type SubmissionDecision = { op: "accept" | "reject"; reason: string }
export type Review = SubmissionDecision | RequestDecision
type Page = Envelope<Details[]> & { scoped_actions_v2?: Record<string, ScopedAction[]> }

export function verifyScope(s: TicketScope): WorkScope {
  ensure(
    !workUnavailable(s) &&
      s.readable === true &&
      s.binding &&
      valid(s.binding.binding_revision, 1) &&
      s.overview &&
      matching(s.overview.snapshot, s.overview.snapshot) &&
      complete(s.overview),
  )
  const { scope_id, supervisor_session_id, binding_revision } = s.binding
  const pending = s.overview.data.pending_ingress
  if (pending)
    ensure(
      valid(pending.count) &&
        (pending.count === 0
          ? !pending.oldest
          : pending.oldest && safeId(pending.oldest.message_id) && typeof pending.oldest.proposal_saved === "boolean"),
    )
  return { ...s, overview: s.overview, binding: { scope_id, supervisor_session_id, binding_revision } }
}
export const writable = (scope: TicketScope) => scope.mutation_enabled === true && scope.health === "writable"
export const sameBinding = (a: ScopeBinding, b: ScopeBinding) =>
  a.scope_id === b.scope_id &&
  a.supervisor_session_id === b.supervisor_session_id &&
  a.binding_revision === b.binding_revision

export function supervisorTickets(api: ProjectClient) {
  async function read() {
    await api.owner()
    return verifyScope(await api.call<TicketScope>("tickets/scope"))
  }
  async function authority(prior: WorkScope) {
    const current = await read()
    if (!sameBinding(current.binding, prior.binding) || !matching(current.overview.snapshot, prior.overview.snapshot))
      throw Error("conflict")
    ensure(writable(current) && writable(prior))
    return current
  }
  async function search(scope: WorkScope) {
    const snapshot = scope.overview.snapshot
    const rows: Summary[] = []
    let cursor: Cursor | null = null
    // This unfiltered search includes archived tickets and steps. Count them
    // until all pages are accounted for, even though steps are not displayed.
    const overview = scope.overview.data
    let remaining = "ticket_count" in overview ? overview.ticket_count : undefined
    let partial = false
    for (let index = 0; index < 10; index++) {
      const page: Envelope<Summary[]> = await api.call("tickets/search", "POST", {
        filter: {
          query: "",
          kind: null,
          state: null,
          updated_after: null,
          updated_before: null,
          include_archived: true,
        },
        limit: 100,
        cursor,
        fixed_commit: snapshot.commit,
      })
      ensure(
        matching(page.snapshot, snapshot) &&
          Array.isArray(page.data) &&
          page.data.length <= 100 &&
          page.data.every((row) => safeId(row?.id) && ["step", "work", "goal"].includes(row.kind)),
      )
      rows.push(...page.data)
      const next: Cursor | null = page.next_cursor
      if (remaining !== undefined && remaining !== page.data.length + page.omitted_count) partial = true
      remaining = page.omitted_count
      if (next === null) {
        if (!complete(page)) partial = true
        cursor = null
        break
      }
      // Bamboo's truncated flag means rows remain after this cursor. Only
      // treat them as missing if the next page does not account for them.
      if (
        !["complete", "authoritative_scope"].includes(page.coverage) ||
        !valid(page.index_seq) ||
        page.index_seq < snapshot.seq ||
        page.truncated !== true ||
        !valid(page.omitted_count, 1)
      )
        partial = true
      ensure(
        next?.commit === snapshot.commit &&
          typeof next.query_hash === "string" &&
          !!next.query_hash &&
          valid(next.offset, 1) &&
          next.offset === rows.length &&
          page.data.length &&
          (!cursor || next.query_hash === cursor.query_hash),
      )
      cursor = next
    }
    ensure(new Set(rows.map((r) => r.id)).size === rows.length)
    return { rows: rows.filter((row) => row.kind !== "step"), partial: partial || cursor !== null }
  }
  async function inspect(scope: WorkScope, row: Summary): Promise<Inspection> {
    const snapshot = scope.overview.snapshot
    const controls = row.kind === "work" && row.state === "submitted" ? ["controls"] : []
    const get = (sections: string[]) =>
      api.call<Page>("tickets/inspect", "POST", {
        ids: [row.id],
        sections,
        depth: 0,
        budget_bytes: 65536,
        fixed_commit: snapshot.commit,
      })
    let page: Page
    try {
      page = await get(["assignments", "requests", "submissions", ...controls])
    } catch (e) {
      if (!(e instanceof Error && e.message === "context_budget_exceeded")) throw e
      try {
        page = await get(["requests", "submissions", ...controls])
      } catch (err) {
        if (!(err instanceof Error && err.message === "context_budget_exceeded" && controls.length)) throw err
        page = await get(["requests", "submissions"])
      }
    }
    ensure(
      matching(page.snapshot, snapshot) &&
        complete(page) &&
        page.next_cursor === null &&
        Array.isArray(page.data) &&
        page.data.length === 1,
    )
    const view = page.data[0],
      t = view.ticket
    ensure(
      validTicket(t) &&
        t.id === row.id &&
        t.kind === row.kind &&
        typeof t.archived === "boolean" &&
        valid(t.generation) && valid(t.contract_revision, 1) &&
        ["draft", "ready", "active", "submitted", "blocked", "accepted", "cancelled"].includes(t.state) &&
        (!row.state || t.state === row.state) &&
        t.scope_id === scope.binding.scope_id &&
        Array.isArray(view.requests) &&
        Array.isArray(view.submissions) &&
        (!view.assignments || (Array.isArray(view.assignments) && view.assignments.every(a => safeId(a?.id)))) &&
        view.requests.every((r) => r.work_id === t.id && safeId(r.id) && typeof r.prompt === "string") &&
        view.submissions.every(
          (s) => s.work_id === t.id && safeId(s.id) && Array.isArray(s.artifacts) && Array.isArray(s.evidence),
        ) &&
        new Set(view.requests.map((r) => r.id)).size === view.requests.length &&
        new Set(view.submissions.map((s) => s.id)).size === view.submissions.length,
    )
    const actions = page.scoped_actions_v2?.[row.id]
    const grants =
      controls.length &&
      validActions(actions) &&
      provenSubmission(t, view) &&
      new Set(actions.map((a) => a.action)).size === actions.length &&
      actions.every((a) => a.target_kind === "ticket" && a.target_id === row.id && a.revision === t.record_revision)
        ? actions.filter((a) => a.allowed && !a.reason && a.responsible === "user").map((a) => a.action)
        : []
    return { view, grants }
  }
  async function ingress(scope: WorkScope) {
    const pending = scope.overview.data.pending_ingress?.oldest
    ensure(pending && safeId(pending.message_id))
    await api.owner()
    const preview = await api.call<IngressPreview>("tickets/ingress/" + encodeURIComponent(pending.message_id))
    ensure(
      preview.message_id === pending.message_id &&
        typeof preview.text === "string" &&
        typeof preview.proposal_saved === "boolean",
    )
    return preview
  }
  async function dismiss(scope: WorkScope, prior: IngressPreview) {
    const current = await authority(scope)
    const pending = current.overview.data.pending_ingress?.oldest
    ensure(
      current.capabilities?.semantic_messages_v1 === true &&
        pending &&
        pending.message_id === prior.message_id &&
        !pending.proposal_saved &&
        !prior.proposal_saved &&
        !scope.overview.data.pending_ingress?.oldest?.proposal_saved,
    )
    const latest = await ingress(current)
    ensure(prior.text === latest.text && !latest.proposal_saved)
    const receipt = await api.call<{ message_id: string }>(
      "tickets/ingress/" + encodeURIComponent(latest.message_id) + "/dismiss",
      "POST",
      { binding: current.binding },
    )
    ensure(receipt.message_id === latest.message_id)
  }
  async function review(origin: string, scope: WorkScope, before: Inspection, decision: Review) {
    const current = await authority(scope)
    const { binding, overview } = current,
      { snapshot } = overview
    const t = before.view.ticket
    const { view, grants } = await inspect(current, t)
    ensure(
      t.record_revision === view.ticket.record_revision &&
        t.contract_revision === view.ticket.contract_revision &&
        t.generation === view.ticket.generation,
    )
    if ("request" in decision) {
      const answer = reviewCommand(overview, binding, view, current, decision)
      return postReply(api, origin, decision.request, answer)
    }
    const { op, reason } = decision
    const submission = provenSubmission(t, before.view)
    ensure(
      before.grants.includes(op) &&
        grants.includes(op) &&
        submission &&
        JSON.stringify(submission) === JSON.stringify(provenSubmission(t, view)) &&
        (op === "accept" || (op === "reject" && reason.trim() && reason.trim().length <= 512)),
    )
    const command = {
      operation_id: crypto.randomUUID(),
      binding,
      expected_seq: snapshot.seq,
      expected_epoch: snapshot.authority_epoch,
      operations: [
        {
          op,
          work_id: t.id,
          submission_id: submission.id,
          ...(op === "reject"
            ? { reason: reason.trim() }
            : { evidence: ["The User reviewed and accepted this exact submission."] }),
        },
      ],
    }
    const receipt = await api.call<{ operation_id: string; principal?: string; committed_seq: number }>(
      "tickets/update",
      "POST",
      command,
    )
    ensure(
      receipt.operation_id === command.operation_id &&
        valid(receipt.committed_seq, snapshot.seq + 1) &&
        receipt.principal?.startsWith("user:"),
    )
    return receipt.committed_seq
  }
  return { read, authority, search, inspect, ingress, dismiss, review }
}
