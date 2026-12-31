import { expect, it } from "vitest"
import type { Orchestration, Receipt } from "@services/chat/orchestration"
import type { BoardWorkView, ProjectBoardRow, ProjectBoardTicket } from "@services/tickets/projectBoard"
import type { ProjectWorktrees } from "@services/workspace/WorktreeService"
import { deliveryFacts, deliveryOrder, nextExpiry, projectChanges, repositoryFor, reportReviewLinks } from "./delivery"

it("treats Worker review URLs as a bounded list of destinations, never as proof", () => {
  const github = "https://github.com/team/repo/pull/7"
  const gitlab = "https://lab.example.org/forge/team/repo/-/merge_requests/8"
  expect(reportReviewLinks([
    "[details](" + github + ")", github, gitlab, "https://git.example/team/repo/pulls/5/",
    "http://example.org/org/repo/pull/12", "https://user:secret@lab.example/repo/pull/9",
    "https://github.com/team/repo/issues/7", "https://github.com/team/repo/pull/7/checks",
  ].join("\n"))).toEqual([github, gitlab, "https://git.example/team/repo/pulls/5/"])
  expect(reportReviewLinks(Array.from({ length: 12 }, (_, i) => github + i).join("\n"))).toHaveLength(6)
})

function row(id: string, depends_on: string[] = [], state: ProjectBoardTicket["state"] = "ready"): ProjectBoardRow {
  return { ticket: {
    id, depends_on, state, scope_id: "scope", kind: "work", generation: 2, contract_revision: 1, record_revision: 7,
    updated_seq: 10, archived: false, blocked: null, accepted_submission: null, active_assignment: null, current_submission: null,
    contract: { title: id, objective: "", constraints: [], acceptance: [] },
  }, stage: null, context: null, adopted_context: null }
}

it("ranks parallel prerequisites before dependents without treating unseen, cancelled or cyclic work as accepted", () => {
  const other = row("other", [], "accepted")
  other.ticket.scope_id = "other"
  const order = deliveryOrder([
    row("last", ["left", "right", "right"]), row("right", ["first"]), row("left", ["done"]), row("first"),
    row("done", [], "accepted"), row("unseen", ["later-page"]), row("next", ["unseen"]), row("a", ["b"]), row("b", ["a"]),
    row("cancelled", [], "cancelled"), row("blocked", ["cancelled"]), other, row("wrong", ["other"]),
  ])
  expect(order.map(r => [r.ticket.id, r.step])).toEqual([
    ["left", 1], ["first", 1], ["right", 2], ["last", 3], ["unseen", "unknown"], ["next", "unknown"],
    ["a", "unknown"], ["b", "unknown"], ["blocked", "unknown"], ["wrong", "unknown"],
    ["done", "closed"], ["cancelled", "closed"], ["other", "closed"],
  ])
})

const at = "2026-12-28T09:00:00Z"
const ticket = { ...row("api", [], "submitted").ticket, current_submission: "submission" }
const runtime = { session_id: "worker", run_id: "run" }
const match = { generation: 2, contract_revision: 1, work_id: ticket.id }
const attempt = { ...match, id: "a", authority_epoch: 3, runtime, state: "submitted", workspace: null }
const submission = { ...match, id: "submission", assignment_id: "a", runtime, stale: false, artifacts: [], evidence: [], updated_seq: 10 }
const view: BoardWorkView = {
  ticket, sections: ["assignments", "submissions"], requests: [], assignments: [attempt], submissions: [submission],
  managed_admissions: { a: { target_session_id: runtime.session_id, target_created_at: at, run_id: runtime.run_id } },
}

it("requires one current, complete assignment and submission, and only links a managed Worker with a matching birth record", () => {
  expect(deliveryFacts(ticket, view, 3)?.session).toEqual({ ...runtime, assignment_id: "a", createdAt: at })
  expect(deliveryFacts(ticket, { ...view, managed_admissions: undefined }, 3)?.session).toBeUndefined()
  expect(deliveryFacts(ticket, view, 2)).toBeUndefined()
  for (const change of [
    { sections: undefined }, { ticket: { ...ticket, record_revision: 8 } }, { assignments: [attempt, attempt] },
    { assignments: [{ ...attempt, generation: 1 }] }, { submissions: [{ ...submission, stale: true }] },
    { submissions: [{ ...submission, runtime: { ...runtime, run_id: "old" } }] },
    { managed_admissions: { a: { ...view.managed_admissions!.a, target_session_id: "another" } } },
  ]) expect(deliveryFacts(ticket, { ...view, ...change }, 3)).toBeUndefined()
})

it("does not grant Worker access using coercible non-string creation times", () => {
  for (const malformed of [0, 1, [2000]]) {
    const a = { ...view.managed_admissions!.a, target_created_at: malformed as unknown as string }
    expect(deliveryFacts(ticket, { ...view, managed_admissions: { a } }, 3)).toBeUndefined()
  }
})

it("accepts a paused Ticket before first dispatch without conferring any execution link", () => {
  const paused = { ...row("new", [], "blocked").ticket, paused: true, generation: 0 }
  const data: BoardWorkView = { ...view, ticket: paused, sections: ["assignments", "requests"], assignments: [], submissions: [] }
  expect(deliveryFacts(paused, data, 3)).toMatchObject({ waiting: false, session: undefined, attempt: undefined })
})

it("retains submitted and accepted work after a Host restart without reviving an older execution", () => {
  const accepted = { ...ticket, state: "accepted" as const, accepted_submission: submission.id }
  expect(deliveryFacts(ticket, view, 4)?.submission).toBe(submission)
  expect(deliveryFacts(accepted, { ...view, ticket: accepted }, 4)?.submission).toBe(submission)
  const active = { ...ticket, state: "active" as const, active_assignment: attempt.id, current_submission: null }
  const running = { ...view, ticket: active, assignments: [{ ...attempt, state: "running" }] }
  expect(deliveryFacts(active, running, 3)?.session?.session_id).toBe("worker")
  expect(deliveryFacts(active, running, 4)).toBeUndefined()
})

it("resolves a repository only from one matching Project checkout and branch", () => {
  const trees = { project_id: "p", repositories: [{ path: "/repo", worktrees: [{ path: "/tree", branch: "fix" }] }] } as ProjectWorktrees
  const repo = () => repositoryFor(trees, "p", "/tree", "fix")
  expect(repo()).toBe("/repo")
  expect(repositoryFor(trees, "other", "/tree", "fix")).toBeUndefined()
  expect(repositoryFor(trees, "p", "/tree", "old")).toBeUndefined()
  trees.repositories.push(trees.repositories[0])
  expect(repo()).toBeUndefined()
})

const url = "https://github.com/example/engine/pull/7"
const head = "a".repeat(40)
const forge: Receipt = {
  request: { delivery: true, delivery_task: "publish", delivery_v3: { id: "forge", revision: 1, source: { provider: "github" } },
    repository: "example/engine", head, base: "dev", conditions: ["ci_passed", "review_passed"].map(kind => ({ kind, target: "7" })) },
  observations: ["satisfied", "failed"], evidence: { 0: { url }, 1: { url } }, observed_at: at, timed_out: false, satisfied: false,
}
const report: Receipt = {
  request: { delivery: true, delivery_task: "publish",
    delivery_v3: { id: "report", revision: 1, source: { provider: "ticket", submission: "submission", report: { head } } },
    conditions: [{ kind: "report_passed", target: "api" }] },
  observations: ["satisfied"], observed_at: at, timed_out: false, satisfied: true,
}
const snapshot = (...delivery_targets: Receipt[]): Orchestration => ({
  session_id: "pm", created_at: at, observed_at: at, ready: [], blocked: [], next_action: "wait", delivery_status: "awaiting_evidence", delivery_targets,
})
const change = (...targets: Receipt[]) => projectChanges(snapshot(...targets), [ticket], 0)[0]

it("keeps tests separate from review and requires an exact report and submission to link a Ticket", () => {
  expect(change(forge, report)).toMatchObject({ url, tests: "satisfied", review: "failed", ticket })
  expect(change(forge).ticket).toBeUndefined()
  expect(change(forge, report, report).ticket).toBeUndefined()
  expect(change(forge, { ...report, request: { ...report.request, delivery_task: "other" } }).ticket).toBeUndefined()
  expect(change({ ...forge, request: { ...forge.request, head: "b".repeat(40) } }, report).ticket).toBeUndefined()
  expect(projectChanges(snapshot(forge, report), [{ ...ticket, current_submission: "new" }], 0)[0].ticket).toBeUndefined()
})

it("checks GitLab instance, repository and MR and never treats a missing review as passed", () => {
  const mr = "https://lab.example.org/git/example/engine/-/merge_requests/7"
  const request: Receipt["request"] = { ...forge.request, conditions: [{ kind: "checks_passed", target: "7" }],
    delivery_v3: { id: "mr", revision: 1, source: { provider: "gitlab", instance: "lab.example.org/git", project_id: 2 } } }
  expect(change({ ...forge, request, observations: ["pending"], evidence: { 0: { url: mr } } }))
    .toMatchObject({ gitlab: true, url: mr, tests: "pending", review: "unknown" })
  expect(change({ ...forge, request, observations: ["pending"] }).url).toBeUndefined()
  const both = { ...request, conditions: [...request.conditions, { kind: "review_passed", target: "7" }] }
  expect(change({ ...forge, request: both, observations: ["satisfied", "unavailable"],
    evidence: { 0: { url: mr }, 1: { url: mr, detail: "approval_revision_unproven" } } }))
    .toMatchObject({ url: mr, tests: "satisfied", review: "unknown" })
})

it("keeps legacy PR offsets when an Issue comes first, and permits a verified standalone receipt without a Ticket link", () => {
  const request = { ...forge.request, delivery_v3: undefined, conditions: [
    { kind: "issue_closed", target: "17" }, { kind: "ci_passed", target: "7" },
  ] }
  const mixed = { ...forge, request, observations: ["pending", "failed"],
    evidence: { 0: { url: "https://github.com/example/engine/issues/17" }, 1: { url } } }
  expect(change(mixed)).toMatchObject({ number: "7", tests: "failed", review: "unknown", url })
  const delivery = { ...mixed, request: { ...request, delivery_task: undefined }, satisfied: true, observations: ["satisfied", "satisfied"] }
  expect(projectChanges({ ...snapshot(), delivery }, [ticket], 0)).toEqual([])
  const data = { ...snapshot(report), delivery, delivery_status: "verified" as const }
  expect(projectChanges(data, [ticket], 0)[0]).toMatchObject({ tests: "satisfied", url, ticket: undefined })
  expect(nextExpiry(data, 899_999)).toBe(1)
})

it("drops navigation and check results when proof expires or the Host cannot confirm the same revision", () => {
  const invalid = { url: undefined, tests: "unknown", review: "unknown", ticket: undefined }
  const data = snapshot(forge, report)
  expect(nextExpiry(data, 899_900)).toBe(100)
  expect(projectChanges(data, [ticket], 900_000)[0]).toMatchObject(invalid)
  expect(projectChanges({ ...data, observed_at: undefined }, [ticket], 0)[0]).toMatchObject(invalid)
  for (const patch of [
    { timed_out: true }, { observed_at: "2026-12-28T09:01:00Z" }, { evidence: { 0: { url }, 1: { url: url + "8" } } },
    { observations: ["satisfied", "revision_changed"] }, { observations: ["unavailable", "unavailable"] },
    { observations: ["satisfied"] }, { observations: ["satisfied", "satisfied"], satisfied: false },
  ]) expect(change({ ...forge, ...patch }, report)).toMatchObject(invalid)
  expect(change({ ...forge, request: { ...forge.request, repository: "../other" } })).toBeUndefined()
})
