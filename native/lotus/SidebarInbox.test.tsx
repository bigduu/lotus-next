import { expect, open, test, type App } from "nsh/test"

const key = "lotus.session.read.v1"
const created = "2026-12-12T00:00:00.000000001Z"
const done = "2026-12-12T00:00:01.000000001Z"
const newer = "2026-12-12T00:00:01.000000002Z"
const busy = { is_running: true, activity: "running" }
const scheduled = { created_by_schedule_id: "daily" }
const failed = { ...scheduled, last_run_status: "error" }
function row(id: string, details = {}) {
  return {
    id, title: "run", kind: "root", root_session_id: id, parent_session_id: null, project_id: "p",
    pinned: false, created_at: created, last_activity_at: done, updated_at: done, message_count: 2,
    activity: "terminal", is_running: false, has_pending_question: false, last_run_status: "completed", ...details,
  }
}
async function start(pages: unknown[][], storage = {}, options = {}) {
  const a = await open("./SidebarInboxFixture.tsx", {
    width: 800, height: 860, platform: "macos", storage,
    host: { params: { pages: JSON.stringify(pages), ...options } },
  })
  await a.waitFor("text:page 0")
  return a
}
function rows(a: App, ids: string[], present: boolean) {
  for (const id of ids) expect(a.count("id:session-" + id)).toBe(present ? 1 : 0)
}
const saved = (a: App): { resource: string; actor: string; value: { pending: boolean; count: number } }[] =>
  JSON.parse(a.storage()[key] || "[]")
const read = (a: App) => saved(a).filter(r => !r.value.pending).map(r => r.resource).sort()
const mark = "id:mark-completed-read"

test("schedule groups use actual project and schedule identity, with the most recent occurrence on top", async () => {
  const a = await start([[
    row("old", scheduled), row("new", { ...scheduled, created_at: done }), row("other", { ...scheduled, project_id: "q" }),
    row("other-task", { created_by_schedule_id: "another" }), row("personal", { ...scheduled, project_id: null }),
    row("personal-new", { ...scheduled, project_id: null, created_at: done }),
    row("unverified", { ...scheduled, project_id: undefined }), row("no-birth", { ...scheduled, created_at: null }),
    row("child", { ...scheduled, parent_session_id: "new" }), row("bad", { created_by_schedule_id: " daily" }),
  ]])
  rows(a, ["new", "other", "other-task", "personal-new", "unverified", "no-birth", "child", "bad"], true)
  rows(a, ["old", "personal"], false)
  await a.press("id:schedule-group-new")
  rows(a, ["old"], true)
  rows(a, ["personal"], false)
  expect(a.shows("text:selected selected")).toBe(true)
  await a.press("id:session-old")
  expect(a.shows("text:selected old")).toBe(true)
  expect(a.requests()).toEqual([])
})

test("pin, active selection, pending questions, live work, search and bulk actions never disappear behind a group", async () => {
  const a = await start([[
    row("old", scheduled), row("pin", { ...scheduled, pinned: true }), row("selected", scheduled),
    row("running", { ...scheduled, ...busy }), row("waiting", { ...scheduled, activity: "waiting_children" }),
    row("question", { ...scheduled, activity: "waiting_user", has_pending_question: true }),
    row("approval", { ...scheduled, plan_mode: { status: "awaiting_approval" } }),
    row("new", { ...scheduled, created_at: done }),
  ]])
  rows(a, ["pin", "selected", "running", "waiting", "question", "approval"], true)
  rows(a, ["old"], false)
  await a.press("id:search")
  rows(a, ["old", "new"], true)
  await a.press("id:search")
  await a.press("id:select-sessions")
  expect(a.shows("id:select-session-old")).toBe(true)
  expect(a.shows("id:select-session-new")).toBe(true)
  expect(a.shows(mark)).toBe(false)
})

test("an older scheduled failure stays actionable even after a newer success and includes hidden failures", async () => {
  const a = await start([[
    row("earlier", failed), row("latest", { ...scheduled, created_at: newer }),
    row("failure", { ...failed, last_run_status: "timeout", created_at: done }),
  ]])
  rows(a, ["failure"], true)
  rows(a, ["earlier"], false)
  await a.waitFor("text:标为已读 2")
  await a.press(mark)
  await a.waitUntil(() => !a.shows(mark))
  expect(read(a)).toEqual(["earlier", "failure"])
  rows(a, ["latest"], true)
  expect(a.shows("id:activity-unread")).toBe(false)
  expect(a.shows("text:selected selected")).toBe(true)
  expect(a.requests()).toEqual([])
})

test("one local action acknowledges only observed completions and never clears live, blocked or unobserved work", async () => {
  const complete = [
    row("first"), row("failed", { last_run_status: "failed" }), row("selected"), row("unseen"), row("still", busy),
    row("quiet", scheduled), row("q", { activity: "waiting_user" }), row("request", { has_pending_question: true }),
    row("review", { plan_mode: { status: "awaiting_approval" } }), row("shell", { activity: "waiting_bash" }),
    row("child", { activity: "waiting_children" }), row("new-id", { created_at: newer }),
    row("old", { activity: undefined }), row("no-clock", { last_activity_at: undefined }),
  ]
  const a = await start([complete.filter(r => r.id !== "unseen").map(r => row(r.id, busy)), complete])
  await a.waitUntil(() => saved(a).length === complete.length - 1)
  await a.press("id:next")
  await a.waitFor("text:标为已读 2")
  const count = a.requests().length
  await a.press(mark)
  await a.waitUntil(() => !a.shows(mark))
  expect(read(a)).toEqual(["failed", "first"])
  expect(a.requests().length).toBe(count)
  expect(a.shows("text:selected selected")).toBe(true)
  await a.press("id:activity-unread")
  rows(a, ["first", "failed", "quiet", "selected"], false)
  rows(a, ["unseen", "q", "request"], true)
})

test("a persisted acknowledgement survives restart without covering a newer failure in the same millisecond", async () => {
  const page = [row("failure", failed)]
  const a = await start([page])
  await a.waitFor(mark)
  await a.press(mark)
  await a.waitUntil(() => !a.shows(mark))
  const b = await start([page, [row("failure", { ...failed, last_activity_at: newer })]], a.storage())
  await b.press("id:next")
  await b.waitFor(mark)
  await b.press("id:next")
  await b.waitUntil(() => !b.shows(mark))
  expect(read(b)).toEqual(["failure"])
})

for (const profile of [false, true]) {
  test("a new " + (profile ? "managed profile" : "origin") + " cannot reuse another visit's pending markers or expanded groups", async () => {
    const grouped = [row("old", scheduled), row("latest", { ...scheduled, created_at: done })]
    const a = await start([[row("live", busy), ...grouped], [row("live"), ...grouped]], {}, { profile })
    await a.waitUntil(() => saved(a).some(r => r.resource === "live"))
    await a.press("id:schedule-group-latest")
    rows(a, ["old"], true)
    await a.press("id:next")
    await a.waitFor(mark)
    await a.press("id:switch")
    await a.waitUntil(() => !a.shows(mark))
    rows(a, ["old"], false)
  })
}

for (const [change, replacement] of Object.entries({
  "same millisecond": { last_activity_at: newer },
  "different birth": { created_at: newer },
  "new occurrence": { schedule_run_id: "r2" },
  "new project": { project_id: "q" },
  "new schedule": { created_by_schedule_id: "weekly" },
  "runtime resumption": busy,
  "pending review": { plan_mode: { status: "awaiting_approval" } },
  "pending question": { has_pending_question: true },
  "waiting for user": { activity: "waiting_user" },
})) {
  test("the local writer rechecks a late " + change + " before saving the batch", async () => {
    const first = row("one", { ...failed, schedule_run_id: "r1" })
    const a = await start([[first], [{ ...first, ...replacement }]], {}, { race: "list" })
    await a.waitFor(mark)
    await a.press("id:race")
    await a.waitFor("text:finished")
    expect(read(a)).toEqual([])
    // A newly arrived question refreshes the existing approvals list independently.
    expect(a.requests().every(r => change === "pending question" && r.method === "GET")).toBe(true)
  })
}

for (const profile of [false, true]) {
  test("a pending acknowledgement cannot follow a " + (profile ? "profile" : "host") + " switch", async () => {
    const a = await start([[row("one", failed)]], {}, { profile, race: "switch" })
    await a.waitFor(mark)
    await a.press("id:race")
    await a.waitFor("text:finished")
    expect(read(a)).toEqual([])
    await a.waitFor(mark)
  })
}

test("a newer local pending observation cannot be overwritten by an older sidebar", async () => {
  const latest = JSON.stringify([{ resource: "one", origin: "http://127.0.0.1:19321", actor: created,
    at: Date.now() - 1000, value: { pending: true, count: 0, at: 0, observed: newer } }])
  const a = await start([[row("one", failed)]], {}, { race: "parallel", newer: latest })
  await a.waitFor(mark)
  await a.press("id:race")
  await a.waitFor("text:finished")
  expect(a.storage()[key]).toBe(latest)
})

test("a new run id stays unread even if a failed task produced no messages or activity timestamp change", async () => {
  const page = (id: string) => [row("one", { ...failed, schedule_run_id: id, message_count: 0 })]
  const a = await start([page("r1"), page("r2")])
  await a.waitFor(mark)
  await a.press(mark)
  await a.waitUntil(() => !a.shows(mark))
  await a.press("id:next")
  expect(a.shows(mark)).toBe(true)
})

test("nonpersistent visits only acknowledge in memory, and a broken local store cannot pretend to save", async () => {
  const page = [row("one", failed)]
  const a = await start([page], {}, { persist: false })
  await a.waitFor(mark)
  await a.press(mark)
  await a.waitUntil(() => !a.shows(mark))
  expect(saved(a)).toEqual([])
  const b = await start([page], { [key]: "not valid JSON" })
  await b.waitFor(mark)
  await b.press(mark)
  await b.waitFor("text:已读状态未保存")
  expect(b.storage()[key]).toBe("not valid JSON")
  expect(b.shows(mark)).toBe(true)
})

test("a restored pending signal does not allow approval, stale or incomplete terminal summaries", async () => {
  const updates = [{ is_running: undefined }, { has_pending_question: undefined }, { running_child_count: 1 },
    { last_run_status: null }, { last_run_status: "unknown" }, { kind: "worker" }, { root_session_id: "other" },
    { created_by_schedule_id: " " }, { message_count: -1 }, { last_activity_at: created }, { last_activity_at: 2 },
    { plan_mode: { status: "awaiting_approval" } }, { has_pending_question: true }]
  const a = await start([updates.map((_, i) => row("s" + i, busy)), updates.map((change, i) => row("s" + i, change))])
  await a.waitUntil(() => saved(a).length === updates.length)
  await a.press("id:next")
  expect(a.shows(mark)).toBe(false)
  expect(read(a)).toEqual([])
})

test("an unobserved cancelled occurrence cannot inherit the previous occurrence's running marker", async () => {
  const event = (id: string) => row("one", { ...scheduled, schedule_run_id: id, last_run_status: "cancelled" })
  const a = await start([[{ ...event("r1"), ...busy }], [event("r2")], [event("r1")]])
  await a.waitUntil(() => saved(a).length === 1)
  await a.press("id:next")
  expect(a.shows(mark)).toBe(false)
  await a.press("id:next")
  expect(a.shows(mark)).toBe(true)
})

test("a successful scheduled run retires its observed shortcut even when a later run lacks a run ID", async () => {
  const a = await start([[row("one", { ...scheduled, ...busy })], [row("one", scheduled)],
    [row("one", { ...scheduled, last_run_status: "skipped" })]])
  await a.waitUntil(() => saved(a).length === 1)
  await a.press("id:next")
  expect(a.shows("id:activity-unread")).toBe(false)
  await a.press("id:next")
  expect(a.shows(mark)).toBe(false)
})

test("a newer scheduled conversation cannot fold away an open rename editor", async () => {
  const before = [row("first", scheduled), row("current", { ...scheduled, created_at: done })]
  const a = await start([before, [row("arrived", { ...scheduled, created_at: newer }), ...before]])
  await a.press("id:more-current")
  await a.waitFor("id:actions-current-rename")
  await a.press("id:actions-current-rename")
  await a.waitFor("id:rename")
  await a.clear("id:rename")
  await a.type("id:rename", "original draft")
  await a.keyboard.press("mod+j")
  await a.waitFor("text:page 1")
  expect(a.value("id:rename")).toBe("original draft")
  expect(a.shows("text:selected selected")).toBe(true)
  await a.keyboard.press("escape")
  await a.waitUntil(() => !a.shows("id:rename"))
  rows(a, ["arrived"], true)
  rows(a, ["current", "first"], false)
})

for (const locale of ["zh-CN", "en-US", "zh-TW", "fr-FR", "hi-IN", "ja-JP"]) {
  test("the minimum width sidebar fits the count and disclosure in " + locale, async () => {
    const a = await start([[row("old", failed), row("new", { ...failed, created_at: done })]], {
      "lotus.preferences.v1": JSON.stringify({ locale }),
    })
    await a.waitFor("text:" + locale)
    await a.waitFor(mark)
    for (const id of [mark, "id:schedule-group-new", "id:more-new"]) {
      const box = a.layout(id)!
      expect(!box.clipped && box.width > 20 && box.x >= 0 && box.x + box.width <= 208).toBe(true)
    }
  })
}
