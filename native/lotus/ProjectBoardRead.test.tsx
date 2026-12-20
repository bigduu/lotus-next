import { expect, test } from "nsh/test"
import { projectBoardReader, type BoardQuery } from "./ProjectTickets"

const snapshot = { commit: "board-A", seq: 3, authority_epoch: 2 }
const cursor = { commit: snapshot.commit, offset: 1, query_hash: "same-query" }
const ticket = {
  id: "A",
  scope_id: "supervisor/x",
  kind: "work",
  state: "ready",
  archived: false,
  record_revision: 1,
  contract: { title: "A", objective: "Inspect the new board" },
}
const counts = { todo: 1, doing: 0, testing: 0, done: 0, blocked: 0, cancelled: 0, total: 1 }
const data = { project_id: "p", counts, rows: [{ ticket, stage: "todo" }] }
const page = {
  data,
  snapshot,
  project_board_planning_v1: true,
  coverage: "authoritative_scope",
  index_seq: 3,
  truncated: false,
  omitted_count: 0,
  next_cursor: null,
}
const multiple = { ...data, counts: { ...counts, todo: 2, total: 3, cancelled: 1 } }
const due = "2026-12-01T18:00:00+08:00"
const first = {
  ...page,
  data: {
    ...multiple,
    rows: [{ stage: "todo", ticket: { ...ticket, expected_completion_at: "2026-11-27T08:00:00Z" } }],
  },
  truncated: true,
  omitted_count: 1,
  next_cursor: cursor,
}
const last = {
  ...page,
  data: {
    ...multiple,
    rows: [{ stage: "todo", ticket: { ...ticket, id: "B", expected_completion_at: "2026-11-28T08:00:00Z" } }],
  },
}
const query: BoardQuery = {
  includeCancelled: false,
  priority: "medium",
  order: "expected_completion",
  overdueAsOf: due,
  sprintFilter: { kind: "sprint", sprint_id: "s" },
}
function server(...responses: unknown[]) {
  const requests: unknown[] = []
  const read = projectBoardReader(async <T,>(path: string, method?: string, body?: unknown) => {
    expect(path).toBe("tickets/project-board")
    expect(method).toBe("POST")
    requests.push(body)
    return JSON.parse(JSON.stringify(responses.shift())) as T
  }, "p")
  return { requests, read }
}
async function refused(result: Promise<unknown>, reason = "invalid") {
  let error = ""
  try {
    await result
  } catch (e) {
    error = e instanceof Error ? e.message : String(e)
  }
  expect(error).toBe(reason)
}
test("board continuation keeps planning, Sprint and a fixed overdue instant while hiding cancelled rows", async () => {
  const { requests, read } = server(first, last)
  const partial = await read(undefined, query)
  const all = await read(partial, { ...query, sprintFilter: { sprint_id: "s", kind: "sprint" } })
  const filters = {
    project_id: "p",
    include_cancelled: false,
    include_archived: false,
    limit: 100,
    priority: "medium",
    order: "expected_completion",
    overdue_as_of: due,
    sprint_filter: { kind: "sprint", sprint_id: "s" },
  }
  expect(requests).toEqual([
    { ...filters, cursor: null, fixed_commit: null },
    { ...filters, cursor, fixed_commit: snapshot.commit },
  ])
  expect(all.data.rows.map((r) => r.ticket.id)).toEqual(["A", "B"])
  expect(partial.data.rows.length).toBe(1)
  expect(all.data.counts.total).toBe(3)
  await refused(read(all, query))
  expect(requests.length).toBe(2)
})
test("a cursor cannot cross projects, filters, overdue instants or board readers", async () => {
  const { read, requests } = server(first)
  const partial = await read(undefined, query)
  for (const changed of [
    { includeCancelled: true },
    { order: "priority" },
    { priority: "low" },
    { overdueAsOf: "2026-12-02T00:00:00Z" },
    { sprintFilter: { kind: "sprint", sprint_id: "other" } },
    { sprintFilter: { kind: "backlog" } },
  ] as const)
    await refused(read(partial, { ...query, ...changed }))
  const other = server(last)
  await refused(other.read(partial, query))
  expect(requests.length).toBe(1)
  expect(other.requests.length).toBe(0)
})
test("a board without planning support may still return a backlog with blocked and unplaced tickets", async () => {
  const response = {
    ...page,
    project_board_planning_v1: undefined,
    data: {
      ...data,
      counts: { ...counts, total: 2, blocked: 1, cancelled: 1, todo: 0 },
      rows: [
        { stage: null, ticket: { ...ticket, state: "blocked" } },
        { stage: null, ticket: { ...ticket, state: "cancelled", id: "B" } },
      ],
    },
  }
  const { read, requests } = server(response, response, response, response, response)
  const unfiltered = await read()
  expect(unfiltered.data.rows.map((r) => r.stage)).toEqual([null, null])
  await read(undefined, { includeCancelled: true, sprintFilter: { kind: "backlog" } })
  expect(requests[1]).toEqual({
    project_id: "p",
    include_cancelled: true,
    include_archived: false,
    limit: 100,
    sprint_filter: { kind: "backlog" },
    cursor: null,
    fixed_commit: null,
  })
  for (const filter of [{ priority: "high" }, { order: "updated" }, { overdueAsOf: due }] as const)
    await refused(read(undefined, { includeCancelled: true, ...filter }), "planning-unsupported")
})
test("board refuses unknown stages or work states, duplicate rows and contradictory continuations", async () => {
  for (const invalid of [
    { ...data, project_id: "other" },
    { ...data, rows: [{ ticket, stage: "unknown" }] },
    { ...data, rows: [{ ticket: { ...ticket, state: "unknown" }, stage: "todo" }] },
    { ...data, rows: [{ ticket: { ...ticket, archived: true }, stage: "todo" }] },
    { ...data, rows: [{ ticket: { ...ticket, priority: "urgent" }, stage: "todo" }] },
    { ...data, counts: { ...counts, todo: 2, total: 2 }, rows: [...data.rows, ...data.rows] },
  ])
    await refused(server({ ...page, data: invalid }).read())
  for (const final of [
    { ...last, snapshot: { ...snapshot, authority_epoch: 3 } },
    { ...last, data: first.data },
    { ...last, data: { ...last.data, counts: { ...multiple.counts, todo: 1 } } },
    { ...last, omitted_count: 1 },
    { ...last, bind_execution_session_available: true },
    { ...last, scoped_actions_v2: {} },
  ]) {
    const { read } = server(first, final)
    await refused(read(await read(undefined, query), query))
  }
  await refused(server({ ...first, next_cursor: { ...cursor, offset: 2 } }).read(undefined, query))
  await refused(server({ ...first, truncated: false }).read(undefined, query))
  await refused(server(page).read(undefined, { includeCancelled: false, priority: "high" }))
})
test("invalid Sprint or ambiguous overdue instants cannot silently widen a board read", async () => {
  const { read, requests } = server()
  await refused(read(undefined, { ...query, sprintFilter: { kind: "sprint", sprint_id: ".." } }))
  await refused(read(undefined, { ...query, overdueAsOf: "2026-12-01T12:00:00" }))
  await refused(read(undefined, { ...query, overdueAsOf: "2026-12-01T12:00:00-00:00" }))
  expect(requests.length).toBe(0)
})
