import { checkReplyAuthority, clearReplyTexts, postReply, rememberTicketCommit, sameBinding, type ReplyVisit } from "./TicketReplies"
import type { Cursor, IngressPreview } from "../../src/services/tickets/types"
import { validActions, type ScopedAction } from "../../src/services/scopedActions"
import { ensure, safeId, type ProjectClient } from "./ProjectService"
import {
  complete,
  matching,
  valid,
  validTicket,
  replyScopeRevoked,
  workUnavailableKey,
  type Details,
  type Envelope,
  type TicketScope,
} from "./ProjectTickets"
import { provenSubmission, reviewable, reviewCommand, type RequestDecision } from "./ProjectReview"

export type WorkScope = TicketScope & Required<Pick<TicketScope, "overview" | "binding">>
export type Summary = { id: string; kind: string; state?: string }
export type Inspection = { view: Details; grants: string[] }
type Purpose = "board" | "decisions"
// Bamboo caps inspect at 32 IDs and 64 KiB. Separate request-only rows from
// submission proofs, so even a mixed 128-row search takes at most 5 batches.
const automatic = { pages: 2, rows: 128, batch: 32, reads: 5 } as const
export type SubmissionDecision = { op: "accept" | "reject"; reason: string }
export type Review = SubmissionDecision | RequestDecision
type Page = Envelope<Details[]> & { scoped_actions_v2?: Record<string, ScopedAction[]> }

export function verifyScope(s: TicketScope): WorkScope {
  if (s?.availability?.kind === "forbidden") throw Error("forbidden")
  const unavailable = workUnavailableKey(s)
  if (unavailable === "scopeOff") throw Error(unavailable)
  ensure(
    !unavailable &&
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
export function supervisorTickets(api: ProjectClient, visit?: ReplyVisit) {
  async function read() {
    await api.owner()
    const scope = await api.call<TicketScope>("tickets/scope")
    if (replyScopeRevoked(scope)) clearReplyTexts(visit)
    return verifyScope(scope)
  }
  async function authority(prior: WorkScope) {
    const current = await read()
    checkReplyAuthority(visit, prior, current)
    if (!sameBinding(current.binding, prior.binding) || !matching(current.overview.snapshot, prior.overview.snapshot))
      throw Error("conflict")
    ensure(writable(current) && writable(prior))
    return current
  }
  async function search(scope: WorkScope, purpose: Purpose = "board") {
    const snapshot = scope.overview.snapshot
    const rows: Summary[] = []
    let cursor: Cursor | null = null
    // Only the unfiltered board includes archived tickets, goals and steps.
    // A filtered query still has to account for every remaining cursor row.
    const overview = scope.overview.data
    const decisions = purpose === "decisions"
    const submitted = decisions && !overview.open_questions && !overview.open_approvals
    let remaining = !decisions && "ticket_count" in overview ? overview.ticket_count : undefined
    let partial = false
    for (let index = 0; index < (decisions ? automatic.pages : 10); index++) {
      const page: Envelope<Summary[]> = await api.call("tickets/search", "POST", {
        filter: {
          query: "",
          kind: decisions ? "work" : null,
          state: submitted ? "submitted" : null,
          updated_after: null,
          updated_before: null,
          include_archived: !decisions,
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
      // Skip the remaining cursors as soon as we know the complete set cannot
      // fit. A prefix in server order cannot establish the latest decision.
      if (decisions && (partial || !valid(page.omitted_count) || rows.length + page.omitted_count > automatic.rows))
        return { rows: [], partial: true }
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
  async function inspectPage(scope: WorkScope, rows: Summary[], sections: string[], purpose: Purpose) {
    const snapshot = scope.overview.snapshot
    const page = await api.call<Page>("tickets/inspect", "POST", {
      ids: rows.map(row => row.id), sections, depth: 0, budget_bytes: 65536, fixed_commit: snapshot.commit,
    })
    ensure(
      matching(page.snapshot, snapshot) &&
        complete(page) &&
        page.next_cursor === null &&
        Array.isArray(page.data) &&
        page.data.length === rows.length,
    )
    // Bamboo iterates a sorted set. Never zip request and response positions.
    const byId = new Map(page.data.map(view => [view.ticket.id, view]))
    ensure(byId.size === rows.length)
    return rows.map(row => {
      const view = byId.get(row.id)
      ensure(view)
      return inspection(scope, row, page, view, purpose)
    })
  }
  function inspection(scope: WorkScope, row: Summary, page: Page, view: Details, purpose: Purpose): Inspection {
    const t = view.ticket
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
    const submitted = t.kind === "work" && t.state === "submitted"
    const verified = validActions(actions) &&
      new Set(actions.map(a => a.action)).size === actions.length &&
      actions.every(a => a.target_kind === "ticket" && a.target_id === row.id && a.revision === t.record_revision)
    // The server omits scoped_actions_v2 if adding the grants would exceed
    // budget. An absent map is not proof that the user has nothing to accept.
    if (purpose === "decisions" && submitted) ensure(verified)
    const grants = submitted && verified && provenSubmission(t, view)
      ? actions.filter(a => a.allowed && a.reason === null && a.responsible === "user").map(a => a.action) : []
    return { view, grants }
  }
  async function inspect(scope: WorkScope, row: Summary, purpose: Purpose = "board"): Promise<Inspection> {
    const controls = row.kind === "work" && row.state === "submitted" ? ["controls"] : []
    const get = async (sections: string[]) => (await inspectPage(scope, [row], sections, purpose))[0]
    const details = ["requests", "submissions", ...controls]
    if (purpose === "decisions") return get(controls.length ? details : ["requests"])
    try {
      return await get(["assignments", ...details])
    } catch (e) {
      if (!(e instanceof Error && e.message === "context_budget_exceeded")) throw e
      try {
        return await get(details)
      } catch (err) {
        if (!(err instanceof Error && err.message === "context_budget_exceeded" && controls.length)) throw err
        return get(["requests", "submissions"])
      }
    }
  }
  async function decisionInspections(scope: WorkScope, rows: Summary[], live: () => boolean) {
    const records: Inspection[] = []
    let reads = 0
    const proof = (row: Summary) => !row.state || row.state === "submitted"
    for (const submission of [false, true]) {
      const group = rows.filter(row => proof(row) === submission)
      const sections = submission ? ["requests", "submissions", "controls"] : ["requests"]
      for (let i = 0; i < group.length; i += automatic.batch) {
        if (!live() || ++reads > automatic.reads) return { records: [], incomplete: true }
        const batch = group.slice(i, i + automatic.batch)
        records.push(...await inspectPage(scope, batch, sections, "decisions"))
      }
    }
    return { records, incomplete: !live() }
  }
  // Full board reads retain per-ticket history and budget recovery.
  async function inspections(scope: WorkScope, rows: Summary[], live: () => boolean, purpose: Purpose = "board") {
    if (purpose === "decisions") return decisionInspections(scope, rows, live)
    const records: Inspection[] = []
    let incomplete = false
    for (let i = 0; i < rows.length && live(); i += 4) {
      const batch = await Promise.all(
        rows.slice(i, i + 4).map(row =>
          inspect(scope, row, purpose).catch(e => {
            if (!(e instanceof Error && e.message === "context_budget_exceeded")) throw e
            incomplete = true
            return null
          }),
        ),
      )
      for (const item of batch) if (item) records.push(item)
    }
    return { records, incomplete: incomplete || !live() }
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
  // Inspection uses POST but cannot commit a decision. Only the returned
  // function writes, after the workbench confirms this visit is still live.
  async function prepareReview(origin: string, scope: WorkScope, before: Inspection, decision: Review) {
    const current = await authority(scope)
    const { binding, overview } = current,
      { snapshot } = overview
    const t = before.view.ticket
    if ("request" in decision) ensure(reviewable(current, t, decision.request))
    const { view, grants } = await inspect(current, t)
    ensure(
      t.record_revision === view.ticket.record_revision &&
        t.contract_revision === view.ticket.contract_revision &&
        t.generation === view.ticket.generation,
    )
    if ("request" in decision) {
      const answer = reviewCommand(overview, binding, view, current, decision)
      return () => postReply(api, origin, decision.request, answer, visit)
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
    return async () => {
      const receipt = await api.call<{ operation_id: string; principal?: string; committed_seq: number }>(
        "tickets/update",
        "POST",
        command,
      )
      ensure(
        receipt.operation_id === command.operation_id &&
          valid(receipt.committed_seq, snapshot.seq + 1) &&
          receipt.principal?.startsWith("user:") && !!receipt.principal.slice(5).trim(),
      )
      rememberTicketCommit(origin, binding, snapshot.authority_epoch, receipt.committed_seq)
      return receipt.committed_seq
    }
  }
  return { read, authority, search, inspect, inspections, ingress, dismiss, prepareReview }
}
