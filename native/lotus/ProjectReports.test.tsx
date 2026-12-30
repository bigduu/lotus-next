import { expect, test, type App } from "nsh/test"
import type { ProjectReport } from "../../src/services/project/goalProtocol"
import { api, bootstrap, endpoint, evidence, goal, now, preview, project, snapshot, write, type Network } from "./ProjectGoalFixture"
import { freshPress, nextReportFocus } from "./ProjectReportFocus"
import { supervisorId } from "./ProjectService"

const inbox = api + "personal/project-reports"
const status = inbox + "/status", ack = "POST " + inbox + "/actions"
const compact = "id:chat-menu-project-reports", trigger = "id:open-project-reports"
const dialog = "id:reports-dialog", empty = "id:reports-empty", notice = "id:reports-notice"
const first: ProjectReport = {
  id: "first", kind: "progress", origin: "manager", project_id: project.id, goal_id: "objective",
  created_at: now, text: "经理观察到进展", read: false,
}
const second: ProjectReport = {
  ...first, id: "second", kind: "blocked", origin: "host", text: "等待空闲名额", evidence,
}
const third = { ...first, id: "third", origin: undefined, text: "较早的回顾", read: true }
const initial = { revision: "inbox-A", reports: [first, second, third] }
const posts = (app: App) => app.requests().filter((r) => r.method === "POST")
const bodies = (app: App) => posts(app).map((r) => JSON.parse(r.body!))
const get = (app: App, path: string) => app.requests().filter((r) => r.url === path).length

async function start(extra: Network = {}, width = 1180, unread = 2) {
  const app = await preview({
    [status]: { body: { unread } },
    [inbox]: { body: initial },
    ...extra,
  }, width, supervisorId)
  const label = "项目报告 · " + unread + " 份未读报告"
  if (width < 1160) {
    await app.waitFor("text:项目会话")
    // A status request starts before the count reaches the header and menu.
    await app.waitUntil(() => get(app, status) > 0 &&
      (!app.shows("id:personal-actions") || app.shows("id:personal-unread")))
    await app.press("id:more-chat")
    await app.waitUntil(() => app.shows(compact) && app.accessibility(compact)?.label === label)
  } else await app.waitFor("id:project-reports-unread")
  expect(get(app, inbox)).toBe(0)
  expect(get(app, endpoint)).toBe(0)
  expect(get(app, status)).toBe(1)
  expect(app.accessibility(width < 1160 ? compact : trigger)?.label).toBe(label)
  await app.press(width < 1160 ? compact : trigger)
  await app.waitFor(dialog)
  return app
}

test("the compact personal menu loads bodies on demand, distinguishes sources and excludes inaccessible projects", async () => {
  const other = { ...project, id: "former", status: "archived" }
  const app = await start({
    [api + "projects"]: { body: { projects: [project, other] } },
    [inbox]: { body: { ...initial, reports: [...initial.reports,
      { ...first, id: "former-report", project_id: other.id, text: "归档" },
      { ...first, id: "private-report", project_id: "hidden", text: "不可访问" },
    ] } },
  }, 430)
  await app.waitFor("id:report-row-first")
  expect(app.count("text:经理判断")).toBe(1)
  expect(app.count("text:Bamboo 记录")).toBe(1)
  expect(app.count("id:report-row-former-report")).toBe(0)
  expect(app.count("id:report-row-private-report")).toBe(0)
  expect(app.count("id:report-evidence-second")).toBe(1)
  expect(app.accessibility("id:report-unread")?.label).toBe("未读 · 2")
  const rect = app.layout(dialog)!
  expect(rect.x >= 0 && rect.x + rect.width <= 430).toBe(true)
  expect(get(app, endpoint)).toBe(0)
  expect(posts(app)).toEqual([])
})

test("single acknowledgements carry the displayed revision once and keep the current filter", async () => {
  let afterRead = false
  const after = { revision: "inbox-B", reports: [{ ...first, read: true }, second, third] }
  const app = await start({
    [inbox]: () => ({ body: afterRead ? after : initial }),
    [ack]: () => { afterRead = true; return { body: after, delay: 300 } },
  })
  await app.waitFor("id:report-unread")
  await app.press("id:report-unread")
  expect(app.count("id:report-row-third")).toBe(0)
  await app.press("id:report-ack-first")
  expect(app.enabled("id:reports-close")).toBe(false)
  await app.waitFor("text:已保存")
  expect(app.count("id:report-row-first")).toBe(0)
  expect(app.count("id:report-row-second")).toBe(1)
  await app.press("id:reports-reload")
  await app.waitUntil(() => get(app, inbox) === 2 && app.enabled("id:reports-reload"))
  expect(app.count("id:report-row-first")).toBe(0)
  expect(bodies(app)).toEqual([{ action: "ack", ids: ["first"], expected_revision: "inbox-A" }])
})

test("a fresh Enter acknowledges only the focused row and moves to the next unread", async () => {
  let serial = 0
  let reports = initial.reports
  const app = await start({
    [ack]: (req) => {
      const { ids } = JSON.parse(req.body!)
      reports = reports.map((r) => ids.includes(r.id) ? { ...r, read: true } : r)
      return { body: { reports, revision: "ack-" + ++serial } }
    },
  })
  await app.waitFor("id:report-unread")
  await app.press("id:report-unread")
  await app.keyboard.press("tab")
  await app.keyboard.press("tab")
  await app.keyboard.press("enter")
  await app.waitFor("text:已保存")
  await app.wait(160)
  expect(bodies(app)).toEqual([{ action: "ack", ids: ["first"], expected_revision: "inbox-A" }])
  await app.keyboard.press("enter")
  await app.waitFor("text:暂无未读报告。")
  expect(bodies(app)[1]).toEqual({ action: "ack", ids: ["second"], expected_revision: "ack-1" })
  await app.keyboard.press("enter")
  expect(posts(app).length).toBe(2)
  expect(app.count(empty)).toBe(1)
})

test("focus follows identity or the next and previous visible rows, then the selected filter", () => {
  const atEnd = { ...third, read: false }
  const before = [first, second, atEnd]
  const next = (rows: ProjectReport[]) => nextReportFocus("ack-second", before, rows, "unread", true)
  expect(next([second, atEnd, first])).toBe("ack-second")
  expect(next([first, atEnd])).toBe("ack-third")
  expect(next([first])).toBe("ack-first")
  expect(next([])).toBe("unread")
  expect(next([{ ...second, goal_id: "new" }, first])).toBe("ack-first")
  expect(nextReportFocus("ack-first", before, [{ ...first, read: true }, second], "all", true)).toBe("open-first")
  expect(nextReportFocus("mark-all", before, [second], "all", true)).toBe("all")
  expect(freshPress({ key: "Enter", repeat: true, cancelled: false })).toBe(false)
  expect(freshPress({ key: "Enter", repeat: false, cancelled: true })).toBe(false)
  expect(freshPress({ key: " ", repeat: false, cancelled: false })).toBe(true)
})

test("mark all acts only on visible unread IDs and refreshed empty lists are distinct", async () => {
  const active = { ...project, id: "beta", name: "另一个项目" }
  const other = { ...first, id: "other", project_id: "gone" }
  const visible = [first, { ...second, project_id: active.id }, third]
  let loaded = false
  const app = await start({
    [api + "projects"]: { body: { projects: [project, active] } },
    [inbox]: () => ({ body: loaded ? { revision: "clear", reports: [] }
      : { ...initial, reports: [...visible, other] } }),
    [ack]: { body: { revision: "marked", reports: visible.map((r) => ({ ...r, read: true })) } },
  })
  await app.waitFor("id:report-mark-all")
  await app.press("id:report-unread")
  await app.press("id:report-mark-all")
  await app.waitFor("text:暂无未读报告。")
  expect(bodies(app)).toEqual([{ action: "ack", ids: ["first", "second"], expected_revision: initial.revision }])
  loaded = true
  await app.press("id:reports-reload")
  await app.waitFor("text:还没有项目报告。")
  expect(app.count("id:report-mark-all")).toBe(0)
})

test("the personal inbox can inspect a project and back, never transferring delegation or posting a chat turn", async () => {
  const app = await start({
    [endpoint]: { body: { ...snapshot(), reports: [first] } },
  })
  await app.waitFor("id:report-unread")
  await app.press("id:report-unread")
  await app.press("id:report-open-first")
  await app.waitFor("id:goal-input")
  expect(app.count(dialog)).toBe(0)
  expect(app.count("id:report-open-first")).toBe(0)
  await app.type("id:goal-input", "保留范围中的草稿")
  await app.type("id:goal-acceptance", "核验")
  await app.press("id:goal-manage")
  await app.press("id:goal-back")
  await app.waitFor("id:report-open-first")
  expect(app.count("id:report-row-third")).toBe(0)
  expect(get(app, inbox)).toBe(2)
  await app.press("id:report-open-second")
  await app.waitFor("id:goal-input")
  expect(app.value("id:goal-input")).toBe("保留范围中的草稿")
  await app.waitFor("text:仅跟进进度")
  expect(posts(app)).toEqual([])
})

const input = "id:goal-input", acceptance = "id:goal-acceptance", tickets = "id:goal-tickets"
async function openEditor(app: App, report = "first") {
  const control = "id:report-open-" + report
  await app.waitFor(control)
  await app.press(control)
  await app.waitUntil(() => !!(app.count(input) || app.count("id:goal-new")))
  if (app.count("id:goal-new")) await app.press("id:goal-new")
  await app.waitFor(input)
}
async function fillEditor(app: App) {
  await app.type(input, "准备发布")
  await app.type(acceptance, "安装与升级")
  await app.type(tickets, "desktop")
  await app.waitUntil(() => app.enabled("id:goal-start"))
}
async function reopen(app: App, close = "id:goal-close") {
  if (close === "escape") await app.keyboard.press("escape")
  else if (close === "backdrop") await app.press("id:reports-backdrop", { position: { x: 4, y: 4 } })
  else await app.press(close)
  await app.waitUntil(() => !app.count("id:goal-dialog") && !app.count(dialog))
  await app.waitFor(trigger)
  await app.press(trigger)
}
function checkDraft(app: App, retained: boolean) {
  expect(app.value(input)).toBe(retained ? "准备发布" : "")
  expect(app.value(acceptance)).toBe(retained ? "安装与升级" : "")
  expect(app.value(tickets)).toBe(retained ? "desktop" : "")
  expect(app.count("text:仅跟进进度")).toBe(1)
  expect(JSON.stringify(app.storage()).includes("安装与升级")).toBe(false)
}

for (const ended of [false, true]) {
  for (const failure of [false, true]) {
    test("personal goal draft survives Escape without delegation · ended " + ended + " · owner 503 " + failure, async () => {
      let fail = false, failures = 0
      const app = await start({
        [endpoint]: { body: { ...snapshot(ended ? goal("completed") : null), reports: [first] } },
        [api + "bootstrap"]: () => {
          if (!fail) return { body: bootstrap }
          fail = false
          failures++
          return { status: 503 }
        },
      })
      await openEditor(app)
      await fillEditor(app)
      await app.press("id:goal-manage")
      if (failure) {
        fail = true
        await app.press("id:goal-start")
        await app.waitFor("id:goal-notice")
        expect(failures).toBe(1)
      }
      await reopen(app, "escape")
      await openEditor(app, "second")
      checkDraft(app, true)
      expect(posts(app)).toEqual([])
    })
  }
}

for (const receipt of ["verified", "unavailable", "different"]) {
  test("personal goal draft is consumed only by a verified start · " + receipt, async () => {
    const app = await start({
      [write]: receipt === "unavailable" ? { status: 503 } : { body: {
        ...snapshot(receipt === "verified" ? goal() : { ...goal(), ticket_ids: ["other"] }), revision: "rev-B",
      } },
    })
    await openEditor(app)
    await fillEditor(app)
    await app.press("id:goal-back")
    await reopen(app, "id:reports-close")
    await openEditor(app)
    checkDraft(app, true)
    await app.press("id:goal-start")
    await app.waitFor(receipt === "verified" ? "text:已保存" :
      "text:无法确认是否已保存。请先刷新核对，避免重复操作。没有自动重新提交。")
    await reopen(app)
    await openEditor(app)
    checkDraft(app, receipt !== "verified")
    expect(bodies(app)).toEqual([{ action: "start", objective: "准备发布", acceptance: "安装与升级",
      ticket_ids: ["desktop"], mode: "observe", language: "zh-CN", expected_revision: "rev-A" }])
  })
}

test("clearing a personal goal draft does not restore the previous edit when closing via the backdrop", async () => {
  const app = await start()
  await openEditor(app)
  await fillEditor(app)
  await reopen(app, "backdrop")
  await openEditor(app)
  checkDraft(app, true)
  for (const id of [input, acceptance, tickets]) await app.clear(id)
  await reopen(app, "backdrop")
  await openEditor(app)
  checkDraft(app, false)
  expect(posts(app)).toEqual([])
})

for (const moved of [false, true]) {
  test("personal goal draft follows verified membership even if reports fail · moved " + moved, async () => {
    let failed = false
    const app = await start({
      [api + "projects"]: () => ({ body: { projects: [
        failed && moved ? { ...project, project_path: "/elsewhere" } : project,
      ] } }),
      [inbox]: () => failed ? { status: 503 } : { body: initial },
    })
    await openEditor(app)
    await fillEditor(app)
    failed = true
    await reopen(app)
    await app.waitFor(notice)
    expect(app.count("id:report-open-first")).toBe(0)
    failed = false
    await app.press("id:reports-reload")
    await openEditor(app)
    checkDraft(app, !moved)
    expect(posts(app)).toEqual([])
  })
}

test("personal goal drafts cannot cross projects or reappear when an inaccessible project returns", async () => {
  const beta = { ...project, id: "beta", name: "另一个项目" }
  let visible = true
  const app = await start({
    [api + "projects"]: () => ({ body: { projects: visible ? [project, beta] : [beta] } }),
    [api + "projects/beta"]: { body: beta },
    [api + "projects/beta/goals"]: { body: { ...snapshot(), project_id: beta.id } },
    [inbox]: { body: { ...initial, reports: [first, { ...second, project_id: beta.id }] } },
  })
  await openEditor(app)
  await fillEditor(app)
  await reopen(app)
  await openEditor(app, "second")
  checkDraft(app, false)
  await app.press("id:goal-back")
  await openEditor(app)
  checkDraft(app, true)
  visible = false
  await reopen(app)
  await app.waitFor("id:report-open-second")
  expect(app.count("id:report-open-first")).toBe(0)
  visible = true
  await app.press("id:reports-reload")
  await openEditor(app)
  checkDraft(app, false)
  expect(posts(app)).toEqual([])
})

test("the project inside a personal inbox uses its own revision and blocks navigation while writing", async () => {
  const app = await start({
    [endpoint]: { body: { ...snapshot(goal()), reports: [first] } },
    [write]: { body: { ...snapshot(goal()), reports: [{ ...first, read: true }], revision: "rev-B" }, delay: 900 },
  })
  await app.waitFor("id:report-open-first")
  await app.press("id:report-open-first")
  await app.waitFor("id:goal-objective")
  await app.press("id:report-ack-first")
  expect(app.enabled("id:goal-back")).toBe(false)
  expect(app.enabled("id:goal-close")).toBe(false)
  await app.keyboard.press("escape")
  await app.waitFor("text:已保存")
  expect(app.count("id:goal-dialog")).toBe(1)
  expect(bodies(app)).toEqual([{ action: "ack", ids: ["first"], expected_revision: "rev-A" }])
  expect(posts(app)[0].url).toBe(endpoint + "/actions")
  await app.press("id:goal-back")
  await app.waitFor("id:report-open-first")
})

test("counts require the personal session and capability, and a status denial cannot leak report bodies", async () => {
  for (const id of ["other", supervisorId]) {
    const app = await preview(id === supervisorId ? { [api + "bootstrap"]: { body: { ...bootstrap, capabilities: [] } } } : {}, 1180, id)
    await app.waitFor("text:项目会话")
    await app.press("id:more-chat")
    await app.waitFor("id:chat-menu-projects")
    expect(app.count(compact) + app.count(trigger)).toBe(0)
    expect(get(app, status) + get(app, inbox)).toBe(0)
  }
  const app = await preview({ [status]: { status: 403 } }, 1180, supervisorId)
  await app.waitUntil(() => get(app, status) === 1 && !app.count(trigger))
  await app.press("id:more-chat")
  await app.waitFor("id:chat-menu-projects")
  expect(app.count(compact)).toBe(0)
  expect(get(app, inbox)).toBe(0)
})

test("lost access or a replaced project prevents a stale acknowledgement", async () => {
  for (const mode of ["project", "owner", "capability"]) {
    let changed = false
    const app = await start({
      [api + "projects"]: () => ({ body: { projects: [changed && mode === "project"
        ? { ...project, project_path: "/different" } : project] } }),
      [api + "bootstrap"]: () => changed && mode === "owner" ? { status: 401 }
        : { body: changed && mode === "capability" ? { ...bootstrap, capabilities: [] } : bootstrap },
    })
    await app.waitFor("id:report-ack-first")
    changed = true
    await app.press("id:report-ack-first")
    await app.waitFor("text:你已无权查看此内容。")
    expect(posts(app)).toEqual([])
    expect(app.count("id:report-row-first")).toBe(0)
    await app.press("id:reports-close")
    await app.waitUntil(() => !app.count(dialog))
    expect(app.count(trigger)).toBe(0)
  }
})

test("a pending acknowledgement never steals focus back from an operator who moved to All", async () => {
  const app = await start({
    [ack]: { body: { revision: "after", reports: [{ ...first, read: true }, second, third] }, delay: 1800 },
  })
  await app.waitFor("id:report-unread")
  await app.press("id:report-unread")
  await app.press("id:report-ack-first")
  await app.waitUntil(() => posts(app).length === 1)
  for (let i = 0; i < 3; i++) await app.keyboard.press("shift+tab")
  await app.waitFor("text:已保存")
  expect(app.count("id:report-row-third")).toBe(0)
  await app.keyboard.press("enter")
  await app.waitFor("id:report-row-third")
  expect(posts(app).length).toBe(1)
})

test("revision conflict reloads without replay and keeps the selected filter", async () => {
  let changed = false
  const app = await start({
    [inbox]: () => ({ body: changed ? { ...initial, revision: "after" } : initial }),
    [ack]: { status: 409 },
  })
  await app.waitFor("id:report-unread")
  await app.press("id:report-unread")
  changed = true
  await app.press("id:report-ack-first")
  await app.waitFor("text:保存前状态已变化。已刷新，请核对后再操作。没有自动重新提交。")
  expect(get(app, inbox)).toBe(2)
  expect(app.count("id:report-row-third")).toBe(0)
  expect(app.count("id:report-row-first")).toBe(1)
  expect(bodies(app)).toEqual([{ action: "ack", ids: ["first"], expected_revision: initial.revision }])
})

test("an acknowledgement never follows redirects or replays when the result is unknown", async () => {
  const redirect = api + "foreign"
  for (const reply of [
    { status: 307, headers: { location: redirect } },
    { status: 503 }, { body: initial },
    { body: { revision: "after", reports: [{ ...first, read: true, goal_id: "changed" }, second] } },
    { body: { ...initial, revision: "after" } },
  ]) {
    const app = await start({ [ack]: reply })
    await app.waitFor("id:report-ack-first")
    await app.press("id:report-ack-first")
    await app.waitFor(notice)
    expect(app.count("text:无法确认是否已保存。请先刷新核对，避免重复操作。没有自动重新提交。")).toBe(1)
    expect(get(app, redirect)).toBe(0)
    expect(get(app, inbox)).toBe(1)
    expect(app.count("id:report-ack-first")).toBe(0)
    expect(bodies(app)).toEqual([{ action: "ack", ids: ["first"], expected_revision: initial.revision }])
  }
})

test("returning to the inbox drops the old request and its project draft after replacement", async () => {
  let moved = false
  const app = await start({
    [api + "projects"]: () => ({ body: { projects: [moved ? { ...project, project_path: "/changed" } : project] } }),
    [api + "projects/alpha"]: () => ({ body: moved ? { ...project, project_path: "/changed" } : project }),
  })
  await app.waitFor("id:report-open-first")
  await app.press("id:report-open-first")
  await app.waitFor("id:goal-input")
  await app.type("id:goal-input", "不可转交")
  moved = true
  await app.press("id:goal-back")
  await app.waitFor("id:report-open-first")
  await app.press("id:report-open-first")
  await app.waitFor("id:goal-input")
  expect(app.value("id:goal-input")).toBe("")
  expect(posts(app)).toEqual([])
})

test("the compact inbox acknowledges every unread ID up to Bamboo's 128 report limit", async () => {
  const reports = Array.from({ length: 128 }, (_, i) => ({
    ...(i % 6 ? first : second), id: "history-" + i, read: i % 4 === 0,
  }))
  const app = await start({
    [inbox]: { body: { revision: "full", reports } },
    [ack]: { body: { revision: "after", reports: reports.map((r) => ({ ...r, read: true })) } },
  }, 430, 96)
  await app.waitFor("id:report-mark-all")
  expect(app.accessibility("id:report-unread")?.label).toBe("未读 · 96")
  await app.press("id:report-unread")
  await app.press("id:report-mark-all")
  await app.waitFor("text:暂无未读报告。")
  expect(bodies(app)).toEqual([{
    action: "ack", ids: reports.filter((r) => !r.read).map((r) => r.id), expected_revision: "full",
  }])
})
