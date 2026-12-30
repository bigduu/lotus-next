import { expect, test, type App } from "nsh/test"
import { api, bootstrap, goalSession, now, preview, type Network } from "./ProjectGoalFixture"
import { supervisorId } from "./ProjectService"

const sessions = api + "sessions?kind=root&limit=60&offset=0"
const meta = api + "sessions/" + supervisorId
const ledger = api + "ledger/todos"
const followups = api + "personal/followups"
const supervisor = { ...goalSession(supervisorId), title: "Supervisor", root_tool_authority_revision: 7 }
const task = {
  id: "one", title: "Suggested", status: "open", priority: "medium", scope: "project", project_key: "alpha",
  source: { created_by: "extractor" }, tags: ["suggested"], updated_at: now,
}
const reminder = { id: "one", project_key: "alpha", title: "Reminder", at: now, updated_at: now }
const empty = { revision: "r0", paused: false, settings: null, next_brief_at: null, watches: [], reports: [] }
const held = { "x-defer": "1" }
type Area = "ledger" | "followups"
const control = {
  ledger: { field: "id:ledger-title", save: "id:ledger-save", success: "id:ledger-finish" },
  followups: { field: "id:follow-goal", save: "id:follow-start", success: "id:follow-pause-new" },
}

function start(more: Network = {}, id = supervisorId, entry = "./PersonalLoginFixture.tsx") {
  const writes: { second: boolean; text: string }[] = []
  let checking = false, receipt = false
  const second = (headers: HeadersInit) => new Headers(headers).get("authorization") === "Bearer synthetic-b"
  function admission(headers: HeadersInit) {
    return { ...bootstrap, auth: {
      ...bootstrap.auth, policy: "credential_required", device_auth_enabled: true,
      request_state: second(headers) ? "authenticated" : "local_bypass",
    }, capabilities: ["ledger.todos.v1", "supervisor.personal_ledger.v1", "supervisor.personal_followups.v1"] }
  }
  const open = preview({
    [api + "bootstrap"]: req => {
      const defer = checking
      checking = false
      return { headers: defer ? held : undefined, body: admission(req.headers) }
    },
    ["http://127.0.0.1:19368/api/v1/bootstrap"]: req => ({ body: admission(req.headers) }),
    [meta]: { body: { session: supervisor } },
    [sessions]: { body: { sessions: [supervisor], total: 1 } },
    [ledger + "?summary=true"]: { body: { pending: 1, alerts: [reminder], items: [] } },
    [ledger]: { body: { pending: 1, alerts: [], items: [{ record: task, body: "", synced: true }] } },
    ["PATCH " + api + "ledger/records/one?scope=project&project_key=alpha"]: req => {
      const { title } = JSON.parse(req.body!)
      writes.push({ second: second(req.headers), text: title })
      return { headers: receipt ? held : undefined, body: {
        result: "update", success: true, body: "", synced: true,
        record: { ...task, tags: [], updated_at: "2026-12-19T13:00:00Z", title },
      } }
    },
    [followups + "/status"]: { body: { active: 0, unread: 0, proposed: 1, paused: false } },
    [followups]: { body: empty },
    ["POST " + followups + "/actions"]: req => {
      const { goal, source, language, timezone } = JSON.parse(req.body!)
      writes.push({ second: second(req.headers), text: goal })
      return { headers: receipt ? held : undefined, body: {
        ...empty, revision: "r1", settings: { language, timezone, morning: null, evening: null, quiet_from: null, quiet_until: null },
        watches: [{ id: "new", goal, source, status: "active", reason: "waiting",
          last_check_at: null, next_check_at: null, expires_at: null }],
      } }
    },
    ...more,
  }, 1180, id, "zh-CN", entry)
  return { open, writes, holdOwner: () => { checking = true }, holdReceipt: () => { receipt = true } }
}

async function edit(app: App, area: Area, text: string) {
  const { field, save } = control[area]
  const link = "id:open-" + area
  await app.waitFor(link)
  await app.press(link)
  if (area === "ledger") {
    await app.waitFor("id:ledger-item-alpha-one")
    await app.press("id:ledger-item-alpha-one")
  }
  await app.waitFor(field)
  await app.clear(field)
  await app.type(field, text)
  await app.waitUntil(() => app.enabled(save))
}
async function replace(app: App) {
  await app.press("id:replace-login")
  await app.waitFor("text:new-login")
}
async function release(app: App) {
  await app.press("id:release")
  await app.waitFor("text:released")
}
function revoked(app: App) {
  for (const name of ["ledger-page", "follow-page", "ledger-alert", "open-ledger", "open-followups", "personal-actions"]) {
    expect(app.shows("id:" + name)).toBe(false)
  }
}

for (const area of ["ledger", "followups"] as const) {
  for (const phase of ["before", "checking"] as const) {
    test(area + " cannot submit an edit after replacement login · " + phase, async () => {
      const scenario = start()
      const app = await scenario.open
      await edit(app, area, "Private A note")
      const { save } = control[area]
      if (phase === "checking") {
        scenario.holdOwner()
        await app.press(save)
        await app.waitFor("text:held")
      }
      await replace(app)
      if (phase === "checking") await release(app)
      else if (app.shows(save) && app.enabled(save)) await app.press(save)
      expect(scenario.writes).toEqual([])
      revoked(app)
      await app.press("id:undo-login")
      revoked(app)
    })
  }

  test(area + " rejects a late receipt after reconnecting the same host", async () => {
    const scenario = start()
    const app = await scenario.open
    await edit(app, area, "Private A note")
    scenario.holdReceipt()
    await app.press(control[area].save)
    await app.waitFor("text:held")
    await replace(app)
    revoked(app)
    await app.press("id:reconnect")
    await app.waitFor("text:reconnected")
    await edit(app, area, "New B edit")
    await release(app)
    expect(app.value(control[area].field)).toBe("New B edit")
    expect(app.enabled(control[area].save)).toBe(true)
    expect(scenario.writes).toEqual([{ second: false, text: "Private A note" }])
  })

  test(area + " accepts a verified reconnect and ignores a different host login", async () => {
    const scenario = start()
    const app = await scenario.open
    await app.waitFor("id:personal-actions")
    await replace(app)
    await app.press("id:reconnect")
    await app.waitFor("text:reconnected")
    await edit(app, area, "New B edit")
    await app.press("id:other-host")
    await app.waitFor("text:other-login")
    await app.press(control[area].save)
    await app.waitFor(control[area].success)
    expect(scenario.writes).toEqual([{ second: true, text: "New B edit" }])
  })
}

test("late off-page supervisor metadata cannot authorize followup discovery for another login", async () => {
  const scenario = start({
    [sessions]: { body: { sessions: [goalSession("one")], total: 2 } },
    [meta]: { headers: held, body: { session: supervisor } },
  }, "one")
  const app = await scenario.open
  await app.waitFor("text:held")
  await replace(app)
  await release(app)
  expect(app.requests().filter(r => r.url.startsWith(followups))).toEqual([])
  revoked(app)
})

test("same-host login retires the assistant, summaries and reminder controls until a new owner read", async () => {
  const app = await start().open
  for (const id of ["personal-actions", "ledger-alert", "ledger-count", "follow-count"]) await app.waitFor("id:" + id)
  await replace(app)
  revoked(app)
  await app.press("id:undo-login")
  revoked(app)
})

test("a same-host login closes an open personal menu", async () => {
  const app = await start().open
  await app.waitFor("id:personal-actions")
  await app.press("id:personal-actions")
  await app.waitFor("id:personal-dialog")
  await app.keyboard.press("mod+j")
  await app.waitFor("text:new-login")
  expect(app.shows("id:personal-dialog")).toBe(false)
  revoked(app)
})

test("a failed reconnect cannot replay the previous login's capabilities", async () => {
  let fail = false
  const app = await start({
    [sessions]: () => fail ? { status: 503 } : { body: { sessions: [supervisor], total: 1 } },
  }).open
  const counts = () => [ledger + "?summary=true", followups + "/status"]
    .map(url => app.requests().filter(r => r.url === url).length)
  await app.waitFor("id:ledger-count")
  await app.waitFor("id:follow-count")
  await replace(app)
  fail = true
  await app.press("id:reconnect")
  await app.waitFor("text:reconnected")
  revoked(app)
  expect(counts()).toEqual([1, 1])
  fail = false
  await app.press("id:reconnect")
  await app.waitFor("id:ledger-count")
  await app.waitFor("id:follow-count")
  expect(counts()).toEqual([2, 2])
})

test("a late off-page identity enables discovery only once for the original login", async () => {
  const app = await start({
    [sessions]: { body: { sessions: [goalSession("one")], total: 2 } },
    [meta]: { headers: held, body: { session: supervisor } },
  }, "one").open
  await app.waitFor("text:held")
  expect(app.shows("id:open-followups")).toBe(false)
  await release(app)
  await app.waitFor("id:follow-count")
  expect(app.requests().filter(r => r.url.startsWith(followups)).map(r => r.url)).toEqual([followups + "/status"])
})

for (const status of [200, 503]) {
  test("a background turn moves the supervisor off page one without losing an edit · " + status, async () => {
    const rows = Array.from({ length: 59 }, (_, i) => goalSession(i ? "row" + i : "one"))
    let pages = 0, lookups = 0
    const app = await start({
      [sessions]: () => ({ body: ++pages === 1
        ? { sessions: [...rows, supervisor], total: 60 }
        : { sessions: [goalSession("newest"), ...rows], total: 61 } }),
      [meta]: () => { lookups++; return { status, body: { session: supervisor } } },
    }, "one", "./PersonalStreamFixture.tsx").open
    await edit(app, "followups", "Keep first page input")
    expect(pages).toBe(1)
    expect(lookups).toBe(0)
    await app.keyboard.press("mod+j")
    await app.waitUntil(() => lookups > 0)
    expect(app.shows("id:follow-page")).toBe(true)
    if (status === 503) await app.waitFor("id:follow-notice")
    expect(app.value(control.followups.field)).toBe("Keep first page input")
    expect(app.enabled(control.followups.save)).toBe(status === 200)
    expect(pages).toBe(2)
    expect(lookups).toBe(1)
    expect(app.requests().every(r => r.method === "GET")).toBe(true)
  })
}

type Lookup = number | "held" | "changed"
async function offPageEdit(phase: "editing" | "checking" | "posted" = "editing", result = 503) {
  let reads = 0
  let status: Lookup = 200
  const scenario = start({
    [sessions]: { body: { sessions: [goalSession("one")], total: 2 } },
    ...phase === "posted" ? { ["POST " + followups + "/actions"]: { headers: held, status: result } } : {},
    [meta]: () => {
      reads++
      if (status === "changed") return { body: { session: { ...supervisor, created_at: "2026-12-22T18:00:00Z" } } }
      if (status === "held") return { headers: held, body: { session: supervisor } }
      return { status, body: { session: supervisor } }
    },
  }, "one")
  const app = await scenario.open
  await edit(app, "followups", "Keep this input")
  if (phase !== "editing") {
    if (phase === "checking") scenario.holdOwner()
    await app.press(control.followups.save)
    await app.waitFor("text:held")
  }
  status = 503
  await app.press("id:refresh-sessions")
  await app.waitUntil(() => reads === 2 && (!app.shows("id:follow-page") ||
    app.texts().some(t => t.includes("重新核实"))))
  expect(app.value(control.followups.field)).toBe("Keep this input")
  expect(app.enabled(control.followups.save)).toBe(false)
  const retry = async (next: Lookup) => {
    status = next
    const previous = reads
    await app.press("id:follow-reload")
    await app.waitUntil(() => reads > previous)
  }
  return { ...scenario, app, retry }
}

for (const phase of ["editing", "checking"] as const) {
  test("a temporary off-page lookup failure freezes the editor without submitting · " + phase, async () => {
    const { app, writes, retry } = await offPageEdit(phase)
    if (phase === "checking") await release(app)
    await app.waitUntil(() => app.enabled("id:follow-reload"))
    await retry(503)
    await app.waitUntil(() => app.enabled("id:follow-reload"))
    expect(app.enabled(control.followups.save)).toBe(false)
    await retry(200)
    await app.waitUntil(() => app.enabled(control.followups.save))
    expect(app.value(control.followups.field)).toBe("Keep this input")
    expect(app.requests().filter(r => r.url === followups).length).toBe(1)
    expect(writes).toEqual([])
    await app.press(control.followups.save)
    await app.waitFor(control.followups.success)
    expect(writes).toEqual([{ second: false, text: "Keep this input" }])
  })
}

test("an off-page interruption does not hide an unconfirmed write or replay it on refresh", async () => {
  const { app, retry } = await offPageEdit("posted")
  const posts = () => app.requests().filter(r => r.method === "POST" && r.url === followups + "/actions").length
  await release(app)
  await app.waitFor("id:follow-retry")
  expect(posts()).toBe(1)
  expect(app.shows(control.followups.save)).toBe(false)
  expect(app.texts().some(t => t.includes("无法确认是否已保存"))).toBe(true)
  await retry(200)
  await app.waitUntil(() => app.enabled("id:follow-reload"))
  await app.press("id:follow-retry")
  await app.waitFor(control.followups.field)
  expect(app.value(control.followups.field)).toBe("")
  expect(posts()).toBe(1)
})

for (const result of [403, 409]) {
  test("an interrupted rejection survives one verified readback only · " + result, async () => {
    const { app, retry } = await offPageEdit("posted", result)
    const reads = () => app.requests().filter(r => r.url === followups).length
    await release(app)
    await app.waitFor("id:follow-retry")
    await retry(200)
    await app.waitUntil(() => app.enabled("id:follow-reload"))
    expect(reads()).toBe(1)
    await app.press("id:follow-retry")
    await app.waitFor(control.followups.field)
    expect(reads()).toBe(2)
    expect(app.texts().some(t => t.includes(result === 403 ? "这次操作未获允许" : "保存前状态已变化"))).toBe(true)
    await app.press("id:follow-reload")
    await app.waitUntil(() => reads() === 3 && app.shows(control.followups.field))
    expect(app.shows("id:follow-notice")).toBe(false)
    expect(app.requests().filter(r => r.method === "POST").length).toBe(1)
  })
}

for (const exit of ["close", "login"]) {
  test("an interrupted rejection belongs to the original open page only · " + exit, async () => {
    const { app, retry } = await offPageEdit("posted", 409)
    await release(app)
    await app.waitFor("id:follow-retry")
    await retry(200)
    await app.waitUntil(() => app.enabled("id:follow-reload"))
    if (exit === "login") {
      await replace(app)
      revoked(app)
      await app.press("id:reconnect")
    } else await app.press("id:follow-close")
    await app.waitFor("id:open-followups")
    await app.press("id:open-followups")
    await app.waitFor(control.followups.field)
    expect(app.shows("id:follow-notice")).toBe(false)
    expect(app.value(control.followups.field)).toBe("")
    expect(app.requests().filter(r => r.method === "POST").length).toBe(1)
  })
}

for (const status of [401, 403, 404, "changed", "held"] as const) {
  test("an off-page edit does not survive a confirmed identity change or denial · " + status, async () => {
    const { app, writes, retry } = await offPageEdit()
    await retry(status)
    if (status === "held") {
      await app.waitFor("text:held")
      await replace(app)
      await release(app)
      revoked(app)
    }
    await app.waitUntil(() => !app.shows("id:follow-page"))
    expect(app.shows(control.followups.field)).toBe(false)
    expect(writes).toEqual([])
  })
}
