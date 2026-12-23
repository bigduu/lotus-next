import { expect, test, type Page, type WebSocketRoute } from "@playwright/test"
import { actorSnapshotFixture } from "../src/test/fixtures/actorSnapshot.js"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"

// Synthetic HTTP and WebSocket responses only; no provider or user data is used.
const sid = "all-surface-session", at = "2026-10-27T00:00:00Z", originalRun = "synthetic-original-run"
type Options = { locale?: string; supported?: boolean; abortConfirmation?: boolean; refuseConfirmation?: boolean; expires?: number; error?: boolean; transport?: boolean }
async function fixture(page: Page, options: Options = {}) {
  await page.addInitScript(({ id, locale }) => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", locale)
    localStorage.setItem("lotus_next_last_session", id)
  }, { id: sid, locale: options.locale ?? "en-US" })
  const runtime = await installArtifactRuntime(page, standaloneScenario, [], { bootstrapRequestState: "local_bypass" })
  let supported = options.supported !== false, reads = 0, activeRun: string | null = options.transport ? originalRun : null, offer = true
  let socket: WebSocketRoute | undefined, pendingWelcome: WebSocketRoute | undefined, seq = 0, paused = false
  let transportWaiting = true
  let observations = 0
  const cancelledRuns: string[] = []
  const writes: { path: string; body: unknown; run: string | undefined }[] = []
  const session = { id: sid, title: "Synthetic connection retry", kind: "root", title_version: 1,
    root_session_id: sid, parent_session_id: null, spawn_depth: 0, pinned: false,
    model: "fixture-model", model_ref: { provider: "fixture-provider", model: "fixture-model" },
    created_at: at, updated_at: at, last_activity_at: at, message_count: 2, workspace_path: "/workspace/synthetic",
    permission_mode: "default", bypass_permissions: false, is_running: options.transport === true,
    last_run_status: options.transport ? "running" : options.error ? "error" : "completed", last_run_error: options.error ? "Synthetic connection error" : null,
    subagent_count: 0, root_orchestration_only: false, thinking_mode: "standard",
    root_mode_transition_epoch: 0, root_mode_birth_token: "a".repeat(64) }
  const emit = (event: object) => socket!.send(JSON.stringify({ ch: `agent.${sid}`, seq: ++seq, event }))
  const reportConnection = (runId: string, waiting: boolean, waitMs = 90000) => emit({
    type: "upstream_connection_retry", run_id: runId, waiting,
    retry_at: waiting ? new Date(Date.now() + waitMs).toISOString() : null,
  })
  if (options.transport) await page.routeWebSocket(/.*/, (ws) => {
    socket = ws
    ws.onMessage((raw) => {
      const message = JSON.parse(String(raw)) as { type: string; ch?: string }
      if (message.type === "hello") {
        if (paused) pendingWelcome = ws
        else ws.send(JSON.stringify({ type: "welcome" }))
      }
      if (message.type === "ping") ws.send(JSON.stringify({ type: "pong" }))
      if (message.type === "subscribe" && message.ch === `agent.${sid}`) {
        emit({ type: "execution_started", session_id: sid, run_id: originalRun, started_at: at })
        observations++
        reportConnection(originalRun, transportWaiting)
      }
    })
  })
  await page.route("**/api/v1/**", async (route) => {
    const req = route.request(), path = new URL(req.url()).pathname
    if (req.method() !== "GET") writes.push({ path, body: req.postData() ? req.postDataJSON() : null, run: req.headers()["bamboo-run-id"] })
    if (path === "/api/v1/execute/defaults") {
      reads++
      return route.fulfill({ json: { upstream_retry: { supported_modes: ["bounded", "until_cancelled"], default_mode: "bounded" },
        ...(supported ? { live_bootstrap_resume: { protocol_version: 1, offer_timeout_ms: 600000,
          waiting_endpoint: "execute/{session_id}/retry", continue_run_header: "Bamboo-Run-Id", initial_opt_in_field: "live_bootstrap_resume" } } : {}) } })
    }
    if (path === "/api/v1/sessions") return route.fulfill({ json: { sessions: new URL(req.url()).searchParams.get("kind") === "child" ? [] : [session], total: 1, limit: 200, offset: 0 } })
    if (path === `/api/v1/sessions/${sid}`) return route.fulfill({ json: { session: { ...session,
      execution_compatibility: { session_version: 2, current_session_version: 2, status: "compatible", history_readable: true, execution_allowed: true, conflicts: [] } } }, headers: { ETag: '"1"' } })
    if (path === `/api/v1/history/${sid}`) return route.fulfill({ json: { session_id: sid, messages: [
      { id: "original-user", role: "user", content: "One saved instruction", created_at: at },
      { id: "original-assistant", role: "assistant", content: "Earlier completed reply", created_at: at }] } })
    if (path === `/api/v1/actors/${sid}/snapshot`) return route.fulfill({ json: actorSnapshotFixture(sid, 0) })
    if (path === `/api/v1/task/${sid}`) return route.fulfill({ json: { session_id: sid, items: [] } })
    if (path === `/api/v1/respond/${sid}/pending`) return route.fulfill({ json: { has_pending_question: false } })
    if (path === `/api/v1/execute/${sid}/retry` && req.method() === "GET") return route.fulfill({ json: activeRun && offer && !options.transport
      ? { session_id: sid, run_id: activeRun, status: "retry_waiting", expires_in_ms: options.expires ?? 300000, confirming: false }
      : { session_id: sid, status: "unavailable" } })
    if (path === "/api/v1/chat" && req.method() === "POST") {
      const run = req.headers()["bamboo-run-id"]
      if (req.postDataJSON().action !== "resume") {
        activeRun = originalRun; session.is_running = true; session.last_run_status = "running"
        return route.fulfill({ status: 202, json: { session_id: sid, status: "started", message_id: "synthetic-user", run_id: activeRun, stream_url: `/api/v1/events/${sid}` } })
      }
      if (run !== activeRun) return route.fulfill({ status: 409, json: { session_id: sid, error: { code: "retry_state_changed" } } })
      if (options.refuseConfirmation) {
        offer = false
        return route.fulfill({ status: 409, json: { session_id: sid, error: { type: "api_error", code: "retry_resume_not_prepared", message: "synthetic private server detail" } } })
      }
      if (options.abortConfirmation) return route.abort("failed")
      offer = false
      return route.fulfill({ json: { session_id: sid, run_id: activeRun, status: "retry_continuing", events_url: `/api/v1/events/${sid}` } })
    }
    if (path === `/api/v1/sessions/${sid}/runs/stop` && req.method() === "POST") {
      if (req.headers()["bamboo-run-id"] !== activeRun) return route.fulfill({ status: 409, json: { error: "Stale run identity" } })
      cancelledRuns.push(activeRun!); session.last_run_status = "cancelled"; session.is_running = false
      return route.fulfill({ json: { success: true, session_id: sid, run_id: activeRun } })
    }
    if (req.method() !== "GET") return route.fulfill({ status: 409, json: { error: "Unexpected write rejected by fixture" } })
    return route.fallback()
  })
  await page.goto(standaloneScenario.entryUrl)
  await expect(page.getByText("Earlier completed reply", { exact: true })).toBeVisible()
  await expect.poll(() => reads).toBeGreaterThan(0)
  const start = async () => {
    const input = page.getByRole("textbox", { name: "Messages", exact: true }).first()
    await input.fill("Synthetic follow-up")
    await page.getByRole("button", { name: "Send message", exact: true }).click()
    await expect.poll(() => writes.filter((entry) => entry.path === "/api/v1/chat").length).toBe(1)
  }
  return { runtime, writes, cancelledRuns, start, get reads() { return reads },
    withdraw() { supported = false }, replaceRun(id: string) { activeRun = id },
    pauseObservation() {
      paused = true
      return socket!.close({ code: 1012, reason: "fixture connection interrupted" })
    },
    get observations() { return observations },
    restoreObservation(waiting = true) {
      transportWaiting = waiting
      paused = false
      pendingWelcome?.send(JSON.stringify({ type: "welcome" }))
      pendingWelcome = undefined
    },
    reportConnection, emit,
    recoverModel() { transportWaiting = false; reportConnection(originalRun, false) },
    failModel() {
      transportWaiting = false
      session.is_running = false
      session.last_run_status = "error"
      session.last_run_error = "The model connection timed out"
      emit({ type: "error", message: session.last_run_error, run_id: originalRun })
    },
  }
}
test("image privacy load failure keeps the unsent screenshot and editor", async ({ page }) => {
  const f = await fixture(page, { transport: true })
  await expect.poll(() => f.observations).toBeGreaterThan(0)
  f.recoverModel()
  const input = page.getByRole("textbox", { name: "Messages", exact: true }).first()
  const draft = "Keep this screenshot with the unsent message"
  await input.fill(draft)
  const screenshot = await input.screenshot({ animations: "disabled" })
  const navigations: string[] = []
  page.on("framenavigated", frame => { if (frame === page.mainFrame()) navigations.push(frame.url()) })
  await page.route("**/assets/ImagePrivacy-*.js", route => route.abort("failed"))
  await page.locator('input[type="file"][accept="image/*"]').first().setInputFiles({
    name: "unsent.png", mimeType: "image/png", buffer: screenshot,
  })
  const panel = page.locator("[data-composer-attachments]")
  await expect.poll(async () => navigations.length ? "reloaded" : await panel.getByRole("alert").count()).toBe(1)
  await expect(panel.getByRole("alert")).toContainText("Text inside screenshot not checked")
  await expect(panel.getByRole("alert")).toContainText("Message text not checked")
  await expect(panel.getByAltText("unsent.png")).toBeVisible()
  await expect(input).toHaveText(draft)
  await panel.getByRole("button", { name: "Remove image" }).click()
  f.emit({ type: "image_request_status", session_id: sid, run_id: originalRun, chat: "held", vision: "failed" })
  await expect(page.locator("[data-image-route]")).toContainText("Chat held locally")
  await expect(input).toHaveText(draft)
  expect(navigations).toEqual([])
  expect(f.runtime.pageErrors).toEqual([])
  expect(executeWrites(f.writes)).toHaveLength(0)
})

for (const locale of ["zh-CN", "en-US"]) {
  test("image privacy distinguishes checked text, unchecked pixels and actual requests in " + locale, async ({ page }, info) => {
    if (info.project.name.startsWith("phone")) await page.setViewportSize({ width: 390, height: 844 })
    const zh = locale === "zh-CN"
    const f = await fixture(page, { transport: true, locale })
    await expect.poll(() => f.observations).toBeGreaterThan(0)
    f.recoverModel()
    const sample = "/Users/demo_user/file.rs"
    const input = page.getByRole("textbox", { name: zh ? "消息" : "Messages", exact: true }).first()
    await input.fill(sample)
    const screenshot = await input.screenshot({ animations: "disabled" })
    await page.locator('input[type="file"][accept="image/*"]').first().setInputFiles({
      name: "demo_user.png", mimeType: "image/png", buffer: screenshot,
    })
    const panel = page.locator("[data-image-privacy]")
    const summary = panel.locator("summary")
    await expect(summary).toContainText(zh ? "截图文字未检查" : "Text inside screenshot not checked")
    await expect(summary).toContainText(zh ? "消息文本未检查" : "Message text not checked")
    const checks: unknown[] = []
    await page.route("**/api/v1/bamboo/keyword-masking/preview", async (route) => {
      checks.push(route.request().postDataJSON())
      const strict = checks.length === 1
      return route.fulfill({ json: {
        version: 2, source: "published", matches_published: true, strict, enabled_rules: 0,
        hold: strict ? "unchecked_media" : "sensitive_value", replacements: strict ? 1 : 0, placeholder_scope: "preview",
        categories: { path: { action: strict ? "mask" : "block", count: 1 } },
        provider_runtime: { state: "applied", published_revision: 6, applied_revision: 6 },
        configured_roles: { chat: { provider: "demo", model: "demo-chat" }, vision: null },
        coverage: { scope: "outbound_text", text: "checked", image_pixels: "not_checked", file_bytes: "not_checked",
          protocol_fields: "not_checked", external_tools: "not_checked" },
      } })
    })
    await summary.click()
    expect(checks).toEqual([])
    const check = panel.getByRole("button", { name: zh ? "在 Host 检查" : "Check on Host" })
    await check.click()
    await expect(summary).toContainText(zh ? "消息文本已检查" : "Message text checked")
    await expect(panel).toContainText(zh ? "不会发送" : "Nothing would be sent")
    await expect(panel).toContainText("demo / demo-chat")
    await expect(panel).toContainText(zh ? "已配置的视觉模型 · 未知" : "Configured Vision · Unknown")
    await expect(check).toBeFocused()
    expect(checks).toEqual([{ text: sample, has_media: true, version: 2 }])
    await check.click()
    await expect(panel).toContainText(zh ? "截图仍可能先发给视觉模型" : "screenshot may still go to Vision first")
    await expect(panel).not.toContainText(zh ? "不会发送" : "Nothing would be sent")
    await expect(page.locator("html")).toHaveJSProperty("scrollWidth", page.viewportSize()!.width)
    await input.fill("changed")
    await expect(summary).toContainText(zh ? "消息文本未检查" : "Message text not checked")
    await expect(panel).not.toContainText("demo-chat")
    await page.getByRole("button", { name: zh ? "移除图片" : "Remove image", exact: true }).click()
    const status = page.locator("[data-image-route]")
    const route = (chat: string, vision: string, run = originalRun) => f.emit({
      type: "image_request_status", session_id: sid, run_id: run, chat, vision,
    })
    route("not_attempted", "held")
    await expect(status).toContainText(zh ? "聊天模型未发起请求" : "Chat no request started")
    await expect(status).toContainText(zh ? "视觉模型已在本地拦截" : "Vision held locally")
    route("held", "failed")
    await expect(status).toContainText(zh ? "视觉模型已尝试但失败" : "Vision attempted and failed")
    await expect(status).toContainText(zh ? "聊天模型已在本地拦截" : "Chat held locally")
    route("attempted", "failed")
    route("held", "held", "stale-run")
    await expect(status).toContainText(zh ? "聊天模型已尝试发送" : "Chat send attempted")
    expect(f.runtime.pageErrors).toEqual([])
    expect(executeWrites(f.writes)).toHaveLength(0)
  })
}

test("model connection waiting is confirmed again after reconnect and clears on recovery or failure", async ({ page }, info) => {
  if (info.project.name.startsWith("phone")) await page.setViewportSize({ width: 320, height: 740 })
  const f = await fixture(page, { transport: true })
  const status = page.locator("[data-provider-connection-status]")
  await expect(status).toContainText("Waiting for the model connection")
  await expect(status).toContainText("Automatic retry at")
  const thinking = page.locator("[data-process-shimmer]")
  await expect(thinking).toHaveCount(0)
  await expect(page.locator("html")).toHaveJSProperty("scrollWidth", page.viewportSize()!.width)
  expect(await status.evaluate((element) => element.scrollWidth)).toBe(await status.evaluate((element) => element.clientWidth))
  await page.screenshot({ path: info.outputPath("provider-connection-waiting.png"), animations: "disabled", scale: "css" })

  await f.pauseObservation()
  await expect(status).toHaveText("Model connection status unconfirmed")
  f.restoreObservation()
  await expect(status).toContainText("Waiting for the model connection")

  f.recoverModel()
  await expect(status).toHaveCount(0)
  await expect(thinking).toHaveText("Thinking…")
  f.reportConnection("obsolete-provider-run", true)
  await expect(status).toHaveCount(0)

  f.reportConnection(originalRun, true, -100)
  await expect(status).toContainText("Reconnecting to the model")
  f.failModel()
  await expect(status).toHaveCount(0)
  await expect(page.getByRole("alert").getByText("Technical details")).toBeVisible()
  await page.getByRole("alert").getByText("Technical details").click()
  await expect(page.getByText("The model connection timed out", { exact: true })).toBeVisible()
  expect(executeWrites(f.writes)).toHaveLength(0)
})

test("a retry that recovered while offline yields to active progress on reconnect", async ({ page }) => {
  const f = await fixture(page, { transport: true })
  const status = page.locator("[data-provider-connection-status]")
  await expect(status).toContainText("Automatic retry at")
  const before = f.observations
  await f.pauseObservation()
  await expect(status).toHaveText("Model connection status unconfirmed")
  f.restoreObservation(false)
  await expect.poll(() => f.observations).toBeGreaterThan(before)
  await expect(status).toHaveCount(0)
  await expect(page.locator("[data-process-shimmer]")).toHaveText("Thinking…")
  expect(executeWrites(f.writes)).toHaveLength(0)
})

const action = (page: Page) => page.getByRole("button", { name: "Retry connection until stopped", exact: true })
const executeWrites = <T extends { path: string }>(entries: T[]) => entries.filter((entry) => entry.path === "/api/v1/chat")

for (const width of [1440, 390, 320]) test(`confirms and Stops the original waiting run at ${width}px`, async ({ page }, info) => {
  await page.setViewportSize({ width, height: 900 })
  const f = await fixture(page); await f.start()
  await expect(action(page)).toBeEnabled()
  const waitingStop = await page.getByRole("status").getByRole("button", { name: "Stop generation", exact: true }).boundingBox()
  expect(waitingStop).not.toBeNull()
  expect(waitingStop!.x + waitingStop!.width).toBeLessThanOrEqual(width)
  await page.screenshot({ path: info.outputPath(`live-waiting-${width}.png`), animations: "disabled" })
  expect(executeWrites(f.writes)[0]).toMatchObject({ body: { execution: { live_bootstrap_resume: true } } })
  await action(page).click()
  await expect(page.getByText("Continuous connection retries were requested for this run.", { exact: false })).toBeVisible()
  expect(executeWrites(f.writes)).toHaveLength(2)
  expect(executeWrites(f.writes)[1]).toEqual({ path: "/api/v1/chat", body: { action: "resume", session_id: sid, execution: { upstream_retry: { mode: "until_cancelled" } } }, run: originalRun })
  await expect(page.getByText("Earlier completed reply", { exact: true })).toBeVisible()
  await expect(page.locator("html")).toHaveJSProperty("scrollWidth", width)
  await page.screenshot({ path: info.outputPath(`live-continued-${width}.png`), animations: "disabled" })
  await page.getByRole("status").getByRole("button", { name: "Stop generation", exact: true }).click()
  await expect.poll(() => f.cancelledRuns).toEqual([originalRun])
  expect(f.writes.at(-1)).toEqual({ path: `/api/v1/sessions/${sid}/runs/stop`, body: null, run: originalRun })
  expect(f.writes.filter((entry) => entry.path === "/api/v1/chat" && !(entry.body as {action?:string})?.action)).toHaveLength(1)
  expect(f.runtime.clientFrames.filter((frame) => !!frame && typeof frame === "object" && "type" in frame && frame.type === "stop")).toEqual([])
  expect(f.runtime.pageErrors).toEqual([])
})
test("a reloaded pane cannot stop a successor with the old run receipt", async ({ page }) => {
  const f = await fixture(page); await f.start(); await expect(action(page)).toBeEnabled(); await action(page).click()
  await expect(page.getByText("Continuous connection retries were requested for this run.", { exact: false })).toBeVisible()
  f.replaceRun("synthetic-successor-run"); await page.reload()
  await expect(page.getByText("Earlier completed reply", { exact: true })).toBeVisible()
  await page.getByRole("button", { name: "Stop generation", exact: true }).click()
  await expect.poll(() => f.writes.filter((entry) => entry.path === `/api/v1/sessions/${sid}/runs/stop`).length).toBe(1)
  expect(f.writes.at(-1)).toEqual({ path: `/api/v1/sessions/${sid}/runs/stop`, body: null, run: originalRun })
  expect(f.cancelledRuns).toEqual([])
})
test("a tab without the original receipt does not guess a run identity", async ({ page }) => {
  const f = await fixture(page); await f.start(); await expect(action(page)).toBeEnabled()
  await page.evaluate(() => sessionStorage.clear()); await page.reload()
  await expect(page.getByText("This tab cannot safely control the retry", { exact: false })).toBeVisible()
  await expect(action(page)).toHaveCount(0)
  expect(executeWrites(f.writes)).toHaveLength(1); expect(f.cancelledRuns).toEqual([])
})
test("a lost confirmation remains unconfirmed after reload and is not replayed", async ({ page }) => {
  const f = await fixture(page, { abortConfirmation: true }); await f.start(); await expect(action(page)).toBeEnabled(); await action(page).click()
  await expect(page.getByText("The continuation result is unconfirmed.", { exact: false })).toBeVisible()
  await page.reload()
  await expect(page.getByText("The continuation result is unconfirmed.", { exact: false })).toBeVisible()
  await expect(action(page)).toHaveCount(0); expect(executeWrites(f.writes)).toHaveLength(2)
})
test("a scoped refusal does not claim a continuation or expose backend detail", async ({ page }) => {
  const f = await fixture(page, { refuseConfirmation: true }); await f.start(); await expect(action(page)).toBeEnabled(); await action(page).click()
  await expect(page.getByText("The retry offer is no longer available.", { exact: false })).toBeVisible()
  await expect(page.getByText("synthetic private server detail", { exact: true })).toHaveCount(0)
  await expect(action(page)).toHaveCount(0); expect(executeWrites(f.writes)).toHaveLength(2)
})
test("an expired offer cannot be confirmed", async ({ page }) => {
  const f = await fixture(page, { expires: 0 }); await f.start()
  await expect(page.getByText("The connection retry offer expired.", { exact: false })).toBeVisible()
  await expect(action(page)).toHaveCount(0); expect(executeWrites(f.writes)).toHaveLength(1)
})
test("an older producer does not expose live retry or opt in its initial run", async ({ page }) => {
  const f = await fixture(page, { supported: false, error: true })
  await expect(page.getByRole("button", { name: "Retry generation", exact: true })).toBeVisible()
  await expect(action(page)).toHaveCount(0); await f.start()
  expect(executeWrites(f.writes)[0].body).not.toHaveProperty("execution.live_bootstrap_resume")
  await expect(action(page)).toHaveCount(0)
})
test("withdrawn live capability prevents a confirmation write", async ({ page }) => {
  const f = await fixture(page); await f.start(); await expect(action(page)).toBeEnabled(); f.withdraw(); await action(page).click()
  await expect(page.getByText("The retry offer is no longer available.", { exact: false })).toBeVisible()
  expect(executeWrites(f.writes)).toHaveLength(1)
})
