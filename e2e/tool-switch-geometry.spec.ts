import { expect, test, type Locator, type WebSocketRoute } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"

async function recordFrames(viewport: Locator) {
  return viewport.evaluateHandle((area) => {
    const read = () => {
      const text = area.querySelector('[data-message-role="assistant"] strong')?.getBoundingClientRect()
      const bounds = area.getBoundingClientRect()
      return {
        textVisible: !!text && text.height > 0 && text.top >= bounds.top && text.bottom <= bounds.bottom,
        textTop: text?.top,
        composerTop: document.querySelector("[data-composer-surface]")?.getBoundingClientRect().top,
        viewportHeight: area.clientHeight,
        scrollHeight: area.scrollHeight,
        scrollTop: area.scrollTop,
        bottomGap: area.scrollHeight - area.clientHeight - area.scrollTop,
        inlineActivity: !!area.querySelector("[data-process-activity], [data-process-current], [data-process-handoff]"),
      }
    }
    const frames = [read()]
    let raf = requestAnimationFrame(function sample() {
      frames.push(read())
      raf = requestAnimationFrame(sample)
    })
    return () => {
      cancelAnimationFrame(raf)
      return frames
    }
  })
}

test("switching tools keeps the answer steady at the bottom and while reading history", async ({ page }, info) => {
  if (info.project.name === "phone-chromium") await page.setViewportSize({ width: 390, height: 840 })
  const sessionId = "all-surface-session"
  await page.addInitScript((id) => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_next_last_session", id)
  }, sessionId)
  const observation = await installArtifactRuntime(page, standaloneScenario)
  const session = {
    id: sessionId, title: "Tool switches", kind: "root", permission_mode: "default",
    root_session_id: sessionId, root_orchestration_only: false, root_mode_transition_epoch: 0,
    root_mode_birth_token: "a".repeat(64), thinking_mode: "standard", reasoning_effort: "medium",
    created_at: "2026-10-06T00:00:00Z", updated_at: "2026-10-06T00:00:00Z",
    model: "fixture-model", model_ref: { provider: "fixture-provider", model: "fixture-model" },
    is_running: false, last_run_status: "stopped",
  }
  await page.route("**/api/v1/sessions?*", (route) => {
    const sessions = new URL(route.request().url()).searchParams.get("kind") === "child" ? [] : [session]
    return route.fulfill({ json: { sessions, total: sessions.length, limit: 200, offset: 0 } })
  })
  await page.route(`**/api/v1/sessions/${sessionId}`, (route) => route.fulfill({ json: { session }, headers: { ETag: '"1"' } }))
  await page.route("**/api/v1/chat", (route) => {
    session.is_running = true
    session.last_run_status = "running"
    return route.fulfill({ json: { session_id: sessionId, status: "started" } })
  })
  await page.route(`**/api/v1/task/${sessionId}`, (route) => route.fulfill({ json: { session_id: sessionId, items: [] } }))
  const ch = `agent.${sessionId}`
  let agent: WebSocketRoute | undefined
  let seq = 0
  await page.routeWebSocket(/.*/, (socket) => socket.onMessage((raw) => {
    const frame = JSON.parse(String(raw))
    if (frame.type === "hello") socket.send(JSON.stringify({ type: "welcome" }))
    if (frame.type === "ping") socket.send(JSON.stringify({ type: "pong" }))
    if (frame.type === "subscribe" && frame.ch === ch) agent = socket
  }))
  const emit = (event: Record<string, unknown>) => agent!.send(JSON.stringify({ ch, seq: ++seq, event }))
  const read = (id: string) => emit({ type: "tool_start", tool_call_id: id, tool_name: "Read", arguments: { file_path: `/tmp/${id}.md` } })
  const run = (id: string) => emit({ type: "tool_start", tool_call_id: id, tool_name: "Bash",
    arguments: { command: `echo ${id}\n` + "printf 'A long command that wraps on a narrow screen'\n".repeat(6) } })
  const finish = (id: string) => emit({ type: "tool_complete", tool_call_id: id, result: { success: true, result: "Done" } })

  await page.goto(standaloneScenario.entryUrl)
  await expect(page.getByRole("banner")).toContainText(session.title)
  await page.getByRole("textbox", { name: "消息", exact: true }).fill("Read the files and run the checks.")
  await page.getByRole("button", { name: "发送消息", exact: true }).click()
  await expect.poll(() => !!agent).toBe(true)
  const viewport = page.locator("[data-chat-body] [data-history-viewport]")
  const anchor = viewport.getByText("Reading position", { exact: true })
  const current = page.locator("[data-process-current]")
  const handoff = page.locator("[data-process-handoff]")
  const gap = () => viewport.evaluate((area) => area.scrollHeight - area.clientHeight - area.scrollTop)
  const settle = () => page.evaluate(() => new Promise<void>((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
  }))
  const paragraph = "The answer continues.\n\n"
  emit({ type: "token", content: paragraph.repeat(54) + "**Reading position**\n\n" + paragraph.repeat(6) })
  await expect(anchor).toBeInViewport()
  read("first")
  await expect(current).toContainText("first.md")
  await expect.poll(gap).toBeLessThanOrEqual(1)
  await settle()
  expect(await viewport.evaluate((area) => area.scrollTop)).toBeGreaterThan(500)

  const checkFrames = async (trace: Awaited<ReturnType<typeof recordFrames>>, phase: "following" | "paused") => {
    await settle()
    const frames = await trace.evaluate((stop) => stop())
    await info.attach(phase, { body: JSON.stringify(frames), contentType: "application/json" })
    expect(frames.length).toBeGreaterThan(2)
    expect(frames.every((frame) => frame.textVisible)).toBe(true)
    for (const key of ["textTop", "composerTop", "viewportHeight", "scrollHeight", "scrollTop", "bottomGap"] as const) {
      const values = frames.map((frame) => frame[key]!)
      expect.soft(Math.max(...values) - Math.min(...values), `${phase} ${key} range in px`).toBeLessThanOrEqual(1)
      const directions = values.slice(1).map((value, i) => Math.sign(value - values[i])).filter(Boolean)
      expect.soft(new Set(directions).size, `${phase} ${key} changed direction`).toBeLessThanOrEqual(1)
    }
    if (phase === "following") expect.soft(Math.max(...frames.map((frame) => frame.bottomGap))).toBeLessThanOrEqual(1)
    expect.soft(frames.some((frame) => frame.inlineActivity)).toBe(false)
  }
  const following = await recordFrames(viewport)
  run("second")
  await expect(current).toContainText("second")
  finish("first")
  await expect(handoff).toHaveCount(0)
  finish("second")
  await expect(current).toHaveCount(0)
  await expect(handoff).toHaveCount(0)
  read("third")
  await expect(current).toContainText("third.md")
  run("fourth")
  finish("third")
  read("fifth")
  finish("fourth")
  await expect(current).toContainText("fifth.md")
  await expect(handoff).toHaveCount(0)
  await checkFrames(following, "following")

  await viewport.hover()
  await page.mouse.wheel(0, -220)
  const jump = page.getByRole("button", { name: "滚动到底部", exact: true })
  await expect(jump).toBeVisible()
  await expect.poll(gap).toBeGreaterThan(100)
  await settle()
  const paused = await recordFrames(viewport)
  finish("fifth")
  run("sixth")
  await expect(current).toContainText("sixth")
  await expect(handoff).toHaveCount(0)
  await checkFrames(paused, "paused")
  await jump.click()
  await expect.poll(gap).toBeLessThanOrEqual(1)
  await expect(anchor).toBeInViewport()
  await expect(page.locator("[data-activity-toggle]")).toHaveAttribute("aria-expanded", "false")
  await expect(page.locator("[data-composer-status] [data-live-activity] [data-process-current]")).toBeInViewport()
  finish("sixth")
  emit({ type: "token", content: "All checks finished." })
  await expect(viewport.getByText("All checks finished.", { exact: true })).toBeInViewport()
  await expect(viewport.locator("[data-process-toggle]")).toHaveAttribute("aria-expanded", "false")
  await expect.poll(gap).toBeLessThanOrEqual(1)
  expect(observation.pageErrors).toEqual([])
  expect(observation.errorResponses).toEqual([])
})
