import { expect, test, type App } from "nsh/test"
import { approvals, envelope, overview, request, row, scope, start, ticket, view, work } from "./ProjectParityNetwork"
import { supervisorTickets, verifyScope } from "./SupervisorTickets"
import type { ProjectClient } from "./ProjectService"

type Mode = "mixed" | "submission-only" | "missing" | "duplicate" | "incomplete" | "denied" |
  "truncated" | "wrong-scope" | "no-grants" | "over-budget" | "slow" | "partial-page" | "missing-tail"
const calls = (app: App, route: string) => app.requests().filter(r => r.url === work + route)
const inspections = (app: App) => calls(app, "inspect").map(r => JSON.parse(r.body!))

async function board(count: number, mode: Mode) {
  const submitted = "w-" + (count - 1)
  const rows = Array.from({ length: count }, (_, index) => ({
    ...row, id: "w-" + index, state: index === count - 1 ? "submitted" : "ready",
  }))
  let commit = "A", writable = true, allowed = mode !== "denied"
  function page() {
    return { ...envelope, snapshot: { ...envelope.snapshot, commit, seq: commit === "A" ? 3 : 4 } }
  }
  const data = { ...overview, open_questions: mode === "submission-only" ? 0 : 1, needs_acceptance: 1, work_count: count }
  const app = await start({
    [work + "scope"]: () => ({ body: { ...scope, mutation_enabled: writable, overview: { ...page(), data } } }),
    ["POST " + work + "search"]: r => {
      const { filter, cursor, limit } = JSON.parse(r.body!)
      const results = filter.state === "submitted" ? rows.slice(-1) : rows
      const offset = cursor?.offset ?? 0, items = results.slice(offset, offset + limit)
      const next = offset + items.length, remaining = results.length - next
      return { body: {
        ...page(), data: mode === "missing-tail" && offset ? items.slice(1) : items,
        truncated: !!remaining || mode === "truncated" || (mode === "partial-page" && !!offset),
        omitted_count: remaining, next_cursor: remaining ? { commit, query_hash: "work", offset: next } : null,
      } }
    },
    ["POST " + work + "inspect"]: r => {
      const { ids, sections } = JSON.parse(r.body!) as { ids: string[]; sections: string[] }
      if (mode === "over-budget") return { status: 422, body: { message: "context_budget_exceeded" } }
      const items = ids.slice().reverse().map(id => {
        const current = id === submitted
        const target = {
          ...ticket, id, state: current ? "submitted" : "ready", updated_seq: current ? 3 : 2,
          scope_id: mode === "wrong-scope" && id === "w-1" ? "foreign" : "scope",
          current_submission: current ? "result" : null,
        }
        return {
          ...view, ticket: target, sections,
          requests: id === "w-0" ? [{ ...request, work_id: id, updated_seq: 2 }] : [],
          controls: current && sections.includes("controls") ? {
            accept_requires_stopped_assignment: true, process_stopped: true, assignment_id: "a", submission_id: "result",
          } : undefined,
          submissions: current && sections.includes("submissions") ? [{
            work_id: id, id: "result", assignment_id: "a", generation: 0, contract_revision: 1,
            stale: false, artifacts: [], evidence: [], effects: {},
          }] : [],
        }
      })
      if (mode === "missing") items.pop()
      if (mode === "duplicate" && items.length > 1) items[1] = items[0]
      return { body: {
        ...page(), data: items, truncated: mode === "incomplete",
        scoped_actions_v2: mode !== "no-grants" && ids.includes(submitted) ? { [submitted]: [{
          action: "accept", target_kind: "ticket", target_id: submitted, revision: 2, display: "Accept",
          responsible: "user", allowed, reason: allowed ? null : "policy",
        }] } : undefined,
      }, delay: mode === "slow" ? 450 : 0 }
    },
  })
  await app.press("id:decisions")
  return {
    app, advance: () => { commit = "B" }, revoke: () => { allowed = false },
    permission: (value: boolean) => { writable = value },
  }
}

test("decision budget caps 1,000 results after one search without inspecting any ticket", async () => {
  const { app } = await board(1000, "mixed")
  await app.waitUntil(() => calls(app, "search").length > 0)
  await app.wait(160)
  expect(calls(app, "search").length).toBe(1)
  expect(inspections(app).length).toBe(0)
  expect(app.count("id:decision-w-0")).toBe(0)
  expect(app.enabled("id:all")).toBe(true)
})

test("decision budget reads both pages of 128 tickets in five bounded batches including acceptance grants", async () => {
  const { app } = await board(128, "mixed")
  await app.waitFor("id:decision-w-127")
  expect(calls(app, "search").length).toBe(2)
  const batches = inspections(app)
  expect(batches.length).toBe(5)
  expect(batches.every(b => b.ids.length <= 32 && b.depth === 0 && b.budget_bytes === 65536 && b.fixed_commit === "A")).toBe(true)
  expect(new Set(batches.flatMap(b => b.ids)).size).toBe(128)
  expect(batches.filter(b => b.ids.includes("w-127"))[0].sections).toEqual(["requests", "submissions", "controls"])
  expect(batches.filter(b => !b.ids.includes("w-127")).every(b => b.sections.join() === "requests")).toBe(true)
  expect(app.texts().join("").includes("待验收")).toBe(true)
  expect(app.count("id:decision-w-0")).toBe(0)
})

test("decision budget keeps an isolated submission reachable on a 1,000-ticket board", async () => {
  const { app } = await board(1000, "submission-only")
  await app.waitFor("id:decision-w-999")
  expect(calls(app, "search").length).toBe(1)
  expect(inspections(app).map(b => b.ids)).toEqual([["w-999"]])
})

test("decision budget accepts a reversed response and a denied submission cannot hide a real question", async () => {
  const { app } = await board(8, "denied")
  await app.waitFor("id:decision-w-0")
  expect(app.count("id:decision-w-7")).toBe(0)
  expect(inspections(app).length).toBe(2)
})

for (const mode of ["missing", "duplicate", "incomplete", "truncated", "wrong-scope", "over-budget", "no-grants"] as const) {
  test("decision budget falls back to the manual board · " + mode, async () => {
    const { app } = await board(8, mode)
    await app.waitUntil(() => calls(app, mode === "truncated" ? "search" : "inspect").length > 0)
    await app.wait(180)
    expect(app.count("id:decision-w-0")).toBe(0)
    expect(app.count("id:decision-w-7")).toBe(0)
    expect(inspections(app).length <= 2).toBe(true)
    expect(app.enabled("id:all")).toBe(true)
  })
}

test("decision budget stops after leaving the Supervisor during an inspection", async () => {
  const { app } = await board(100, "slow")
  await app.waitUntil(() => inspections(app).length > 0)
  await app.press("id:leave")
  await app.wait(560)
  expect(inspections(app).length).toBe(1)
  expect(app.count("id:decision-w-0")).toBe(0)
  expect(app.count("id:decision-w-99")).toBe(0)
})

for (const mode of ["missing-tail", "partial-page"] as const) {
  test("decision budget withholds a possible result on an incomplete second page · " + mode, async () => {
    const { app } = await board(128, mode)
    await app.waitUntil(() => calls(app, "search").length === 2)
    await app.wait(140)
    expect(inspections(app).length).toBe(0)
    expect(app.count("id:decision-w-127")).toBe(0)
  })
}

test("decision budget does not restrict a manual search across ten pages", async () => {
  const data = { ...overview, ticket_count: 1000, work_count: 1000 }
  const selected = verifyScope({ ...scope, overview: { ...envelope, data } })
  let calls = 0
  const service = supervisorTickets({
    call: async (route: string, method: string, query: { cursor?: { offset: number }; filter: { include_archived: boolean } }) => {
      expect(route).toBe("tickets/search")
      expect(method).toBe("POST")
      expect(query.filter.include_archived).toBe(true)
      const start = query.cursor?.offset ?? 0
      const next = start + 100
      calls++
      return {
        ...envelope, data: Array.from({ length: 100 }, (_, i) => ({ ...row, id: "manual-" + (start + i) })),
        next_cursor: next === 1000 ? null : { commit: "A", query_hash: "all", offset: next },
        truncated: next < 1000, omitted_count: 1000 - next,
      }
    },
  } as unknown as ProjectClient)
  const page = await service.search(selected)
  expect(calls).toBe(10)
  expect(page.partial).toBe(false)
  expect(page.rows.length).toBe(1000)
  expect(page.rows[999].id).toBe("manual-999")
})

test("decision budget rechecks scope after a turn and never reuses a hint across a denial", async () => {
  const { app, permission } = await board(16, "mixed")
  await app.waitFor("id:decision-w-15")
  permission(false)
  await app.press("id:running")
  await app.press("id:running")
  await app.waitUntil(() => calls(app, "scope").length > 2)
  await app.wait(160)
  expect(app.count("id:decision-w-15")).toBe(0)
  permission(true)
  await app.press("id:running")
  await app.press("id:running")
  await app.waitFor("id:decision-w-15")
  expect(calls(app, "search").length).toBe(2)
})

test("decision budget checks an owner grant again on an unchanged commit without scanning other tickets", async () => {
  const { app, revoke } = await board(8, "mixed")
  await app.waitFor("id:decision-w-7")
  revoke()
  await app.press("id:running")
  await app.press("id:running")
  await app.waitUntil(() => inspections(app).length > 2)
  await app.wait(160)
  expect(app.count("id:decision-w-7")).toBe(0)
  expect(calls(app, "search").length).toBe(1)
  expect(inspections(app).length).toBe(3)
  expect(inspections(app)[2].ids).toEqual(["w-7"])
})

test("decision budget avoids repeated board scans while busy, running or refreshing unrelated approvals", async () => {
  const { app, advance } = await board(16, "denied")
  await app.waitFor("id:decision-w-0")
  const original = inspections(app).length
  for (const control of ["busy", "pending", "running"]) {
    await app.press("id:" + control)
    await app.wait(90)
    await app.press("id:" + control)
  }
  await app.waitUntil(() => app.requests().filter(r => r.url === approvals).length > 1)
  await app.wait(420)
  expect(calls(app, "search").length).toBe(1)
  expect(inspections(app).length).toBe(original)
  advance()
  await app.press("id:running")
  await app.press("id:running")
  await app.waitUntil(() => calls(app, "search").length > 1)
  await app.waitFor("id:decision-w-0")
  expect(calls(app, "search").length).toBe(2)
  expect(inspections(app).length).toBe(original * 2)
  await app.press("id:inbox-refresh")
  await app.waitUntil(() => calls(app, "search").length > 2)
  await app.waitFor("id:decision-w-0")
  expect(calls(app, "search").length).toBe(3)
})
