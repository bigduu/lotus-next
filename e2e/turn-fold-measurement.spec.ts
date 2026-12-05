import { expect, test, type Page, type WebSocketRoute } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"

// Regression: a finished turn folds behind its divider while the entry count can
// stay unchanged (activity-*/message-* → collapsed-turn-*). react-virtual keeps
// stale per-key sizes for earlier indexes, so a long report rendered at a 220px
// estimate let every later row land inside it (rows overlapping, the reading
// flow broken). MessageList now re-measures every mounted row whenever the
// entry key sequence changes in any way.
const sessionId = "all-surface-session"
const at = (second: number) => `2026-10-06T00:${String(Math.floor(second / 60)).padStart(2, "0")}:${String(second % 60).padStart(2, "0")}.000Z`

function makeSession() {
  return {
    id: sessionId, title: "Turn fold measurement regression", title_version: 1, kind: "root",
    parent_session_id: null, root_session_id: sessionId, spawn_depth: 0,
    model: "fixture-model", model_ref: { provider: "fixture-provider", model: "fixture-model" },
    created_at: at(0), updated_at: at(200), last_activity_at: at(200), message_count: 4,
    subagent_count: 0, is_running: false, last_run_status: "completed", permission_mode: "default",
    bypass_permissions: false, root_orchestration_only: false, thinking_mode: "standard",
    reasoning_effort: "medium", root_mode_transition_epoch: 0, root_mode_birth_token: "a".repeat(64),
  }
}

function reportBody(index: number): string {
  const rows = Array.from({ length: 6 }, (_, r) => `| PR #${index}${r} | 注释 +${20 + r} | claim \`new-cur-${r}\` 说明文字 |`).join("\n")
  return [
    `## 交付总结 ${index}`, "", "收到, 4 个注释 PR 先过 review 再实现。",
    "", "| 类型 | 内容 | 备注 |", "| --- | --- | --- |", rows,
    "", "当前状态:", "", "| 项 | 状态 |", "| --- | --- |", "| #2434 | 已触发 |",
  ].join("\n")
}

const initialHistory = [
  { id: "u1", role: "user", content: "整理 4 个拆分 Issue", created_at: at(0) },
  { id: "c1", role: "assistant", content: "", created_at: at(1),
    tool_calls: [{ id: "t1", function: { name: "Read", arguments: JSON.stringify({ file_path: "/tmp/a.md" }) } }] },
  { id: "r1", role: "tool", tool_call_id: "t1", content: "Read complete.", created_at: at(2) },
  { id: "m1", role: "assistant", content: reportBody(1), created_at: at(3) },
  { id: "final1", role: "assistant", content: reportBody(2), created_at: at(4) },
]

async function setup(page: Page, messages: typeof initialHistory = initialHistory) {
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_next_last_session", "all-surface-session")
  })
  const session = makeSession()
  const observation = await installArtifactRuntime(page, standaloneScenario, messages)
  const history = [...messages]
  let socket: WebSocketRoute | undefined
  let sequence = 0
  let subscriptions = 0
  await page.routeWebSocket(/.*/, (webSocket) => {
    socket = webSocket
    webSocket.onMessage((raw) => {
      const frame = JSON.parse(String(raw)) as { type?: string; ch?: string }
      if (frame.type === "hello") webSocket.send(JSON.stringify({ type: "welcome" }))
      if (frame.type === "ping") webSocket.send(JSON.stringify({ type: "pong" }))
      if (frame.type === "subscribe" && frame.ch === `agent.${sessionId}`) subscriptions += 1
    })
  })
  await page.route("**/api/v1/**", async (route) => {
    const pathname = new URL(route.request().url()).pathname
    if (pathname === "/api/v1/sessions") {
      const children = new URL(route.request().url()).searchParams.get("kind") === "child"
      return route.fulfill({ json: { sessions: children ? [] : [session], total: children ? 0 : 1, limit: 200, offset: 0 } })
    }
    if (pathname === `/api/v1/sessions/${sessionId}`) return route.fulfill({ json: { session }, headers: { ETag: '"1"' } })
    if (pathname === `/api/v1/history/${sessionId}`) return route.fulfill({ json: { session_id: sessionId, messages: history } })
    if (pathname === "/api/v1/chat") {
      history.push({ id: "u2", role: "user", content: route.request().postDataJSON().message, created_at: at(60) })
      session.is_running = true; session.last_run_status = "running"
      return route.fulfill({ json: { session_id: sessionId, status: "success", message_id: "u2" } })
    }
    if (pathname === `/api/v1/execute/${sessionId}`) return route.fulfill({ json: { status: "started", session_id: sessionId } })
    if (pathname === `/api/v1/task/${sessionId}`) return route.fulfill({ json: { session_id: sessionId, items: [] } })
    await route.fallback()
  })
  await page.goto(standaloneScenario.entryUrl)
  return {
    observation,
    emit: (event: Record<string, unknown>) => socket!.send(JSON.stringify({ ch: `agent.${sessionId}`, seq: ++sequence, event })),
    get subscriptions() { return subscriptions },
    // The owning connection dies without terminal frames; the session list poll
    // then reports not-running and the UI concludes generation was interrupted.
    interrupt: () => { session.is_running = false; session.last_run_status = "stopped" },
  }
}

type RowGeometry = Array<{ key: string; top: number; bottom: number }>

test("relative timestamps mark chat gaps and long exchanges without labeling each message", async ({ page }, testInfo) => {
  await page.clock.setFixedTime(new Date(at(40 * 60)))
  const messages = [0, 30, 120, 150, 480, 510, 720, 960, 1200, 1440].map((second, index) => ({
    id: `timeline-${index}`, role: index % 2 === 0 ? "user" : "assistant",
    content: `Timeline message ${index}`, created_at: at(second),
  }))
  await setup(page, messages)
  const history = page.locator("[data-virtual-history]").first()
  const marker = (index: number) => history.locator(`[data-history-entry-key^="message-timeline-${index}"] [data-history-timestamp]`)
  await expect(history.locator("[data-history-timestamp]")).toHaveCount(3)
  await expect(marker(0)).toHaveText("40分钟前")
  await expect(marker(4)).toHaveText("32分钟前")
  await expect(marker(9)).toHaveText("16分钟前")
  await expect(marker(4)).toHaveAttribute("datetime", at(480))
  await expect(marker(4)).toHaveAttribute("title", /2026/)
  await testInfo.attach("Relative timestamps in chat history", {
    body: await page.screenshot({ animations: "disabled" }), contentType: "image/png",
  })
})

test("a folded turn never lets later rows overlap the long final report", async ({ page }) => {
  const state = await setup(page)
  const transcript = page.locator("[data-message-list-content]").first()
  await expect(transcript).toContainText("交付总结 2")

  await page.getByRole("textbox", { name: "消息", exact: true }).fill("触发 review")
  await page.getByRole("button", { name: "发送消息", exact: true }).click()
  await expect.poll(() => state.subscriptions).toBe(1)

  // Live reasoning + a tool, then stream a long report and interrupt mid-run.
  state.emit({ type: "reasoning_token", content: "先检查 4 个 PR 的状态。" })
  state.emit({ type: "tool_start", tool_call_id: "t2", tool_name: "Grep", arguments: { pattern: "fold" } })
  state.emit({ type: "tool_complete", tool_call_id: "t2", result: { success: true, result: "Grep done." } })
  for (const chunk of (reportBody(4) + "\n\n" + reportBody(5)).match(/[\s\S]{1,40}/g) ?? []) {
    state.emit({ type: "token", content: chunk })
  }
  await expect(transcript.locator('[data-message-role="assistant"]').last()).toContainText("交付总结 5")

  state.interrupt()
  await expect(page.getByRole("alert")).toContainText("消息已发送，但生成中断", { timeout: 15_000 })

  // Rows must never interleave, both immediately and after measurement settles.
  const readRows = () => page.evaluate(
    "[...document.querySelectorAll('[data-history-entry-key]')].map((el) => ({ key: el.getAttribute('data-history-entry-key') ?? '', top: Math.round(el.getBoundingClientRect().top), bottom: Math.round(el.getBoundingClientRect().bottom) }))",
  )
  const expectNoOverlap = async () => {
    const rows = (await readRows()) as RowGeometry
    expect(rows.length).toBeGreaterThan(1)
    const sorted = [...rows].sort((a, b) => a.top - b.top)
    for (let index = 1; index < sorted.length; index += 1) {
      expect(
        sorted[index]!.top,
        `row ${sorted[index]!.key} must not overlap ${sorted[index - 1]!.key}`,
      ).toBeGreaterThanOrEqual(sorted[index - 1]!.bottom - 2)
    }
  }
  await expectNoOverlap()
  await page.waitForTimeout(1_500)
  await expectNoOverlap()
  await page.waitForTimeout(1_500)
  await expectNoOverlap()

  expect(state.observation.pageErrors).toEqual([])
  expect(state.observation.consoleErrors).toEqual([])
})

test("history keeps a live tail and remembers an expanded activity across virtual row remounts", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" })
  const thought = "Read the result before preparing the report."
  const historyMessages = [
    ...initialHistory.map((message) => message.id === "m1" ? { ...message, reasoning: thought } : message),
    ...Array.from({ length: 200 }, (_, index) => ({
      id: `later-${index}`, role: index % 2 === 0 ? "user" : "assistant",
      content: `Later message ${index}`, created_at: at(100 + index),
    })),
  ]
  const state = await setup(page, historyMessages)
  const viewport = page.locator("[data-history-viewport]").first()
  const history = viewport.locator("[data-virtual-history]")
  const first = history.locator('[data-history-entry-key^="message-u1"]')
  const last = history.locator('[data-history-entry-key^="message-later-199"]')
  const rows = history.locator("[data-history-entry-key]")
  await expect(last).toBeVisible()
  await expect(first).toHaveCount(0)
  expect(await rows.count()).toBeGreaterThan(0)
  expect(await rows.count()).toBeLessThan(40)

  await page.getByRole("textbox", { name: "消息", exact: true }).fill("Keep the live answer while I read")
  await page.getByRole("button", { name: "发送消息", exact: true }).click()
  await expect.poll(() => state.subscriptions).toBe(1)
  const liveText = "A running answer outside the virtual rows."
  state.emit({ type: "token", content: liveText })
  const live = viewport.getByText(liveText, { exact: true })
  await expect(live).toBeVisible()
  await expect(history.getByText(liveText, { exact: true })).toHaveCount(0)

  const readEarlier = async () => {
    await viewport.hover()
    await page.mouse.wheel(0, -100_000)
    await expect(first).toBeVisible()
    await expect(last).toHaveCount(0)
    await expect(live).toHaveCount(1)
    expect(await rows.count()).toBeLessThan(40)
  }
  await readEarlier()

  const fold = history.locator('[data-history-entry-key^="collapsed-turn-final1"]')
  const turn = fold.locator("[data-turn-toggle]")
  const process = fold.locator("[data-process-toggle]")
  const reasoning = fold.locator("[data-reasoning-toggle]")
  await expect(turn).toHaveAttribute("aria-expanded", "false")
  await turn.click()
  await expect(process).toHaveAttribute("aria-expanded", "false")
  await process.click()
  await expect(process).toHaveAttribute("aria-expanded", "true")
  await expect(fold.getByText("Read complete.", { exact: true })).toBeVisible()
  await reasoning.click()
  await expect(fold.getByRole("region", { name: "思考过程", exact: true })).toHaveText(thought)

  await page.getByRole("button", { name: "滚动到底部", exact: true }).click()
  await expect(last).toBeVisible()
  await expect(fold).toHaveCount(0)
  await expect(live).toBeVisible()
  await readEarlier()

  await expect(turn).toHaveAttribute("aria-expanded", "true")
  await expect(process).toHaveAttribute("aria-expanded", "true")
  await expect(fold.getByText("Read complete.", { exact: true })).toBeVisible()
  await expect(reasoning).toHaveAttribute("aria-expanded", "true")
  await expect(fold.getByRole("region", { name: "思考过程", exact: true })).toHaveText(thought)
  expect(state.observation.pageErrors).toEqual([])
  expect(state.observation.consoleErrors).toEqual([])
})
