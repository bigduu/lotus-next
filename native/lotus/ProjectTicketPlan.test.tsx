import { expect, test, type App } from "nsh/test"
import { canDecidePlan, checkedProjectGoals, type ProjectGoals } from "../../src/services/project/goalProtocol"
import { api, bootstrap, endpoint, goal, goalSession, manager, now, preview, project, snapshot, write, type Network } from "./ProjectGoalFixture"
import { supervisorId } from "./ProjectService"

const first = { title: "构建安装包", objective: "生成可签名的文件", acceptance: "生成校验清单", depends_on: [] as number[] }
const second = { title: "测试升级", objective: "覆盖旧版本", acceptance: "保留用户设置", depends_on: [1] }
const managed = { ...goal(), ticket_ids: [], mode: "manage" as const, expires_at: "2100-01-01T00:00:00Z" }
const proposal = { ...managed, proposed_plan: [first, second], reason: "owner" as const }
const offered = snapshot(proposal)
const created = { ...managed, planned_tickets: ["win-build", "win-test"] }
const approved = { ...snapshot(created), revision: "rev-B" }
const declined = { ...snapshot({ ...managed, status: "paused" }), revision: "rev-B" }
const approve = "id:plan-approve", reject = "id:plan-reject", confirm = "id:plan-confirm"
const card = "id:plan-open-2"
const uncertain = "text:无法确认是否已保存。请先刷新核对，避免重复操作。没有自动重新提交。"
const changed = "text:保存前状态已变化。已刷新，请核对后再操作。没有自动重新提交。"
const posts = (app: App) => app.requests().filter((r) => r.method === "POST").map((r) => JSON.parse(r.body!))

async function review(extra: Network = {}, width = 1180, language = "zh-CN") {
  const app = await preview({ [endpoint]: { body: offered }, ...extra }, width, manager, language)
  if (width < 1160) {
    await app.waitFor("text:项目会话")
    await app.press("id:more-chat")
    await app.waitFor("id:chat-menu-project-goals")
    await app.press("id:chat-menu-project-goals")
  } else {
    await app.waitFor("id:open-project-goals")
    await app.press("id:open-project-goals")
  }
  await app.waitFor("id:goal-dialog")
  await app.waitUntil(() => !!(app.count("id:goal-notice") || app.count("id:goal-objective")))
  return app
}

async function choose(app: App, action = approve) {
  expect(app.count(action)).toBe(1)
  await app.press(action)
  await app.waitFor(confirm)
  expect(posts(app)).toEqual([])
}

function valid(value: unknown) {
  try {
    checkedProjectGoals(value as ProjectGoals, "alpha")
    return true
  } catch { return false }
}

test("the shared contract validates dependency order and the mutually exclusive ticket lists", () => {
  const deadline = Date.parse(proposal.expires_at)
  expect(canDecidePlan(offered, deadline - 1)).toBe(true)
  expect(canDecidePlan(offered, deadline)).toBe(false)
  expect(valid(offered)).toBe(true)
  expect(valid(approved)).toBe(true)
  expect(valid(snapshot(goal()))).toBe(true)
  expect(valid(snapshot({ ...proposal, proposed_plan: [{ ...first, title: "🌱".repeat(100) }] }))).toBe(true)
  for (const patch of [
    { mode: "observe" }, { ticket_ids: ["link"] }, { proposed_plan: [] }, { proposed_plan: null },
    { proposed_plan: [first, { ...second, title: " " + first.title }] },
    { proposed_plan: [first, { ...second, depends_on: [2] }] },
    { proposed_plan: [first, { ...second, depends_on: [0] }] },
    { proposed_plan: [first, { ...second, depends_on: [1.5] }] },
    { proposed_plan: [first, second, { ...first, title: "final", depends_on: [1, 1] }] },
    { proposed_plan: [{ ...first, acceptance: " " }] },
    { proposed_plan: [{ ...first, title: "🌱".repeat(101) }] },
    { proposed_plan: [{ ...first, objective: "x".repeat(401) }] },
    { proposed_plan: Array.from({ length: 7 }, (_, i) => ({ ...first, title: String(i) })) },
    { planned_tickets: ["already"] }, { proposed_plan: undefined, planned_tickets: [] },
    { proposed_plan: undefined, planned_tickets: ["a", "a"] },
  ]) expect(valid({ ...offered, goal: { ...proposal, ...patch } })).toBe(false)
})

test("a proposed ticket plan is separate from progress and a cancelled confirmation never writes", async () => {
  const app = await review()
  expect(app.count("text:待审核的工单计划")).toBe(1)
  expect(app.count("text:1. 构建安装包")).toBe(1)
  expect(app.count("text:2. 测试升级")).toBe(1)
  expect(app.count("text:依赖 #1")).toBe(1)
  expect(app.count("text:生成可签名的文件")).toBe(1)
  expect(app.count("text:保留用户设置")).toBe(1)
  expect(app.count("text:验证升级")).toBe(1)
  expect(app.count("id:goal-blocker") + app.count("id:goal-wait")).toBe(0)
  await choose(app)
  await app.press("id:plan-cancel")
  await app.waitFor(reject)
  expect(posts(app)).toEqual([])
})

test("approval rechecks the plan and writes only once with its displayed revision", async () => {
  const app = await review({ [write]: { body: approved, delay: 600 } })
  await choose(app)
  await app.press(confirm)
  await app.waitUntil(() => posts(app).length === 1)
  expect(app.enabled(confirm)).toBe(false)
  await app.keyboard.press("escape")
  await app.waitFor(card)
  expect(app.count("text:已保存")).toBe(1)
  expect(app.count("text:win-test")).toBe(1)
  expect(app.count(approve) + app.count(reject)).toBe(0)
  expect(app.requests().filter((r) => r.url === endpoint).length).toBe(2)
  expect(posts(app)).toEqual([{ action: "approve_plan", id: "objective", expected_revision: "rev-A" }])
})

test("declining a plan is separately confirmed and must return a paused goal without tickets", async () => {
  const app = await review({ [write]: { body: declined } })
  await choose(app, reject)
  await app.press(confirm)
  await app.waitFor("id:goal-resume")
  expect(app.count("text:已保存")).toBe(1)
  expect(app.count("id:goal-plan") + app.count(card)).toBe(0)
  expect(posts(app)).toEqual([{ action: "reject_plan", id: "objective", expected_revision: "rev-A" }])
})

test("old goal hosts stay readable and malformed proposals grant no decision", async () => {
  const app = await review({ [endpoint]: { body: snapshot(goal()) } })
  expect(app.count("id:goal-objective")).toBe(1)
  expect(app.count("id:goal-plan") + app.count(card)).toBe(0)
  expect(posts(app)).toEqual([])
  const bad = await review({ [endpoint]: { body: { ...offered, goal: { ...proposal, proposed_plan: [second] } } } })
  expect(bad.count("id:goal-notice")).toBe(1)
  expect(bad.count("id:goal-objective") + bad.count(approve)).toBe(0)
  expect(posts(bad)).toEqual([])
})

test("no delegation, stopped activity, missing deadline or expiry keeps the proposal read-only", async () => {
  for (const data of [
    { ...offered, dispatch_enabled: false }, { ...offered, dispatch_enabled: undefined },
    { ...offered, activity: { ...offered.activity, paused: true } },
    { ...offered, activity: { ...offered.activity, needs_resume: true } },
    snapshot({ ...proposal, status: "paused" }), snapshot({ ...proposal, expires_at: null }),
    snapshot({ ...proposal, expires_at: "2000-01-01T00:00:00Z" }),
  ]) {
    const app = await review({ [endpoint]: { body: data } })
    expect(app.count("id:goal-plan")).toBe(1)
    expect(app.count(approve) + app.count(reject)).toBe(0)
    expect(posts(app)).toEqual([])
  }
})

test("changes to the revision, plan, goal, activity or expiry revoke an open confirmation", async () => {
  for (const data of [
    { ...offered, revision: "rev-B" }, snapshot({ ...proposal, id: "other" }),
    snapshot({ ...proposal, proposed_plan: [first, { ...second, depends_on: [] }] }),
    { ...offered, activity: { ...offered.activity, paused: true } },
    { ...offered, dispatch_enabled: false }, snapshot({ ...proposal, expires_at: "2000-01-01T00:00:00Z" }),
  ]) {
    let stale = false
    const app = await review({ [endpoint]: () => ({ body: stale ? data : offered }) })
    await choose(app)
    stale = true
    await app.press(confirm)
    await app.waitFor(changed)
    expect(app.count(confirm)).toBe(0)
    expect(posts(app)).toEqual([])
  }
})

test("owner and project identity are checked again before deciding", async () => {
  for (const change of ["owner", "project"]) {
    let stale = false
    const app = await review({
      [endpoint]: () => ({ body: offered }),
      [api + "bootstrap"]: () => stale && change === "owner" ? { status: 403 } : { body: bootstrap },
      [api + "projects/alpha"]: () => ({ body: stale && change === "project" ? { ...project, project_path: "/other" } : project }),
    })
    await choose(app, reject)
    stale = true
    await app.press(confirm)
    await app.waitFor("text:你已无权查看此内容。")
    expect(app.count("id:goal-plan")).toBe(0)
    expect(posts(app)).toEqual([])
  }
})

test("a missing or contradictory receipt cannot grant success or replay the decision", async () => {
  for (const response of [
    { status: 503 }, { body: { ...approved, revision: "rev-A" } },
    { body: { ...approved, goal: { ...created, id: "other" } } },
    { body: { ...approved, goal: { ...created, planned_tickets: ["just-one"] } } },
    { body: declined }, { body: { ...offered, revision: "rev-B" } },
  ]) {
    const app = await review({ [write]: response })
    await choose(app)
    await app.press(confirm)
    await app.waitFor(uncertain)
    expect(app.count(approve) + app.count(card)).toBe(0)
    await app.press("id:goal-reload")
    await app.waitFor("id:goal-objective")
    expect(app.count(approve) + app.count(reject) + app.count(confirm)).toBe(0)
    expect(posts(app)).toEqual([{ action: "approve_plan", id: "objective", expected_revision: "rev-A" }])
  }
})

const ticketApi = api + "tickets/"
const state = {
  snapshot: { commit: "A", seq: 4, authority_epoch: 2 }, index_seq: 4,
  coverage: "complete", omitted_count: 0, truncated: false, next_cursor: null,
}
const ticket = {
  id: "win-test", kind: "work", scope_id: "scope", state: "ready", generation: 0, record_revision: 2,
  contract_revision: 1, archived: false, active_assignment: null,
  contract: { title: "测试升级", objective: "核对升级前后的设置", constraints: [], acceptance: ["保留设置"] },
}
const board = {
  [ticketApi + "scope"]: { body: {
    binding: { scope_id: "scope", supervisor_session_id: supervisorId, binding_revision: 1 },
    capabilities: { ticket_scope_v1: true }, available: true, readable: true, mutation_enabled: false, health: "read_only",
  } },
  ["POST " + ticketApi + "project-board"]: { body: { ...state, data: {
    project_id: "alpha", rows: [{ ticket, stage: "todo" }],
    counts: { doing: 0, done: 0, todo: 1, total: 1, testing: 0, cancelled: 0, blocked: 0 },
  } } },
  ["POST " + ticketApi + "inspect"]: { body: {
    ...state, data: [{ ticket, assignments: [], submissions: [], requests: [] }],
  } },
}
async function personal(extra: Network = {}, ready = card) {
  const inbox = api + "personal/project-reports"
  const app = await preview({
    ...board,
    [inbox + "/status"]: { body: { unread: 1 } },
    [inbox]: { body: { revision: "inbox", reports: [{
      id: "first", kind: "progress", project_id: "alpha", goal_id: "objective",
      created_at: now, text: "经理观察到进展", read: false,
    }] } },
    [endpoint]: { body: approved }, ...extra,
  }, 1180, supervisorId)
  await app.waitFor("id:project-reports-unread")
  await reopenReport(app, ready)
  return app
}

for (const page of ["projects", "settings"]) {
  for (const pending of [false, true]) {
    test("manager goal survives visiting " + page + ", uncertain approval=" + pending, async () => {
      const app = await preview({
        [endpoint]: { body: pending ? offered : snapshot() },
        [write]: { status: 503 },
      }, 1180, manager)
      const open = async () => {
        await app.waitFor("id:open-project-goals")
        await app.press("id:open-project-goals")
        await app.waitFor(pending ? "id:goal-objective" : "id:goal-input")
      }
      await open()
      if (pending) {
        await choose(app)
        await app.press(confirm)
        await app.waitFor(uncertain)
      } else {
        await app.type("id:goal-input", "manager draft")
        await app.press("id:goal-manage")
      }
      await app.press("id:goal-close")
      await app.waitUntil(() => !app.shows("id:goal-dialog"))
      await app.press("id:more-chat")
      await app.waitFor("id:chat-menu-" + page)
      await app.press("id:chat-menu-" + page)
      await app.waitFor("id:" + page + "-back")
      await app.waitUntil(() => app.enabled("id:" + page + "-back"))
      await app.press("id:" + page + "-back")
      await open()
      if (pending) {
        expect(app.count(approve) + app.count(reject) + app.count(confirm)).toBe(0)
        expect(app.shows(uncertain)).toBe(true)
      } else {
        expect(app.value("id:goal-input")).toBe("manager draft")
        await app.waitFor("text:仅跟进进度")
      }
      expect(posts(app)).toEqual(pending ? [{ action: "approve_plan", id: "objective", expected_revision: "rev-A" }] : [])
    })
  }
}

async function reopenReport(app: App, ready: string) {
  await app.waitFor("id:open-project-reports")
  await app.press("id:open-project-reports")
  await app.waitFor("id:report-open-first")
  await app.press("id:report-open-first")
  await app.waitFor(ready)
}

async function visitInspector(app: App) {
  await app.press("id:goal-close")
  await app.waitUntil(() => !app.shows("id:goal-dialog") && !app.shows("id:reports-dialog"))
  await app.waitFor("id:inspector")
  await app.press("id:inspector")
  await app.waitUntil(() => !app.shows("id:open-project-reports"))
  await app.press("id:inspector")
}

test("a personal report keeps goal fields but no dispatch consent after visiting the inspector", async () => {
  const app = await personal({ [endpoint]: { body: snapshot() } }, "id:goal-input")
  await app.type("id:goal-input", "draft before inspection")
  await app.press("id:goal-manage")
  await visitInspector(app)
  await reopenReport(app, "id:goal-input")
  expect(app.value("id:goal-input")).toBe("draft before inspection")
  await app.waitFor("text:仅跟进进度")
  expect(posts(app)).toEqual([])
})

test("a personal report cannot repeat an uncertain approval after visiting the inspector", async () => {
  const app = await personal({ [endpoint]: { body: offered }, [write]: { status: 503 } }, approve)
  await choose(app)
  await app.press(confirm)
  await app.waitFor(uncertain)
  await visitInspector(app)
  await reopenReport(app, "id:goal-objective")
  expect(app.count(approve) + app.count(reject) + app.count(confirm)).toBe(0)
  expect(app.shows(uncertain)).toBe(true)
  expect(posts(app)).toEqual([{ action: "approve_plan", id: "objective", expected_revision: "rev-A" }])
})

test("a personal report keeps a new goal when following a ticket link and returning", async () => {
  const app = await personal({ [endpoint]: { body: snapshot({ ...created, status: "completed" }) } }, "id:goal-new")
  await app.press("id:goal-new")
  await app.waitFor("id:goal-input")
  await app.type("id:goal-input", "draft before ticket")
  await app.press(card)
  await app.waitFor("id:work-back")
  await app.waitFor("id:projects-back")
  await app.press("id:projects-back")
  await reopenReport(app, "id:goal-objective")
  await app.waitFor("id:goal-input")
  expect(app.value("id:goal-input")).toBe("draft before ticket")
  expect(app.requests().filter(r => r.method === "POST" && r.url === write.slice(5))).toEqual([])
})

for (const from of ["manager", "personal"]) {
  test(from + " opens only the verified card on its project board", async () => {
    const app = from === "manager" ? await review({ ...board, [endpoint]: { body: approved } }) : await personal()
    expect(posts(app)).toEqual([])
    await app.press(card)
    await app.waitFor("id:work-back")
    await app.waitUntil(() => app.requests().some((r) => r.url === ticketApi + "inspect"))
    expect(app.count("id:goal-dialog")).toBe(0)
    expect(app.count("id:projects-page")).toBe(from === "personal" ? 1 : 0)
    const calls = app.requests().filter((r) => r.method === "POST")
    expect(calls.filter((r) => !["project-board", "inspect", "sprints/list"].includes(r.url.slice(ticketApi.length))).length).toBe(0)
    expect(calls.filter((r) => r.url === ticketApi + "project-board").map((r) => JSON.parse(r.body!).project_id)).toEqual(["alpha"])
    expect(calls.filter((r) => r.url === ticketApi + "inspect").map((r) => JSON.parse(r.body!).ids)).toEqual([["win-test"]])
  })

  test(from + " cannot carry a card into a replacement project at the same id", async () => {
    let changed = false
    const extra = { [api + "projects/alpha"]: () => ({ body: changed ? { ...project, project_path: "/new" } : project }) }
    const app = from === "manager" ? await review({ ...board, ...extra, [endpoint]: { body: approved } }) : await personal(extra)
    changed = true
    const reads = () => app.requests().filter((r) => r.url === api + "projects/alpha").length
    const before = reads()
    await app.press(card)
    await app.waitUntil(() => reads() > before)
    await app.waitFor(from === "manager" ? "id:work-reconnect" : "id:project-error")
    expect(app.requests().some((r) => r.url.startsWith(ticketApi))).toBe(false)
    expect(posts(app)).toEqual([])
  })
}

test("a revocation during a goal read or the write receipt clears the old decision and links", async () => {
  for (const stage of ["load", "preflight", "receipt"]) {
    let blocked = false, reads = 0
    const app = await review({
      [api + "bootstrap"]: () => blocked ? { status: 403 } : { body: bootstrap },
      [endpoint]: () => {
        reads++
        blocked = stage === "load" || (stage === "preflight" && reads > 1)
        return { body: offered, delay: 100 }
      },
      [write]: () => { blocked = true; return { body: approved, delay: 100 } },
    })
    if (stage !== "load") {
      await choose(app)
      await app.press(confirm)
    }
    await app.waitFor("text:你已无权查看此内容。")
    expect(app.count("id:goal-objective") + app.count(card)).toBe(0)
    expect(posts(app).length).toBe(stage === "receipt" ? 1 : 0)
  }
})

test("a conflict reads the replacement proposal without carrying the prior confirmation", async () => {
  let sent = false
  const next = { ...offered, revision: "rev-B", goal: { ...proposal, proposed_plan: [first] } }
  const app = await review({
    [endpoint]: () => ({ body: sent ? next : offered }),
    [write]: () => { sent = true; return { status: 409 } },
  })
  await choose(app, reject)
  await app.press(confirm)
  await app.waitFor(changed)
  expect(app.count(confirm) + app.count("text:2. 测试升级")).toBe(0)
  expect(app.accessibility(approve)?.label).toBe("创建 1 张工单")
  expect(posts(app)).toEqual([{ action: "reject_plan", id: "objective", expected_revision: "rev-A" }])
})

test("after an uncertain decline, reopening stays read-only until a new snapshot arrives", async () => {
  let checked = false
  const app = await review({
    [endpoint]: () => ({ body: checked ? declined : offered }),
    [write]: { body: approved },
  })
  await choose(app, reject)
  await app.press(confirm)
  await app.waitFor(uncertain)
  await app.press("id:goal-close")
  await app.waitFor("id:open-project-goals")
  await app.press("id:open-project-goals")
  await app.waitFor("id:goal-objective")
  expect(app.count(uncertain)).toBe(1)
  expect(app.count(confirm) + app.count(approve) + app.count(reject)).toBe(0)
  expect(app.enabled("id:goal-pause")).toBe(false)
  checked = true
  await app.press("id:goal-reload")
  await app.waitFor("id:goal-resume")
  expect(app.enabled("id:goal-resume")).toBe(true)
  expect(posts(app)).toEqual([{ action: "reject_plan", id: "objective", expected_revision: "rev-A" }])
})

for (const [locale, caption, dependency] of [
  ["zh-CN", "创建 2 张工单", "依赖 #1"], ["zh-TW", "建立 2 張工單", "依賴 #1"],
  ["en-US", "Create 2 tickets", "Depends on #1"], ["ja-JP", "チケットを 2 件作成", "前提 #1"],
  ["fr-FR", "Créer 2 tickets", "Dépend de #1"], ["hi-IN", "2 टिकट बनाएँ", "निर्भरता #1"],
]) test("compact plan review fits the viewport in " + locale, async () => {
  const width = 300
  const app = await review({}, width, locale)
  expect(app.accessibility(approve)?.label).toBe(caption)
  expect(app.count("text:" + dependency)).toBe(1)
  const within = (id: string) => {
    const box = app.layout(id)!
    expect(box.width > 0 && box.x >= 0 && box.x + box.width <= width).toBe(true)
  }
  for (const id of [approve, reject, "id:goal-plan"]) within(id)
  await choose(app, reject)
  within(confirm)
  within("id:plan-cancel")
  await app.press("id:plan-cancel")
  expect(posts(app)).toEqual([])
})

for (const caller of [manager, supervisorId]) test(caller + " card rejects a replacement actor with the same id and timestamp", async () => {
  let changed = false
  const extra = {
    [api + "sessions/" + caller]: () => ({ headers: { etag: '"3"' }, body: { session: {
      ...goalSession(caller), root_mode_birth_token: (changed ? "cd" : "ab").repeat(32),
    } } }),
  }
  const app = caller === manager ? await review({ ...board, ...extra, [endpoint]: { body: approved } }) : await personal(extra)
  const warning = caller === manager ? "id:work-reconnect" : "id:project-error"
  changed = true
  await app.press(card)
  await app.waitUntil(() => !!(app.count(warning) || app.count("id:work-back")))
  expect(app.count(warning)).toBe(1)
  expect(app.requests().some((r) => r.url.startsWith(ticketApi))).toBe(false)
})

test("the same created card can be opened again after returning to the board list", async () => {
  const app = await review({ ...board, [endpoint]: { body: approved } })
  await app.press(card)
  await app.waitFor("id:work-back")
  await app.waitUntil(() => app.enabled("id:work-back"))
  await app.press("id:work-back")
  await app.waitFor("id:ticket-win-test")
  await app.press("id:project-board-goals")
  await app.waitFor(card)
  await app.press(card)
  await app.waitFor("id:work-back")
  await app.waitUntil(() => app.requests().filter((r) => r.url === ticketApi + "inspect").length === 2)
  expect(app.requests().some((r) => r.method + " " + r.url === write)).toBe(false)
})

const pageRoute = "POST " + ticketApi + "project-board"
const inspections = (app: App) => app.requests().filter((r) => r.url === ticketApi + "inspect").map((r) => JSON.parse(r.body!).ids)
function page(id: string, offset: number, total: number) {
  const remaining = total - offset - 1
  return {
    ...state, truncated: !!remaining, omitted_count: remaining,
    next_cursor: remaining ? { commit: "A", query_hash: "cards", offset: offset + 1 } : null,
    data: {
      project_id: "alpha", rows: [{ ticket: { ...ticket, id }, stage: "todo" }],
      counts: { todo: total, doing: 0, done: 0, testing: 0, cancelled: 0, blocked: 0, total },
    },
  }
}

test("a board link follows the fixed snapshot cursor to its exact ticket", async () => {
  let reads = 0
  const pages = [page("a", 0, 4), page("b", 1, 4), page("win-test", 2, 4)]
  const app = await review({
    ...board, [endpoint]: { body: approved },
    [pageRoute]: () => ({ body: pages[reads++] }),
  })
  await app.press(card)
  await app.waitFor("id:work-back")
  await app.waitUntil(() => inspections(app).length > 0)
  const requests = app.requests().filter((r) => r.method + " " + r.url === pageRoute).map((r) => JSON.parse(r.body!))
  expect(requests.map((q) => [q.cursor, q.fixed_commit])).toEqual([
    [null, null], [pages[0].next_cursor, "A"], [pages[1].next_cursor, "A"],
  ])
  expect(inspections(app)).toEqual([["win-test"]])
})

test("a manual choice supersedes a board link while the next page is in flight", async () => {
  let reads = 0
  const app = await personal({
    [pageRoute]: () => ++reads === 1 ? { body: page("manual", 0, 3) } : { body: page("win-test", 1, 3), delay: 1400 },
    ["POST " + ticketApi + "inspect"]: { body: { ...state, data: [{
      ticket: { ...ticket, id: "manual" }, assignments: [], submissions: [], requests: [],
    }] } },
  })
  await app.press(card)
  await app.waitFor("id:ticket-manual")
  await app.waitUntil(() => reads === 2)
  await app.press("id:ticket-manual")
  await app.waitFor("id:work-back")
  await app.wait(1500)
  expect(reads).toBe(2)
  expect(inspections(app)).toEqual([["manual"]])
  expect(app.count("id:work-error")).toBe(0)
})

test("a missing board link never substitutes an unrelated ticket", async () => {
  let reads = 0
  const app = await review({
    ...board, [endpoint]: { body: approved },
    [pageRoute]: () => ({ body: ++reads === 1 ? page("a", 0, 2) : page("b", 1, 2) }),
  })
  await app.press(card)
  await app.waitFor("id:ticket-b")
  expect(reads).toBe(2)
  expect(inspections(app)).toEqual([])
  expect(app.count("id:work-back")).toBe(0)
})

for (const denial of [false, true]) {
  test("a board link stops on a stale cursor or revoked scope, denied=" + denial, async () => {
    let reads = 0
    const app = await review({
      ...board, [endpoint]: { body: approved },
      [pageRoute]: () => ++reads === 1 ? { body: page("a", 0, 2) } :
        denial ? { status: 403 } : { body: { ...page("win-test", 1, 2), snapshot: { ...state.snapshot, commit: "B" } } },
    })
    await app.press(card)
    await app.waitFor("id:work-error")
    expect(reads).toBe(2)
    expect(inspections(app)).toEqual([])
    if (denial) expect(app.count("id:ticket-a")).toBe(0)
  })
}

async function actorVisit(caller: string, birth: () => string | null | undefined, extra: Network = {}) {
  const actor = () => ({ ...goalSession(caller), root_mode_birth_token: birth() })
  const routes = {
    [api + "sessions/" + caller]: () => ({ headers: { etag: '"3"' }, body: { session: actor() } }),
    [api + "sessions?kind=root&limit=60&offset=0"]: () => ({ body: { sessions: [actor()], total: 1 } }),
    [endpoint]: { body: offered }, ...extra,
  }
  return caller === manager ? review(routes) : personal(routes, "id:goal-objective")
}

for (const caller of [manager, supervisorId]) {
  test(caller + " keeps legacy goals readable when the birth is absent throughout", async () => {
    const app = await actorVisit(caller, () => undefined, { [endpoint]: { body: snapshot(goal()) } })
    expect(app.count("id:goal-objective")).toBe(1)
    expect(app.count(approve) + app.count(reject) + app.count("id:goal-notice")).toBe(0)
    expect(posts(app)).toEqual([])
  })

  for (const initiallyNull of [true, false]) {
    test(caller + " opens a legacy goal and its linked ticket with a null birth, initially null=" + initiallyNull, async () => {
      let birth: null | undefined = initiallyNull ? null : undefined
      const app = await actorVisit(caller, () => birth, { ...board, [endpoint]: { body: approved } })
      await app.waitFor(card)
      birth = null
      await app.press(card)
      await app.waitFor("id:work-back")
      await app.waitUntil(() => inspections(app).length > 0)
      expect(inspections(app)).toEqual([["win-test"]])
      expect(app.requests().some(r => r.method + " " + r.url === write)).toBe(false)
    })
  }

  test(caller + " cannot open a linked ticket when a null birth changes to an empty string", async () => {
    let birth: string | null = null
    const app = await actorVisit(caller, () => birth, { ...board, [endpoint]: { body: approved } })
    await app.waitFor(card)
    birth = ""
    await app.press(card)
    await app.waitFor(caller === manager ? "id:work-reconnect" : "id:project-error")
    expect(app.requests().some(r => r.url.startsWith(ticketApi))).toBe(false)
    expect(posts(app)).toEqual([])
  })

  test(caller + " cannot approve or reject after a real birth becomes null", async () => {
    let birth: string | null = "ab".repeat(32)
    const app = await actorVisit(caller, () => birth, { [write]: { body: caller === manager ? approved : declined } })
    await choose(app, caller === manager ? approve : reject)
    birth = null
    await app.press(confirm)
    await app.waitFor("id:goal-notice")
    expect(posts(app)).toEqual([])
    expect(app.count("id:goal-objective")).toBe(0)
  })

  for (const adding of [true, false]) test(caller + " rejects a changed lifetime before confirmation, adding=" + adding, async () => {
    let changed = false
    const app = await actorVisit(caller, () => changed === adding ? "ab".repeat(32) : undefined, {
      [write]: { body: caller === manager ? approved : declined },
    })
    await choose(app, caller === manager ? approve : reject)
    changed = true
    await app.press(confirm)
    await app.waitFor("id:goal-notice")
    expect(posts(app)).toEqual([])
    expect(app.count("text:你已无权查看此内容。")).toBe(1)
    expect(app.count("id:goal-objective")).toBe(0)
  })
}

test("a changed title at the same revision cannot inherit confirmation", async () => {
  let changedTitle = false
  const replacement = snapshot({ ...proposal, proposed_plan: [first, { ...second, title: "改为发布" }] })
  const app = await review({ [endpoint]: () => ({ body: changedTitle ? replacement : offered }) })
  await choose(app)
  changedTitle = true
  await app.press(confirm)
  await app.waitFor(changed)
  expect(app.count("text:2. 改为发布")).toBe(1)
  expect(app.count(confirm)).toBe(0)
  expect(posts(app)).toEqual([])
})

test("an uncertain plan stays read-only after same-revision drift and disappears after login expires", async () => {
  let lost = false, expired = false
  const replacement = snapshot({ ...proposal, proposed_plan: [first, { ...second, title: "改为发布" }] })
  const app = await review({
    [endpoint]: () => ({ body: lost ? replacement : offered }),
    [api + "bootstrap"]: () => ({ body: expired ? { ...bootstrap, auth: {
      password_enabled: true, device_auth_enabled: false, policy: "credential_required", request_state: "unauthenticated",
    } } : bootstrap }),
    [write]: () => { lost = true; return { status: 503 } },
  })
  await choose(app)
  await app.press(confirm)
  await app.waitFor(uncertain)
  await app.press("id:goal-reload")
  await app.waitFor("text:2. 改为发布")
  expect(app.count(approve) + app.count(reject) + app.count(confirm)).toBe(0)
  expect(app.count(uncertain)).toBe(1)
  expired = true
  await app.press("id:goal-reload")
  await app.waitFor("text:你已无权查看此内容。")
  expect(app.count("id:goal-plan") + app.count("id:goal-objective")).toBe(0)
  expect(posts(app)).toEqual([{ action: "approve_plan", id: "objective", expected_revision: "rev-A" }])
})

for (const stage of ["confirm", "receipt", "reload"]) {
  test("a new same-origin login invalidates plan " + stage, async () => {
    const app = await preview({
      [endpoint]: { body: offered },
      [write]: stage === "receipt" ? { body: approved, delay: 1800 } : { status: 503 },
    }, 1180, manager, "zh-CN", "./ProjectPlanLoginFixture.tsx")
    await app.waitFor("id:open-goals")
    await app.press("id:open-goals")
    await app.waitFor(approve)
    await choose(app)
    if (stage !== "confirm") {
      await app.press(confirm)
      if (stage === "reload") await app.waitFor(uncertain)
      else await app.waitUntil(() => posts(app).length === 1)
    }
    const reads = app.requests().filter(r => r.url === endpoint).length
    await app.press("id:replace-login")
    await app.waitFor("id:new-login")
    // The old confirmation and reload must retire without another click.
    expect(app.count("id:goal-plan") + app.count(card) + app.count(confirm)).toBe(0)
    expect(app.enabled("id:goal-reload")).toBe(false)
    expect(app.count("text:你已无权查看此内容。")).toBe(1)
    if (stage === "receipt") await app.wait(1950)
    expect(app.count("text:已保存") + app.count(card)).toBe(0)
    expect(app.requests().filter(r => r.url === endpoint).length).toBe(reads)
    expect(posts(app).length).toBe(stage === "confirm" ? 0 : 1)
  })
}

test("a newly identified actor cannot inherit the previous actor's late card receipt", async () => {
  let replaced = false
  const app = await actorVisit(manager, () => replaced ? "ab".repeat(32) : undefined, {
    [write]: () => { replaced = true; return { body: approved } },
  })
  await choose(app)
  await app.press(confirm)
  await app.waitFor("text:你已无权查看此内容。")
  expect(app.count("id:goal-objective") + app.count(card)).toBe(0)
  expect(posts(app)).toEqual([{ action: "approve_plan", id: "objective", expected_revision: "rev-A" }])
})

test("a late denied page cannot revoke a board admitted again by a manual refresh", async () => {
  let reads = 0
  const app = await personal({
    [pageRoute]: () => {
      reads++
      if (reads === 2) return { status: 403, delay: 2400 }
      return { body: page("manual", 0, reads === 1 ? 2 : 1) }
    },
    ["POST " + ticketApi + "inspect"]: { body: { ...state, data: [{
      ticket: { ...ticket, id: "manual" }, assignments: [], submissions: [], requests: [],
    }] } },
  })
  await app.press(card)
  await app.waitFor("id:ticket-manual")
  await app.waitUntil(() => reads === 2)
  await app.press("id:work-refresh")
  await app.waitUntil(() => reads === 3 && app.enabled("id:ticket-manual"))
  await app.wait(2500)
  await app.press("id:ticket-manual")
  await app.waitUntil(() => !!(app.count("id:work-error") || app.count("id:work-back")))
  expect(inspections(app)).toEqual([["manual"]])
  await app.waitUntil(() => app.enabled("id:work-back"))
  await app.press("id:work-back")
  await app.waitFor("id:ticket-manual")
  expect(app.count("id:work-error")).toBe(0)
  expect(reads).toBe(3)
})

for (const filter of ["search", "status", "cleared"]) {
  test("a local filter supersedes a delayed board link, " + filter, async () => {
    let reads = 0
    const app = await personal({
      [pageRoute]: () => ++reads === 1 ? { body: page("manual", 0, 2) } : { body: page("win-test", 1, 2), delay: 2300 },
    })
    await app.press(card)
    await app.waitFor("id:ticket-manual")
    await app.waitUntil(() => reads === 2)
    if (filter === "status") {
      await app.press("id:work-state")
      await app.press("role:option[已验收]")
    } else {
      await app.type("id:work-search", "manual")
      if (filter === "cleared") await app.clear("id:work-search")
    }
    await app.wait(2400)
    expect(inspections(app)).toEqual([])
    expect(app.count("id:work-back")).toBe(0)
    expect(app.count("id:ticket-manual")).toBe(filter === "status" ? 0 : 1)
    expect(app.enabled("id:work-refresh")).toBe(true)
    expect(reads).toBe(2)
  })
}

test("a local filter still honors a current denial on the delayed page", async () => {
  let reads = 0
  const app = await personal({
    [pageRoute]: () => ++reads === 1 ? { body: page("manual", 0, 2) } : { status: 403, delay: 1600 },
  })
  await app.press(card)
  await app.waitFor("id:ticket-manual")
  await app.waitUntil(() => reads === 2)
  await app.type("id:work-search", "manual")
  await app.waitFor("id:work-error")
  expect(app.count("id:ticket-manual")).toBe(0)
  expect(inspections(app)).toEqual([])
})

for (const status of [401, 403, 503]) {
  test("a current owner refresh clears the visible board only on denial, status=" + status, async () => {
    let changed = false
    const app = await personal({
      [api + "bootstrap"]: () => changed ? { status } : { body: bootstrap },
      [pageRoute]: { body: page("manual", 0, 1) },
    })
    await app.press(card)
    await app.waitFor("id:ticket-manual")
    await app.waitUntil(() => app.enabled("id:work-refresh"))
    changed = true
    await app.press("id:work-refresh")
    await app.waitFor("id:work-error")
    expect(app.count("id:ticket-manual")).toBe(status === 503 ? 1 : 0)
    expect(inspections(app)).toEqual([])
  })
}

function deferredResponse() {
  let release!: () => void
  const wait = new Promise<void>((resolve) => { release = resolve })
  return { wait, release }
}

for (const late of [false, true]) {
  test("a delayed denial clears manual details under the same admission, late inspect=" + late, async () => {
    let reads = 0
    const denial = deferredResponse(), inspection = deferredResponse()
    const app = await personal({
      [pageRoute]: async () => {
        if (++reads === 1) return { body: page("manual", 0, 2) }
        await denial.wait
        return { status: 401 }
      },
      ["POST " + ticketApi + "inspect"]: async () => {
        if (late) await inspection.wait
        return { body: { ...state, data: [{
          ticket: { ...ticket, id: "manual" }, assignments: [], submissions: [], requests: [],
        }] } }
      },
    })
    try {
      await app.press(card)
      await app.waitFor("id:ticket-manual")
      await app.waitUntil(() => reads === 2)
      await app.press("id:ticket-manual")
      await app.waitUntil(() => inspections(app).length === 1)
      if (!late) await app.waitUntil(() => app.enabled("id:work-back"))
      denial.release()
      await app.waitFor("id:work-error", { timeout: 2300 })
      expect(app.count("id:work-back") + app.count("id:ticket-manual")).toBe(0)
      if (late) expect(app.enabled("id:work-refresh")).toBe(false)
    } finally {
      denial.release()
      inspection.release()
    }
    await app.waitUntil(() => app.enabled("id:work-refresh"))
    expect(app.count("id:work-error")).toBe(1)
    expect(app.count("id:work-back") + app.count("id:ticket-manual")).toBe(0)
    expect(inspections(app)).toEqual([["manual"]])
    expect(reads).toBe(2)
  })
}

const hash = "a".repeat(64)
const artifact = "id:artifact-" + hash
const delivery = {
  ticket, assignments: [], requests: [],
  submissions: [{
    id: "build", work_id: ticket.id, generation: 0, contract_revision: 1, stale: false,
    evidence: ["package"], artifacts: [{ uri: "result.txt", sha256: hash }],
  }],
}

for (const granted of [true, false]) {
  test("a late artifact owner check cannot overturn the newer board admission, granted=" + granted, async () => {
    let checking = false, checks = 0
    const app = await personal({
      [api + "bootstrap"]: () => {
        if (!checking) return { body: bootstrap }
        if (++checks === 1) return granted ? { status: 403, delay: 2200 } : { body: bootstrap, delay: 2200 }
        return granted ? { body: bootstrap } : { status: 401 }
      },
      ["POST " + ticketApi + "inspect"]: { body: { ...state, data: [delivery] } },
      [ticketApi + "artifacts/" + hash]: { status: 404 },
    })
    await app.press(card)
    await app.waitFor(artifact)
    await app.waitUntil(() => app.enabled(artifact))
    checking = true
    await app.press(artifact)
    await app.waitUntil(() => checks === 1)
    await app.press("id:work-refresh")
    await app.waitFor(granted ? "id:ticket-win-test" : "id:work-error")
    await app.wait(2300)
    if (granted) {
      await app.press("id:ticket-win-test")
      await app.waitUntil(() => !!(app.count("id:work-error") || app.count(artifact)))
      expect(inspections(app)).toEqual([[ticket.id], [ticket.id]])
    }
    expect(app.count("id:work-error")).toBe(granted ? 0 : 1)
    expect(app.requests().filter((r) => r.url === ticketApi + "artifacts/" + hash)).toEqual([])
    expect(checks).toBe(2)
  })
}

const ask = {
  id: "q", work_id: ticket.id, assignment_id: null, generation: 0, contract_revision: 1,
  prompt_revision: 1, updated_seq: 4, kind: { kind: "question" }, prompt: "Which build?", status: "open",
}

for (const loss of ["owner", "scope", "disabled", "temporary", "none"]) {
  test("project reply privacy after refreshing an unconfirmed answer · " + loss, async () => {
    let probing = false, checked = false
    const app = await personal({
      [api + "bootstrap"]: () => {
        if (probing && loss === "owner") { checked = true; return { status: 403 } }
        return { body: bootstrap }
      },
      [ticketApi + "scope"]: () => {
        if (probing) {
          checked = true
          if (loss === "temporary") return { status: 503 }
          if (loss === "scope" || loss === "disabled") return { body: {
            available: false, readable: false, availability: loss === "scope" ? { kind: "forbidden" }
              : { kind: "disabled", reason_code: "ticket_mutation_disabled" },
          } }
        }
        return { body: {
          ...board[ticketApi + "scope"].body, overview: state, health: "writable", mutation_enabled: true,
          capabilities: { ticket_scope_v1: true, multi_pending_v1: true, precise_request_response_v1: true },
        } }
      },
      ["POST " + ticketApi + "inspect"]: { body: { ...state, data: [{ ...delivery, requests: [ask] }] } },
      ["POST " + ticketApi + "requests/respond"]: { status: 503 },
    })
    await app.press(card)
    await app.waitFor("id:work-answer-q")
    await app.press("id:work-answer-q")
    await app.type("id:work-answer", "private reply")
    await app.press("id:confirm")
    await app.waitFor("id:work-error")
    probing = true
    await app.press("id:work-refresh")
    await app.waitUntil(() => checked && app.enabled("id:work-refresh"))
    probing = false
    await app.press("id:work-refresh")
    await app.waitFor("id:ticket-win-test")
    await app.press("id:ticket-win-test")
    await app.waitFor("id:work-uncertain-q")
    expect(app.count("id:work-answer-q")).toBe(0)
    if (loss === "temporary" || loss === "none") {
      await app.press("id:work-retry-q")
      await app.waitFor("id:work-retry-answer")
      expect(app.texts()).toContain("private reply")
    } else {
      expect(app.count("id:work-retry-q")).toBe(0)
      expect(app.texts().join(" ").includes("private reply")).toBe(false)
    }
    expect(app.requests().filter(r => r.url === ticketApi + "requests/respond").length).toBe(1)
  })
}

for (const failure of ["http", "body"]) {
  test("a concurrent revocation erases a reply before an unreadable receipt · " + failure, async () => {
    let sent = false, denied = false
    const receipt = deferredResponse()
    const app = await preview({
      ...board,
      [api + "bootstrap"]: () => {
        if (sent && !denied) { denied = true; return { status: 401 } }
        return { body: bootstrap }
      },
      [ticketApi + "scope"]: { body: {
        ...board[ticketApi + "scope"].body, overview: state, health: "writable", mutation_enabled: true,
        capabilities: { ticket_scope_v1: true, multi_pending_v1: true, precise_request_response_v1: true },
      } },
      ["POST " + ticketApi + "inspect"]: { body: { ...state, data: [{ ...delivery, requests: [ask] }] } },
      ["POST " + ticketApi + "requests/respond"]: async () => {
        sent = true
        await receipt.wait
        return { status: failure === "http" ? 503 : 200, body: "{" }
      },
    }, 940, manager, "zh-CN", "./ProjectReplyFixture.tsx")
    await app.waitFor("id:work-answer-q")
    await app.press("id:work-answer-q")
    await app.type("id:work-answer", "private reply")
    try {
      await app.press("id:confirm")
      await app.waitUntil(() => sent)
      await app.keyboard.press("mod+j")
      await app.waitFor("id:revoked")
      expect(denied).toBe(true)
    } finally { receipt.release() }
    await app.waitFor("id:work-error")
    await app.waitUntil(() => app.enabled("id:work-refresh"))
    await app.press("id:work-refresh")
    await app.waitFor("id:ticket-win-test")
    await app.press("id:ticket-win-test")
    await app.waitFor("id:work-uncertain-q")
    expect(app.count("id:work-retry-q") + app.count("id:work-answer-q")).toBe(0)
    expect(app.requests().filter(r => r.url === ticketApi + "requests/respond").length).toBe(1)
  })
}

test("an older artifact owner denial cannot discard a later user reply receipt", async () => {
  let checking = false, checks = 0, sent = false
  const next = { ...state, snapshot: { ...state.snapshot, seq: 5, commit: "B" }, index_seq: 5 }
  const app = await personal({
    [api + "bootstrap"]: () => checking && ++checks === 1 ? { status: 403, delay: 3000 } : { body: bootstrap },
    [ticketApi + "scope"]: () => ({ body: {
      ...board[ticketApi + "scope"].body, overview: sent ? next : state, health: "writable", mutation_enabled: true,
      capabilities: { ticket_scope_v1: true, multi_pending_v1: true, precise_request_response_v1: true },
    } }),
    [pageRoute]: () => ({ body: { ...board[pageRoute].body, ...(sent ? next : state) } }),
    ["POST " + ticketApi + "inspect"]: { body: { ...state, data: [{ ...delivery, requests: [ask] }] } },
    ["POST " + ticketApi + "requests/respond"]: (r) => {
      sent = true
      const command = JSON.parse(r.body!)
      return { delay: 3100, body: { operation_id: command.operation_id, principal: "user:owner", committed_seq: 5 } }
    },
  })
  await app.press(card)
  await app.waitFor(artifact)
  await app.waitUntil(() => app.enabled(artifact))
  checking = true
  await app.press(artifact)
  await app.waitUntil(() => checks === 1)
  await app.press("id:work-answer-q")
  await app.waitFor("id:work-answer")
  await app.type("id:work-answer", "Preview")
  await app.press("id:confirm")
  await app.waitUntil(() => sent)
  await app.waitUntil(() => !!(app.count("id:work-error") || app.count("id:ticket-win-test")), { timeout: 7000 })
  expect(app.count("id:work-error")).toBe(0)
  expect(app.count("id:ticket-win-test")).toBe(1)
  expect(app.requests().filter((r) => r.url === ticketApi + "requests/respond").length).toBe(1)
  expect(app.requests().filter((r) => r.url === ticketApi + "artifacts/" + hash)).toEqual([])
})

for (const status of [200, 403]) {
  test("an independent revocation after dispatch differs from a denied write, status=" + status, async () => {
    let checks = 0
    const app = await preview({
      [api + "bootstrap"]: () => ++checks === 1 ? { body: bootstrap } : { status: 401 },
      ["POST " + ticketApi + "requests/respond"]: { status, delay: 600, body: { operation_id: "one" } },
    }, 680, manager, "zh-CN", "./ProjectReceiptFixture.tsx")
    await app.press("id:reply")
    await app.waitUntil(() => !!(app.count("text:forbidden/unconfirmed") || app.count("text:forbidden/forbidden")))
    expect(app.count("text:forbidden/" + (status === 200 ? "unconfirmed" : "forbidden"))).toBe(1)
    expect(checks).toBe(2)
    expect(posts(app)).toEqual([{ operation_id: "one" }])
  })
}

for (const status of [401, 403, 200, 503]) {
  test("an artifact owner check retires an open reply only on access loss · " + status, async () => {
    let checking = false, checks = 0
    const held = deferredResponse()
    const extra: Network = {
      [api + "bootstrap"]: async () => {
        if (!checking || ++checks > 1) return { body: bootstrap }
        await held.wait
        return status === 200 ? { body: { ...bootstrap, auth: {
          password_enabled: true, device_auth_enabled: false, policy: "credential_required", request_state: "unauthenticated",
        } } } : { status }
      },
      [ticketApi + "scope"]: { body: {
        ...board[ticketApi + "scope"].body, overview: state, health: "writable", mutation_enabled: true,
        capabilities: { ticket_scope_v1: true, multi_pending_v1: true, precise_request_response_v1: true },
      } },
      ["POST " + ticketApi + "inspect"]: { body: { ...state, data: [{ ...delivery, requests: [ask] }] } },
      ["POST " + ticketApi + "requests/respond"]: (r) => ({
        body: { operation_id: JSON.parse(r.body!).operation_id, principal: "user:owner", committed_seq: 5 },
      }),
    }
    const app = status === 401 ? await review({ ...board, [endpoint]: { body: approved }, ...extra }) : await personal(extra)
    await app.press(card)
    await app.waitFor(artifact)
    await app.waitUntil(() => app.enabled(artifact))
    checking = true
    try {
      await app.press(artifact)
      await app.waitUntil(() => checks === 1)
      await app.press("id:work-answer-q")
      await app.waitFor("id:work-answer")
      await app.type("id:work-answer", "private reply")
      expect(app.enabled("id:confirm")).toBe(true)
    } finally { held.release() }
    // Wait for the result to reach the board, not just for the mock to return.
    await app.waitUntil(() => !!(app.count("id:work-error") || app.count("text:未能保存交付物，请检查主机权限、文件摘要和保存位置。")))
    expect(app.requests().some(r => r.url === ticketApi + "artifacts/" + hash)).toBe(false)
    const writes = () => app.requests().filter(r => r.url === ticketApi + "requests/respond").length
    expect(writes()).toBe(0)
    if (status === 503) {
      expect(app.value("id:work-answer")).toBe("private reply")
      expect(app.enabled("id:confirm")).toBe(true)
      expect(app.count("id:work-error")).toBe(0)
      return
    }
    // A subsequent owner check would succeed. The old confirmation must be gone.
    if (app.count("id:confirm") && app.enabled("id:confirm")) {
      await app.press("id:confirm")
      await app.waitUntil(() => !!(writes() || app.count("id:work-error")))
    }
    expect(writes()).toBe(0)
    expect(app.count("id:work-answer") + app.count("id:confirm") + app.count(artifact) + app.count("id:work-back")).toBe(0)
    expect(app.count("id:work-error")).toBe(1)
    await app.press("id:work-refresh")
    await app.waitFor("id:ticket-win-test")
    await app.press("id:ticket-win-test")
    await app.waitFor("id:work-answer-q")
    await app.press("id:work-answer-q")
    await app.waitFor("id:work-answer")
    expect(app.value("id:work-answer")).toBe("")
    expect(writes()).toBe(0)
    expect(checks).toBe(2)
  })
}

for (const change of ["same", "recreated", "moved"]) {
  test("linked ticket reply rechecks the selected project · " + change, async () => {
    let editing = false, checks = 0
    const fresh = change === "recreated" ? { ...project, created_at: "2026-12-27T00:00:00Z" }
      : change === "moved" ? { ...project, project_path: "/replacement" } : project
    const app = await personal({
      [api + "projects/alpha"]: () => {
        if (editing) checks++
        return { body: editing ? fresh : project }
      },
      [ticketApi + "scope"]: { body: {
        ...board[ticketApi + "scope"].body, overview: state, health: "writable", mutation_enabled: true,
        capabilities: { ticket_scope_v1: true, multi_pending_v1: true, precise_request_response_v1: true },
      } },
      ["POST " + ticketApi + "inspect"]: { body: { ...state, data: [{ ticket, assignments: [], submissions: [], requests: [ask] }] } },
      ["POST " + ticketApi + "requests/respond"]: (r) => ({
        body: { operation_id: JSON.parse(r.body!).operation_id, principal: "user:owner", committed_seq: 5 },
      }),
    })
    await app.press(card)
    await app.waitFor("id:work-answer-q")
    await app.press("id:work-answer-q")
    await app.waitFor("id:work-answer")
    await app.type("id:work-answer", "Use this project only")
    editing = true
    await app.press("id:confirm")
    const writes = () => app.requests().filter((r) => r.url === ticketApi + "requests/respond").length
    await app.waitUntil(() => !!(app.count("id:work-error") || writes()))
    expect(checks).toBe(1)
    expect(writes()).toBe(change === "same" ? 1 : 0)
  })
}

for (const key of ["mod+n", "mod+,", "mod+k"]) {
  test("a ticket reply keeps chat shortcuts out of its editor · " + key, async () => {
    const app = await review({
      ...board, [endpoint]: { body: approved },
      [ticketApi + "scope"]: { body: {
        ...board[ticketApi + "scope"].body, overview: state, health: "writable", mutation_enabled: true,
        capabilities: { ticket_scope_v1: true, multi_pending_v1: true, precise_request_response_v1: true },
      } },
      ["POST " + ticketApi + "inspect"]: { body: { ...state, data: [{ ticket, assignments: [], submissions: [], requests: [ask] }] } },
    })
    await app.press(card)
    await app.waitFor("id:work-answer-q")
    await app.press("id:work-answer-q")
    await app.waitFor("id:work-answer")
    await app.type("id:work-answer", "工单待回复")
    await app.keyboard.press(key)
    expect(app.value("id:work-answer")).toBe("工单待回复")
    expect(app.count("id:command-palette") + app.count("id:settings-back")).toBe(0)
    expect(app.requests().some(r => r.url === ticketApi + "requests/respond")).toBe(false)
    // The binding is still available as soon as this modal unmounts.
    await app.press("id:close-dialog")
    await app.waitUntil(() => !app.count("id:work-answer"))
    await app.keyboard.press("mod+k")
    await app.waitFor("id:command-palette")
  })
}
