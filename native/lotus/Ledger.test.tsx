import { open, test, expect, type OpenOptions } from "nsh/test"
import type { Alert, Item } from "../../src/lib/ledger/protocol"
import { readSnapshot } from "./ledger/Service"

const base = "http://127.0.0.1:19327"
const api = base + "/api/v1/"
const todos = api + "ledger/todos"
const summary = todos + "?summary=true"
const records = api + "ledger/records"
const globalPatch = "PATCH " + records + "/same?scope=global"
const projectPatch = "PATCH " + records + "/same?scope=project&project_key=lab"
const time = "2026-12-24T14:30:00.123456Z"
const patch = { result: "update", success: true }
const updated = "2026-12-24T14:30:01.200001Z"
const task: Item = {
  record: {
    id: "same", title: "Check delivery", status: "open", priority: "high", scope: "global",
    updated_at: time, time: { due_at: "2034-11-01T09:12:22.321Z", remind_at: ["2034-11-01T09:00:00.110Z"] },
  },
  body: "Notes", synced: true,
}
const pending: Item = {
  ...task,
  record: {
    ...task.record, title: "Read draft", scope: "project", project_key: "lab",
    source: { created_by: "extractor", excerpt: "Evidence", session_id: "origin" }, tags: ["suggested", "keep"],
  },
}
const alert: Alert = { id: "same", title: task.record.title, project_key: null, at: time, updated_at: updated }
const bootstrap = {
  schema_version: 1, api: { canonical_base_path: "/api/v1" }, server: { product: "bamboo" },
  auth: { policy: "open", password_enabled: false, device_auth_enabled: false, request_state: "local_bypass" },
  capabilities: ["ledger.todos.v1"],
}
const empty = { pending: 0, alerts: [], items: [] }
type Network = Exclude<NonNullable<OpenOptions["network"]>, string>
async function start(network: Network = {}, width = 1180, locale = "zh-CN") {
  const app = await open("./App.tsx", {
    platform: "macos", width, height: width < 800 ? 760 : 850,
    storage: { "lotus.backend": base, "lotus.preferences.v1": JSON.stringify({ locale }) },
    network: {
      [api + "bootstrap"]: { body: bootstrap },
      [api + "sessions?kind=root&limit=60&offset=0"]: {
        body: { sessions: [{ id: "origin", kind: "root", title: "Source chat", is_running: false }], total: 1 },
      },
      [api + "execute/defaults"]: { body: { provider: "local", model: "alpha" } },
      [base + "/v1/bamboo/provider-catalog"]: { body: {
        providers: [{ id: "local", display_name: "Test", enabled: true }],
        models: [{ reference: { provider: "local", model: "alpha" } }],
      } },
      [api + "projects"]: { body: { projects: [
        { id: "lab", name: "Lab", status: "active", revision: 1 },
        { id: "old", name: "Archive", status: "archived", revision: 2 },
      ] } },
      [summary]: { body: { ...empty, pending: 1 } },
      [todos]: { body: { ...empty, pending: 1, items: [task, pending] } },
      ...network,
    },
  })
  if (width < 768) {
    await app.waitFor("id:toggle-nav", { timeout: 9000 })
    await app.press("id:toggle-nav")
  }
  await app.waitFor("id:show-settings", { timeout: 9000 })
  return app
}

async function review(network: Network = {}, width = 1180) {
  const app = await start(network, width)
  await app.waitFor("id:ledger-count")
  expect(app.requests().filter((r) => r.url.includes("/ledger/")).map((r) => r.url)).toEqual([summary])
  await app.press("id:open-ledger")
  await app.waitFor("id:ledger-item-lab-same")
  await app.press("id:ledger-item-lab-same")
  await app.waitFor("id:ledger-title")
  expect(app.value("id:ledger-title")).toBe("Read draft")
  return app
}

for (const [mode, data] of [
  ["legacy", { ...bootstrap, capabilities: [] }],
  ["guest", { ...bootstrap, auth: { ...bootstrap.auth, request_state: "unauthenticated" } }],
] as const) {
  test("Ledger never reads private summaries in " + mode + " mode", async () => {
    const app = await start({ [api + "bootstrap"]: { body: data } })
    await app.waitFor("text:Source chat")
    expect(app.count("id:open-ledger")).toBe(0)
    expect(app.requests().some((r) => r.url.includes("/ledger/"))).toBe(false)
  })
}

test("review a project suggestion, repair its reminder, finish and undo with the latest exact revision", async () => {
  const writes: object[] = []
  const revisions = [time, updated, "2026-12-24T14:31:00Z", "2026-12-24T14:32:00Z", "2026-12-24T14:33:00Z"]
  const app = await review({
    [projectPatch]: (req) => {
      const fields = JSON.parse(req.body!)
      writes.push(fields)
      return { body: {
        ...pending, ...patch, synced: writes.length > 1, record: {
          ...pending.record, tags: ["keep"], title: "Review report", status: fields.status ?? "open",
          updated_at: revisions[writes.length],
        },
      } }
    },
  })
  expect(app.texts().join("").includes("Evidence")).toBe(true)
  await app.clear("id:ledger-title")
  await app.type("id:ledger-title", "Review report")
  await app.press("id:ledger-save")
  await app.waitFor("id:ledger-unsynced")
  expect(writes).toEqual([{ confirm: true, title: "Review report", expected_updated_at: time }])
  await app.press("id:ledger-sync")
  await app.waitUntil(() => !app.shows("id:ledger-unsynced"))
  await app.press("id:ledger-finish")
  await app.waitFor("id:ledger-undo")
  await app.press("id:ledger-undo")
  await app.waitUntil(() => app.shows("id:ledger-finish") && writes.length === 4)
  expect(writes.slice(1)).toEqual([
    { expected_updated_at: updated },
    { expected_updated_at: revisions[2], status: "done" },
    { expected_updated_at: revisions[3], status: "open" },
  ])
  expect(app.requests().some((r) => r.method === "POST" || r.method === "DELETE")).toBe(false)
})

for (const failure of [409, 502, "wrong-scope"] as const) {
  test("a rejected or ambiguous " + failure + " keeps the editor and cannot submit twice", async () => {
    const app = await review({
      [projectPatch]: failure === "wrong-scope" ? { body: { ...task, ...patch, record: { ...task.record, updated_at: updated } } } : { status: failure, body: {} },
    })
    await app.type("id:ledger-body", " changed")
    await app.press("id:ledger-save")
    await app.waitFor("id:ledger-notice")
    expect(app.enabled("id:ledger-save")).toBe(false)
    expect(app.value("id:ledger-body")?.includes("changed")).toBe(true)
    await app.press("id:ledger-refresh")
    await app.waitFor("id:cancel")
    await app.press("id:cancel")
    expect(app.value("id:ledger-body")?.includes("changed")).toBe(true)
    expect(app.requests().filter((r) => r.method === "PATCH").length).toBe(1)
    expect(app.count("id:ledger-undo")).toBe(0)
  })
}

test("reject malformed, duplicate and ambiguous records before rendering", () => {
  for (const bad of [
    { ...empty, items: [task, task] },
    { ...empty, items: [{ ...task, record: { ...task.record, id: ".." } }] },
    { ...empty, items: [{ ...task, record: { ...task.record, updated_at: "" } }] },
    { ...empty, items: [{ ...task, record: { ...task.record, project_key: "other" } }] },
    { ...empty, alerts: [{ ...alert, at: "yesterday" }] },
  ]) {
    let failed = false
    try { readSnapshot(bad, false) } catch { failed = true }
    expect(failed).toBe(true)
  }
  expect(readSnapshot({ ...empty, items: [task, pending] }, false).items.length).toBe(2)
})

test("compact layout keeps scope, validates the local time and schedules a project reminder", async () => {
  let creation: Record<string, unknown> | undefined
  const app = await start({
    ["POST " + records]: (req) => {
      const body = JSON.parse(req.body!)
      creation = body
      return { body: { result: "create", success: true, synced: true, body: "", record: {
        ...body, status: "open", id: "new", updated_at: time,
        time: {
          due_at: body.due_at, reminder_lead_minutes: body.reminder_lead_minutes,
          remind_at: [new Date(Date.parse(body.due_at) - 3600000).toISOString()],
        },
      } } }
    },
  }, 430, "en-US")
  await app.waitFor("id:ledger-count")
  await app.press("id:open-ledger")
  await app.waitFor("id:ledger-item-lab-same")
  await app.press("id:ledger-new")
  await app.waitFor("id:ledger-title")
  expect(app.count("id:ledger-results")).toBe(0)
  await app.press("id:ledger-project")
  await app.waitFor("text:Lab")
  expect(app.count("text:Archive")).toBe(0)
  await app.press("text:Lab")
  await app.press("id:ledger-back")
  await app.waitFor("id:cancel")
  await app.press("id:cancel")
  await app.type("id:ledger-title", "Send invoice")
  await app.type("id:ledger-due", "2035-02-30 13:25")
  await app.press("id:ledger-save")
  await app.waitFor("id:ledger-notice")
  expect(creation).toBe(undefined)
  await app.clear("id:ledger-due")
  await app.type("id:ledger-due", "2035-02-20 13:25")
  await app.press("id:ledger-reminder")
  await app.waitFor("text:1 hour before")
  await app.press("text:1 hour before")
  await app.press("id:ledger-save")
  await app.waitFor("id:ledger-finish")
  expect(creation).toEqual({
    kind: "todo", scope: "project", project_key: "lab", title: "Send invoice", priority: "medium",
    due_at: new Date("2035-02-20T13:25").toISOString(), reminder_lead_minutes: 60,
  })
  await app.press("id:ledger-back")
  await app.waitFor("id:ledger-item-lab-new")
})

for (const done of [false, true]) {
  test("home reminder " + (done ? "finish" : "snooze") + " uses the alert revision then reads the result once", async () => {
    const saved = { ...task, ...patch, record: {
      ...task.record, status: done ? "done" : "open", updated_at: "2026-12-24T14:30:01.200002Z",
      time: { remind_at: ["2026-12-24T14:40:00Z"] },
    } }
    const app = await start({
      [summary]: { body: { ...empty, alerts: [alert] } },
      [globalPatch]: { body: saved },
      [todos]: { body: { ...empty, items: [pending, saved] } },
    })
    await app.waitFor("id:ledger-alert")
    await app.press(done ? "id:ledger-alert-finish" : "id:ledger-snooze")
    await app.waitFor(done ? "id:ledger-reopen" : "id:ledger-finish")
    expect(app.value("id:ledger-title")).toBe(task.record.title)
    expect(app.count("id:ledger-alert")).toBe(0)
    const requests = app.requests().filter((r) => r.url.includes("/ledger/"))
    expect(requests.map((r) => r.method + " " + r.url)).toEqual(["GET " + summary, globalPatch, "GET " + todos])
    expect(JSON.parse(requests[1].body!)).toEqual({
      expected_updated_at: updated, ...(done ? { status: "done" } : { snooze_at: time }),
    })
  })
}

test("revoking owner access drops private drafts and alerts before any further navigation", async () => {
  const app = await review({ [projectPatch]: { status: 403, body: {} } })
  await app.press("id:ledger-save")
  await app.waitFor("id:show-settings")
  for (const name of ["open-ledger", "ledger-title", "ledger-count", "ledger-alert"])
    expect(app.count("id:" + name)).toBe(0)
  expect(app.texts().some((s) => s.includes("Evidence"))).toBe(false)
  expect(app.requests().filter((r) => r.method === "PATCH")).toHaveLength(1)
})

test("discarding a conflict reloads the exact selected item, even with overlapping ids", async () => {
  let reads = 0
  const changed = { ...pending, body: "From elsewhere" }
  const app = await review({
    [todos]: () => ({ body: { ...empty, pending: 1, items: [task, ++reads === 1 ? pending : changed] } }),
    [projectPatch]: { status: 409, body: {} },
  })
  await app.type("id:ledger-body", " pending")
  await app.press("id:ledger-save")
  await app.waitFor("id:ledger-notice")
  await app.press("id:ledger-refresh")
  await app.waitFor("id:confirm")
  await app.press("id:confirm")
  await app.waitUntil(() => app.shows("id:ledger-body") && app.value("id:ledger-body") === changed.body)
  expect(app.enabled("id:ledger-save")).toBe(true)
  expect(reads).toBe(2)
})

for (const creating of [false, true]) {
  test("a failed owner check allows an explicit retry of a ledger " + (creating ? "creation" : "edit"), async () => {
    let verify = false, checks = 0
    const app = await review({
      [api + "bootstrap"]: () => verify && ++checks === 1 ? { status: 503 } : { body: bootstrap },
      [creating ? "POST " + records : projectPatch]: req => {
        const fields = JSON.parse(req.body!)
        return { body: {
          ...patch, result: creating ? "create" : "update", synced: true, body: fields.body,
          record: { ...(creating ? { id: "new", status: "open", scope: fields.scope, priority: fields.priority } : pending.record),
            tags: [], title: fields.title, updated_at: updated },
        } }
      },
    })
    if (creating) await app.press("id:ledger-new")
    await app.clear("id:ledger-title")
    await app.type("id:ledger-title", "Review report")
    await app.clear("id:ledger-body")
    await app.type("id:ledger-body", "My notes")
    verify = true
    const writes = () => app.requests().filter(r => r.method !== "GET")
    await app.press("id:ledger-save")
    await app.waitFor("id:ledger-notice")
    expect(writes().length).toBe(0)
    expect(checks).toBe(1)
    expect(app.value("id:ledger-title")).toBe("Review report")
    expect(app.value("id:ledger-body")).toBe("My notes")
    expect(app.enabled("id:ledger-save")).toBe(true)
    expect(app.texts().some(text => text.includes("未提交"))).toBe(true)
    await app.press("id:ledger-save")
    await app.waitFor("id:ledger-finish")
    expect(checks).toBe(2)
    expect(writes().length).toBe(1)
    const sent = JSON.parse(writes()[0].body!)
    expect([sent.title, sent.body, sent.expected_updated_at]).toEqual(["Review report", "My notes", creating ? undefined : time])
  })
}

test("a bootstrap denial on save closes the private panel without dispatching a mutation", async () => {
  let revoked = false
  const app = await review({
    [api + "bootstrap"]: () => revoked ? { status: 401, body: {} } : { body: bootstrap },
  })
  revoked = true
  await app.press("id:ledger-save")
  await app.waitUntil(() => app.shows("id:show-settings") || app.shows("id:ledger-notice"))
  expect(app.count("id:ledger-title")).toBe(0)
  expect(app.count("id:open-ledger")).toBe(0)
  expect(app.requests().filter((r) => r.method === "PATCH").length).toBe(0)
})

for (const mode of ["stale", "body", "alarm", "unconfirmed"] as const) {
  test("a 200 with " + mode + " mismatch cannot replace the unsaved edit", async () => {
    const app = await review({
      [projectPatch]: (req) => ({ body: {
        ...pending,
        ...(mode === "unconfirmed" ? {} : patch),
        body: mode === "body" ? pending.body : JSON.parse(req.body!).body,
        record: {
          ...pending.record, tags: [], updated_at: mode === "stale" ? time.replace("Z", "000+00:00") : updated,
          time: mode === "alarm" ? pending.record.time : { due_at: pending.record.time!.due_at },
        },
      } }),
    })
    await app.type("id:ledger-body", " changed")
    await app.press("id:ledger-remove-alarm-0")
    await app.press("id:ledger-save")
    await app.waitFor("id:ledger-notice")
    expect(app.enabled("id:ledger-save")).toBe(false)
    expect(app.value("id:ledger-body")?.includes("changed")).toBe(true)
    expect(app.count("id:ledger-ignore")).toBe(1)
    expect(app.count("id:ledger-alarm-0")).toBe(0)
    expect(app.requests().filter((r) => r.method === "PATCH").length).toBe(1)
  })
}
