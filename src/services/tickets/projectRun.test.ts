import { beforeEach, expect, it, vi } from "vitest"
import { apiClient } from "@services/api"
import type { ProjectBoardTicket } from "./projectBoard"
import { codingOperation, runInBamboo, runOptions, updateTicket, validOutputs } from "./projectRun"
import { ticketSnapshot } from "./testFixtures"
vi.mock("@services/api", async (original) => ({ ...await original<typeof import("@services/api")>(),
  apiClient: { post: vi.fn(), postOnce: vi.fn() } }))

const target = { project_id: "p", work_id: "A", record_revision: 2, scope_id: "scope", authority_epoch: 1 }
const tree = { worktree: "/root/topic", head: "abc", branch: "topic" }
const plan = { target, project_revision: 9, sections: [{ id: "1", name: "One" }], worktrees: [tree] }
const fixture = ticketSnapshot()
const binding = fixture.scope.binding
const original = fixture.views[0].ticket
const ticket: ProjectBoardTicket = { ...original, scope_id: "scope", contract: { ...original.contract, allowed_tools: ["Task"] },
  state: "ready", active_assignment: null, blocked: null, depends_on: [], expected_artifact_sha256: "7".repeat(64) }

beforeEach(() => vi.resetAllMocks())
it("fences the exact plan and rejects a checkout or section outside it before sending", async () => {
  vi.mocked(apiClient.post).mockResolvedValueOnce({ ...plan, target: { ...target, record_revision: 8 } })
  await expect(runOptions(target, new AbortController().signal)).rejects.toThrow()
  await expect(runInBamboo(plan, tree.worktree, "", "op")).rejects.toThrow()
  await expect(runInBamboo(plan, "/another", "1", "op")).rejects.toThrow()
  expect(apiClient.postOnce).not.toHaveBeenCalled()
})
it("distinguishes a recorded dispatch with launch errors from an unrelated receipt", async () => {
  const receipt = { status: "accepted_for_dispatch", operation_id: "op", assignment_id: "attempt", work_id: "A", errors: ["launch"] }
  vi.mocked(apiClient.postOnce).mockResolvedValueOnce(receipt).mockResolvedValueOnce({ ...receipt, operation_id: "other" })
  await expect(runInBamboo(plan, tree.worktree, "1", "op")).resolves.toEqual({ assignmentId: "attempt", launchFailed: true })
  expect(apiClient.postOnce).toHaveBeenCalledWith("tickets/project-run", { target, start: {
    ...tree, operation_id: "op", section_id: "1", project_revision: 9,
  } }, { redirect: "error" })
  await expect(runInBamboo(plan, tree.worktree, "1", "op")).rejects.toThrow()
})
it("updates the entire output policy atomically without dropping the digest or weakening acceptance", async () => {
  vi.mocked(apiClient.postOnce).mockResolvedValueOnce({ principal: "user:u", operation_id: "op", committed_seq: 11 })
  await updateTicket(ticket, binding, fixture.snapshot, { kind: "outputs", files: ["src/new.patch"] }, "op")
  expect(apiClient.postOnce).toHaveBeenCalledWith("tickets/update", { binding, operation_id: "op", expected_seq: 10,
    expected_epoch: 1, operations: [
      { op: "set_artifact_verification", work_id: "A", expected_sha256: ticket.expected_artifact_sha256, required_new_files: ["src/new.patch"] },
      { op: "update_contract", work_id: "A", contract: { ...ticket.contract, allowed_tools: ["Task", "Read", "Write"], user_acceptance_required: true } },
    ] })
})
it("rejects aliases, traversal, protected directories and overlong byte paths", () => {
  for (const files of [[], ["../a"], ["/b"], ["d/.Git/file"], ["a\\b"], ["a", "A"], ["é", "e\u0301"],
    ["ß", "SS"], ["文".repeat(86)], ["a//b"], ["x\u009f"]]) expect(validOutputs(files)).toBe(false)
})
it("refuses stale review targets and mismatched principals", async () => {
  const submitted = { ...ticket, state: "submitted" as const, current_submission: "new" }
  const decision = { kind: "reject" as const, submissionId: "old", reason: "Need proof" }
  await expect(updateTicket(submitted, binding, fixture.snapshot, decision, "x")).rejects.toThrow()
  expect(apiClient.postOnce).not.toHaveBeenCalled()
  vi.mocked(apiClient.postOnce).mockResolvedValueOnce({ principal: "worker:a", operation_id: "x", committed_seq: 11 })
  await expect(updateTicket(submitted, binding, fixture.snapshot, { ...decision, submissionId: "new" }, "x")).rejects.toThrow()
})

it("will not resume until the active assignment has stopped and submits Ready with the inspected sequence", async () => {
  const paused = { ...ticket, state: "blocked" as const, paused: true }
  const decision = { kind: "resume" as const, reason: "" }
  await expect(updateTicket({ ...paused, active_assignment: "a" }, binding, fixture.snapshot, decision, "op")).rejects.toThrow()
  expect(apiClient.postOnce).not.toHaveBeenCalled()
  vi.mocked(apiClient.postOnce).mockResolvedValueOnce({ principal: "user:u", operation_id: "op", committed_seq: 11 })
  await updateTicket(paused, binding, fixture.snapshot, decision, "op")
  expect(apiClient.postOnce).toHaveBeenCalledWith("tickets/update", { binding, operation_id: "op", expected_seq: 10,
    expected_epoch: 1, operations: [{ op: "ready", work_id: "A" }] })
})

it("binds owner clarification to the selected draft revision", async () => {
  const draft = { ...ticket, generation: 0, draft_brief: { open_questions: ["Which OS?"] } }
  vi.mocked(apiClient.postOnce).mockResolvedValueOnce({ principal: "user:u", operation_id: "op", committed_seq: 11 })
  await updateTicket(draft, binding, fixture.snapshot, { kind: "clarify", resolution: " Linux " }, "op")
  expect(apiClient.postOnce).toHaveBeenCalledWith("tickets/update", expect.objectContaining({
    operations: [{ op: "resolve_draft_questions", work_id: "A", expected_record_revision: draft.record_revision, resolution: "Linux" }],
  }))
  await expect(updateTicket({ ...draft, generation: 1 }, binding, fixture.snapshot, { kind: "clarify", resolution: "Linux" }, "op")).rejects.toThrow()
})

it("requires a live coding offer and binds a retry to every selected field", async () => {
  const permit = "allow_host_commands"
  sessionStorage.clear()
  await expect(runInBamboo(plan, tree.worktree, "1", "op", permit)).rejects.toThrow()
  expect(apiClient.postOnce).not.toHaveBeenCalled()
  const offered = { ...plan, coding_available: true }
  const op = codingOperation(offered, tree.worktree, "1")
  expect(codingOperation(offered, tree.worktree, "1")).toBe(op)
  for (const changed of [
    { ...offered, target: { ...target, work_id: "B" } },
    { ...offered, target: { ...target, record_revision: 3 } },
    { ...offered, target: { ...target, authority_epoch: 2 } },
    { ...offered, project_revision: 10 },
    { ...offered, worktrees: [{ ...tree, head: "def" }] },
    { ...offered, worktrees: [{ ...tree, branch: "changed" }] },
  ]) expect(codingOperation(changed, tree.worktree, "1")).not.toBe(op)
  vi.mocked(apiClient.postOnce).mockResolvedValueOnce({
    status: "accepted_for_dispatch", operation_id: op, work_id: target.work_id, assignment_id: "only", errors: [],
  })
  await expect(runInBamboo(offered, tree.worktree, "1", op, permit)).resolves.toEqual({ assignmentId: "only", launchFailed: false })
  expect(apiClient.postOnce).toHaveBeenCalledExactlyOnceWith("tickets/project-run", { target, start: {
    ...tree, operation_id: op, project_revision: 9, section_id: "1", coding: permit,
  } }, { redirect: "error" })
})

it("rejects a malformed capability and a path with ambiguous checkout identities", async () => {
  for (const invalid of [{ ...plan, coding_available: "true" }, { ...plan, worktrees: [tree, { ...tree, head: "def" }] }]) {
    vi.mocked(apiClient.post).mockResolvedValueOnce(invalid)
    await expect(runOptions(target, new AbortController().signal)).rejects.toThrow()
  }
})
