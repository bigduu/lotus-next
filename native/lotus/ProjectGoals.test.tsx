import { expect, test, type App } from "nsh/test"
import { goalFields } from "./ProjectGoalController"
import { api, bootstrap, endpoint, evidence, goal, goalSession, preview, project, snapshot, write, type Network } from "./ProjectGoalFixture"

const trigger = "id:open-project-goals", compact = "id:chat-menu-project-goals"
const entered = "id:goal-dialog", send = "id:goal-start", manage = "id:goal-manage"
const writes = (app: App) => app.requests().filter((r) => r.method === "POST").map((r) => JSON.parse(r.body!))
async function start(network: Network = {}, width = 1180) {
  const app = await preview(network, width)
  if (width < 1160) {
    await app.waitFor("text:项目会话")
    await app.press("id:more-chat")
    await app.waitFor(compact)
    await app.press(compact)
  } else {
    await app.waitFor(trigger)
    expect(app.requests().some((r) => r.url === endpoint)).toBe(false)
    await app.press(trigger)
  }
  await app.waitFor(entered)
  return app
}

test("project goals validate unicode lengths and never widen an invalid ticket scope", () => {
  const valid = { objective: "🌱".repeat(500), acceptance: "x".repeat(1000), tickets: " a \r\nb" }
  expect(goalFields(valid)?.ticket_ids).toEqual(["a", "b"])
  for (const tickets of [" ", "a\na", "a\u0000b", "目".repeat(86), Array.from({ length: 13 }, (_, i) => String(i)).join("\n")])
    expect(goalFields({ ...valid, tickets })).toBe(undefined)
  expect(goalFields({ ...valid, objective: valid.objective + "x" })).toBe(undefined)
  expect(goalFields({ ...valid, acceptance: valid.acceptance + "x" })).toBe(undefined)
})

test("the manager opens a scoped goal with evidence and decisions from the compact menu", async () => {
  const app = await start({ [endpoint]: { body: snapshot(goal()) } }, 430)
  await app.waitFor("id:goal-objective")
  expect(app.count("id:goal-blocker")).toBe(1)
  expect(app.count("text:经理判断安装已完成")).toBe(1)
  expect(app.count("text:验证升级")).toBe(1)
  expect(app.accessibility("id:goal-progress")?.label).toBe("共 2 张工单，已验收 1 张")
  const dialog = app.layout(entered)!
  expect(dialog.x >= 0 && dialog.x + dialog.width <= 430).toBe(true)
  expect(writes(app)).toEqual([])
})

test("a manager claim on an empty board never becomes measured progress", async () => {
  const data = snapshot({ ...goal(), evidence: { ...evidence, ticket_count: 0, accepted_count: 0 },
    blocker: null, reason: "changes", next_check_at: null })
  const app = await start({ [endpoint]: { body: data } })
  await app.waitFor("id:goal-wait")
  expect(app.count("id:goal-progress")).toBe(0)
  expect(app.count("text:共 0 张工单，已验收 0 张")).toBe(1)
  expect(app.count("text:经理判断安装已完成")).toBe(1)
  expect(app.count("text:等待签名")).toBe(0)
})

const saved = "text:已保存"
const revision = "rev-B"
const started = (manage = false) => ({ ...snapshot({ ...goal(), mode: manage ? "manage" : "observe" }), revision })
async function draft(app: App) {
  await app.waitFor("id:goal-input")
  await app.type("id:goal-input", "准备发布")
  await app.type("id:goal-acceptance", "安装与升级")
  await app.type("id:goal-tickets", "desktop")
  await app.waitUntil(() => app.enabled(send))
}

test("project goal drafts survive reopening without carrying delegation", async () => {
  const app = await start({ [write]: { body: started() } })
  await draft(app)
  await app.press(manage)
  await app.press("id:goal-close")
  await app.waitUntil(() => !app.count(entered))
  await app.press(trigger)
  await app.waitFor("id:goal-input")
  expect(app.value("id:goal-input")).toBe("准备发布")
  expect(app.value("id:goal-acceptance")).toBe("安装与升级")
  expect(app.value("id:goal-tickets")).toBe("desktop")
  await app.waitFor("text:仅跟进进度")
  await app.press(send)
  await app.waitFor(saved)
  expect(writes(app)).toEqual([{ action: "start", objective: "准备发布", acceptance: "安装与升级",
    ticket_ids: ["desktop"], mode: "observe", language: "zh-CN", expected_revision: "rev-A" }])
})

test("approving management is explicit and single flight", async () => {
  const app = await start({
    [endpoint]: { body: snapshot({ ...goal("proposed"), language: "en" }) },
    [write]: { body: started(true), delay: 600 },
  })
  await app.waitFor(manage)
  await app.press(manage)
  await app.press(send)
  await app.waitUntil(() => writes(app).length === 1)
  expect(app.enabled("id:goal-close")).toBe(false)
  await app.waitFor(saved)
  expect(writes(app)).toEqual([{ action: "approve", id: "objective", mode: "manage",
    language: "zh-CN", expected_revision: "rev-A" }])
})

test("revoked dispatch requires pausing an active managed goal before restarting the project", async () => {
  const data = { ...snapshot({ ...goal(), mode: "manage" as const }), dispatch_enabled: false,
    activity: { paused: true, needs_resume: true, scan_enabled: true } }
  const paused = { ...data, revision, goal: { ...data.goal!, status: "paused" as const } }
  const app = await start({
    [endpoint]: { body: data },
    [write]: (r) => JSON.parse(r.body!).action === "pause" ? { body: paused } : {
      body: { ...paused, revision: "rev-C", activity: { ...paused.activity, paused: false, needs_resume: false } },
    },
  })
  await app.waitFor("id:goal-activity")
  expect(app.enabled("id:goal-activity")).toBe(false)
  await app.press("id:goal-pause")
  await app.waitUntil(() => app.enabled("id:goal-activity"))
  await app.press("id:goal-activity")
  await app.waitFor("id:goal-resume")
  expect(app.enabled("id:goal-resume")).toBe(false)
  expect(writes(app)).toEqual([
    { action: "pause", id: "objective", expected_revision: "rev-A" },
    { action: "resume_activity", expected_revision: revision },
  ])
})

for (const choice of ["stop", "complete"] as const)
  test("project goal " + choice + " needs separate confirmation and never changes a ticket", async () => {
    const app = await start({
      [endpoint]: { body: snapshot(goal("review")) },
      [write]: { body: { ...snapshot(goal(choice === "stop" ? "stopped" : "completed")), revision } },
    })
    const button = "id:goal-" + choice
    await app.waitFor(button)
    await app.press(button)
    await app.press("id:goal-cancel")
    expect(writes(app)).toEqual([])
    await app.press(button)
    await app.press("id:goal-confirm")
    await app.waitFor(saved)
    expect(writes(app)).toEqual([{ action: choice, id: "objective", expected_revision: "rev-A" }])
    expect(app.count(button)).toBe(0)
    expect(app.count("id:goal-new")).toBe(1)
  })

test("a non-manager, an archived project or a missing capability cannot read goals", async () => {
  for (const routes of [
    { [api + "projects/alpha"]: { body: { ...project, project_manager_session_id: "other" } } },
    { [api + "projects/alpha"]: { body: { ...project, status: "archived" } } },
    { [api + "bootstrap"]: { body: { ...bootstrap, capabilities: [] } } },
  ]) {
    const app = await preview(routes)
    await app.waitFor("text:项目会话")
    await app.press("id:more-chat")
    await app.waitFor("id:chat-menu-projects")
    expect(app.count(trigger) + app.count(compact)).toBe(0)
    expect(app.requests().filter((r) => r.url.includes("/goals")).length).toBe(0)
  }
})

test("a path change or owner capability loss revokes the open manager before writing", async () => {
  for (const revoked of ["workspace", "capability", "owner"]) {
    let changed = false
    const app = await start({
      [api + "projects/alpha"]: () => ({ body: changed && revoked === "workspace" ? { ...project, project_path: "/new" } : project }),
      [api + "bootstrap"]: () => changed && revoked === "owner" ? { status: 403 } :
        { body: changed && revoked === "capability" ? { ...bootstrap, capabilities: [] } : bootstrap },
    })
    await draft(app)
    changed = true
    await app.press(send)
    await app.waitFor("text:你已无权查看此内容。")
    expect(app.count("id:goal-input")).toBe(0)
    expect(writes(app)).toEqual([])
  }
})

test("renewal after a conflict reads the new revision and needs a second explicit action", async () => {
  let reads = 0, posts = 0
  const app = await start({
    [endpoint]: () => ({ body: { ...snapshot(goal("expired")), revision: ++reads === 1 ? "rev-A" : revision } }),
    [write]: () => ++posts === 1 ? { status: 409 } : { body: {
      ...snapshot({ ...goal(), blocker: null, expires_at: "2027-01-18T12:00:00Z", next_check_at: "2026-12-19T12:30:00Z" }),
      revision: "rev-C",
    } },
  })
  await app.waitFor("id:goal-resume")
  await app.press("id:goal-resume")
  await app.waitFor("text:保存前状态已变化。已刷新，请核对后再操作。没有自动重新提交。")
  expect(posts).toBe(1)
  expect(reads).toBe(2)
  await app.press("id:goal-resume")
  await app.waitFor(saved)
  expect(writes(app)).toEqual([
    { action: "resume", id: "objective", expected_revision: "rev-A" },
    { action: "resume", id: "objective", expected_revision: revision },
  ])
})

test("a redirect, lost reply or false receipt disables action without replay or a chat turn", async () => {
  const redirect = api + "foreign"
  for (const reply of [
    { status: 307, headers: { location: redirect } },
    { status: 503 }, { body: { ...started(), revision: "rev-A" } },
    { body: { ...started(), project_id: "elsewhere" } },
    { body: { ...started(), goal: goal("proposed") } }, { body: started(true) },
  ]) {
    const app = await start({ [write]: reply, [endpoint]: { body: snapshot(goal("proposed")) } })
    await app.waitFor(send)
    await app.press(send)
    await app.waitFor("text:无法确认是否已保存。请先刷新核对，避免重复操作。没有自动重新提交。")
    expect(app.count(send)).toBe(0)
    expect(app.requests().some((r) => r.url === redirect)).toBe(false)
    expect(writes(app)).toEqual([{ action: "approve", id: "objective", mode: "observe",
      language: "zh-CN", expected_revision: "rev-A" }])
    expect(app.requests().filter((r) => r.url === endpoint).length).toBe(1)
  }
})

test("an old read cannot replace the newly opened manager", async () => {
  let reads = 0
  const previous = { ...snapshot({ ...goal(), objective: "已过时" }), revision }
  const app = await start({ [endpoint]: () => ++reads === 1 ? { body: previous, delay: 1150 } : { body: snapshot(goal()) } })
  await app.waitUntil(() => reads === 1)
  await app.press("id:goal-close")
  await app.waitUntil(() => !app.count(entered))
  await app.press(trigger)
  await app.waitFor("text:准备发布")
  await app.wait(1200)
  expect(app.count("text:已过时")).toBe(0)
  expect(writes(app)).toEqual([])
})

test("Escape and backdrop respect pending consent, then each can dismiss and reopen", async () => {
  const app = await start({
    [endpoint]: { body: snapshot(goal("proposed")) },
    [write]: { body: started(), delay: 1750 },
  })
  const backdrop = () => app.press("id:goal-backdrop", { position: { x: 4, y: 4 } })
  await app.waitFor(send)
  await app.press(send)
  await app.waitUntil(() => writes(app).length === 1)
  await app.keyboard.press("escape")
  expect(app.count(entered)).toBe(1)
  await backdrop()
  await app.waitFor(saved)
  expect(writes(app).length).toBe(1)
  await app.keyboard.press("escape")
  await app.waitUntil(() => !app.count(entered))
  await app.press(trigger)
  await app.waitFor(send)
  await backdrop()
  await app.waitUntil(() => !app.count(entered))
  await app.press(trigger)
  await app.waitFor(send)
})

for (const action of ["approve", "resume"] as const) {
  test("goal consent rejects a replacement scope in the " + action + " receipt", async () => {
    const previous = goal(action === "approve" ? "proposed" : "paused")
    const changes = [
      { objective: "另一个项目目标" },
      { acceptance: "跳过原验收标准" },
      { ticket_ids: [] },
      { ticket_ids: ["other"] },
      { created_at: "2026-12-18T12:00:00Z" },
      { language: "en" },
      { mode: "manage" as const },
    ]
    for (const replacement of changes) {
      const app = await start({
        [endpoint]: { body: snapshot(previous) },
        [write]: { body: { ...snapshot({ ...goal(), ...replacement }), revision } },
      })
      const button = action === "approve" ? send : "id:goal-resume"
      await app.waitFor(button)
      await app.press(button)
      await app.waitFor("id:goal-notice")
      expect(app.count(saved)).toBe(0)
      expect(app.count("text:无法确认是否已保存。请先刷新核对，避免重复操作。没有自动重新提交。")).toBe(1)
      expect(app.count("id:goal-objective")).toBe(0)
      expect(writes(app)).toEqual([{
        action, id: previous.id, expected_revision: "rev-A",
        ...(action === "approve" ? { mode: "observe", language: "zh-CN" } : {}),
      }])
      expect(app.requests().filter((r) => r.url === endpoint).length).toBe(1)
    }
  })
}

const boardTrigger = "id:project-board-goals"
async function ticketBoard(app: App) {
  await app.waitFor("text:项目会话")
  await app.press("id:inspector")
  await app.waitFor("id:workbench-tab")
  await app.press("id:workbench-tab")
  await app.press("role:option[工单]")
  await app.waitFor("id:work-refresh")
}

for (const width of [430, 1280]) {
  test("ticket board and chat share one goal draft without sharing delegation at width " + width, async () => {
    const app = await start({}, width)
    await draft(app)
    await app.press(manage)
    await app.press("id:goal-close")
    await ticketBoard(app)
    expect(app.shows(boardTrigger)).toBe(true)
    await app.waitUntil(() => app.enabled(boardTrigger))
    const b = app.layout(boardTrigger)!
    expect(!b.clipped && b.width > 0 && b.x >= 0 && b.x + b.width <= width).toBe(true)
    await app.press(boardTrigger)
    await app.waitFor("id:goal-input")
    expect(app.value("id:goal-input")).toBe("准备发布")
    expect(app.value("id:goal-tickets")).toBe("desktop")
    await app.waitFor("text:仅跟进进度")
    await app.press("id:goal-close")
    expect(app.shows("id:work-refresh")).toBe(true)
    expect(app.requests().some(r => r.url.endsWith("/goals/actions"))).toBe(false)
  })
}
for (const scenario of ["unsupported", "worker", "moved", "archived"]) {
  test("ticket board refuses an ineligible or replaced manager · " + scenario, async () => {
    let changed = false
    const app = await preview({
      [api + "bootstrap"]: { body: scenario === "unsupported" ? { ...bootstrap, capabilities: [] } : bootstrap },
      [api + "projects/alpha"]: () => ({ body: {
        ...project,
        ...(scenario === "worker" ? { project_manager_session_id: "other" } : {}),
        ...(changed && scenario === "archived" ? { status: "archived" } : {}),
        ...(changed && scenario === "moved" ? { project_path: "/other" } : {}),
      } }),
    })
    if (scenario === "moved" || scenario === "archived") await app.waitFor(trigger)
    changed = true
    await ticketBoard(app)
    expect(app.shows(boardTrigger)).toBe(false)
    expect(app.requests().some(r => r.url === endpoint)).toBe(false)
  })
}

const goalPosts = (app: App) => app.requests().filter(r => r.method + " " + r.url === write)
async function secondBoard(hold?: Promise<void>) {
  const primary = goalSession("primary"), second = goalSession("manager")
  const app = await preview({
    [api + "sessions?kind=root&limit=60&offset=0"]: { body: { sessions: [primary, second], total: 2 } },
    [api + "sessions/manager"]: { headers: { etag: '"3"' }, body: { session: second } },
    [api + "history/manager"]: { body: {
      session_id: "manager", messages: [], total_message_count: 0, truncated: false, is_delta: false,
    } },
    [write]: hold ? async () => { await hold; return { body: started() } } : { body: started(), delay: 1250 },
  }, 1280, "primary")
  await app.waitFor("text:项目会话")
  await app.press("id:more-chat")
  await app.waitFor("id:chat-menu-split")
  await app.press("id:chat-menu-split")
  await app.waitUntil(() => app.enabled("id:second-inspector"))
  await app.press("id:second-inspector")
  await app.waitFor("id:workbench-tab")
  await app.press("id:workbench-tab")
  await app.waitFor("role:option[工单]")
  await app.press("role:option[工单]")
  await app.waitUntil(() => app.enabled(boardTrigger))
  await app.press(boardTrigger)
  await draft(app)
  return app
}

test("the split goal editor keeps global commands out of the primary pane", async () => {
  const app = await secondBoard()
  for (const key of ["mod+n", "mod+k"]) {
    await app.keyboard.press(key)
    expect(app.count("text:项目会话")).toBe(1)
    expect(app.count("id:command-palette")).toBe(0)
    expect(app.value("id:goal-input")).toBe("准备发布")
  }
  await app.press("id:goal-close")
  await app.waitUntil(() => !app.shows(entered))
  await app.keyboard.press("mod+,")
  await app.waitFor("id:settings-back")
  expect(goalPosts(app)).toEqual([])
})

test("the split goal editor keeps the receipt visible during a settings shortcut", async () => {
  let release!: () => void
  const response = new Promise<void>(resolve => { release = resolve })
  const app = await secondBoard(response)
  await app.press(send)
  await app.waitUntil(() => goalPosts(app).length === 1)
  try {
    await app.keyboard.press("mod+,")
    expect(app.count(entered)).toBe(1)
    expect(app.count("id:settings-back")).toBe(0)
  } finally {
    release()
  }
  await app.waitFor(saved)
  expect(goalPosts(app).length).toBe(1)
})

test("split goals stay visible with their draft as the second pane is hidden by resizing", async () => {
  const app = await secondBoard()
  await app.setViewport(899, 750)
  expect(app.count("id:second-pane")).toBe(0)
  expect(app.value("id:goal-input")).toBe("准备发布")
  expect(app.value("id:goal-tickets")).toBe("desktop")
  await app.setViewport(1280, 750)
  expect(app.count(entered)).toBe(1)
  expect(app.value("id:goal-acceptance")).toBe("安装与升级")
  await app.press("id:goal-close")
  expect(app.shows(boardTrigger)).toBe(true)
  expect(goalPosts(app)).toEqual([])
})

test("split goals keep a pending receipt across a resize and submit once", async () => {
  const app = await secondBoard()
  await app.press(send)
  await app.waitUntil(() => goalPosts(app).length === 1)
  await app.setViewport(899, 750)
  expect(app.count(entered)).toBe(1)
  await app.waitFor(saved)
  await app.setViewport(1280, 750)
  expect(app.count(entered)).toBe(1)
  expect(app.shows("id:goal-objective")).toBe(true)
  expect(goalPosts(app).length).toBe(1)
  expect(app.requests().filter(r => r.url === endpoint).length).toBe(1)
})
