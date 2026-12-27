import { expect, test } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"
import { expectComposerText } from "./support/composer.js"
import type { SessionLoopStatus } from "../src/services/chat/sessionLoop.js"

const loopServer = { serverVersion: "2026.11.33" }

test("manages a loop from a busy Ultra chat without posting or queuing a turn", async ({ page }, testInfo) => {
  const sessionId = "all-surface-session"
  const endpoint = `/api/v1/sessions/${sessionId}/loop`
  await page.addInitScript((id) => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_next_last_session", id)
  }, sessionId)
  const observation = await installArtifactRuntime(page, standaloneScenario, [], loopServer)
  const session = {
    id: sessionId, title: "Loop controls", title_version: 1,
    kind: "root", root_session_id: sessionId, parent_session_id: null, spawn_depth: 0,
    model: "fixture-model", model_ref: { provider: "fixture-provider", model: "fixture-model" },
    created_at: "2026-11-19T00:00:00Z", updated_at: "2026-11-19T00:00:00Z", message_count: 0,
    is_running: true, last_run_status: "running", has_pending_question: false, running_child_count: 0,
    placement: { kind: "local", host: "fixture" }, permission_mode: "default",
    root_orchestration_only: true, thinking_mode: "ultra", root_mode_transition_epoch: 1,
    root_mode_birth_token: "a".repeat(64),
  }
  await page.route("**/api/v1/sessions?*", (route) => {
    const kind = new URL(route.request().url()).searchParams.get("kind")
    const sessions = kind === "child" ? [] : [session]
    return route.fulfill({ json: { sessions, total: sessions.length, limit: 200, offset: 0 } })
  })
  await page.route(`**/api/v1/sessions/${sessionId}`, (route) =>
    route.fulfill({ json: { session }, headers: { ETag: '"1"' } }))
  await page.route("**/api/v1/commands", (route) => route.fulfill({ json: { commands: [] } }))

  const posts: string[] = []
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname
    if (request.method() === "POST" && path.startsWith("/api/v1/")) posts.push(path)
  })
  const controls: unknown[] = []
  let loop: SessionLoopStatus["loop"] = null
  await page.route(`**${endpoint}`, (route) => {
    const request = route.request()
    if (request.method() === "GET") return route.fulfill({ json: { session_id: sessionId, loop } })
    const command = request.postDataJSON() as { action: string }
    controls.push(command)
    if (controls.length === 1) return route.fulfill({ status: 404, json: { error: "Not found" } })
    if (command.action === "resume") expect(loop?.state).toBe("paused")
    const stopped = command.action === "stop"
    loop = {
      mode: command.action === "start_adaptive" ? "adaptive" : "fixed",
      state: stopped ? "stopped" : "scheduled",
      next_fire_at: stopped ? null : "2026-11-19T13:00:00Z",
      last_run_status: command.action === "start_adaptive" ? null : "failed",
    }
    return route.fulfill({ json: { session_id: sessionId, loop } })
  })

  await page.goto(standaloneScenario.entryUrl)
  await expect(page.getByRole("banner")).toContainText("Loop controls")
  const activeTurnStop = page.getByRole("button", { name: "停止生成", exact: true })
  await expect(activeTurnStop).toBeVisible()
  await expect(page.locator("[data-session-feature-status]")).toHaveCount(0)
  const input = page.getByRole("textbox", { name: "消息", exact: true })
  const loopOption = page.getByRole("option", { name: /^\/loop\s/ })
  await input.fill("/")
  await expect(loopOption).toBeVisible()
  await input.fill("/lo")
  await expect(loopOption).toBeEnabled()
  await expect(loopOption).toHaveAttribute("aria-selected", "true")
  const menuScreenshot = testInfo.outputPath("loop-slash-menu.png")
  await page.screenshot({ path: menuScreenshot, animations: "disabled" })
  await testInfo.attach("Loop in the slash command menu", { path: menuScreenshot, contentType: "image/png" })
  await input.press("Enter")
  await expectComposerText(input, "/loop ")
  await expect(input).toBeFocused()
  await expect(loopOption).toHaveCount(0)
  expect(controls).toEqual([])
  expect(posts).toEqual([])

  const naturalPrompt = "/loop 每隔五分钟检查构建"
  await page.keyboard.insertText("每隔五分钟检查构建")
  await expectComposerText(input, naturalPrompt)
  await input.press("Enter")
  await expect(page.getByText("请等当前轮次结束后再发送循环请求。草稿已保留。")).toBeVisible()
  await expectComposerText(input, naturalPrompt)
  expect(posts).toEqual([])

  await input.fill("/loop 5m 检查部署")
  await input.press("Enter")
  await expect(page.getByText("会话不可用，或当前 Bamboo 版本暂不支持 /loop。")).toBeVisible()
  await expectComposerText(input, "/loop 5m 检查部署")

  await input.press("Enter")
  await expect(page.getByText("已安排循环任务。")).toBeVisible()
  await expect(page.locator("[data-session-loop-status]")).toHaveText("循环 · 已安排")
  await expect(page.locator("[data-session-goal-status]")).toHaveCount(0)
  await expectComposerText(input, "")

  await input.fill("/loop status")
  await input.press("Enter")
  await expectComposerText(input, "")
  await expect(page.getByText(/下次运行时间 .+ · 上次运行 失败/)).toBeVisible()

  loop = { ...loop!, state: "paused", next_fire_at: null }
  await input.fill("/loop resume")
  await input.press("Enter")
  await expect(page.getByText("已安排循环任务。")).toBeVisible()
  await expectComposerText(input, "")

  await input.fill("/loop stop")
  await page.getByRole("button", { name: "发送消息", exact: true }).click()
  await expect(page.getByText("循环已停止。")).toBeVisible()
  await expect(activeTurnStop).toBeVisible()

  await input.fill("/loop 检查构建有无变化")
  await input.press("Enter")
  await expect(page.getByText(/已安排自动间隔循环。 下次运行时间 .+/)).toBeVisible()
  await expectComposerText(input, "")
  await expect(activeTurnStop).toBeVisible()
  const screenshot = testInfo.outputPath("adaptive-loop-notice.png")
  await page.screenshot({ path: screenshot, animations: "disabled" })
  await testInfo.attach("Adaptive loop scheduled during an active turn", { path: screenshot, contentType: "image/png" })
  expect(controls).toEqual([
    { action: "start", interval_seconds: 300, prompt: "检查部署" },
    { action: "start", interval_seconds: 300, prompt: "检查部署" },
    { action: "resume" },
    { action: "stop" },
    { action: "start_adaptive", prompt: "检查构建有无变化" },
  ])
  expect(posts).toEqual(controls.map(() => endpoint))
  expect(observation.pageErrors).toEqual([])
  expect(observation.errorResponses).toEqual([`404 ${standaloneScenario.origin}${endpoint}`])
})

test("sends a natural loop prompt unchanged after confirming support in an idle chat", async ({ page }) => {
  const sessionId = "all-surface-session"
  const prompt = "/loop 每隔五分钟检查构建"
  await page.addInitScript((id) => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_next_last_session", id)
  }, sessionId)
  const observation = await installArtifactRuntime(page, standaloneScenario, [], loopServer)

  const requests: string[] = []
  await page.route(`**/api/v1/sessions/${sessionId}/loop`, (route) => {
    expect(route.request().method()).toBe("GET")
    requests.push("loop status")
    return route.fulfill({ json: { session_id: sessionId, loop: null } })
  })
  await page.route("**/api/v1/chat", (route) => {
    expect(route.request().method()).toBe("POST")
    expect(route.request().postDataJSON()).toMatchObject({ session_id: sessionId, message: prompt })
    requests.push("chat")
    return route.fulfill({ json: { session_id: sessionId, message_id: "spoken-loop-user", status: "started", run_id: "spoken-loop-run" } })
  })
  await page.route(`**/api/v1/execute/${sessionId}`, (route) => {
    expect(route.request().method()).toBe("POST")
    requests.push("execute")
    return route.fulfill({ json: { session_id: sessionId, status: "started", run_id: "spoken-loop-run", events_url: "/v2/stream" } })
  })

  await page.goto(standaloneScenario.entryUrl)
  await expect(page.getByRole("heading", { name: "All-surface acceptance", exact: true })).toBeVisible()
  const input = page.getByRole("textbox", { name: "消息", exact: true })
  await input.fill("/loop")
  await page.getByRole("option", { name: /^\/loop\s/ }).click()
  await expectComposerText(input, "/loop ")
  await expect.poll(() => requests).toContain("loop status")
  expect(requests.every((request) => request === "loop status")).toBe(true)
  const beforeSubmit = requests.length
  await page.keyboard.insertText("每隔五分钟检查构建")
  await expectComposerText(input, prompt)
  await page.getByRole("button", { name: "发送消息", exact: true }).click()
  await expect.poll(() => requests.filter((request) => request !== "loop status")).toEqual(["chat"])
  expect(requests.slice(beforeSubmit, requests.indexOf("chat"))).toContain("loop status")
  await expectComposerText(input, "")
  expect(observation.pageErrors).toEqual([])
  expect(observation.errorResponses).toEqual([])
})

test("restores the Goal and Loop markers and updates them after confirmed controls", async ({ page }, testInfo) => {
  const sessionId = "all-surface-session"
  const objective = "检查两个合并请求，确认复现步骤并记录测试结果。\n" + "unbroken".repeat(30)
  const at = "2026-11-19T00:00:00Z"
  const completedGoal = {
    objective, status: "complete", continuation_count: 0, eval_history: [], created_at: at, updated_at: at,
  }
  let goldConfig: { enabled: boolean; goal: string | null } = { enabled: true, goal: objective }
  let goalState: typeof completedGoal | undefined = completedGoal
  let loop: SessionLoopStatus["loop"] = {
    state: "scheduled", mode: "fixed", next_fire_at: "2026-12-12T08:15:00Z", last_run_status: "completed",
  }
  await page.addInitScript((id) => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_next_last_session", id)
  }, sessionId)
  const observation = await installArtifactRuntime(page, standaloneScenario, [], {
    ...loopServer, sessionFeatures: ["session_side_chat"], sessionScheduleId: "schedule",
    sessionWorkspacePath: "/tmp/Long workspace directory",
  })
  await page.route(`**/api/v1/history/${sessionId}`, (route) => route.fulfill({ json: {
    session_id: sessionId, messages: [], gold_config: goldConfig, goal_state: goalState,
  } }))
  await page.route(`**/api/v1/task/${sessionId}`, route => route.fulfill({ json: {
    session_id: sessionId, version: 1, items: [
      { id: "read", description: "检查合并请求", status: "completed", notes: "", depends_on: [] },
      { id: "build", description: "复现问题", status: "in_progress", notes: "", depends_on: ["read"] },
      { id: "report", description: "记录测试结果", status: "pending", notes: "", depends_on: ["build"] },
    ],
  } }))
  await page.route("**/api/v1/chat", (route) => {
    const { message } = route.request().postDataJSON() as { message: string }
    const action = message === "/goal off" ? "off" : message === "/goal on" ? "on" : "clear"
    expect(message).toBe(`/goal ${action}`)
    goldConfig = { enabled: action === "on", goal: action === "clear" ? null : objective }
    goalState = undefined
    return route.fulfill({ json: {
      session_id: sessionId, status: "accepted", goal_command: { action, should_execute: false, gold_config: goldConfig },
    } })
  })
  await page.route(`**/api/v1/sessions/${sessionId}/loop`, (route) => {
    if (route.request().method() === "POST") {
      expect(route.request().postDataJSON()).toEqual({ action: "stop" })
      loop = { ...loop, state: "stopped", next_fire_at: null, last_run_status: "completed" }
    }
    return route.fulfill({ json: { session_id: sessionId, loop } })
  })

  await page.goto(standaloneScenario.entryUrl)
  const header = page.getByRole("banner")
  const trigger = header.locator("[data-session-feature-trigger]")
  const goalMarker = header.locator("[data-session-goal-status]")
  const loopMarker = header.locator("[data-session-loop-status]")
  await expect(goalMarker).toHaveText("已完成")
  await expect(loopMarker).toHaveText("循环 · 已安排")
  await expect(trigger).toHaveAccessibleName(/目标 · 已完成.*循环 · 已安排/)
  await expect(page.locator("[data-composer-status] [data-session-feature-trigger]")).toHaveCount(0)
  const screenshot = testInfo.outputPath("session-goal-loop-status.png")
  await page.screenshot({ path: screenshot, animations: "disabled" })
  await testInfo.attach("Goal and Loop in the session", { path: screenshot, contentType: "image/png" })

  const size = page.viewportSize()!
  await page.setViewportSize({ width: 320, height: 640 })
  await expect(page.locator("#sidebar-panel")).toHaveCSS("width", "0px")
  await expect.poll(() => header.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
  await expect(goalMarker).toBeVisible()
  await expect.poll(() => goalMarker.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
  await trigger.click()
  const popup = page.locator("[data-session-feature-panel]")
  await expect(popup.getByText(objective, { exact: true })).toBeVisible()
  await expect(popup.getByRole("progressbar")).toHaveAttribute("value", "1")
  await expect(popup.getByRole("progressbar")).toHaveAttribute("max", "3")
  await expect(popup.getByRole("listitem")).toHaveText(["检查合并请求完成", "复现问题进行中", "记录测试结果待开始"])
  await expect(popup.getByText("目标 · 已完成")).toBeVisible()
  expect(await popup.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
  const banner = (await header.boundingBox())!
  expect((await popup.boundingBox())!.y).toBeGreaterThanOrEqual(banner.y + banner.height)
  await popup.getByRole("button", { name: "关闭", exact: true }).click()
  await expect(popup).toHaveCount(0)
  await page.setViewportSize(size)

  const input = page.getByRole("textbox", { name: "消息", exact: true })
  async function submit(command: string) {
    await input.fill(command)
    await input.press("Enter")
    await expectComposerText(input, "")
  }
  await submit("/goal off")
  await expect(goalMarker).toHaveText("已暂停")
  await submit("/loop stop")
  await expect(loopMarker).toHaveText("循环 · 已停止")
  await page.getByRole("button", { name: "关闭", exact: true }).click()
  await expect(loopMarker).toHaveText("循环 · 已停止")

  await page.reload()
  await expect(goalMarker).toHaveText("已暂停")
  await expect(loopMarker).toHaveText("循环 · 已停止")
  await submit("/goal on")
  await expect(goalMarker).toHaveText("已开启")
  await submit("/goal clear")
  await expect(goalMarker).toHaveCount(0)
  await expect(loopMarker).toBeVisible()
  expect(observation.pageErrors).toEqual([])
  expect(observation.errorResponses).toEqual([])
})

test("shows Goal without probing for Loop on an older Bamboo", async ({ page }) => {
  const sessionId = "all-surface-session"
  await page.addInitScript((id) => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_next_last_session", id)
  }, sessionId)
  const observation = await installArtifactRuntime(page, standaloneScenario, [], { serverVersion: "2026.11.32" })
  await page.route(`**/api/v1/history/${sessionId}`, (route) => route.fulfill({ json: {
    session_id: sessionId, messages: [], gold_config: { enabled: true, goal: "Verify the build" },
  } }))
  const loopReads: string[] = []
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === `/api/v1/sessions/${sessionId}/loop`) loopReads.push(request.method())
  })

  await page.goto(standaloneScenario.entryUrl)
  await expect(page.locator("[data-session-goal-status]")).toHaveText("已开启")
  await expect(page.locator("[data-session-loop-status]")).toHaveCount(0)
  expect(loopReads).toEqual([])
  expect(observation.errorResponses).toEqual([])
})

test("keeps the Loop status on refresh and manages it in a floating panel", async ({ page }, testInfo) => {
  const sessionId = "all-surface-session"
  const endpoint = `/api/v1/sessions/${sessionId}/loop`
  let loop: NonNullable<SessionLoopStatus["loop"]> = {
    state: "paused", mode: "fixed", next_fire_at: null, last_run_status: "completed",
  }
  let confirm!: () => void
  const confirmation = new Promise<void>((resolve) => { confirm = resolve })
  let finishRead!: () => void
  const refreshed = new Promise<void>((resolve) => { finishRead = resolve })
  let holdReads = false
  let heldReads = 0
  const controls: unknown[] = []
  const posts: string[] = []

  await page.emulateMedia({ colorScheme: "dark" })
  await page.addInitScript((id) => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_next_last_session", id)
  }, sessionId)
  const observation = await installArtifactRuntime(page, standaloneScenario, [], loopServer)
  await page.route(`**/api/v1/history/${sessionId}`, (route) => route.fulfill({ json: {
    session_id: sessionId, messages: [], gold_config: { enabled: true, goal: "Verify the build" },
  } }))
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname
    if (request.method() === "POST" && path.startsWith("/api/v1/")) posts.push(path)
  })
  await page.route(`**${endpoint}`, async (route) => {
    if (route.request().method() === "GET") {
      if (holdReads) {
        heldReads += 1
        await refreshed
      }
    } else {
      const command = route.request().postDataJSON() as { action: string }
      controls.push(command)
      if (command.action === "resume") {
        await confirmation
        loop = { ...loop, state: "scheduled", next_fire_at: "2026-12-12T08:15:00Z" }
      } else {
        expect(command).toEqual({ action: "stop" })
        loop = { ...loop, state: "stopped", next_fire_at: null }
      }
    }
    await route.fulfill({ json: { session_id: sessionId, loop } })
  })

  await page.goto(standaloneScenario.entryUrl)
  const marker = page.locator("[data-session-loop-status]")
  const trigger = page.locator("[data-session-feature-trigger]")
  const panel = page.locator("[data-session-feature-panel]")
  const resume = panel.getByRole("button", { name: "恢复循环", exact: true })
  await expect(page.locator("[data-session-goal-status]")).toHaveText("已开启")
  await expect(marker).toHaveText("循环 · 已暂停")
  await expect(panel).toHaveCount(0)
  const surface = await page.locator("[data-composer-surface]").boundingBox()
  const anchor = await trigger.boundingBox()
  expect(anchor!.y + anchor!.height).toBeLessThanOrEqual(surface!.y)

  holdReads = true
  try {
    await page.reload()
    await expect.poll(() => heldReads).toBeGreaterThan(0)
    await expect(marker).toHaveText("循环 · 已暂停")
    await expect(trigger).toBeVisible()
    await trigger.click()
    await expect(resume).toBeDisabled()
    await panel.getByRole("button", { name: "设置循环任务" }).click()
    const editor = page.locator(".inspector-goal .plan-editor")
    await expect(editor).toBeVisible()
    await expect(editor.getByRole("button", { name: "停止循环" })).toHaveCount(0)
    await expect(editor.getByRole("button", { name: "恢复循环" })).toHaveCount(0)
    expect(controls).toEqual([])
  } finally {
    holdReads = false
    finishRead()
  }
  await expect(page.locator(".inspector-goal").getByRole("button", { name: "恢复循环" })).toBeEnabled()
  await page.getByRole("button", { name: "收起工作面板", exact: true }).click()

  const input = page.getByRole("textbox", { name: "消息", exact: true })
  await input.fill("还有一句没写完")
  await trigger.click()
  await expect(panel.getByRole("button", { name: "目标设置", exact: true })).toBeVisible()
  await expect(resume).toBeEnabled()
  const screenshot = testInfo.outputPath("session-feature-panel.png")
  await page.screenshot({ path: screenshot, animations: "disabled" })
  await testInfo.attach("Floating Goal and Loop controls", { path: screenshot, contentType: "image/png" })

  try {
    await resume.click()
    await expect.poll(() => controls).toEqual([{ action: "resume" }])
    await expect(resume).toBeDisabled()
    await expect(marker).toHaveText("循环 · 已暂停")
  } finally {
    confirm()
  }
  await expect(marker).toHaveText("循环 · 已安排")
  await expect(panel.getByText(/下次 .+/)).toBeVisible()
  await expect(resume).toHaveCount(0)
  await panel.getByRole("button", { name: "停止循环", exact: true }).click()
  await expect(marker).toHaveText("循环 · 已停止")
  await expectComposerText(input, "还有一句没写完")
  expect(posts).toEqual([endpoint, endpoint])
  expect(observation.pageErrors).toEqual([])
  expect(observation.errorResponses).toEqual([])
})
