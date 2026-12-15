import { beforeEach, expect, it, vi } from "vitest"
import { apiClient } from "@services/api"
import { uiText } from "@shared/i18n/text"
import { boardCountsKnown, projectBoardClient, type ProjectBoardPage, type WorkPlanningCommand } from "./projectBoard"
import { ticketSnapshot } from "./testFixtures"
vi.mock("@services/api", async (original) => ({ ...await original<typeof import("@services/api")>(),
  apiClient: { post: vi.fn(), getOnce: vi.fn(), postOnce: vi.fn() } }))
export const page = (): ProjectBoardPage => ({ ...ticketSnapshot().scope.overview, data: {
  project_id: "project", counts: { todo: 1, doing: 1, testing: 0, done: 0, blocked: 1, cancelled: 1, total: 3 },
  rows: [{ ticket: { ...ticketSnapshot().views[0].ticket, scope_id: "scope", depends_on: [] }, stage: "doing", context: null, adopted_context: null }],
} })
beforeEach(() => vi.resetAllMocks())
it("reads planning authority from the complete writable scope at the displayed snapshot", async () => {
  const fixture = ticketSnapshot()
  const scope = { ...fixture.scope, readable: true }
  const read = () => projectBoardClient.planningBinding(scope.binding.scope_id, fixture.snapshot)
  vi.mocked(apiClient.getOnce).mockResolvedValueOnce(scope)
  expect(await read()).toEqual(scope.binding)
  expect(apiClient.getOnce).toHaveBeenCalledWith("tickets/scope", { signal: undefined, cache: "no-store" })
  for (const unavailable of [
    { ...scope, health: "read_only" },
    { ...scope, readable: false },
    { ...scope, capabilities: {} },
    { ...scope, binding: { ...scope.binding, scope_id: "another-scope" } },
    { ...scope, overview: { ...scope.overview, index_seq: fixture.snapshot.seq - 1 } },
    { ...scope, overview: { ...scope.overview, snapshot: { ...fixture.snapshot, commit: "stale" } } },
    { ...scope, overview: { ...scope.overview, truncated: true } },
  ]) {
    vi.mocked(apiClient.getOnce).mockResolvedValueOnce(unavailable)
    expect(await read()).toBeNull()
  }
})

it("submits a nullable planning deadline once and requires the matching User receipt", async () => {
  const { scope, snapshot } = ticketSnapshot()
  const command: WorkPlanningCommand = {
    operation_id: "plan-1", binding: scope.binding, expected_seq: snapshot.seq, expected_epoch: snapshot.authority_epoch,
    operations: [{ op: "set_planning_metadata", ticket_id: "A", expected_record_revision: 7, priority: "low", expected_completion_at: null }],
  }
  vi.mocked(apiClient.postOnce).mockResolvedValueOnce({ operation_id: "plan-1", principal: "user:host-owner", committed_seq: snapshot.seq + 1 })
  expect(await projectBoardClient.setPlanningMetadata(command)).toEqual({ operationId: "plan-1", committedSeq: snapshot.seq + 1 })
  expect(apiClient.postOnce).toHaveBeenCalledExactlyOnceWith("tickets/update", command)
  for (const receipt of [
    { operation_id: "different", principal: "user:host-owner", committed_seq: snapshot.seq + 1 },
    { operation_id: "plan-1", principal: "worker:background", committed_seq: snapshot.seq + 1 },
    { operation_id: "plan-1", principal: "user:host-owner", committed_seq: snapshot.seq },
  ]) {
    vi.mocked(apiClient.postOnce).mockResolvedValueOnce(receipt)
    await expect(projectBoardClient.setPlanningMetadata(command)).rejects.toThrow()
  }
})

it("uses explicit project identity and pins every following page to its original snapshot", async () => {
  const first = page(); first.next_cursor = { commit: first.snapshot.commit, offset: 1, query_hash: "q" }
  const second = page(); second.data.rows[0].ticket.id = "B"
  vi.mocked(apiClient.post).mockResolvedValueOnce(first).mockResolvedValueOnce(second)
  const loaded = await projectBoardClient.page("project", false)
  expect((await projectBoardClient.page("project", false, loaded)).data.rows.map((row) => row.ticket.id)).toEqual(["A", "B"])
  expect(apiClient.post).toHaveBeenLastCalledWith("tickets/project-board", { project_id: "project", include_cancelled: false, include_archived: false, limit: 100, cursor: first.next_cursor, fixed_commit: first.snapshot.commit }, { signal: undefined })
})
it.each([{ kind: "backlog" } as const, { kind: "sprint", sprint_id: "closed-sprint" } as const])("sends the additive %j filter without deriving membership or counts in the client", async (filter) => {
  const result = page()
  vi.mocked(apiClient.post).mockResolvedValue(result)
  expect(await projectBoardClient.page("project", false, undefined, undefined, filter)).toEqual(result)
  expect(apiClient.post).toHaveBeenCalledExactlyOnceWith("tickets/project-board", {
    project_id: "project", include_cancelled: false, include_archived: false, limit: 100,
    cursor: null, fixed_commit: null, sprint_filter: filter,
  }, { signal: undefined })
})
it("continues a host planning query with every original filter, instant, cursor and commit", async () => {
  const first = { ...page(), project_board_planning_v1: true }
  first.next_cursor = { commit: first.snapshot.commit, offset: 1, query_hash: "planning-query" }
  const second = { ...page(), project_board_planning_v1: true }
  second.data.rows[0].ticket.id = "B"
  const sprint = { kind: "sprint", sprint_id: "planned" } as const
  const query = { order: "expected_completion", priority: "high", overdue_as_of: "2026-12-01T18:00:00+08:00" } as const
  vi.mocked(apiClient.post).mockResolvedValueOnce(first).mockResolvedValueOnce(second)
  const result = await projectBoardClient.page("project", true, undefined, undefined, sprint, query)
  await projectBoardClient.page("project", true, result, undefined, sprint, query)
  const common = { project_id: "project", include_cancelled: true, include_archived: false, limit: 100, sprint_filter: sprint, ...query }
  expect(apiClient.post).toHaveBeenNthCalledWith(1, "tickets/project-board",
    { ...common, cursor: null, fixed_commit: null }, { signal: undefined })
  expect(apiClient.post).toHaveBeenNthCalledWith(2, "tickets/project-board",
    { ...common, cursor: first.next_cursor, fixed_commit: first.snapshot.commit }, { signal: undefined })
})
it("rejects a planning response from a producer that did not advertise the query contract", async () => {
  vi.mocked(apiClient.post).mockResolvedValue(page())
  await expect(projectBoardClient.page("project", false, undefined, undefined, null, { order: "priority" }))
    .rejects.toThrow(uiText("project_work_planning_unsupported"))
})
it.each(["snapshot", "project", "duplicate", "cursor", "counts"])("rejects inconsistent %s instead of merging silently", async (kind) => {
  const first = page(); first.next_cursor = { commit: first.snapshot.commit, offset: 1, query_hash: "q" }
  const second = page(); second.data.rows[0].ticket.id = "B"
  if (kind === "snapshot") second.snapshot = { ...second.snapshot, seq: 11 }
  if (kind === "project") second.data.project_id = "another"
  if (kind === "duplicate") second.data.rows[0].ticket.id = "A"
  if (kind === "cursor") second.next_cursor = first.next_cursor
  if (kind === "counts") second.data.counts.done++
  vi.mocked(apiClient.post).mockResolvedValue(second)
  await expect(projectBoardClient.page("project", false, first)).rejects.toThrow()
})
it("does not confuse pagination with unknown counts but marks lagging coverage unknown", () => {
  const value = page(); value.next_cursor = { commit: value.snapshot.commit, offset: 1, query_hash: "q" }
  value.truncated = true; value.omitted_count = 1
  expect(boardCountsKnown(value)).toBe(true)
  value.index_seq = 1; expect(boardCountsKnown(value)).toBe(false)
  value.index_seq = 10; value.next_cursor = null; expect(boardCountsKnown(value)).toBe(false)
})
it("inspects only the selected Work at the same snapshot, rejecting omitted evidence", async () => {
  const value = page()
  vi.mocked(apiClient.post).mockResolvedValue({ ...value, data: [{ ...ticketSnapshot().views[0], assignments: [] }] })
  expect((await projectBoardClient.inspect("A", value.snapshot)).ticket.id).toBe("A")
  expect(apiClient.post).toHaveBeenCalledWith("tickets/inspect", expect.objectContaining({ sections: ["assignments", "requests", "submissions"], fixed_commit: value.snapshot.commit }), { signal: undefined })
  vi.mocked(apiClient.post).mockResolvedValue({ ...value, data: [], omitted_count: 1 })
  await expect(projectBoardClient.inspect("A", value.snapshot)).rejects.toThrow()
})

it("merges actions only within a consistent scoped snapshot and fails closed on mixed pages", async () => {
  const first = page(), second = page()
  first.next_cursor = { commit: first.snapshot.commit, offset: 1, query_hash: "q" }
  second.data.rows[0].ticket.id = "B"
  const item = { action: "start", target_kind: "ticket" as const, display: "Task", target_id: "A",
    reason: null, responsible: "user", revision: first.data.rows[0].ticket.record_revision, allowed: true }
  first.scoped_actions_v2 = { A: [item] }
  second.scoped_actions_v2 = { B: [{ ...item, target_id: "B" }] }
  vi.mocked(apiClient.post).mockResolvedValueOnce(second).mockResolvedValueOnce({ ...second, scoped_actions_v2: undefined })
    .mockResolvedValueOnce({ ...second, scoped_actions_v2: { A: [item] } })
  const next = () => projectBoardClient.page("project", false, first)
  expect((await next()).scoped_actions_v2).toEqual({ ...first.scoped_actions_v2, ...second.scoped_actions_v2 })
  await expect(next()).rejects.toThrow()
  await expect(next()).rejects.toThrow()
})
