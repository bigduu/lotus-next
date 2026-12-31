import { expect, test, type App } from "nsh/test"
import { api, bootstrap, composerApp, root, type Routes } from "./composerHarness"

const list = api + "sessions?kind=root&limit=60&offset=0"
const path = api + "schedules/report/runs"
const first = { ...root, project_id: "p", created_by_schedule_id: "report", title: "Weekly review" }
const second = { ...first, id: "two", created_at: "2026-12-02T12:00:00Z", root_mode_birth_token: "48".repeat(32) }
const run = {
  run_id: "old", session_id: "two", schedule_id: "report", status: "success",
  scheduled_for: "2026-12-03T09:00:00Z", task_message_id: "u0",
}
const user = (id: string) => ({ id, role: "user", created_at: run.scheduled_for, content: "Review" })
const answer = (id: string) => ({ id, role: "assistant", created_at: run.scheduled_for, content: "Reply " + id })
const records = (runs: unknown[]) => ({ body: { schedule_id: "report", runs } })
const detail = (session: unknown) => ({ headers: { etag: '"1"' }, body: { session } })
const page = (id: string, messages: unknown[], start = 0, before: string | null = null) => ({ body: {
  session_id: id, messages, is_delta: false, next_before_message_id: before, total_message_count: messages.length + start,
  history_start_index: start,
} })
function start(routes: Routes = {}) {
  return composerApp("one", {
    [list]: { body: { sessions: [first, second], total: 2 } },
    [api + "sessions/one"]: detail(first),
    [api + "sessions/two"]: detail(second),
    [api + "history/one"]: page("one", [user("start"), answer("current")]),
    [api + "history/two"]: page("two", [user("u0"), answer("other")]),
    [path]: records([run]),
    ...routes,
  }, { "lotus.preferences.v1": "{}" }, "./App.tsx")
}
const menu = "id:chat-menu-schedule-history", view = "id:schedule-view-old"
async function history(app: App) {
  await app.waitFor("text:Reply current")
  await app.type("id:message-input", "Keep this draft")
  await app.press("id:more-chat")
  expect(app.shows(menu)).toBe(true)
  await app.press(menu)
}
async function choose(app: App) {
  await history(app)
  await app.waitUntil(() => app.shows(view) && app.enabled(view))
  await app.press(view)
}
function original(app: App) {
  expect(app.shows("text:Reply current")).toBe(true)
  expect(app.value("id:message-input")).toBe("Keep this draft")
  expect(app.requests().every(request => request.method === "GET")).toBe(true)
}
function visible(app: App, id: string) {
  const box = app.layout("id:transcript"), row = app.layout(id)
  return !!(box && row && row.y >= box.y - 1 && row.y + row.height < box.y + box.height + 1)
}

test("a run opens the recorded occurrence across pages despite two identical prompts and session titles", async () => {
  const tail = Array.from({ length: 40 }, (_, i) => i % 2 ? answer("a" + i) : user("u" + (i + 2)))
  const app = await start({
    [path]: records([run, { ...run, run_id: "latest", task_message_id: "u40" }]),
    [api + "history/two"]: page("two", tail, 2, "earlier"),
    [api + "history/two?limit=100&before_message_id=earlier"]: page("two", [user("u0"), answer("a0")]),
  })
  await app.waitFor("text:Reply current")
  expect(app.requests().some(r => r.url === path)).toBe(false)
  await choose(app)
  await app.waitUntil(() => visible(app, "id:user-u0"))
  expect(visible(app, "id:user-u40")).toBe(false)
  expect(app.value("id:message-input")).toBe("")
  await app.press("id:session-one")
  await app.waitFor("text:Reply current")
  original(app)
})

test("an older run without a message may open only its verified session beyond the loaded list", async () => {
  const app = await start({
    [list]: { body: { sessions: [first], total: 2 } },
    [path]: records([{ ...run, task_message_id: null }]),
  })
  await choose(app)
  await app.waitFor("text:Reply other")
  expect(app.requests().every(r => r.method === "GET")).toBe(true)
})

test("a run in the open chat locates a specific user message without reloading the composer", async () => {
  const messages = Array.from({ length: 30 }, (_, i) => i % 2 ? answer("a" + i) : user("u" + i))
  messages.push(answer("current"))
  const app = await start({
    [api + "history/one"]: page("one", messages),
    [path]: records([{ ...run, session_id: "one" }, { ...run, session_id: "one", run_id: "new", task_message_id: "u28" }]),
  })
  await choose(app)
  await app.waitUntil(() => visible(app, "id:user-u0"))
  expect(visible(app, "id:user-u28")).toBe(false)
  expect(app.value("id:message-input")).toBe("Keep this draft")
  expect(app.requests().every(request => request.method === "GET")).toBe(true)
})

test("a replacement during the history read cannot take the place of the requested occurrence", async () => {
  let moved = false
  const app = await start({
    [api + "sessions/two"]: () => detail(moved ? { ...second, root_mode_birth_token: "aa".repeat(32) } : second),
    [api + "history/two"]: () => {
      moved = true
      return page("two", [user("u0")])
    },
  })
  await choose(app)
  await app.waitFor("id:schedule-history-error")
  expect(moved).toBe(true)
  await app.keyboard.press("escape")
  original(app)
})

test("reloading a failed record list never repeats the previous navigation", async () => {
  let failed = false
  const app = await start({
    [path]: () => failed ? { status: 503 } : records([run]),
  })
  await history(app)
  await app.waitUntil(() => app.shows(view) && app.enabled(view))
  failed = true
  await app.press(view)
  await app.waitFor("id:schedule-history-error")
  failed = false
  await app.press("id:schedule-history-retry")
  await app.waitFor(view)
  await app.keyboard.press("escape")
  original(app)
  expect(app.requests().some(r => r.url === api + "sessions/two")).toBe(false)
})

test("a late history list does not appear over a new visit", async () => {
  const app = await start({ [path]: { ...records([run]), delay: 600 } })
  await history(app)
  await app.waitUntil(() => app.requests().some(r => r.url === path))
  await app.keyboard.press("escape")
  await app.press("id:session-two")
  await app.waitFor("text:Reply other")
  await app.wait(700)
  expect(app.count("id:schedule-history-close")).toBe(0)
  expect(app.value("id:message-input")).toBe("")
})

test("owner loss during schedule verification never reveals a target", async () => {
  let allowed = true
  const app = await start({
    [api + "bootstrap"]: () => allowed ? bootstrap : { status: 403 },
    [api + "sessions/two"]: () => {
      allowed = false
      return detail(second)
    },
  })
  await choose(app)
  await app.waitFor("id:schedule-history-error")
  expect(allowed).toBe(false)
  await app.keyboard.press("escape")
  original(app)
})

for (const kind of ["other schedule", "other project", "different birth", "child", "deleted", "message missing",
  "duplicate message", "not a task", "new receipt", "lost access", "unsupported"]) {
  test("a stale run is inert for " + kind, async () => {
    let changed = false
    const update = kind === "other schedule" ? { created_by_schedule_id: "other" }
      : kind === "other project" ? { project_id: "other" }
      : kind === "different birth" ? { created_at: "2026-12-08T12:00:00Z" }
      : kind === "child" ? { kind: "child", parent_session_id: "other" }
      : kind === "unsupported" ? { created_by_schedule_id: undefined } : {}
    const app = await start({
      [api + "bootstrap"]: () => changed && kind === "lost access" ? { status: 403 } : bootstrap,
      [path]: () => records([changed && kind === "new receipt" ? { ...run, task_message_id: "other" } : run]),
      [api + "sessions/two"]: kind === "deleted" ? { status: 404 } : detail({ ...second, ...update }),
      [api + "history/two"]: page("two", kind === "message missing" ? [] : kind === "not a task" ? [answer("u0")]
        : kind === "duplicate message" ? [user("u0"), user("u0")] : [user("u0")]),
    })
    await history(app)
    await app.waitUntil(() => app.shows(view) && app.enabled(view))
    changed = true
    await app.press(view)
    await app.waitFor("id:schedule-history-error")
    await app.keyboard.press("escape")
    original(app)
  })
}

test("a dismissed history lookup may not navigate after the requested session is returned", async () => {
  const endpoint = api + "sessions/two"
  const app = await start({ [endpoint]: { ...detail(second), delay: 550 } })
  await choose(app)
  await app.waitUntil(() => app.requests().some(request => request.url === endpoint))
  await app.keyboard.press("escape")
  await app.wait(730)
  original(app)
})

test("ambiguous schedule records, missing sessions and invalid targets never offer navigation", async () => {
  const app = await start({ [path]: records([
    run, { ...run, run_id: "duplicate" }, { ...run, run_id: "absent", session_id: null },
    { ...run, run_id: "invalid", session_id: "../other" }, { ...run, run_id: "broken", task_message_id: 4 },
  ]) })
  await history(app)
  await app.waitFor("id:schedule-record-broken")
  for (const id of ["old", "duplicate", "absent", "invalid", "broken"])
    expect(app.count("id:schedule-view-" + id)).toBe(0)
  await app.keyboard.press("escape")
  original(app)
})

test("the conversation command requires a real scheduled owner root", async () => {
  const app = await start({ [api + "sessions/one"]: detail(root) })
  await app.waitFor("text:Reply current")
  await app.press("id:more-chat")
  expect(app.count(menu)).toBe(0)
  expect(app.requests().some(r => r.url === path)).toBe(false)
})
