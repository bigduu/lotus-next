import { expect, test, type Page } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"
import { expectComposerText, revealComposerSettings } from "./support/composer.js"
import type { GoldConfig } from "../src/services/chat/AgentService.js"
import type { SessionLoopCommand, SessionLoopStatus } from "../src/services/chat/sessionLoop.js"

const id = "all-surface-session"
const endpoint = "/api/v1/sessions/" + id
const draft = "还有一条消息没写完"
const objective = "修复登录问题，并确认所有测试通过"
const task = "检查构建进度，有变化时告诉我"

async function prepare(page: Page) {
  await page.addInitScript(session => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", "zh-CN")
    localStorage.setItem("lotus_next_last_session", session)
  }, id)
  const observation = await installArtifactRuntime(page, standaloneScenario, [], { serverVersion: "2026.11.33" })
  let goal: GoldConfig = { enabled: false, resume_after_restart: false, model_name: "existing" }
  let loop: SessionLoopStatus["loop"] = null
  const patches: GoldConfig[] = []
  const actions: SessionLoopCommand[] = []
  const sent: string[] = []
  page.on("request", request => {
    if (request.method() === "POST" && /\/(chat|execute|guidance)$/.test(request.url())) sent.push(request.url())
  })
  await page.route("**/api/v1/history/" + id, route => route.fulfill({ json: { session_id: id, messages: [], gold_config: goal } }))
  await page.route("**" + endpoint, async route => {
    if (route.request().method() !== "PATCH") return route.fallback()
    goal = route.request().postDataJSON().gold_config
    patches.push(goal)
    await route.fulfill({ json: {} })
  })
  await page.route("**" + endpoint + "/loop", async route => {
    if (route.request().method() === "POST") {
      const action = route.request().postDataJSON() as SessionLoopCommand
      actions.push(action)
      if (action.action === "start" || action.action === "start_adaptive") {
        loop = {
          state: "scheduled", prompt: action.prompt, mode: action.action === "start" ? "fixed" : "adaptive",
          interval_seconds: action.action === "start" ? action.interval_seconds : 300,
          next_fire_at: new Date(Date.now() + 900_000).toISOString(), last_run_status: null,
          expires_at: new Date(Date.now() + 604_800_000).toISOString(),
        }
      } else if (action.action === "stop" && loop) loop = { ...loop, state: "stopped", next_fire_at: null }
    }
    await route.fulfill({ json: { session_id: id, loop } })
  })
  const panel = page.locator(".inspector-goal")
  const main = page.getByRole("textbox", { name: "消息", exact: true })
  const button = (name: string) => panel.getByRole("button", { name, exact: true })
  const back = () => button("返回目标与循环").click()
  const close = () => page.getByRole("button", { name: "收起工作面板", exact: true }).click()
  const open = async () => {
    await revealComposerSettings(page)
    await page.getByRole("button", { name: "目标与循环", exact: true }).click()
    await expect(panel.locator(".plan-choice")).toHaveCount(2)
  }
  return { patches, actions, sent, observation, panel, button, main, back, close, open }
}

test("the goal guide saves for the next message, keeps a paused edit paused and clears only after confirmation", async ({ page }) => {
  const { main, open, panel, button, patches, actions, sent, observation, close } = await prepare(page)
  await page.goto(standaloneScenario.entryUrl)
  await main.fill(draft)
  await open()
  await panel.getByRole("button", { name: /对话目标/ }).click()
  const field = panel.getByRole("textbox", { name: "怎样才算完成？" })
  await field.fill("  ")
  await expect(button("保存目标")).toBeDisabled()
  await expect(panel.getByText("中断与恢复")).toHaveCount(0)
  await field.fill(objective)
  await panel.getByRole("switch", { name: "自动推进" }).click()
  await panel.getByText("中断与恢复").click()
  await panel.getByRole("checkbox", { name: /重启/ }).check()
  await expect(panel.getByText("从下一条消息开始生效。")).toBeVisible()
  await button("保存目标").click()
  await expect(panel.locator(".plan-task")).toHaveText(objective)
  expect(patches[0]).toMatchObject({ goal: objective, enabled: true, auto_continue_enabled: true, resume_after_restart: true, model_name: "existing" })
  await button("暂停目标").click()
  await expect(button("启用目标")).toBeVisible()
  await button("编辑").click()
  await field.fill(objective + "。")
  await button("保存目标").click()
  await expect(button("启用目标")).toBeVisible()
  expect(patches[2]).toMatchObject({ goal: objective + "。", enabled: false })
  await button("启用目标").click()
  await expect(button("暂停目标")).toBeVisible()
  await button("清除目标").click()
  await button("取消").click()
  expect(patches).toHaveLength(4)
  await button("清除目标").click()
  await button("清除目标").click()
  await expect(panel.locator(".plan-choice")).toHaveCount(2)
  expect(patches[4]).toMatchObject({ enabled: false, goal: null, evaluation_prompt: null })
  await close()
  await expectComposerText(main, draft)
  await expect(page.locator("[data-session-feature-trigger]")).toHaveCount(0)
  expect(actions).toEqual([])
  expect(sent).toEqual([])
  expect(observation.pageErrors).toEqual([])
})

test("guided fixed and adaptive loops share the chat controls without sending the draft", async ({ page }) => {
  const { main, open, panel, button, actions, patches, sent, observation, close } = await prepare(page)
  await page.goto(standaloneScenario.entryUrl)
  await main.fill(draft)
  await open()
  await panel.getByRole("button", { name: /循环任务/ }).click()
  const field = panel.getByRole("textbox", { name: "每次要做什么？" })
  await expect(button("开始循环")).toBeDisabled()
  await field.fill(task)
  const amount = panel.getByRole("spinbutton")
  await amount.fill("0")
  await expect(button("开始循环")).toBeDisabled()
  await amount.fill("25")
  await panel.getByRole("combobox").selectOption("3600")
  await expect(button("开始循环")).toBeDisabled()
  await amount.fill("2")
  await expect(panel.getByText(/首次在.*2.*小时/)).toBeVisible()
  await button("开始循环").click()
  await expect(panel.locator(".plan-task")).toHaveText(task)
  await expect(panel.getByText(/下次 /)).toBeVisible()
  await expect(panel.getByText(/结束时间/)).toBeVisible()
  expect(actions).toEqual([{ action: "start", interval_seconds: 7200, prompt: task }])
  expect(await page.evaluate(() => JSON.stringify(sessionStorage))).not.toContain(task)
  await close()
  await expectComposerText(main, draft)
  await page.locator("[data-session-feature-trigger]").click()
  await page.locator("[data-session-feature-panel]").getByRole("button", { name: "设置循环任务" }).click()
  await button("停止循环").click()
  await expect(field).toHaveValue(task)
  await expect(amount).toHaveValue("2")
  await expect(panel.getByRole("combobox")).toHaveValue("3600")
  await button("自动调整").click()
  await expect(amount).toHaveCount(0)
  await expect(panel.getByText(/先运行一次/)).toBeVisible()
  await button("开始循环").click()
  await expect(panel.locator(".plan-task")).toHaveText(task)
  expect(actions.slice(1)).toEqual([{ action: "stop" }, { action: "start_adaptive", prompt: task }])
  await close()
  await expectComposerText(main, draft)
  await page.locator("[data-session-feature-trigger]").click()
  const popup = page.locator("[data-session-feature-panel]")
  await popup.getByRole("button", { name: "停止循环" }).click()
  await expect(page.locator("[data-session-loop-status]")).toHaveText("循环 · 已停止")
  await popup.getByRole("button", { name: "设置循环任务" }).click()
  await expect(field).toHaveValue(task)
  await expect(button("自动调整")).toHaveAttribute("aria-pressed", "true")
  await expect(amount).toHaveCount(0)
  await field.fill("改为检查测试进度")
  await button("固定间隔").click()
  await amount.fill("45")
  const refreshed = page.waitForResponse(r => r.url().endsWith(endpoint + "/loop") && r.request().method() === "GET")
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")))
  await (await refreshed).finished()
  await expect(field).toHaveValue("改为检查测试进度")
  await expect(amount).toHaveValue("45")
  await close()
  await expectComposerText(main, draft)
  expect(patches).toEqual([])
  expect(sent).toEqual([])
  expect(observation.pageErrors).toEqual([])
})

test("editing a second-based slash loop preserves its exact cadence", async ({ page }) => {
  const { main, open, panel, button, actions, sent, observation, close } = await prepare(page)
  await page.goto(standaloneScenario.entryUrl)
  await main.fill("/loop 90s " + task)
  await main.press("Enter")
  await expect(page.locator("[data-session-loop-status]")).toHaveText("循环 · 已安排")
  await expectComposerText(main, "")
  await open()
  await panel.getByRole("button", { name: /循环任务/ }).click()
  await expect(panel.getByText(/每 90\s*秒/)).toBeVisible()
  await button("停止循环").click()
  await expect(button("开始循环")).toBeEnabled()
  await close()
  await page.reload()
  await open()
  await panel.getByRole("button", { name: /循环任务/ }).click()
  await expect(panel.getByRole("textbox")).toHaveValue(task)
  await expect(panel.getByRole("spinbutton")).toHaveValue("90")
  await expect(panel.getByRole("combobox")).toHaveValue("1")
  await panel.getByRole("textbox").fill(task + "。")
  await button("开始循环").click()
  await expect(panel.locator(".plan-task")).toHaveText(task + "。")
  expect(actions).toEqual([
    { action: "start", interval_seconds: 90, prompt: task },
    { action: "stop" },
    { action: "start", interval_seconds: 90, prompt: task + "。" },
  ])
  await button("停止循环").click()
  await panel.getByRole("spinbutton").fill("59")
  await expect(button("开始循环")).toBeDisabled()
  await panel.getByRole("spinbutton").fill("86401")
  await expect(button("开始循环")).toBeDisabled()
  expect(sent).toEqual([])
  expect(observation.pageErrors).toEqual([])
})

test("failed reads and writes preserve edits and never repeat a schedule request", async ({ page }) => {
  const { main, open, panel, button, actions, sent, observation, back, close } = await prepare(page)
  let offline = true
  let writes = 0
  await page.route("**" + endpoint, route => route.request().method() === "PATCH"
    ? route.fulfill({ status: 400, json: { error: "rejected" } }) : route.fallback())
  await page.route("**" + endpoint + "/loop", route => {
    if (route.request().method() === "POST") {
      writes += 1
      if (writes === 1) return route.fulfill({ status: 400, json: { error: "rejected" } })
    }
    return offline ? route.fulfill({ status: 405, json: { error: "unavailable" } }) : route.fallback()
  })
  await page.goto(standaloneScenario.entryUrl)
  await main.fill(draft)
  await open()
  await panel.getByRole("button", { name: /对话目标/ }).click()
  await panel.getByRole("textbox").fill(objective)
  await button("保存目标").click()
  await expect(panel.getByRole("alert")).toContainText("保存目标失败")
  await expect(panel.getByRole("textbox")).toHaveValue(objective)
  await back()
  await panel.getByRole("button", { name: /循环任务/ }).click()
  await expect(panel.getByRole("alert")).toContainText("无法读取循环状态")
  await expect(button("开始循环")).toHaveCount(0)
  offline = false
  await button("重试").click()
  await panel.getByRole("textbox").fill(task)
  await button("开始循环").click()
  await expect(panel.getByRole("alert")).toContainText("无法确认操作结果")
  await expect(panel.getByRole("textbox")).toHaveValue(task)
  expect(writes).toBe(1)
  await button("开始循环").click()
  await expect(panel.locator(".plan-task")).toHaveText(task)
  expect(writes).toBe(2)
  expect(actions).toEqual([{ action: "start", prompt: task, interval_seconds: 900 }])
  await close()
  await expectComposerText(main, draft)
  expect(sent).toEqual([])
  expect(observation.pageErrors).toEqual([])
})

test("slash shortcuts reveal the correct form and do not start work", async ({ page }) => {
  const { main, panel, actions, patches, sent, close } = await prepare(page)
  await page.goto(standaloneScenario.entryUrl)
  await main.fill("/goal")
  await page.getByRole("option", { name: /^\/goal/ }).click()
  await expect(panel.getByRole("textbox", { name: "怎样才算完成？" })).toBeVisible()
  await close()
  await main.fill("/loop")
  await page.getByRole("option", { name: /^\/loop/ }).click()
  await expectComposerText(main, "/loop ")
  await page.getByRole("button", { name: "设置循环任务", exact: true }).click()
  await expect(panel.getByRole("textbox", { name: "每次要做什么？" })).toBeVisible()
  await close()
  await expectComposerText(main, "")
  expect([...actions, ...patches, ...sent]).toEqual([])
})

test("a stopped loop shows blocked Inbox work until a fresh read clears it", async ({ page }, testInfo) => {
  const { panel, main, actions, sent, observation, back, close } = await prepare(page)
  let blocked = true
  const warning = "消息仍在排队，会话暂时无法开始新一轮。"
  await page.route("**" + endpoint + "/loop", route => {
    if (route.request().method() !== "GET") return route.fallback()
    return route.fulfill({ json: { session_id: id, loop: {
      state: "stopped", mode: "fixed", prompt: task, interval_seconds: 600,
      next_fire_at: null, last_run_status: "failed",
      ...(blocked ? { inbox_attention: "blocked_activation" } : {}),
    } } })
  })
  await page.goto(standaloneScenario.entryUrl)
  const marker = page.locator("[data-session-loop-status]")
  await expect(marker).toHaveText("循环 · 已停止")
  await expect(marker.getByRole("img", { name: warning })).toBeVisible()
  await main.fill(draft)
  await page.locator("[data-session-feature-trigger]").click()
  const popover = page.locator("[data-session-feature-panel]")
  await expect(popover.getByText(warning)).toBeVisible()
  await expect(popover.getByRole("button", { name: /停止循环|恢复循环/ })).toHaveCount(0)
  const screenshot = testInfo.outputPath("stopped-loop-inbox.png")
  await page.screenshot({ path: screenshot, animations: "disabled" })
  await testInfo.attach("Stopped loop and queued messages", { path: screenshot, contentType: "image/png" })
  await popover.getByRole("button", { name: "设置循环任务" }).click()
  await expect(panel.getByText(warning)).toBeVisible()
  await back()
  await expect(panel.getByText(warning)).toBeVisible()
  await panel.getByRole("button", { name: /循环任务/ }).click()
  const field = panel.getByRole("textbox", { name: "每次要做什么？" })
  await expect(field).toHaveValue(task)
  await field.fill("继续检查构建")
  blocked = false
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")))
  await expect(panel.getByText(warning)).toHaveCount(0)
  await expect(field).toHaveValue("继续检查构建")
  await close()
  await expect(marker).toHaveText("循环 · 已停止")
  await expect(marker.getByRole("img", { name: warning })).toHaveCount(0)
  await expectComposerText(main, draft)
  expect(actions).toEqual([])
  expect(sent).toEqual([])
  expect(observation.pageErrors).toEqual([])
  expect(observation.errorResponses).toEqual([])
})
