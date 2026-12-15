import { expectComposerText } from "./support/composer.js"
import { expect, test, type Page, type TestInfo, type WebSocketRoute } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"

const runningSession = {
  id: "all-surface-session",
  title: "Immediate Stop acceptance",
  title_version: 1,
  kind: "root",
  root_session_id: "all-surface-session",
  parent_session_id: null,
  model: "fixture-model",
  model_ref: { provider: "fixture-provider", model: "fixture-model" },
  created_at: "2026-09-19T00:00:00Z",
  updated_at: "2026-09-19T00:00:00Z",
  last_activity_at: "2026-09-19T00:00:00Z",
  message_count: 0,
  is_running: true,
  last_run_status: "running",
  has_pending_question: false,
  permission_mode: "default",
}

test("Stop is a primary realtime control and never enters the message queue", async ({
  page,
}, testInfo) => {
  await page.addInitScript(() => localStorage.setItem("bodhi_onboarded_v1", "1"))
  const observation = await installArtifactRuntime(page, standaloneScenario)
  const session = runningSession

  await page.route("**/api/v1/bamboo/permission/default-session-mode", (route) =>
    route.fulfill({
      json: {
        mode: "default",
        revision: 1,
        loaded_at: "2026-09-19T00:00:00Z",
        status: "ready",
      },
    }),
  )
  await page.route("**/api/v1/sessions?*", (route) =>
    route.fulfill({ json: { sessions: [session], total: 1, limit: 200, offset: 0 } }),
  )
  await page.route("**/api/v1/sessions/all-surface-session", (route) =>
    route.fulfill({ json: { session }, headers: { ETag: '"1"' } }),
  )
  await page.route("**/api/v1/task/all-surface-session", (route) =>
    route.fulfill({ json: { session_id: "all-surface-session", items: [] } }),
  )

  await page.goto(standaloneScenario.entryUrl, { waitUntil: "domcontentloaded" })
  const stop = page.getByRole("button", { name: "停止生成", exact: true })
  await expect(stop).toBeVisible()

  const input = page.getByRole("textbox", { name: "消息", exact: true })
  await input.fill("这条消息只用于同时显示发送与停止控件")
  const interject = page.getByRole("button", { name: "插话", exact: true })
  await expect(interject).toBeVisible()

  // Filling the editor enables Interject. Compare final colors, not an intermediate transition frame.
  await Promise.all([stop, interject].map(button => expect.poll(() => button.evaluate(element =>
    element.getAnimations().some(animation => animation instanceof CSSTransition &&
      (animation.transitionProperty === "background-color" || animation.transitionProperty === "color")),
  )).toBe(false)))

  const [stopBackground, interjectBackground, stopForeground, squareFill] = await Promise.all([
    stop.evaluate(
      (element) => element.ownerDocument.defaultView!.getComputedStyle(element).backgroundColor,
    ),
    interject.evaluate(
      (element) => element.ownerDocument.defaultView!.getComputedStyle(element).backgroundColor,
    ),
    stop.evaluate(
      (element) => element.ownerDocument.defaultView!.getComputedStyle(element).color,
    ),
    stop
      .locator("svg")
      .evaluate((element) => element.ownerDocument.defaultView!.getComputedStyle(element).fill),
  ])
  expect(stopBackground).toBe(interjectBackground)
  expect(squareFill).toBe(stopForeground)
  expect(squareFill).not.toBe(stopBackground)
  await testInfo.attach("solid-primary-stop", {
    body: await page.screenshot(),
    contentType: "image/png",
  })

  await stop.click()
  await expect(stop).toBeHidden()
  await expect(page.getByRole("button", { name: "发送消息", exact: true })).toBeVisible()
  await expectComposerText(input, "这条消息只用于同时显示发送与停止控件")
  await expect.poll(() => observation.clientFrames).toContainEqual({
    type: "stop",
    session_id: "all-surface-session",
  })
  expect(
    observation.httpRequests.some(
      ({ method, url }) => method === "POST" && new URL(url).pathname.includes("/api/v1/stop/"),
    ),
  ).toBe(false)
})

async function stopObservedRun(page: Page, testInfo: TestInfo, backgroundFirst: boolean, olderHost = false) {
  const sessionId = runningSession.id
  const runId = "fixture-observed-run"
  const partialText = "The partial answer is saved after Stop."
  let releaseStop!: () => void
  const stopReceipt = new Promise<void>((resolve) => { releaseStop = resolve })
  let cancelled = false
  let foregroundRunning = !backgroundFirst
  let checkpointSaved = false
  let readsAfterStop = 0
  let subscribed: WebSocketRoute | undefined
  let feed: WebSocketRoute | undefined
  let agentSubscriptions = 0
  const receivedRunIds: string[] = []
  const realtimeStops: unknown[] = []
  await page.addInitScript(() => localStorage.setItem("bodhi_onboarded_v1", "1"))
  const observation = await installArtifactRuntime(page, standaloneScenario)
  await page.routeWebSocket(/.*/, (socket) => {
    socket.onMessage((raw) => {
      const frame = JSON.parse(String(raw))
      if (frame.type === "hello") socket.send(JSON.stringify({ type: "welcome" }))
      if (frame.type === "ping") socket.send(JSON.stringify({ type: "pong" }))
      if (frame.type === "subscribe" && frame.ch === "feed") feed = socket
      if (frame.type === "subscribe" && frame.ch === `agent.${sessionId}`) {
        subscribed = socket
        agentSubscriptions++
      }
      if (frame.type === "stop") realtimeStops.push(frame)
    })
  })
  const sessionSnapshot = () => ({
    ...runningSession, is_running: foregroundRunning && !cancelled,
    last_run_status: cancelled ? "cancelled" : foregroundRunning ? "running" : "completed",
  })
  await page.route("**/api/v1/execute/defaults", (route) => route.fulfill({
    json: { upstream_retry: { supported_modes: ["until_cancelled"] } },
  }))
  await page.route("**/api/v1/sessions?*", (route) => route.fulfill({
    json: { sessions: [sessionSnapshot()], total: 1, limit: 200, offset: 0 },
  }))
  await page.route(`**/api/v1/sessions/${sessionId}`, (route) => route.fulfill({
    json: { session: sessionSnapshot() }, headers: { ETag: cancelled ? '"2"' : foregroundRunning ? '"1"' : '"0"' },
  }))
  await page.route("**/api/v1/runs/active", (route) => route.fulfill({
    json: { sessions: cancelled || !foregroundRunning ? [] : [{
      session_id: sessionId, run_id: runId, started_at: runningSession.created_at,
      round_count: 0, last_critical_events: [], running_child_session_ids: [],
    }] },
  }))
  await page.route(`**/api/v1/history/${sessionId}`, (route) => {
    const messages: Record<string, unknown>[] = [{
      id: "observed-user", role: "user", content: "Continue the existing run",
      created_at: runningSession.created_at,
    }]
    if (backgroundFirst) {
      const command = "fixture background shell"
      messages.push({
        id: "observed-shell-launch", role: "assistant", content: "", created_at: runningSession.created_at,
        tool_calls: [{ id: "shell-watch", type: "function", function: {
          name: "Bash", arguments: JSON.stringify({ command, run_in_background: true }),
        } }],
      }, {
        id: "observed-shell-result", role: "tool", tool_call_id: "shell-watch", tool_success: true,
        content: JSON.stringify({ bash_id: "shell-watch", command, status: "running" }),
        created_at: runningSession.created_at,
      })
    }
    if (cancelled) readsAfterStop++
    if (checkpointSaved) messages.push({
      id: "cancelled-partial", role: "assistant", content: partialText,
      created_at: runningSession.created_at,
    })
    return route.fulfill({ json: { session_id: sessionId, messages } })
  })
  const exactRoute = `**/api/v1/sessions/${sessionId}/runs/stop`
  let missingRoute = 0
  if (olderHost) await page.route(exactRoute, (route) => {
    missingRoute++
    return route.fulfill({ status: 404, body: "" })
  })
  await page.route(olderHost ? `**/api/v1/stop/${sessionId}` : exactRoute, async (route) => {
    expect(route.request().method()).toBe("POST")
    receivedRunIds.push(route.request().headers()["bamboo-run-id"] ?? "")
    if (receivedRunIds.at(-1) !== runId) return route.fulfill({ status: 409, json: { error: "Wrong run" } })
    await stopReceipt
    cancelled = true
    return route.fulfill({ json: { success: true, session_id: sessionId, run_id: runId } })
  })

  await page.goto(standaloneScenario.entryUrl)
  const stop = page.getByRole("button", { name: "停止生成", exact: true })
  if (backgroundFirst) {
    await expect.poll(() => Boolean(subscribed && feed)).toBe(true)
    await expect(stop).toHaveCount(0)
    const activeSnapshot = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/v1/runs/active")
    const started = { type: "execution_started", session_id: sessionId, run_id: runId, started_at: runningSession.created_at }
    subscribed!.send(JSON.stringify({ ch: `agent.${sessionId}`, seq: 1, event: started }))
    foregroundRunning = true
    // The account event refreshes the running summary, then the pane joins.
    feed!.send(JSON.stringify({ ch: "feed", seq: 1, event: {
      seq: 1, ts: runningSession.created_at, session_id: sessionId, event: started,
    } }))
    await activeSnapshot
  }
  await expect(stop).toBeVisible()
  await expect.poll(() => Boolean(subscribed)).toBe(true)
  subscribed!.send(JSON.stringify({
    ch: `agent.${sessionId}`, seq: backgroundFirst ? 2 : 1, event: { type: "token", content: partialText },
  }))
  await expect(page.locator(".assistant-streamdown-streaming")).toContainText(partialText)
  // A slow or unavailable settings service must not block a known run's Stop.
  if (!olderHost) await page.route("**/api/v1/execute/defaults", (route) => route.fulfill({ status: 503 }))
  await stop.click()
  await expect.poll(() => receivedRunIds).toEqual([runId])
  await expect(stop).toBeDisabled()
  await expect(page.getByText("正在请求停止本次运行…", { exact: true })).toBeVisible()
  subscribed!.send(JSON.stringify({
    ch: `agent.${sessionId}`, seq: backgroundFirst ? 3 : 2, event: { type: "token", content: "Late token after Stop" },
  }))
  await expect(page.locator(".assistant-streamdown-streaming")).toHaveCount(0)
  await expect(page.getByText(partialText, { exact: true })).toBeVisible()
  await expect(page.getByText("Late token after Stop", { exact: false })).toHaveCount(0)
  releaseStop()
  await expect(stop).toBeHidden()
  await expect.poll(() => readsAfterStop).toBeGreaterThan(0)
  await expect(page.getByText(partialText, { exact: true })).toBeVisible()
  await testInfo.attach("stop-partial-before-checkpoint", {
    body: await page.screenshot(),
    contentType: "image/png",
  })
  checkpointSaved = true
  await expect(page.locator('[data-message-row="cancelled-partial"]')).toContainText(partialText)
  await expect(page.getByText(partialText, { exact: true })).toHaveCount(1)
  expect(readsAfterStop).toBeGreaterThanOrEqual(2)
  expect(realtimeStops).toEqual([])
  expect(missingRoute).toBe(olderHost ? 1 : 0)
  if (backgroundFirst) expect(agentSubscriptions).toBe(1)
  expect(observation.httpRequests.some(({ method, url }) => method === "POST" && new URL(url).pathname.includes("/execute/"))).toBe(false)
}

test("Stop uses the exact run already observed when reopening a running session", ({ page }, testInfo) => {
  return stopObservedRun(page, testInfo, false)
})

test("Stop uses the run identity already received by the shared background shell channel", ({ page }, testInfo) => {
  return stopObservedRun(page, testInfo, true)
})

test("a missing exact route negotiates one header Stop on an older host", ({ page }, testInfo) => {
  return stopObservedRun(page, testInfo, false, true)
})
