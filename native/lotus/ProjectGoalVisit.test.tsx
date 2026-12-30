import { expect, test, type App } from "nsh/test"
import { api, bootstrap, endpoint, goal, goalSession, manager, now, preview, project, snapshot, write, type Network } from "./ProjectGoalFixture"
import { supervisorId } from "./ProjectService"

const inbox = api + "personal/project-reports", status = inbox + "/status"
const report = { id: "one", project_id: project.id, goal_id: "objective", kind: "progress", created_at: now,
  text: "仅本次访问可见的报告", read: false }
const initial = { revision: "inbox-A", reports: [report] }
const reviewed = { revision: "inbox-B", reports: [{ ...report, read: true }] }
const denied = "text:你已无权查看此内容。"
const posts = (app: App) => app.requests().filter(r => r.method === "POST")
const reads = (app: App, url: string) => app.requests().filter(r => r.url === url && r.method === "GET").length
const start = (id: string, extra: Network = {}) => preview({
  [status]: { body: { unread: 9 } },
  [inbox]: { body: initial },
  ["http://127.0.0.1:19368/api/v1/bootstrap"]: { body: bootstrap },
  ...extra,
}, 1180, id, "zh-CN", "./ProjectPlanLoginFixture.tsx")

function hold(body: unknown) {
  let release!: () => void
  const ready = new Promise<void>(resolve => { release = resolve })
  return { release, reply: async () => { await ready; return { body } } }
}
async function replace(app: App) {
  await app.keyboard.press("mod+j")
  await app.waitFor("id:new-login")
}
async function openGoals(app: App) {
  await app.waitFor("id:open-goals")
  await app.press("id:open-goals")
}
async function openInbox(app: App) {
  await app.waitFor("id:unread-count")
  await app.press("id:open-inbox")
}

for (const action of ["read", "ack", "pause"]) {
  test("a new login discards an ordinary goal " + action + " response", async () => {
    const before = { ...snapshot(goal()), reports: [report] }
    const after = { ...snapshot(goal(action === "pause" ? "paused" : "active")), ...reviewed }
    const pending = hold(action === "read" ? before : after)
    const app = await start(manager, {
      [endpoint]: action === "read" ? pending.reply : { body: before },
      [write]: pending.reply,
    })
    try {
      await openGoals(app)
      if (action === "read") await app.waitUntil(() => reads(app, endpoint) === 1)
      else {
        const control = action === "ack" ? "id:report-ack-one" : "id:goal-pause"
        await app.waitFor(control)
        await app.press(control)
        await app.waitUntil(() => posts(app).length === 1)
      }
      await replace(app)
    } finally { pending.release() }
    await app.waitUntil(() => !!(app.count("id:goal-notice") || (action === "read" && app.count("id:goal-objective"))))
    expect(app.count("id:goal-objective") + app.count("id:report-row-one") + app.count("text:已保存")).toBe(0)
    expect(app.count("text:" + project.name)).toBe(0)
    expect(app.count(denied)).toBe(1)
    expect(app.enabled("id:goal-close")).toBe(true)
    expect(reads(app, endpoint)).toBe(1)
    expect(posts(app).length).toBe(action === "read" ? 0 : 1)
  })
}

for (const action of ["read", "ack"]) {
  test("a new login discards an inbox " + action + " response and the unread count", async () => {
    const pending = hold(action === "read" ? initial : reviewed)
    const app = await start(supervisorId, {
      [inbox]: action === "read" ? pending.reply : { body: initial },
      ["POST " + inbox + "/actions"]: pending.reply,
    })
    try {
      await openInbox(app)
      if (action === "read") await app.waitUntil(() => reads(app, inbox) === 1)
      else {
        await app.waitFor("id:report-ack-one")
        await app.press("id:report-ack-one")
        await app.waitUntil(() => posts(app).length === 1)
      }
      await replace(app)
    } finally { pending.release() }
    await app.waitUntil(() => !!(app.count("id:reports-notice") || (action === "read" && app.count("id:report-row-one"))))
    expect(app.count("id:report-row-one") + app.count("id:unread-count") + app.count("text:已保存")).toBe(0)
    expect(app.count(denied)).toBe(1)
    expect(app.enabled("id:reports-close")).toBe(true)
    await app.press("id:reports-close")
    expect(app.count("id:open-inbox")).toBe(0)
    expect(reads(app, inbox) + reads(app, status)).toBe(2)
    expect(posts(app).length).toBe(action === "ack" ? 1 : 0)
  })
}

test("a late unread count is discarded and reconnect reads the new count", async () => {
  const pending = hold({ unread: 9 })
  let first = true
  const app = await start(supervisorId, { [status]: () => first ? pending.reply() : { body: { unread: 3 } } })
  try {
    await app.waitUntil(() => reads(app, status) === 1)
    await replace(app)
  } finally { pending.release() }
  await app.waitUntil(() => !!app.count("id:unread-count") || !app.count("id:open-inbox"))
  expect(app.count("id:open-inbox") + app.count("id:unread-count")).toBe(0)
  expect(reads(app, status)).toBe(1)
  first = false
  await app.press("id:reconnect")
  await app.waitFor("id:connect-finished")
  await app.waitFor("id:unread-count")
  expect(app.texts()).toContain("3")
  expect(reads(app, status)).toBe(2)
  expect(reads(app, inbox) + posts(app).length).toBe(0)
})

test("a new login behind a panel cannot silently resume report polling when the panel closes", async () => {
  const app = await start(supervisorId)
  await app.waitFor("id:unread-count")
  await app.press("id:toggle-panel")
  expect(app.count("id:open-inbox")).toBe(0)
  await replace(app)
  await app.press("id:toggle-panel")
  expect(app.count("id:open-inbox") + app.count("id:unread-count")).toBe(0)
  expect(reads(app, status)).toBe(1)
  expect(posts(app)).toEqual([])
})

test("a new login cannot adopt the prior report permission after a failed reconnect", async () => {
  const list = api + "sessions?kind=root&limit=60&offset=0"
  let fail = false
  const app = await start(supervisorId, {
    [list]: () => fail ? { status: 503 } : { body: { sessions: [goalSession(supervisorId)], total: 1 } },
  })
  await app.waitFor("id:unread-count")
  await replace(app)
  fail = true
  await app.press("id:reconnect")
  await app.waitFor("id:connect-finished")
  expect(reads(app, list)).toBe(2)
  expect(app.count("id:open-inbox") + app.count("id:unread-count")).toBe(0)
  expect(reads(app, status)).toBe(1)
  fail = false
  await app.press("id:reconnect")
  await app.waitFor("id:unread-count")
  expect(reads(app, status)).toBe(2)
  expect(posts(app)).toEqual([])
})

test("a new login inside a report's project clears the goal draft, title, count and back action", async () => {
  const app = await start(supervisorId)
  await openInbox(app)
  await app.waitFor("id:report-open-one")
  await app.press("id:report-open-one")
  await app.waitFor("id:goal-input")
  await app.type("id:goal-input", "先前的编辑")
  await replace(app)
  expect(app.count("id:goal-input") + app.count("text:" + project.name) + app.count("id:unread-count")).toBe(0)
  expect(app.count(denied)).toBe(1)
  expect(app.enabled("id:goal-back")).toBe(false)
  await app.press("id:goal-close")
  expect(app.count("id:open-inbox")).toBe(0)
  expect(reads(app, status) + reads(app, inbox) + reads(app, endpoint)).toBe(3)
  expect(posts(app)).toEqual([])
})

for (const reason of ["login", "revoked"]) {
  test("a hidden personal goal draft retires with its visit · " + reason, async () => {
    let revoked = false
    const app = await start(supervisorId, {
      [api + "bootstrap"]: () => revoked ? { status: 403 } : { body: bootstrap },
    })
    const edit = async () => {
      await openInbox(app)
      await app.waitFor("id:report-open-one")
      await app.press("id:report-open-one")
      await app.waitFor("id:goal-input")
    }
    await edit()
    await app.type("id:goal-input", "只属于原账号")
    await app.press("id:goal-close")
    await app.waitFor("id:unread-count")
    await app.press("id:sign-in-elsewhere")
    await app.waitFor("id:other-login")
    await edit()
    expect(app.value("id:goal-input")).toBe("只属于原账号")
    await app.press("id:goal-close")
    await app.waitFor("id:unread-count")
    if (reason === "login") await replace(app)
    else {
      revoked = true
      await openInbox(app)
      await app.waitFor(denied)
      await app.press("id:reports-close")
      revoked = false
    }
    expect(app.count("id:open-inbox")).toBe(0)
    await app.press("id:reconnect")
    await app.waitFor("id:connect-finished")
    await edit()
    expect(app.value("id:goal-input")).toBe("")
    expect(posts(app)).toEqual([])
  })
}

test("goal drafts ignore an unrelated login but cannot move to a new account after reconnect", async () => {
  const app = await start(manager)
  await openGoals(app)
  await app.waitFor("id:goal-input")
  await app.type("id:goal-input", "旧账号目标")
  await app.press("id:sign-in-elsewhere")
  await app.waitFor("id:other-login")
  expect(app.value("id:goal-input")).toBe("旧账号目标")
  await replace(app)
  expect(app.count("id:goal-input") + app.count("text:" + project.name)).toBe(0)
  expect(app.count(denied)).toBe(1)
  await app.press("id:goal-close")
  expect(app.count("id:open-goals")).toBe(0)
  expect(reads(app, endpoint)).toBe(1)
  await app.press("id:reconnect")
  await app.waitFor("id:connect-finished")
  await openGoals(app)
  await app.waitFor("id:goal-input")
  expect(app.value("id:goal-input")).toBe("")
  expect(reads(app, endpoint)).toBe(2)
  expect(posts(app)).toEqual([])
})
