import { installResizeDiagnostics } from "./support/resizeDiagnostics.js"
import { expect, test, type WebSocketRoute } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"

test("sending from older history follows the latest until the reader scrolls away again", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium", "desktop scrolling regression")
  const sessionId = "all-surface-session"
  const message = "Reply sent from older history."
  await page.addInitScript((id) => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_next_last_session", id)
    localStorage.setItem("lotus_ui_locale_v1", "en-US")
  }, sessionId)
  const history = Array.from({ length: 24 }, (_, index) => ({
    id: `history-${index}`,
    role: index % 2 === 0 ? "user" : "assistant",
    content: `Saved message ${index}.`,
    created_at: "2026-09-07T00:00:00Z",
  }))
  const observation = await installArtifactRuntime(page, standaloneScenario, history)
  let submitCount = 0
  let release!: () => void
  const receipt = new Promise<void>((resolve) => { release = resolve })
  await page.route("**/api/v1/chat", async (route) => {
    submitCount += 1
    expect(route.request().postDataJSON()).toMatchObject({ session_id: sessionId, message })
    await receipt
    await route.fulfill({ json: { session_id: sessionId, message_id: "new-message", status: "started" } })
  })
  await page.goto(standaloneScenario.entryUrl)

  const editor = page.getByRole("textbox", { name: "Messages", exact: true })
  const area = page.locator("[data-chat-body] [data-history-viewport]")
  const jump = page.getByRole("button", { name: "Scroll to bottom", exact: true })
  const bottomTolerance = 2
  const gap = () => area.evaluate((element) => element.scrollHeight - element.scrollTop - element.clientHeight)
  const scrollUp = async () => {
    await area.hover()
    await page.mouse.wheel(0, -500)
    await expect(jump).toBeVisible()
    // Virtual row measurement can offset part of the native wheel movement.
    await expect.poll(gap).toBeGreaterThan(bottomTolerance)
  }
  await expect(editor).toBeVisible()
  await expect(area.getByText("Saved message 23.", { exact: true })).toBeInViewport()
  await scrollUp()
  await editor.press("Enter")
  await expect(jump).toBeVisible()
  expect(submitCount).toBe(0)

  try {
    await editor.fill(message)
    await editor.press("Enter")
    await expect.poll(() => submitCount).toBe(1)
    await expect(jump).toHaveCount(0)
    await expect.poll(gap).toBeLessThanOrEqual(bottomTolerance)
    await scrollUp()
  } finally {
    release()
  }
  await expect(editor).toBeEmpty()
  await expect(jump).toBeVisible()
  await expect.poll(gap).toBeGreaterThan(bottomTolerance)
  expect(observation.pageErrors).toEqual([])
  expect(observation.errorResponses).toEqual([])
})

test("home-to-chat follows streaming and late layout, pauses for reading, and reconnects", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium", "desktop scrolling regression")
  await installResizeDiagnostics(page)
  await page.addInitScript(() => localStorage.setItem("bodhi_onboarded_v1", "1"))
  const observation = await installArtifactRuntime(page, standaloneScenario)
  let socket: WebSocketRoute | undefined
  let subscribed = false
  let seq = 0
  await page.routeWebSocket(/.*/, (ws) => {
    socket = ws
    ws.onMessage((raw) => {
      const frame = JSON.parse(String(raw))
      if (frame.type === "hello") ws.send(JSON.stringify({ type: "welcome" }))
      if (frame.type === "ping") ws.send(JSON.stringify({ type: "pong" }))
      if (frame.type === "subscribe" && frame.ch === "agent.all-surface-session") subscribed = true
    })
  })
  const session = { id: "all-surface-session", title: "Live reading", kind: "root", model: "fixture-model", model_ref: { provider: "fixture-provider", model: "fixture-model" }, created_at: "2026-09-07T00:00:00Z", updated_at: "2026-09-07T00:00:00Z", permission_mode: "default", is_running: false, last_run_status: "stopped" }
  await page.route("**/api/v1/sessions?*", (route) => route.fulfill({
    json: { sessions: [session], total: 1, limit: 200, offset: 0 },
  }))
  await page.route("**/api/v1/sessions/all-surface-session", (route) => route.fulfill({ json: { session } }))
  await page.route("**/api/v1/chat", (route) => {
    session.is_running = true
    session.last_run_status = "running"
    return route.fulfill({ json: { status: "started", session_id: session.id } })
  })
  await page.route("**/api/v1/task/all-surface-session", (route) => route.fulfill({ json: { session_id: session.id, items: [] } }))
  await page.goto(standaloneScenario.entryUrl)
  const area = page.locator("div.min-h-0.flex-1.overflow-y-auto").last()
  const input = page.getByRole("textbox", { name: "消息", exact: true })
  await expect(input).toBeVisible()
  // A running or unread session also has a shortcut in the collapsed activity list.
  const sessionButton = page.locator(`[data-sidebar-session="${session.id}"]`)
    .getByRole("button", { name: session.title, exact: true })
  await expect(sessionButton).toBeVisible()
  await page.getByRole("button", { name: "新建会话", exact: true }).click()
  await expect(page.getByRole("heading", { name: "今天想做什么？", exact: true })).toBeVisible()
  // Home has no message elements; submission mounts them later.
  await expect(page.getByText("开始一段新对话", { exact: true })).toHaveCount(0)
  await input.fill("Please give a long response")
  await page.getByRole("button", { name: "发送消息", exact: true }).click()
  await expect.poll(() => subscribed).toBe(true)
  let streamedText = ""
  const emit = (type: string, content: string) => {
    if (type === "token") streamedText += content
    if (type === "complete") {
      session.is_running = false
      session.last_run_status = "completed"
    }
    socket!.send(JSON.stringify({ ch: `agent.${session.id}`, seq: ++seq, event: { type, content } }))
  }
  emit("reasoning_token", "Detailed reasoning.\n".repeat(100))
  const reasoning = page.getByRole("button", { name: "思考中…", exact: true }).and(page.locator("[data-activity-toggle]"))
  await expect(reasoning).toHaveAttribute("aria-expanded", "false")
  await expect(reasoning.locator("[data-process-brief]")).toHaveText("Detailed reasoning.")
  const shimmer = reasoning.locator("[data-process-shimmer]")
  await expect(shimmer).toBeVisible()
  const shimmerStyle = await shimmer.evaluate((element) => {
    const style = element.ownerDocument.defaultView!.getComputedStyle(element)
    return { image: style.backgroundImage, animation: style.animationName }
  })
  expect(shimmerStyle.image).toContain("linear-gradient")
  expect(shimmerStyle.animation).toBe("process-silver-sweep")
  await page.emulateMedia({ reducedMotion: "reduce" })
  await expect(shimmer).toBeVisible()
  await expect.poll(() => shimmer.evaluate((element) => {
    const style = element.ownerDocument.defaultView!.getComputedStyle(element)
    return { image: style.backgroundImage, animation: style.animationName, color: style.color }
  })).toEqual({
    image: "none",
    animation: "none",
    color: expect.not.stringMatching(/^rgba\(0, 0, 0, 0\)$/),
  })
  await page.emulateMedia({ reducedMotion: "no-preference" })
  await expect(shimmer).toBeVisible()
  await reasoning.click()
  const region = page.locator("[data-activity-preview]")
  await expect(region).toBeVisible()
  await region.locator("[data-reasoning-toggle]").click()
  const fullReasoning = region.getByRole("region", { name: "思考过程", exact: true })
  await expect(fullReasoning).toContainText("Detailed reasoning.")
  expect((await fullReasoning.boundingBox())!.height).toBeLessThanOrEqual(128)
  await reasoning.click()
  const gap = () => area.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)
  for (let i = 0; i < 4; i++) {
    emit("token", `Part ${i}\n\n` + "A readable paragraph of output.\n\n".repeat(14))
    await expect(page.locator(".assistant-streamdown")).toContainText(`Part ${i}`)
    await expect.poll(gap).toBeLessThanOrEqual(2)
  }
  await area.hover()
  await page.mouse.wheel(0, -250)
  const jump = page.getByRole("button", { name: "滚动到底部", exact: true })
  await expect(jump).toBeVisible()
  const follow = page.getByRole("switch", { name: "跟随最新" })
  await expect(follow).toHaveAttribute("aria-checked", "false")
  const pausedTop = await area.evaluate((el) => el.scrollTop)
  emit("token", "More output while paused.\n\n".repeat(20))
  await expect(page.locator(".assistant-streamdown")).toContainText("More output while paused.")
  expect(await area.evaluate((el) => el.scrollTop)).toBeCloseTo(pausedTop, 0)
  await jump.click()
  await expect.poll(gap).toBeLessThanOrEqual(2)
  await expect(follow).toHaveAttribute("aria-checked", "true")
  await follow.click()
  await expect(follow).toHaveAttribute("aria-checked", "false")
  emit("token", "User paused.\n\n".repeat(20))
  await expect.poll(gap).toBeGreaterThan(100)
  await follow.click()
  await expect(follow).toHaveAttribute("aria-checked", "true")
  await expect.poll(gap).toBeLessThanOrEqual(2)
  emit("token", "Following restored.\n\n".repeat(20))
  await expect(page.locator(".assistant-streamdown")).toContainText("Following restored.")
  await expect.poll(gap).toBeLessThanOrEqual(2)
  // Simulate late intrinsic content growth independent of React/token commits.
  await area.evaluate((el) => {
    const image = el.ownerDocument.createElement("div")
    image.setAttribute("data-late-layout", "true")
    image.style.height = "350px"
    el.firstElementChild!.append(image)
  })
  await expect.poll(gap).toBeLessThanOrEqual(2)
  // Dynamic content can briefly shrink (clamping scrollTop) before its
  // replacement grows. That browser-generated movement must not unpin reading.
  await area.evaluate((el) => {
    const block = el.querySelector('[data-late-layout]')
    if (!block) throw new Error("late layout block missing")
    block.remove()
    void el.scrollHeight
    const replacement = el.ownerDocument.createElement("div")
    replacement.setAttribute("data-late-layout", "true")
    replacement.style.height = "700px"
    el.firstElementChild!.append(replacement)
  })
  await expect.poll(gap).toBeLessThanOrEqual(2)
  // A virtualizer/browser scroll correction is not an upward reader gesture.
  await area.evaluate((el) => { el.scrollTop -= 64 })
  await expect.poll(gap).toBeLessThanOrEqual(2)
  emit("token", "Output after automatic scroll correction.\n\n".repeat(12))
  await expect(page.locator(".assistant-streamdown")).toContainText("Output after automatic scroll correction.")
  await expect.poll(gap).toBeLessThanOrEqual(2)
  // Multiline composer height reduces the available viewport while pinned.
  await input.fill("A line\n".repeat(8))
  await expect.poll(gap).toBeLessThanOrEqual(2)
  await page.route("**/api/v1/history/all-surface-session", (route) => route.fulfill({ json: {
    session_id: session.id,
    messages: [{ id: "completed", role: "assistant", content: streamedText, reasoning: "Saved reasoning.\n".repeat(80), created_at: "2026-09-07T00:00:00Z" }],
  } }))
  emit("complete", "")
  socket!.send(JSON.stringify({ ch: `agent.${session.id}`, seq: ++seq, control: { type: "terminal" } }))
  await expect(reasoning).toHaveCount(0)
  await expect(page.locator(".assistant-streamdown")).toHaveCount(1)
  await expect(page.locator(".assistant-streamdown")).toContainText("Following restored.")
  await expect.poll(gap).toBeLessThanOrEqual(2)
  const savedReasoning = page.locator("[data-process-toggle]").first()
  await expect(savedReasoning).toHaveAttribute("aria-expanded", "false")
  await testInfo.attach("live-reading-following", { body: await page.screenshot(), contentType: "image/png" })
  await page.getByRole("button", { name: "新建会话", exact: true }).click()
  await expect(reasoning).toHaveCount(0)
  await sessionButton.click()
  await expect(sessionButton).toHaveAttribute("aria-current", "page")
  await expect(input).toBeVisible()
  await area.evaluate((el) => { const content = el.firstElementChild!; const block = el.ownerDocument.createElement("div"); block.style.height = "1800px"; content.append(block) })
  await expect.poll(gap).toBeLessThanOrEqual(2)
  expect(observation.pageErrors).toEqual([])
  expect(await page.evaluate(() => (globalThis as unknown as { __resizeDiagnostics: { errors: unknown[] } }).__resizeDiagnostics.errors)).toEqual([])
})
