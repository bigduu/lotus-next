import { beforeEach, expect, it, vi } from "vitest"
import { apiClient } from "@services/api"
import { uiText } from "@shared/i18n/text"
import { boardCountsKnown, projectBoardClient, type ProjectBoardPage } from "./projectBoard"
import { ticketSnapshot } from "./testFixtures"
vi.mock("@services/api", async (original) => ({ ...await original<typeof import("@services/api")>(), apiClient: { post: vi.fn() } }))
export const page = (): ProjectBoardPage => ({ ...ticketSnapshot().scope.overview, data: {
  project_id: "project", counts: { todo: 1, doing: 1, testing: 0, done: 0, blocked: 1, cancelled: 1, total: 3 },
  rows: [{ ticket: { ...ticketSnapshot().views[0].ticket, scope_id: "scope", depends_on: [] }, stage: "doing", context: null, adopted_context: null }],
} })
beforeEach(() => vi.resetAllMocks())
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
