import { expect, test, type Page } from "@playwright/test"
import type { FollowupAction, FollowupSnapshot, Watch } from "../src/services/personalFollowups.js"
import { artifactFileForSource, installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"

const ownerId = "bamboo-default-supervisor"
const now = "2026-10-05T09:00:00Z"
const feature = "supervisor.personal_followups.v1"
const title = "简报与主动跟进"
const initial = (): FollowupSnapshot => ({
  paused: false, revision: "1", settings: null, next_brief_at: null, watches: [], reports: [],
})
const watch = (status: Watch["status"]): Watch => ({
  id: "watch", goal: "等确认到货时间", source: { kind: "inbox" }, status,
  next_check_at: null, last_check_at: null, expires_at: "2026-10-12T09:00:00Z", reason: null,
})

async function setup(page: Page, mode: "owner" | "history" | "guest" | "legacy" | "missing" | "other" = "owner",
  data = initial(), missingAsset?: string) {
  const id = mode === "missing" || mode === "other" ? "other-chat" : ownerId
  const history = mode === "history" ? [{ id: "old-message", role: "user", content: "上次讨论", created_at: now }] : []
  await page.addInitScript(session => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_next_last_session", session)
  }, id)
  const runtime = await installArtifactRuntime(page, standaloneScenario, history, {
    sessionId: id,
    bootstrapCapabilities: mode === "legacy" ? ["supervisor.personal_ledger.v1"]
      : mode === "owner" ? [feature] : [feature, "supervisor.personal_ledger.v1"],
    bootstrapRequestState: mode === "guest" ? "unauthenticated" : "local_bypass",
  })
  const sessions = (mode === "other" ? [id, ownerId] : [id]).map(item => ({
    id: item, title: item === ownerId ? "Supervisor" : "另一个会话", kind: "root", title_version: 0, root_session_id: item,
    model: "fixture-model", model_ref: { provider: "fixture-provider", model: "fixture-model" },
    permission_mode: "default", thinking_mode: "ultra", root_orchestration_only: item === ownerId,
    root_mode_transition_epoch: 1, root_mode_birth_token: "a".repeat(64),
    created_at: now, updated_at: now, message_count: history.length,
  }))
  await page.route("**/api/v1/sessions?*", route => route.fulfill({ json: { sessions, total: sessions.length, limit: 200, offset: 0 } }))
  await page.route(`**/api/v1/sessions/${id}`, route => route.fulfill({ json: { session: sessions[0] }, headers: { ETag: '"1"' } }))
  const events = { status: 0, snapshots: 0, actions: [] as (FollowupAction & { expected_revision: string })[], chat: 0, error: 0 }
  page.on("request", request => {
    if (request.method() === "POST" && ["/api/v1/chat", "/api/v1/sessions"].includes(new URL(request.url()).pathname)) events.chat++
  })
  await page.route("**/api/v1/personal/followups**", route => {
    const path = new URL(route.request().url()).pathname
    if (path.endsWith("/status")) {
      events.status++
      return route.fulfill({ json: {
        active: data.watches.filter(w => w.status === "active").length, paused: data.paused,
        proposed: data.watches.filter(w => w.status === "proposed").length, unread: data.reports.filter(r => !r.read).length,
      } })
    }
    if (path.endsWith("/actions")) {
      const action = route.request().postDataJSON() as FollowupAction & { expected_revision: string }
      events.actions.push(action)
      expect(action.expected_revision).toBe(data.revision)
      data.revision = String(Number(data.revision) + 1)
      if (events.error) return route.fulfill({ status: events.error, json: { error: "unavailable" } })
      switch (action.action) {
        case "configure": data.settings = action.settings; break
        case "start": data.watches = [{ ...watch("active"), goal: action.goal, source: action.source }]; break
        case "pause": data.watches[0].status = "paused"; break
        case "resume": data.watches[0].status = "active"; break
        case "pause_all": data.paused = true; break
        case "resume_all": data.paused = false; break
        case "remove": data.watches = []; break
        case "ack": data.reports.forEach(r => { if (action.ids.includes(r.id)) r.read = true }); break
        case "signal": data.watches[0].next_check_at = now; break
      }
    } else events.snapshots++
    return route.fulfill({ json: data })
  })
  if (missingAsset) await page.route(`**/${missingAsset}`, route => route.abort("failed"))
  await page.goto(standaloneScenario.entryUrl)
  const panel = page.getByRole("dialog", { name: title })
  const button = (name: string) => panel.getByRole("button", { name, exact: true })
  const entry = page.getByRole("button", { name: new RegExp(title) })
  const editor = page.getByRole("textbox", { name: "消息", exact: true })
  await expect(editor).toBeVisible()
  return { panel, entry, events, runtime, button, editor }
}

test("First visit allows one source, adds a manual update and can stop it without sending chat", async ({ page }, info) => {
  const { entry, events, button, editor, panel, runtime } = await setup(page)
  await expect(entry).toBeVisible()
  await expect.poll(() => events.status).toBeGreaterThan(0)
  expect(events.snapshots).toBe(0)
  await editor.fill("还在写的草稿")
  await expect(editor).toHaveText("还在写的草稿")
  await entry.click()
  const goal = panel.getByRole("textbox", { name: "想让我持续关注什么？" })
  await expect(goal).toBeVisible()
  await expect(button("允许并开始跟进")).toBeDisabled()
  await page.screenshot({ path: info.outputPath("followup-home.png"), animations: "disabled" })
  await goal.fill("等确认到货时间")
  await panel.getByRole("radio", { name: "指定工单" }).check()
  await expect(button("允许并开始跟进")).toBeDisabled()
  await panel.getByRole("textbox", { name: "工单 ID" }).fill("ticket-123")
  await expect(button("允许并开始跟进")).toBeEnabled()
  await panel.getByRole("radio", { name: "我补充的进展" }).check()
  await expect(panel.getByText(/不会读取邮箱/)).toBeVisible()
  await button("允许并开始跟进").click()
  await expect(button("补充进展")).toBeVisible()
  const locale = await page.evaluate(() => ({ language: navigator.language, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone }))
  expect(events.actions).toEqual([{ action: "start", source: { kind: "inbox" }, goal: "等确认到货时间", expected_revision: "1", ...locale }])
  await button("补充进展").click()
  await expect(panel.getByText(/清除进展原文/)).toBeVisible()
  await panel.getByRole("textbox", { name: "补充进展" }).fill("预计明天到")
  await button("提交本次进展").click()
  await expect(panel.getByText(/下次检查/)).toBeVisible()
  expect(events.actions[1]).toEqual({ action: "signal", id: "watch", event_id: expect.any(String), text: "预计明天到", expected_revision: "2" })
  await button("暂停").click()
  await button("继续跟进").click()
  await button("移除").click()
  await expect(panel.getByText(/和它的所有报告/)).toBeVisible()
  await button("取消").click()
  expect(events.actions).toHaveLength(4)
  await button("移除").click()
  await button("确认移除").click()
  await expect(goal).toBeVisible()
  await button("关闭").click()
  await expect(editor).toHaveText("还在写的草稿")
  expect(events.chat).toBe(0)
  expect(runtime.pageErrors).toEqual([])
})

test("Brief settings respect quiet hours and preserve a draft opened through the title menu", async ({ page }, info) => {
  const { panel, entry, events, button, editor, runtime } = await setup(page, "history")
  await expect(page.getByText("上次讨论", { exact: true })).toBeVisible()
  await editor.fill("我没写完")
  await expect(editor).toHaveText("我没写完")
  await page.getByRole("button", { name: "个人助手快捷操作" }).click()
  await entry.click()
  await button("简报").click()
  const morning = panel.getByRole("checkbox", { name: "早间简报" })
  await expect(morning).toBeChecked()
  await panel.getByRole("checkbox", { name: "所有检查的免打扰时段" }).check()
  await panel.getByLabel("结束时间").fill("09:00")
  await expect(button("允许并保存安排")).toBeDisabled()
  await panel.getByLabel("结束时间").fill("07:00")
  await panel.getByLabel("时区", { exact: true }).fill("Asia/Shanghai")
  await panel.getByRole("combobox", { name: "报告语言" }).selectOption("zh-CN")
  await expect(button("允许并保存安排")).toBeEnabled()
  await page.screenshot({ path: info.outputPath("followup-brief.png"), animations: "disabled" })
  await button("允许并保存安排").click()
  await expect(button("全部暂停")).toBeVisible()
  expect(events.actions).toEqual([{ action: "configure", expected_revision: "1", settings: {
    language: "zh-CN", timezone: "Asia/Shanghai", morning: "08:30", evening: null, quiet_from: "22:00", quiet_until: "07:00",
  } }])
  await button("全部暂停").click()
  await expect(button("恢复检查")).toBeVisible()
  await morning.uncheck()
  await button("保存并关闭简报").click()
  await expect(button("恢复检查")).toBeVisible()
  await expect.poll(() => events.actions.length).toBe(3)
  await button("关闭").click()
  await expect(editor).toHaveText("我没写完")
  expect(events.chat).toBe(0)
  expect(runtime.pageErrors).toEqual([])
})

test("Other chats show counts only. Relaunch, proposals and report acknowledgements require separate decisions", async ({ page }, info) => {
  const state = initial()
  state.paused = true
  state.watches = [watch("proposed")]
  state.reports = [{ id: "report", watch_id: null, kind: "morning", created_at: now, text: "上午和设计师确认原型", read: false }]
  const { events, panel, button, editor, runtime } = await setup(page, "other", state)
  const notice = page.getByRole("button", { name: /所有检查已暂停.*待确认.*未读报告/ })
  await expect(notice).toBeVisible()
  expect(events.snapshots).toBe(0)
  await expect(page.getByText(state.reports[0].text)).toHaveCount(0)
  await expect(page.getByText(state.watches[0].goal)).toHaveCount(0)
  await notice.click()
  await expect(panel.getByText("等待确认", { exact: true })).toBeVisible()
  await expect(panel.getByText(/关闭网页不会停止服务/)).toBeVisible()
  await expect(button("允许，待恢复后运行")).toBeEnabled()
  await page.screenshot({ path: info.outputPath("followup-paused.png"), animations: "disabled" })
  await button("恢复检查").click()
  await expect(button("允许并开始跟进")).toBeEnabled()
  await button("允许并开始跟进").click()
  await expect(button("全部暂停")).toBeVisible()
  await expect(panel.getByText("跟进中", { exact: true })).toBeVisible()
  await panel.getByRole("button", { name: /报告/ }).click()
  await expect(panel.getByText(state.reports[0].text)).toBeVisible()
  expect(events.actions.map(a => a.action)).toEqual(["resume_all", "resume"])
  expect(events.actions[1]).toMatchObject({ language: expect.any(String), timezone: expect.any(String), id: "watch" })
  await button("标为已读").click()
  await expect(button("标为已读")).toHaveCount(0)
  await expect(panel.getByText(state.reports[0].text)).toBeVisible()
  await button("关闭").click()
  await expect(editor).toBeVisible()
  await expect(notice).toHaveCount(0)
  expect(events.chat).toBe(0)
  expect(runtime.pageErrors).toEqual([])
})

test("A failed follow-up module can be retried in place to pause checks without losing chat", async ({ page }) => {
  const original = await artifactFileForSource("src/solid/followups/FollowupCenter.tsx")
  const alternate = await artifactFileForSource("src/solid/followups/FollowupCenter.tsx?followup-retry")
  expect(alternate).not.toBe(original)
  let navigations = 0
  page.on("framenavigated", frame => { if (frame === page.mainFrame()) navigations++ })
  const { editor, entry, events, runtime, button } = await setup(page, "owner",
    { ...initial(), watches: [watch("active")] }, original)
  const warning = page.getByRole("alert").filter({ hasText: "已有检查可能仍在运行" })
  await expect(warning).toBeVisible()
  await editor.fill("我没写完")
  await expect(editor).toHaveText("我没写完")
  expect(events.status).toBe(0)
  await warning.getByRole("button", { name: "重试" }).click()
  await expect(entry).toBeVisible()
  await expect(warning).toHaveCount(0)
  expect(runtime.staticUrls.some(url => url.endsWith(alternate))).toBe(true)
  expect(events.snapshots).toBe(0)
  await entry.click()
  await button("暂停").click()
  await expect(button("继续跟进")).toBeEnabled()
  await button("关闭").click()
  await expect(editor).toHaveText("我没写完")
  expect(events.actions.map(a => a.action)).toEqual(["pause"])
  expect(events.chat).toBe(0)
  expect(navigations).toBe(1)
})

test("A denied source drops its draft without hiding controls for other follow-ups", async ({ page }) => {
  const { panel, entry, events, button } = await setup(page, "owner", { ...initial(), watches: [watch("active")] })
  await entry.click()
  await button("新增跟进").click()
  const goal = panel.getByRole("textbox", { name: "想让我持续关注什么？" })
  await goal.fill("查看待办")
  events.error = 403
  await button("允许并开始跟进").click()
  await expect(panel.getByRole("alert")).toContainText("这次操作未获允许")
  expect(events.actions).toHaveLength(1)
  expect(events.snapshots).toBe(2)
  events.error = 0
  await button("新增跟进").click()
  await expect(goal).toHaveValue("")
  await button("取消").click()
  await expect(button("移除")).toBeEnabled()
  await button("暂停").click()
  await expect(button("继续跟进")).toBeEnabled()
  expect(events.actions.map(a => a.action)).toEqual(["start", "pause"])
})

test("A manual update is never forwarded to an HTTP redirect target", async ({ page }) => {
  const { panel, entry, button } = await setup(page, "owner", { ...initial(), watches: [watch("active")] })
  let writes = 0
  let redirects = 0
  page.on("request", request => { if (request.url().endsWith("/redirect-target")) redirects++ })
  await page.route("**/api/v1/personal/followups/actions", route => {
    writes++
    return route.fulfill({ status: 307, headers: { Location: "/redirect-target" } })
  })
  await entry.click()
  await button("补充进展").click()
  await panel.getByRole("textbox", { name: "补充进展" }).fill("预计明天到")
  await button("提交本次进展").click()
  await expect(panel.getByRole("alert")).toContainText("无法确认是否已保存")
  expect(writes).toBe(1)
  expect(redirects).toBe(0)
})

test("Stale writes refresh once and uncertain writes are never replayed", async ({ page }) => {
  const { entry, panel, events, button } = await setup(page)
  await entry.click()
  const goal = panel.getByRole("textbox", { name: "想让我持续关注什么？" })
  await goal.fill("检查计划")
  events.error = 409
  await button("允许并开始跟进").click()
  await expect(panel.getByRole("alert")).toContainText("状态已变化")
  expect(events.snapshots).toBe(2)
  expect(events.actions).toHaveLength(1)
  await goal.fill("另一个计划")
  events.error = 503
  await button("允许并开始跟进").click()
  await expect(panel.getByRole("alert")).toContainText("无法确认是否已保存")
  await expect(goal).toHaveCount(0)
  expect(events.snapshots).toBe(2)
  await panel.getByRole("button", { name: "刷新" }).first().click()
  await expect(goal).toBeVisible()
  expect(events.actions).toHaveLength(2)
  expect(events.snapshots).toBe(3)
  expect(events.chat).toBe(0)
})

for (const mode of ["guest", "legacy", "missing"] as const) {
  test(`No personal data requests without owner, capability and default assistant — ${mode}`, async ({ page }) => {
    const { entry, panel, events, runtime } = await setup(page, mode)
    await expect(page.getByRole("heading", { name: mode === "missing" ? "另一个会话" : "个人助手", exact: true })).toBeVisible()
    await expect(entry).toHaveCount(0)
    await expect(panel).toHaveCount(0)
    expect(events).toEqual({ actions: [], chat: 0, snapshots: 0, status: 0, error: 0 })
    expect(runtime.pageErrors).toEqual([])
  })
}
