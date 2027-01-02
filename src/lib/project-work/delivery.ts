import type { Orchestration, Receipt } from "../../services/chat/orchestrationProtocol"
import type { BoardWorkView as Inspector } from "../../services/tickets/assignmentTypes"
import type { Submission, Work } from "../../services/tickets/types"
import { scopedAttempts } from "./assignmentHealth"

// These fields carry the same meaning in the Web and Native inspectors.
// Older Hosts may omit dependencies and the accepted submission ID.
type DeliveryTicket = Pick<Work, "id" | "scope_id" | "state" | "generation" | "record_revision" |
  "contract_revision" | "archived" | "active_assignment" | "current_submission"> & {
  kind: string
  depends_on?: string[]
  accepted_submission?: string | null
}
type BoardWorkView = Omit<Inspector, "ticket"> & { ticket: DeliveryTicket }
type Inventory = { project_id: string; repositories: {
  path: string; error?: string | null; worktrees: {
    path: string; branch: string | null; prunable: boolean; path_encoding?: string; error?: string | null
  }[]
}[] }

const finished = (t: DeliveryTicket) => t.state === "accepted" || t.state === "cancelled"

// Compute waves from outstanding prerequisites. Missing rows (including later
// pages), cancelled prerequisites and cycles leave their descendants unranked.
export function deliveryOrder<T extends DeliveryTicket>(rows: { ticket: T }[]) {
  const tickets = new Map(rows.map(({ ticket }) => [ticket.id, ticket]))
  const children = new Map<string, string[]>()
  const remaining = new Map<string, number>()
  const rank = new Map<string, number>()
  const ready: string[] = []
  for (const { ticket: t } of rows) {
    if (finished(t) || !Array.isArray(t.depends_on)) continue
    let count = 0
    for (const id of new Set(t.depends_on)) {
      const dependency = tickets.get(id)
      const sameScope = dependency && !dependency.archived && dependency.scope_id === t.scope_id
      if (sameScope && dependency.state === "accepted") continue
      count++
      if (!sameScope) continue
      const next = children.get(id) ?? []
      next.push(t.id)
      children.set(id, next)
    }
    remaining.set(t.id, count)
    if (!count) { ready.push(t.id); rank.set(t.id, 1) }
  }
  for (const id of ready) {
    for (const next of children.get(id) ?? []) {
      const left = remaining.get(next)! - 1
      remaining.set(next, left)
      if (!left) { ready.push(next); rank.set(next, rank.get(id)! + 1) }
    }
  }
  const order = rows.map(({ ticket }) => ({
    ticket, step: finished(ticket) ? "closed" as const : rank.get(ticket.id) ?? "unknown" as const,
  }))
  const score = (step: typeof order[number]["step"]) =>
    step === "closed" ? Infinity : step === "unknown" ? Number.MAX_SAFE_INTEGER : step
  return order.sort((a, b) => score(a.step) - score(b.step))
}

export const needsInspection = (t: DeliveryTicket) =>
  t.kind === "work" && (t.state === "blocked" || !!(t.active_assignment || t.current_submission || t.accepted_submission))

// A Worker can yield a question, stop and release its active assignment.
// Use the same request identity in the overview and the Ticket inspector.
export function openWorkRequests(ticket: DeliveryTicket, view: BoardWorkView) {
  return view.requests.filter(item => item.status === "open" && item.work_id === ticket.id
    && item.generation === ticket.generation && item.contract_revision === ticket.contract_revision
    && (!item.assignment_id || item.assignment_id === ticket.active_assignment
      || (!ticket.active_assignment && view.assignments.some(attempt =>
        attempt.id === item.assignment_id && attempt.work_id === item.work_id && attempt.generation === item.generation
        && attempt.contract_revision === item.contract_revision && attempt.awaiting_request === item.id))))
}

export function deliveryFacts(t: DeliveryTicket, view: BoardWorkView, epoch: number) {
  const v = view.ticket
  if (!v || v.id !== t.id || !t.scope_id || v.scope_id !== t.scope_id || t.kind !== "work" || v.kind !== "work"
    || t.archived !== false || v.archived !== false
    || !Number.isSafeInteger(t.generation) || t.generation < 0
    || ![t.record_revision, t.contract_revision, epoch].every(n => Number.isSafeInteger(n) && n > 0)
    || v.generation !== t.generation || v.contract_revision !== t.contract_revision || v.state !== t.state
    || v.record_revision !== t.record_revision || v.active_assignment !== t.active_assignment
    || v.current_submission !== t.current_submission || v.accepted_submission !== t.accepted_submission
    || !Array.isArray(view.sections) || !view.sections.includes("assignments") || !Array.isArray(view.assignments)) return
  const same = (item: { work_id?: string; generation?: number; contract_revision?: number }) =>
    item.work_id === t.id && item.generation === t.generation && item.contract_revision === t.contract_revision
  const id = t.state === "accepted" ? t.accepted_submission : t.current_submission
  let submission: Submission | undefined
  if (id) {
    if (!view.sections.includes("submissions") || !Array.isArray(view.submissions)) return
    const matches = view.submissions.filter(s => s.id === id)
    if (matches.length !== 1 || !same(matches[0]) || matches[0].stale !== false || !matches[0].assignment_id
      || !Array.isArray(matches[0].artifacts)) return
    submission = matches[0]
  }
  const requests = view.sections.includes("requests") && Array.isArray(view.requests) ? openWorkRequests(t, view) : undefined
  const waiting = !finished(t) && requests && requests.length > 0
  const assignmentId = t.active_assignment ?? submission?.assignment_id
  if (!assignmentId && t.state === "blocked" && !submission) {
    return { waiting, attempt: undefined, submission: undefined, session: undefined }
  }
  if (!t.generation || !assignmentId || (submission && assignmentId !== submission.assignment_id)) return
  if (view.assignments.filter(a => a.id === assignmentId).length !== 1) return
  const attempt = scopedAttempts(t, view, epoch).find(a => a.id === assignmentId)
  // A writer restart invalidates active permissions. Immutable submissions
  // still refer to their original attempt, just as in the Ticket inspector.
  if (!attempt || (submission
    ? t.active_assignment !== null || attempt.state !== "submitted" || (t.state !== "submitted" && t.state !== "accepted")
    : attempt.authority_epoch !== epoch)) return
  const admission = view.managed_admissions?.[assignmentId]
  const runtime = attempt.runtime
  if (runtime && (typeof runtime.session_id !== "string" || !runtime.session_id.trim()
    || typeof runtime.run_id !== "string" || !runtime.run_id.trim())) return
  if (submission?.runtime !== undefined && (!runtime || submission.runtime?.session_id !== runtime.session_id
    || submission.runtime.run_id !== runtime.run_id)) return
  if (admission && (!runtime || admission.target_session_id !== runtime.session_id
    || admission.run_id !== runtime.run_id || typeof admission.target_created_at !== "string"
    || !Number.isFinite(Date.parse(admission.target_created_at)))) return
  const session = admission && runtime ? { session_id: runtime.session_id, run_id: runtime.run_id,
    assignment_id: assignmentId, createdAt: admission.target_created_at } : undefined
  return { attempt, session, submission, waiting }
}

export function repositoryFor(trees: Inventory | undefined, project: string, checkout: string, branch: string) {
  if (!trees || trees.project_id !== project || !checkout || !branch) return
  const repos = trees.repositories.flatMap(repo => repo.error || !repo.path ? [] : repo.worktrees.filter(w =>
    w && !w.error && !w.prunable && w.path_encoding !== "escaped" && w.path === checkout && w.branch === branch)
    .map(() => repo.path))
  return repos.length === 1 ? repos[0] : undefined
}

export type CheckResult = "satisfied" | "failed" | "pending" | "unknown"
const headPattern = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/
const freshFor = 15 * 60_000
const changeKinds = new Set(["pr_created", "change_created", "ci_passed", "checks_passed", "review_passed", "pr_merged", "change_merged"])

function deliveryReceipts(data: Orchestration) {
  const targets = data.delivery_targets ?? []
  const legacy = data.delivery
  return legacy && !legacy.request.delivery_task && data.delivery_status === "verified" && legacy.satisfied
    ? [...targets, legacy] : targets
}

export function nextExpiry(data: Orchestration, elapsed: number) {
  const now = Date.parse(data.observed_at ?? "") + elapsed
  const delays = deliveryReceipts(data).map(r => Date.parse(r.observed_at ?? "") + freshFor - now)
  return Math.min(...delays.filter(ms => ms > 0 && ms <= freshFor))
}

function current(r: Receipt, now: number) {
  const at = Date.parse(r.observed_at ?? "")
  return r.timed_out === false && at <= now && now - at < freshFor && r.observations.length === r.request.conditions.length
    && r.observations.every(v => ["satisfied", "failed", "pending", "unavailable"].includes(v))
    && r.observations.some(v => v !== "unavailable")
    && r.satisfied === r.observations.every(v => v === "satisfied")
}

// Use the Host's proof URL only when provider, repository and change number
// agree. Worker-supplied links are shown separately in SubmissionReport.
function proofLink(receipt: Receipt, number: string, repository: string) {
  const source = receipt.request.delivery_v3?.source
  if (source && source.provider !== "github" && source.provider !== "gitlab") return
  const gitlab = source?.provider === "gitlab"
  const instance = gitlab ? source.instance : "github.com"
  const path = gitlab ? "/-/merge_requests/" : "/pull/"
  if (!/^[a-zA-Z0-9.-]+(?::\d+)?(?:\/[\w.-]+)*$/.test(instance)
    || !/^[\w.-]+(?:\/[\w.-]+)+$/.test(repository)
    || (!gitlab && repository.split("/").length !== 2)) return
  const url = "https://" + instance + "/" + repository + path + number
  try {
    if (new URL(url).href === url) return url
  } catch { /* An invalid forge address grants no navigation. */ }
}

export function projectChanges<T extends DeliveryTicket>(data: Orchestration, tickets: T[], elapsed: number) {
  const targets = deliveryReceipts(data)
  // Anchor age to the Host clock so local timezone and clock skew do not
  // extend the lifetime of a receipt after the page has opened.
  const now = Date.parse(data.observed_at ?? "") + elapsed
  return targets.flatMap(receipt => {
    const plan = receipt.request
    const { repository, head, base, delivery_task: task, conditions } = plan
    // A pre-v3 GitHub receipt can wait on an Issue and a PR together.
    // Keep original offsets into observations and proofs for the PR only.
    const slots = conditions.flatMap((c, i) => changeKinds.has(c.kind) ? [i] : [])
    const number = conditions[slots[0]]?.target
    if (plan.delivery !== true || (!task && receipt !== data.delivery) || !repository || !head || !headPattern.test(head) || !base
      || !/^[1-9]\d*$/.test(number) || !slots.every(i => conditions[i].target === number)
      || (plan.delivery_v3 && slots.length !== conditions.length)) return []
    const expected = proofLink(receipt, number, repository)
    if (!expected) return []
    const fresh = current(receipt, now) && slots.every(i => receipt.evidence?.[i]?.url === expected)
      && slots.some(i => receipt.observations[i] !== "unavailable")
    const result = (...kinds: string[]): CheckResult => {
      const values = receipt.observations.filter((_, i) => kinds.includes(conditions[i]?.kind))
      const value = values[0]
      return fresh && values.length === 1 && (value === "satisfied" || value === "failed" || value === "pending")
        ? value : "unknown"
    }
    // A delivery_task identifies a session task. Link a Ticket only through
    // an unambiguous report for its exact submission and the same Git head.
    const linked = fresh && task ? targets.flatMap(row => {
      const source = row.request.delivery_v3?.source
      if (source?.provider !== "ticket" || !current(row, now) || source.report?.head !== head
        || row.request.delivery_task !== task) return []
      const reports = row.request.conditions.filter((c, i) => c.kind === "report_passed" && row.observations[i] === "satisfied")
      if (reports.length !== 1) return []
      return tickets.filter(t => t.kind === "work" && !t.archived && t.id === reports[0].target
        && (t.state === "accepted" ? t.accepted_submission : t.current_submission) === source.submission)
    }) : []
    return [{ repository, number, base, head, task, requirement: plan, at: receipt.observed_at,
      gitlab: plan.delivery_v3?.source.provider === "gitlab",
      url: fresh ? expected : undefined, tests: result("ci_passed", "checks_passed"), review: result("review_passed"),
      merged: result("pr_merged", "change_merged") === "satisfied", ticket: linked.length === 1 ? linked[0] : undefined }]
  })
}

// Worker-provided destinations stay separate from verified Host observations.
// The caller shows the entire URL for confirmation before opening it.
export function reportReviewLinks(body: string) {
  const links = new Set<string>()
  for (const [address] of body.matchAll(/https:\/\/[^\s<>"'\x60()[\]]+/gu)) {
    try {
      const url = new URL(address)
      if (!url.username && !url.password && /\/(?:pulls?|merge_requests)\/\d+\/?$/.test(url.pathname)) links.add(url.href)
    } catch { /* Unrecognized references stay plain text. */ }
    if (links.size === 6) break
  }
  return [...links]
}
