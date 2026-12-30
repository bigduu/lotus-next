import { expect, test, type Page, type Route, type TestInfo, type WebSocketRoute } from "@playwright/test"
import type { GoalAction, ProjectGoal, ProjectGoals, ProjectReport } from "../src/services/projectGoals.js"
import { artifactFileForSource, installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"

const manager = "project-manager-alpha"
const supervisor = "bamboo-default-supervisor"
const now = "2026-12-28T09:00:00Z"
const observed = {
  ticket_count: 2, accepted_count: 1, worker_count: 1, pending: true, needs_attention: true, observed_at: now,
}
const project = (id: string, name: string, session: string) => ({
  id, name, project_manager_session_id: session, status: "active", revision: 1, resource_revision: 1,
  workspace_bindings: [], project_path: "/fixture/" + id, project_path_status: "configured", workspace_count: 0,
  schema_version: 3, sidebar: { sections: [], session_sections: {}, hidden_legacy: false },
  created_at: now, updated_at: now,
})
const goal = (status: ProjectGoal["status"]): ProjectGoal => ({
  id: "goal", objective: "准备 Windows 客户端发布", acceptance: "安装与升级测试通过，所有发布阻塞项已关闭。", ticket_ids: ["work-12"],
  status, mode: "observe", language: "zh-CN", created_at: now, expires_at: "2027-01-27T09:00:00Z",
  last_check_at: now, next_check_at: "2026-12-28T11:00:00Z", progress: "安装测试已通过，升级测试在等待新构建。",
  steps: [{ text: "验证全新安装", status: "done" }, { text: "核对升级日志", status: "doing" }, { text: "确认发布清单", status: "todo" }],
  blocker: "等待签名后的 Windows 安装包", next_reason: "在下一个构建窗口检查升级测试结果。", reason: null,
})
const report = (id: string, text: string): ProjectReport => ({
  id, goal_id: "goal", project_id: id, text, kind: "blocked", created_at: now, read: false,
})

async function captureDialog(page: Page, info: TestInfo, name: string) {
  const dialog = page.getByRole("dialog")
  await page.screenshot({ path: info.outputPath(name), animations: "disabled" })
  const overflow = await dialog.evaluate(el => [el, ...Array.from(el.querySelectorAll("*"))]
    .filter(node => node.clientWidth && node.scrollWidth > node.clientWidth + 1
      && (node === el || ["auto", "scroll"].includes(getComputedStyle(node).overflowX)))
    .map(node => [node.tagName, node.clientWidth, node.scrollWidth]))
  expect(overflow).toEqual([])
}

async function setup(page: Page, mode: "manager" | "reports" | "legacy" | "guest" = "manager", initial: ProjectGoal | null = null) {
  const personal = mode === "reports"
  const id = personal ? supervisor : manager
  await page.addInitScript(session => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", "zh-CN")
    localStorage.setItem("lotus_next_last_session", session)
    localStorage.setItem("lotus.sidebar.grouping-mode.v1", "project")
  }, id)
  let feed: WebSocketRoute | undefined
  const runtime = await installArtifactRuntime(page, standaloneScenario,
    [{ id: "old", role: "user", content: "上次聊过发布计划", created_at: now }], {
      sessionId: id,
      onFeedSubscribed(socket) { feed = socket },
      bootstrapCapabilities: mode === "legacy" ? ["supervisor.personal_ledger.v1"] : ["projects.manager_goals.v1"],
      bootstrapRequestState: mode === "guest" ? "unauthenticated" : "local_bypass",
    })
  const projects = [project("alpha", "桌面客户端", manager), project("beta", "移动应用", "project-manager-beta")]
  async function changeProject(change: { status: "archived" } | { project_path: string }) {
    await expect.poll(() => !!feed).toBe(true)
    const current = Object.assign(projects[0], change)
    const seq = current.revision++
    feed!.send(JSON.stringify({ ch: "feed", seq, event: { seq, ts: now, event: {
      type: current.status === "archived" ? "project_archived" : "project_updated",
      project_id: current.id, revision: current.revision,
    } } }))
  }
  const sessions = [{
    id, title: personal ? "Supervisor" : "桌面客户端发布", title_version: personal ? 0 : 1, kind: "root", root_session_id: id,
    project_id: personal ? null : "alpha", model: "fixture-model", model_ref: { provider: "fixture-provider", model: "fixture-model" },
    permission_mode: "default", thinking_mode: personal ? "ultra" : "standard",
    root_orchestration_only: personal, root_mode_transition_epoch: 1,
    root_mode_birth_token: "a".repeat(64), created_at: now, updated_at: now, message_count: 1,
  }]
  await page.route("**/api/v1/sessions?*", route => route.fulfill({ json: { sessions, total: 1, limit: 200, offset: 0 } }))
  await page.route("**/api/v1/sessions/" + id, route => route.fulfill({ json: { session: sessions[0] }, headers: { ETag: '"1"' } }))
  await page.route("**/api/v1/supervisor/default/approvals", route => route.fulfill({ json: { approvals: [] } }))
  await page.route("**/api/v1/projects", route => route.fulfill({ json: { projects } }))
  await page.route("**/api/v1/projects/alpha", route => route.fulfill({ json: projects[0] }))
  await page.route("**/api/v1/projects/alpha/scan", route => route.fulfill({ status: 404, json: {} }))
  await page.route("**/api/v1/tickets/sprints/list", route => route.fulfill({ status: 404, json: {} }))
  await page.route("**/api/v1/tickets/project-board", route => route.fulfill({ json: {
    snapshot: { commit: "snapshot", seq: 5, authority_epoch: 1 }, index_seq: 5, coverage: "authoritative_scope",
    truncated: false, omitted_count: 0, next_cursor: null,
    data: { project_id: "alpha", counts: { todo: 0, doing: 0, testing: 0, done: 0, blocked: 0, cancelled: 0, total: 0 }, rows: [] },
  } }))
  const data: ProjectGoals = { project_id: "alpha", revision: "1", activity: { paused: false, needs_resume: false, scan_enabled: false },
    goal: initial, reports: [] }
  const inbox = { revision: "1", reports: [
    { ...report("alpha", "Windows 安装包等待签名。"), origin: "manager", evidence: observed },
    { ...report("beta", "移动端专属报告正文"), kind: "completed", origin: "host", evidence: null },
  ] }
  const calls = { reads: 0, reports: 0, counts: 0, posts: [] as GoalAction[], acks: [] as string[][], redirect: 0, fail: 0 }
  page.on("request", req => { if (req.url().endsWith("/replayed-post")) calls.redirect++ })
  await page.route("**/api/v1/personal/project-reports**", route => {
    const req = route.request()
    if (req.url().endsWith("/status")) {
      calls.counts++
      return route.fulfill({ json: { unread: inbox.reports.filter(r => !r.read).length } })
    }
    if (req.method() === "GET") calls.reports++
    else {
      const body = req.postDataJSON()
      expect(body.action).toBe("ack")
      expect(body.expected_revision).toBe(inbox.revision)
      calls.acks.push(body.ids)
      inbox.revision += "1"
      for (const item of inbox.reports) if (body.ids.includes(item.id)) item.read = true
    }
    return route.fulfill({ json: inbox })
  })
  await page.route("**/api/v1/projects/*/goals**", route => {
    const req = route.request()
    expect(req.url()).toContain("/projects/alpha/goals")
    if (req.method() === "GET") calls.reads++
    else {
      const body = req.postDataJSON() as GoalAction & { expected_revision: string }
      expect(body.expected_revision).toBe(data.revision)
      expect(body).not.toHaveProperty("project_id")
      calls.posts.push(body)
      if (calls.fail === 307) return route.fulfill({ status: 307, headers: { Location: "/replayed-post" } })
      if (calls.fail) return route.fulfill({ status: calls.fail, json: { error: "private host error" } })
      data.revision += "1"
      switch (body.action) {
        case "start": data.goal = { ...goal("active"), mode: body.mode, objective: body.objective, evidence: { ...observed, worker_count: 0 },
          acceptance: body.acceptance, ticket_ids: body.ticket_ids }; break
        case "approve": data.goal = { ...goal("active"), mode: body.mode }; break
        case "approve_plan":
          data.goal!.planned_tickets = ["win-build", "win-test"]
          delete data.goal!.proposed_plan
          data.goal!.reason = "cooldown"
          break
        case "reject_plan":
          delete data.goal!.proposed_plan
          data.goal!.status = "paused"
          break
        case "pause": data.goal!.status = "paused"; break
        case "resume": data.goal!.status = "active"; break
        case "stop": data.goal!.status = "stopped"; break
        case "complete": data.goal!.status = "completed"; break
        case "resume_activity": data.activity.paused = data.activity.needs_resume = false; break
        case "pause_activity": data.activity.paused = true; break
        case "ack": data.reports.forEach(r => { if (body.ids.includes(r.id)) r.read = true }); break
      }
    }
    return route.fulfill({ json: data })
  })
  await page.goto(standaloneScenario.entryUrl)
  const entry = page.getByRole("button", { name: "项目目标", exact: true })
  const dialog = page.getByRole("dialog")
  const button = (name: string) => dialog.getByRole("button", { name, exact: true })
  await expect(page.locator("h1[data-session-title]")).toContainText(personal ? "个人助手" : "桌面客户端发布")
  return { data, inbox, runtime, entry, button, dialog, calls, changeProject }
}

test("a manager with history can delegate only after explicit consent and stop without a chat turn", async ({ page }, info) => {
  const { entry, dialog, button, calls, runtime } = await setup(page)
  await expect(entry).toBeVisible()
  expect(calls.reads).toBe(0)
  expect(runtime.staticUrls.some(url => url.includes("ProjectGoalDialog-"))).toBe(false)
  await entry.click()
  await dialog.getByRole("textbox", { name: "项目要达成什么目标？" }).fill("准备 Windows 客户端发布")
  await dialog.getByRole("textbox", { name: "验收标准" }).fill("安装与升级测试通过，所有发布阻塞项已关闭。")
  const tickets = dialog.getByRole("textbox", { name: "工单 ID" })
  await tickets.fill("work-12\nwork-12")
  await expect(button("仅跟进进度")).toBeDisabled()
  await tickets.fill("work-12\nwork-13")
  await expect(dialog.getByText(/留空.*后续新增工单.*只读查看 Worker 状态/)).toBeVisible()
  await expect(dialog.getByRole("checkbox")).not.toBeChecked()
  await expect(dialog.getByText(/含返工.*不会派发其他工单.*审批或验收/)).toBeVisible()
  await dialog.getByRole("checkbox").check()
  await captureDialog(page, info, "goal-consent.png")
  await button("允许检查并自动派工").click()
  await expect(dialog.getByRole("heading", { name: "准备 Windows 客户端发布" })).toBeInViewport({ ratio: 1 })
  await expect(dialog.getByText("等待签名后的 Windows 安装包")).toBeVisible()
  const accepted = dialog.getByRole("progressbar", { name: "共 2 张工单，已验收 1 张" })
  await expect(accepted).toHaveAttribute("max", "2")
  await expect(accepted).toHaveAttribute("value", "1")
  await expect(dialog.getByText("共 2 张工单，已验收 1 张")).toBeVisible()
  await expect(dialog.getByText("跟进中的 Worker 0 个")).toBeVisible()
  await expect(dialog.getByText("仍有工作待处理")).toBeVisible()
  await expect(dialog.getByText("需要关注")).toBeVisible()
  await expect(dialog.getByText("核对升级日志")).toBeVisible()
  await expect(dialog.getByText(/下一个构建窗口/)).toBeVisible()
  await expect(dialog.getByText(/下次检查/)).toBeVisible()
  expect(calls.posts[0]).toMatchObject({ action: "start", mode: "manage", language: "zh-CN", ticket_ids: ["work-12", "work-13"] })
  if (info.project.name === "desktop-chromium") {
    await expect(button("暂停项目")).toBeInViewport({ ratio: 1 })
  }
  await captureDialog(page, info, "goal-progress.png")
  await button("暂停").click()
  await button("继续跟进").click()
  await button("结束目标").click()
  await button("确认结束").click()
  await expect(button("设定新目标")).toBeVisible()
  expect(calls.posts.map(call => call.action)).toEqual(["start", "pause", "resume", "stop"])
  expect([calls.reports, calls.counts]).toEqual([0, 0])
  expect(runtime.pageErrors).toEqual([])
  expect(runtime.consoleErrors).toEqual([])
})

for (const action of ["start", "approve"] as const) {
  test("a host without ticket dispatch allows observing only on " + action, async ({ page }) => {
    const { entry, dialog, data, button, calls, runtime } = await setup(page, "manager", action === "start" ? null : goal("proposed"))
    data.dispatch_enabled = action === "start"
    await entry.click()
    if (action === "start") {
      await dialog.getByRole("textbox", { name: "项目要达成什么目标？" }).fill("发布")
      await dialog.getByRole("textbox", { name: "验收标准" }).fill("测试通过")
      await dialog.getByRole("checkbox").check()
      data.dispatch_enabled = false
      data.revision = "2"
      await button("刷新").click()
    }
    await expect(dialog.getByText(/你确认后才开始跟进，授权最长 30 天/)).toBeVisible()
    expect(calls.posts).toHaveLength(0)
    await expect(dialog.getByText("此主机未开启工单派发。")).toBeVisible()
    await expect(dialog.getByRole("checkbox")).toHaveCount(0)
    await expect(button("允许检查并自动派工")).toHaveCount(0)
    await button("仅跟进进度").click()
    await button("暂停").click()
    await button("继续跟进").click()
    await expect(button("结束目标")).toBeVisible()
    expect(calls.posts[0]).toMatchObject({ action, mode: "observe" })
    expect(calls.posts.map(value => value.action)).toEqual([action, "pause", "resume"])
    expect(runtime.pageErrors).toEqual([])
    expect(runtime.consoleErrors).toEqual([])
  })
}

test("a manager assessment cannot turn an empty board into verified acceptance", async ({ page }, info) => {
  const { entry, dialog, runtime } = await setup(page, "manager", {
    ...goal("active"), ticket_ids: [], progress: "所有工单已通过验收。", blocker: null,
    evidence: { ticket_count: 0, accepted_count: 0, worker_count: 0, pending: false, needs_attention: false, observed_at: now },
  })
  await entry.click()
  await expect(dialog.getByText("经理判断")).toBeVisible()
  await expect(dialog.getByText(/整个项目看板.*后续新增工单/)).toBeVisible()
  await expect(dialog.getByText("所有工单已通过验收。")).toBeVisible()
  await expect(dialog.getByText("经理计划")).toBeVisible()
  const summary = dialog.locator("section").filter({ hasText: "Bamboo 实测" })
  await expect(summary).toContainText("共 0 张工单，已验收 0 张")
  await expect(summary.getByRole("progressbar")).toHaveCount(0)
  await expect(summary).toContainText("跟进中的 Worker 0 个")
  await expect(summary.locator("time")).toHaveAttribute("datetime", now)
  await expect(summary).not.toContainText("所有工单已通过验收")
  await captureDialog(page, info, "goal-evidence.png")
  expect(runtime.pageErrors).toEqual([])
  expect(runtime.consoleErrors).toEqual([])
})

test("waiting for changes preserves consent and explains when checks can restart", async ({ page }, info) => {
  const { entry, dialog, data, button, calls, runtime } = await setup(page, "manager", {
    ...goal("active"), mode: "manage", ticket_ids: [], reason: "changes", next_check_at: null, next_reason: null,
    blocker: "等待工单验收", evidence: { ...observed, needs_attention: false },
  })
  data.dispatch_enabled = true
  await entry.click()
  const changeNotice = dialog.getByText(/状态变化.*自动复查.*不调用模型/)
  await expect(changeNotice).toBeVisible()
  await expect(dialog.getByText("跟进中的 Worker 1 个")).toBeVisible()
  await expect(dialog.getByText(/下次检查/)).toHaveCount(0)
  await expect(button("继续跟进")).toHaveCount(0)
  await expect(button("暂停")).toBeEnabled()
  await expect(button("结束目标")).toBeEnabled()
  await changeNotice.scrollIntoViewIfNeeded()
  await captureDialog(page, info, "goal-changes.png")
  await button("暂停项目").click()
  await expect(button("恢复项目")).toBeInViewport({ ratio: 1 })
  await expect(changeNotice).toHaveCount(0)
  await button("恢复项目").click()
  await expect(changeNotice).toBeVisible()
  data.activity = { paused: true, needs_resume: true, scan_enabled: false }
  data.dispatch_enabled = false
  data.revision = "restarted"
  await button("刷新").click()
  await expect(dialog.getByText("重启后等待你恢复")).toBeVisible()
  await expect(changeNotice).toHaveCount(0)
  await expect(dialog.getByText(/未开启工单派发.*请先暂停此目标/)).toBeVisible()
  await expect(button("恢复项目")).toBeDisabled()
  await expect(button("暂停")).toBeEnabled()
  await expect(button("结束目标")).toBeEnabled()
  await button("恢复项目").scrollIntoViewIfNeeded()
  await captureDialog(page, info, "goal-dispatch-off.png")
  await button("暂停").click()
  await expect(dialog.getByText(/请先暂停此目标/)).toHaveCount(0)
  await expect(button("恢复项目")).toBeEnabled()
  await button("恢复项目").click()
  await expect(button("继续跟进")).toBeDisabled()
  await expect(dialog.getByText("此主机未开启工单派发。")).toBeVisible()
  await expect(changeNotice).toHaveCount(0)
  await button("结束目标").click()
  await button("确认结束").click()
  await expect(button("设定新目标")).toBeVisible()
  expect(calls.posts.map(value => value.action)).toEqual(["pause_activity", "resume_activity", "pause", "resume_activity", "stop"])
  expect(runtime.pageErrors).toEqual([])
  expect(runtime.consoleErrors).toEqual([])
})

test("revoked dispatch blocks resuming and renewing managed goals but still allows review", async ({ page }) => {
  const { entry, dialog, data, button, calls, runtime } = await setup(page, "manager", { ...goal("expired"), mode: "manage" })
  data.dispatch_enabled = false
  await entry.click()
  await expect(dialog.getByText("此主机未开启工单派发。")).toBeVisible()
  await expect(button("续期 30 天")).toBeDisabled()
  await expect(button("结束目标")).toBeEnabled()
  data.goal = { ...goal("review"), mode: "manage" }
  data.revision = "2"
  await button("刷新").click()
  await expect(button("继续跟进")).toBeDisabled()
  await expect(button("确认达标")).toBeEnabled()
  await button("确认达标").click()
  await button("确认完成目标").click()
  await expect(button("设定新目标")).toBeVisible()
  expect(calls.posts.map(value => value.action)).toEqual(["complete"])
  expect(runtime.pageErrors).toEqual([])
  expect(runtime.consoleErrors).toEqual([])
})

test("a restarted managed goal shows its grant without claiming to be running until owner resume", async ({ page }, info) => {
  const { entry, data, dialog, button, calls, runtime } = await setup(page, "manager", {
    ...goal("active"), mode: "manage", blocker: null,
  })
  data.activity = { paused: true, needs_resume: true, scan_enabled: true }
  data.dispatch_enabled = true
  await entry.click()
  await expect(dialog.getByText("重启后等待你恢复")).toBeVisible()
  await expect(dialog.getByText("之前开启的后台扫描也将恢复。")).toBeVisible()
  await expect(dialog.getByText("work-12")).toBeVisible()
  await expect(dialog.getByText("已授权自动派工")).toBeVisible()
  const active = dialog.getByText("跟进中", { exact: true })
  const next = dialog.getByText(/下次检查/)
  await expect(active).toHaveCount(0)
  await expect(next).toHaveCount(0)
  await expect(dialog.getByText(/下一个构建窗口/)).toHaveCount(0)
  await captureDialog(page, info, "goal-resume-managed.png")
  expect(calls.posts).toEqual([])
  await button("恢复项目").click()
  await expect(active).toBeVisible()
  await expect(next).toBeVisible()
  await expect(dialog.getByText(/下一个构建窗口/)).toBeVisible()
  expect(calls.posts).toEqual([{ action: "resume_activity", expected_revision: "1" }])
  expect(runtime.pageErrors).toEqual([])
  expect(runtime.consoleErrors).toEqual([])
})

test("project restart suspension does not opt a paused goal or scan back in", async ({ page }, info) => {
  const { data, dialog, button, calls } = await setup(page, "manager", goal("paused"))
  data.activity = { paused: true, needs_resume: true, scan_enabled: false }
  await page.getByRole("button", { name: "工单", exact: true }).first().click()
  await page.locator("#project-work-pane").getByRole("button", { name: "项目目标" }).click()
  await expect(dialog.getByText("重启后等待你恢复")).toBeVisible()
  await expect(dialog.getByText(/后台扫描会保持暂停/)).toBeVisible()
  await expect(button("继续跟进")).toHaveCount(0)
  await captureDialog(page, info, "goal-restart.png")
  expect(calls.posts).toEqual([])
  await button("恢复项目").click()
  await expect(button("继续跟进")).toBeVisible()
  expect(calls.posts).toEqual([{ action: "resume_activity", expected_revision: "1" }])
})

async function openUnread(page: Page) {
  const fixture = await setup(page, "reports")
  await page.locator("[data-personal-bot-menu]").click()
  await page.getByRole("button", { name: /项目报告.*2 份未读报告/ }).click()
  await fixture.button("未读").click()
  return fixture
}

test("Personal Bot keeps keyboard triage on the next unread action and then the filter", async ({ page }) => {
  const { dialog, button, calls, runtime } = await openUnread(page)
  const writes: Route[] = []
  await page.route("**/personal/project-reports/actions", route => { writes.push(route) })
  const ack = button("标为已读")
  await ack.first().focus()
  await page.keyboard.down("Enter")
  await expect.poll(() => writes.length).toBe(1)
  await expect(dialog.getByText("正在保存…")).toBeVisible()
  await expect(ack.first()).toBeDisabled()
  await page.keyboard.down("Enter")
  await writes[0].fallback()
  await expect(ack).toHaveCount(1)
  await expect(ack).toBeFocused()
  // A held key must not acknowledge the next card after focus moves.
  await page.keyboard.down("Enter")
  await page.keyboard.up("Enter")
  await expect(ack).toBeEnabled()
  expect(writes).toHaveLength(1)
  await page.keyboard.press("Enter")
  await expect.poll(() => writes.length).toBe(2)
  await writes[1].fallback()
  await expect(dialog.getByText("暂无未读报告。")).toBeVisible()
  await expect(button("未读")).toBeFocused()
  await expect(button("未读")).toHaveAttribute("aria-pressed", "true")
  expect(calls.acks).toEqual([["alpha"], ["beta"]])
  expect([calls.reads, calls.posts.length, writes.length]).toEqual([0, 0, 2])
  expect(runtime.pageErrors).toEqual([])
})

test("Personal Bot keeps keyboard focus on a surviving report unless the user moves", async ({ page }) => {
  const { dialog, button, calls, inbox, runtime } = await openUnread(page)
  const reads: Route[] = []
  await page.route("**/personal/project-reports", route => { reads.push(route) })
  const refresh = async () => {
    const n = reads.length
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")))
    await expect.poll(() => reads.length).toBe(n + 1)
    return reads[n]
  }
  const open = dialog.getByRole("article").filter({ hasText: "移动端专属报告正文" })
    .getByRole("button", { name: "查看项目目标" })
  await open.focus()
  const same = await refresh()
  const response = page.waitForResponse(r => r.url().endsWith("/personal/project-reports"))
  await same.fallback()
  await (await response).finished()
  await expect(open).toBeFocused()

  const changed = await refresh()
  inbox.revision = "2"
  inbox.reports[0].text = "Windows 新进展"
  inbox.reports.reverse()
  await changed.fallback()
  await expect(dialog.getByText("Windows 新进展")).toBeVisible()
  await expect(open).toBeFocused()

  const held = await refresh()
  await button("刷新").focus()
  inbox.revision = "3"
  inbox.reports[1].text = "Windows 已签名"
  await held.fallback()
  await expect(dialog.getByText("Windows 已签名")).toBeVisible()
  await expect(button("刷新")).toBeFocused()
  expect([calls.acks, calls.reads, calls.posts]).toEqual([[], 0, []])
  expect(runtime.pageErrors).toEqual([])
})

test("Personal Bot returns to the previous unread card and drops revoked reports", async ({ page }) => {
  const { dialog, button, calls, runtime } = await openUnread(page)
  const ack = button("标为已读")
  await ack.last().focus()
  await page.keyboard.press("Enter")
  await expect(ack).toHaveCount(1)
  await expect(ack).toBeFocused()
  expect(calls.acks).toEqual([["beta"]])
  await page.route("**/personal/project-reports", route => route.fulfill({ status: 403, json: {} }))
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")))
  await expect(dialog.getByRole("alert")).toContainText("你已无权查看")
  await expect(dialog.getByRole("article")).toHaveCount(0)
  await expect(ack).toHaveCount(0)
  await expect(button("查看项目目标")).toHaveCount(0)
  expect(runtime.pageErrors).toEqual([])
  expect([calls.reads, calls.posts]).toEqual([0, []])
})

test("Personal Bot keeps the unread filter after the final acknowledgement and can show read history", async ({ page }, info) => {
  const { dialog, button, calls, runtime } = await setup(page, "reports")
  await page.locator("[data-personal-bot-menu]").click()
  await page.getByRole("button", { name: /项目报告.*2 份未读报告/ }).click()
  const desktop = dialog.getByRole("article").filter({ hasText: "Windows 安装包等待签名。" })
  const mobile = dialog.getByRole("article").filter({ hasText: "移动端专属报告正文" })
  await expect(button("全部")).toHaveAttribute("aria-pressed", "true")
  await expect(desktop).toBeVisible()
  await expect(mobile).toBeVisible()
  expect(calls.acks).toEqual([])
  await desktop.getByRole("button", { name: "标为已读" }).click()
  await expect(button("标为已读")).toHaveCount(1)
  await button("未读").click()
  await expect(desktop).toHaveCount(0)
  await expect(mobile).toBeVisible()
  await captureDialog(page, info, "project-reports-unread.png")
  expect(calls.acks).toEqual([["alpha"]])
  await mobile.getByRole("button", { name: "标为已读" }).click()
  await expect(dialog.getByText("暂无未读报告。")).toBeVisible()
  await expect(button("未读")).toHaveAttribute("aria-pressed", "true")
  await expect(dialog.getByRole("article")).toHaveCount(0)
  await button("全部").click()
  await expect(desktop).toBeVisible()
  await expect(mobile).toBeVisible()
  await expect(button("标为已读")).toHaveCount(0)
  expect(calls.acks).toEqual([["alpha"], ["beta"]])
  expect(calls.posts).toEqual([])
  expect(calls.reads).toBe(0)
  expect(runtime.pageErrors).toEqual([])
  expect(runtime.consoleErrors).toEqual([])
})

test("Personal Bot opens cross-project reports only on demand and leaves other reports behind", async ({ page }, info) => {
  const { dialog, button, calls, runtime } = await setup(page, "reports", {
    ...goal("review"), progress: "安装和升级测试均已通过，请确认发布目标。", blocker: null,
    next_reason: null, next_check_at: null, steps: [{ text: "验证安装与升级", status: "done" }],
  })
  await expect.poll(() => calls.counts).toBeGreaterThan(0)
  expect([calls.reports, calls.reads]).toEqual([0, 0])
  await expect(page.locator("[data-personal-bot-menu]")).toContainText("2")
  await page.locator("[data-personal-bot-menu]").click()
  await page.getByRole("button", { name: /项目报告.*2 份未读报告/ }).click()
  await expect(dialog.getByText("移动端专属报告正文")).toBeVisible()
  const managerReport = dialog.getByRole("article").filter({ hasText: "经理判断" })
  await expect(managerReport).toContainText("Windows 安装包等待签名。")
  await expect(managerReport).toContainText("共 2 张工单，已验收 1 张")
  const hostReport = dialog.getByRole("article").filter({ hasText: "Bamboo 记录" })
  await expect(hostReport).toContainText("移动端专属报告正文")
  await expect(hostReport).not.toContainText("Bamboo 实测")
  await captureDialog(page, info, "project-reports.png")
  await button("标为已读").first().click()
  await expect(button("标为已读")).toHaveCount(1)
  await button("查看项目目标").first().click()
  await expect(button("确认达标")).toBeVisible()
  await expect(page.getByText("移动端专属报告正文")).toHaveCount(0)
  await expect(dialog.getByText("Bamboo 实测")).toHaveCount(0)
  await button("确认达标").click()
  await expect(dialog.getByText(/先逐票验收.*只完成项目目标/)).toBeVisible()
  await button("确认完成目标").scrollIntoViewIfNeeded()
  await captureDialog(page, info, "goal-confirm.png")
  await button("确认完成目标").click()
  await expect(button("设定新目标")).toBeVisible()
  await button("项目报告").click()
  await expect(dialog.getByText("移动端专属报告正文")).toBeVisible()
  expect(calls.posts.map(item => item.action)).toEqual(["complete"])
  expect(runtime.pageErrors).toEqual([])
  expect(runtime.consoleErrors).toEqual([])
})

for (const outcome of ["archived", "saved"] as const) {
  test("a linked project write locks the Personal Bot dialog until " + outcome, async ({ page }) => {
    const { dialog, button, changeProject, runtime } = await setup(page, "reports", goal("active"))
    const writes: Route[] = []
    await page.route("**/api/v1/projects/alpha/goals/actions", route => { writes.push(route) })
    await page.locator("[data-personal-bot-menu]").click()
    await page.getByRole("button", { name: /项目报告.*2 份未读报告/ }).click()
    await button("查看项目目标").first().click()
    await button("暂停").click()
    await expect.poll(() => writes.length).toBe(1)
    await expect(dialog.getByText("正在保存…")).toBeVisible()
    await expect(button("关闭")).toHaveCount(0)
    await page.keyboard.press("Escape")
    await expect(dialog.getByText("正在保存…")).toBeVisible()
    if (outcome === "archived") {
      await changeProject({ status: "archived" })
      await expect(dialog.getByRole("alert")).toContainText("你已无权查看")
      await expect(dialog.getByText("等待签名后的 Windows 安装包")).toHaveCount(0)
    } else {
      await writes[0].fallback()
      await expect(button("继续跟进")).toBeVisible()
    }
    await expect(button("关闭")).toBeVisible()
    // The disabled or replaced action loses focus. Wait for the modal to regain
    // keyboard focus before sending Escape, including after a project vanishes.
    await expect(dialog.and(page.locator(":focus-within"))).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(dialog).toHaveCount(0)
    if (outcome === "archived") await writes[0].abort()
    expect(writes).toHaveLength(1)
    expect(runtime.pageErrors).toEqual([])
    expect(runtime.consoleErrors).toEqual([])
  })
}

test("moving a project invalidates its open draft and consent even with the same ID", async ({ page }) => {
  const { dialog, entry, calls, changeProject, runtime } = await setup(page)
  await entry.click()
  const draft = dialog.getByRole("textbox", { name: "验收标准" })
  await draft.fill("仅限旧目录")
  await dialog.getByRole("checkbox").check()
  await changeProject({ project_path: "/fixture/moved" })
  await expect(draft).toHaveValue("")
  await expect(dialog.getByRole("checkbox")).not.toBeChecked()
  expect(calls.reads).toBe(2)
  expect(calls.posts).toEqual([])
  expect(runtime.pageErrors).toEqual([])
  expect(runtime.consoleErrors).toEqual([])
})

test("a stale or redirected proposal approval cannot replay or keep authorization checked", async ({ page }, info) => {
  const { entry, dialog, calls, button } = await setup(page, "manager", {
    ...goal("proposed"), progress: null, steps: [], blocker: null, next_reason: null,
    next_check_at: null, last_check_at: null, expires_at: null,
  })
  await entry.click()
  await expect(dialog.getByRole("checkbox")).not.toBeChecked()
  await captureDialog(page, info, "goal-proposal.png")
  await dialog.getByRole("checkbox").check()
  calls.fail = 409
  await button("允许检查并自动派工").click()
  await expect(dialog.getByRole("alert")).toContainText("状态已变化")
  await expect(dialog.getByRole("checkbox")).not.toBeChecked()
  calls.fail = 307
  await button("仅跟进进度").click()
  await expect(dialog.getByRole("alert")).toContainText("无法确认是否已保存")
  expect(calls.posts).toEqual([
    { action: "approve", mode: "manage", language: "zh-CN", id: "goal", expected_revision: "1" },
    { action: "approve", mode: "observe", language: "zh-CN", id: "goal", expected_revision: "1" },
  ])
  expect(calls.redirect).toBe(0)
})

test("closing a draft preserves its text but requires new consent, expiry requires explicit renewal", async ({ page }) => {
  const { entry, dialog, data, calls, button } = await setup(page)
  await entry.click()
  const draft = dialog.getByRole("textbox", { name: "验收标准" })
  await draft.fill("不丢失草稿")
  await dialog.getByRole("checkbox").check()
  await page.keyboard.press("Escape")
  await expect(dialog).toHaveCount(0)
  await entry.click()
  await expect(draft).toHaveValue("不丢失草稿")
  await expect(dialog.getByRole("checkbox")).not.toBeChecked()
  data.goal = { ...goal("expired"), mode: "manage" }
  data.revision = "2"
  await button("刷新").click()
  await expect(button("继续跟进")).toHaveCount(0)
  await expect(button("续期 30 天")).toBeVisible()
  expect(calls.posts).toEqual([])
  await button("续期 30 天").click()
  await expect(button("暂停")).toBeVisible()
  expect(calls.posts).toEqual([{ action: "resume", id: "goal", expected_revision: "2" }])
})

test("a failed goal module retries locally", async ({ page }) => {
  const file = await artifactFileForSource("src/solid/project-goals/ProjectGoalDialog.tsx")
  const alternate = await artifactFileForSource("src/solid/project-goals/ProjectGoalDialog.tsx?goals-retry")
  const { entry, dialog, calls, button, runtime } = await setup(page)
  await page.route("**/" + file, route => route.abort("failed"))
  await entry.click()
  await expect(dialog.getByRole("alert")).toContainText("无法加载项目详情")
  expect(calls.reads).toBe(0)
  await button("重试").click()
  await expect(button("仅跟进进度")).toBeVisible()
  expect(runtime.staticUrls.some(url => url.endsWith(alternate))).toBe(true)
})

for (const mode of ["legacy", "guest"] as const) {
  test("no project goal access for " + mode, async ({ page }) => {
    const { entry, calls } = await setup(page, mode)
    await expect(entry).toHaveCount(0)
    expect([calls.reads, calls.reports, calls.counts, calls.posts.length]).toEqual([0, 0, 0, 0])
  })
}

function ticketProposal(): ProjectGoal {
  return { ...goal("active"), mode: "manage", reason: "owner", next_check_at: null, steps: [],
    progress: "先生成带签名的安装包，再验证从稳定版升级。", blocker: "请审核工单计划。", next_reason: null, ticket_ids: [],
    expires_at: new Date(Date.now() + 29 * 86400_000).toISOString(),
    proposed_plan: [
      { title: "生成安装包", objective: "构建 Windows 测试版安装包", acceptance: "签名验证通过", depends_on: [] },
      { title: "验证升级路径", objective: "从上一个稳定版升级到测试版", acceptance: "升级后用户设置完整保留", depends_on: [1] },
    ] }
}

test("the owner can approve the displayed plan and open its exact board ticket", async ({ page }, info) => {
  const { entry, dialog, button, data, calls } = await setup(page, "manager", ticketProposal())
  data.dispatch_enabled = true
  await entry.click()
  await expect(dialog.getByText("依赖 #1")).toBeVisible()
  await expect(dialog.getByText("你已暂停这项跟进。")).toHaveCount(0)
  await expect(dialog.getByText("升级后用户设置完整保留")).toBeVisible()
  await captureDialog(page, info, "ticket-plan.png")
  await button("创建 2 张工单").click()
  await expect(dialog.getByText("已创建的工单")).toBeVisible()
  expect(calls.posts).toEqual([{ action: "approve_plan", expected_revision: "1", id: "goal" }])
  await page.route("**/api/v1/tickets/project-board", route => route.fulfill({ json: {
    snapshot: { commit: "snapshot", seq: 6, authority_epoch: 1 }, index_seq: 6, coverage: "authoritative_scope",
    truncated: false, omitted_count: 0, next_cursor: null,
    data: { project_id: "alpha", counts: { todo: 1, doing: 0, testing: 0, done: 0, blocked: 0, cancelled: 0, total: 1 },
      rows: [{ ticket: { id: "win-test", scope_id: "scope", kind: "work", state: "ready", generation: 0,
        record_revision: 1, contract_revision: 1, updated_seq: 6, archived: false, depends_on: [], paused: false,
        contract: { title: "验证升级路径", objective: "核对升级结果", constraints: [], acceptance: ["配置保留"] },
        active_assignment: null, current_submission: null, accepted_submission: null, blocked: null },
        stage: "todo", context: null, adopted_context: null }] },
  } }))
  await dialog.getByRole("button", { name: /查看工单 2/ }).click()
  await expect(dialog).toHaveCount(0)
  await expect(page.locator("[data-project-work-task-detail]")).toContainText("核对升级结果")
  expect(calls.posts).toHaveLength(1)
})

test("declining a plan pauses the goal without accepting any work", async ({ page }) => {
  const { entry, button, data, calls } = await setup(page, "manager", ticketProposal())
  data.dispatch_enabled = true
  await entry.click()
  await button("拒绝并暂停").click()
  await expect(button("继续跟进")).toBeVisible()
  await expect(button("创建 2 张工单")).toHaveCount(0)
  expect(calls.posts).toEqual([{ action: "reject_plan", expected_revision: "1", id: "goal" }])
})
