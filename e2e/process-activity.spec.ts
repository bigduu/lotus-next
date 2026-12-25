import { expect, test, type Locator, type Page, type WebSocketRoute } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"

test.use({ video: "on" })

const sessionId = "all-surface-session"
const at = "2026-10-06T00:00:00.000Z"
const session = {
  id: sessionId, title: "Process activity acceptance", title_version: 1,
  kind: "root", root_session_id: sessionId, parent_session_id: null,
  model: "fixture-model", model_ref: { provider: "fixture-provider", model: "fixture-model" },
  created_at: at, updated_at: at, last_activity_at: at,
  message_count: 0, is_running: false, last_run_status: "stopped",
  permission_mode: "default", has_pending_question: false,
  spawn_depth: 0, pinned: false, bypass_permissions: false,
  root_orchestration_only: false, thinking_mode: "standard", reasoning_effort: "medium",
  root_mode_transition_epoch: 0, root_mode_birth_token: "a".repeat(64),
}

async function openProcessFixture(page: Page, messages: readonly unknown[] = [], completed = false) {
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_next_last_session", "all-surface-session")
  })
  const observation = await installArtifactRuntime(page, standaloneScenario, messages)
  const fixtureSession = { ...session, message_count: messages.length, last_run_status: completed ? "completed" : "stopped" }
  await page.route("**/api/v1/**", async (route) => {
    const pathname = new URL(route.request().url()).pathname
    if (pathname === "/api/v1/sessions") {
      const children = new URL(route.request().url()).searchParams.get("kind") === "child"
      return route.fulfill({ json: { sessions: children ? [] : [fixtureSession], total: children ? 0 : 1, limit: 200, offset: 0 } })
    }
    if (pathname === `/api/v1/sessions/${sessionId}`) return route.fulfill({ json: { session: fixtureSession }, headers: { ETag: '"1"' } })
    if (pathname === "/api/v1/chat") {
      fixtureSession.is_running = true
      fixtureSession.last_run_status = "running"
      return route.fulfill({ json: { status: "started", session_id: sessionId } })
    }
    if (pathname === `/api/v1/task/${sessionId}`) return route.fulfill({ json: { session_id: sessionId, items: [] } })
    await route.fallback()
  })
  return observation
}

async function expectFixtureSessionReady(page: Page) {
  // Restore the saved session before typing; a draft belongs to that session,
  // while the initial unsaved composer can already be mounted during boot.
  await expect(page.getByRole("banner")).toContainText("Process activity acceptance")
  await expect(page.getByTestId("model-effort-picker")).toBeVisible()
  await expect(page.getByTestId("model-effort-picker")).toContainText("fixture-model")
}

async function expandProcessDetails(process: Locator) {
  const toggle = process.locator("[data-process-toggle]")
  if (await toggle.getAttribute("aria-expanded") === "false") await toggle.click()
  for (const selector of ["[data-reasoning-toggle]", "[data-tool-call-toggle]", "[data-tool-call-entry-toggle]"]) {
    const disclosures = process.locator(selector)
    for (let index = 0; index < await disclosures.count(); index += 1) {
      const disclosure = disclosures.nth(index)
      if (await disclosure.getAttribute("aria-expanded") === "false") await disclosure.click()
    }
  }
}

async function expectThinking(process: Locator, brief: string, reducedMotion: boolean) {
  await expect(process.locator("[data-process-toggle]")).toHaveAccessibleName("思考中…")
  await expect(process.locator("[data-process-brief]")).toHaveText(brief)
  const shimmer = process.locator("[data-process-shimmer]")
  await expect(shimmer).toHaveCount(1)
  await expect(shimmer).toBeVisible()
  if (reducedMotion) {
    const style = await shimmer.evaluate((element) => {
      const computed = element.ownerDocument.defaultView!.getComputedStyle(element)
      return { image: computed.backgroundImage, animation: computed.animationName, color: computed.color }
    })
    expect(style.image).toBe("none")
    expect(style.animation).toBe("none")
    expect(style.color).not.toBe("rgba(0, 0, 0, 0)")
  } else {
    const style = await shimmer.evaluate((element) => {
      const computed = element.ownerDocument.defaultView!.getComputedStyle(element)
      return { image: computed.backgroundImage, animation: computed.animationName, clip: computed.backgroundClip }
    })
    expect(style.image).toContain("linear-gradient")
    expect(style.animation).toBe("process-silver-sweep")
    expect(style.clip).toBe("text")
  }
}

async function expectBodiesOutsideProcesses(transcript: Locator, expected: string[]) {
  const bodies = transcript.locator('[data-message-role="assistant"]')
  await expect(bodies).toHaveCount(expected.length)
  for (let index = 0; index < expected.length; index += 1) {
    await expect(bodies.nth(index)).toBeVisible()
    await expect(bodies.nth(index)).toContainText(expected[index])
    expect(await bodies.nth(index).evaluate((element) => element.closest("[data-process-activity]") === null)).toBe(true)
  }
  const order = await transcript.evaluate((element) => Array.from<{ hasAttribute(name: string): boolean }>(
    element.querySelectorAll('[data-process-activity], [data-message-role="assistant"]'),
  ).map((item) => item.hasAttribute("data-process-activity") ? "process" : "body"))
  expect(order).toEqual(["process", "body", "process", "body"])
}

async function expectMessageSurfaces(transcript: Locator) {
  const surfaces = await transcript.evaluate((element) => [...element.querySelectorAll('[data-message-role]')].map((node) => {
    const style = node.ownerDocument.defaultView!.getComputedStyle(node)
    return { role: node.getAttribute("data-message-role"), background: style.backgroundColor,
      fontSize: style.fontSize, fontWeight: style.fontWeight, maxWidth: style.maxWidth }
  }))
  expect(surfaces.some((surface) => surface.role === "user" && surface.maxWidth === "85%" && surface.background !== "rgba(0, 0, 0, 0)")).toBe(true)
  const assistants = surfaces.filter((surface) => surface.role === "assistant")
  expect(assistants.length).toBeGreaterThan(0)
  for (const assistant of assistants) expect(assistant).toMatchObject({ background: "rgba(0, 0, 0, 0)", fontSize: "16px", fontWeight: "400", maxWidth: "none" })
}

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((release) => { resolve = release })
  return { promise, resolve }
}

for (const recordedFinal of [false, true]) {
  test(`long history stays steady through Thinking and user hydration (recorded final: ${recordedFinal})`, async ({ page }, info) => {
    const history = [
      ...Array.from({ length: 80 }, (_, index) => ({
        id: `prefix-${index}`, role: index % 2 ? "assistant" : "user",
        content: `Saved message ${index}. ` + "More detail. ".repeat(index % 8), created_at: at,
      })),
      { id: "previous-user", role: "user", content: "Check these details.", created_at: at },
      { id: "previous-progress", role: "assistant", content: "Intermediate paragraph.\n\n".repeat(9), created_at: at },
      { id: "previous-tool", role: "assistant", content: "", created_at: at,
        tool_calls: [{ id: "read-1", function: { name: "Read", arguments: "{}" } }] },
      { id: "previous-result", role: "tool", tool_call_id: "read-1", content: "Done", created_at: at },
      { id: "previous-answer", role: "assistant", content: "Previous answer.", created_at: at,
        ...(recordedFinal ? { phase: "final_answer" } : {}) },
    ]
    const user = { id: "new-user", role: "user", created_at: at,
      content: "Follow up on these details in the long conversation. ".repeat(9).trim() }
    const observation = await openProcessFixture(page, history, true)
    const receipt = deferred()
    const checkpoint = deferred()
    let submitted = false
    await page.route("**/api/v1/chat", async (route) => {
      submitted = true
      await receipt.promise
      await route.fulfill({ json: { session_id: sessionId, status: "started", message_id: user.id } })
    })
    await page.route(`**/api/v1/history/${sessionId}*`, async (route) => {
      if (submitted) await checkpoint.promise
      await route.fulfill({ json: { session_id: sessionId, messages: submitted ? [...history, user] : history } })
    })
    let agent: WebSocketRoute | undefined
    let seq = 0
    await page.routeWebSocket(/.*/, (socket) => socket.onMessage((raw) => {
      const frame = JSON.parse(String(raw))
      if (frame.type === "hello") socket.send(JSON.stringify({ type: "welcome" }))
      if (frame.type === "ping") socket.send(JSON.stringify({ type: "pong" }))
      if (frame.type === "subscribe" && frame.ch === `agent.${sessionId}`) agent = socket
    }))
    const emit = (type: string, content: string) => agent!.send(JSON.stringify({ ch: `agent.${sessionId}`, seq: ++seq, event: { type, content } }))

    await page.goto(standaloneScenario.entryUrl)
    const viewport = page.locator("[data-chat-body] [data-history-viewport]")
    const fold = viewport.locator('[data-turn-collapse="collapsed-turn-previous-answer"] [data-turn-toggle]')
    const thought = viewport.locator('[data-expansion-key="activity-live-0"] [data-process-brief]')
    await expect(fold).toBeInViewport()
    try {
      await page.getByRole("textbox", { name: "消息", exact: true }).fill(user.content)
      await page.getByRole("button", { name: "发送消息", exact: true }).click()
      await expect.poll(() => submitted).toBe(true)
      await expect(thought).toHaveText("思考中…")
      await expect(fold).toHaveAttribute("aria-expanded", "false")
      receipt.resolve()
      await expect(viewport.locator("[data-pending-user-message]")).toBeVisible()
      await expect.poll(() => !!agent).toBe(true)
      // The composer switches to its running controls at admission.
      await expect(page.getByRole("button", { name: "停止生成", exact: true })).toBeVisible()
      await expect.poll(() => viewport.evaluate((e) => e.scrollHeight - e.scrollTop - e.clientHeight)).toBeLessThanOrEqual(2)

      // Sample every frame across reasoning updates and the pending-to-saved
      // replacement. An eventual-position assertion misses a one-frame bounce.
      const trace = await viewport.evaluateHandle((element) => {
        const bounds = () => {
          const rows = element.querySelectorAll('[data-pending-user-message] article, [data-message-row="new-user"] article')
          if (rows.length !== 1) return null
          const rect = rows[0].getBoundingClientRect()
          return [rect.width, rect.height, element.getBoundingClientRect().bottom - rect.bottom]
        }
        const initial = bounds()!
        let frames = 0, missing = 0, maxShift = 0, raf = 0
        const sample = () => {
          const row = bounds()
          frames += 1
          if (!row) missing += 1
          else maxShift = Math.max(maxShift, ...row.map((value, index) => Math.abs(value - initial[index])))
          raf = requestAnimationFrame(sample)
        }
        sample()
        return { stop() { cancelAnimationFrame(raf); return { frames, missing, maxShift } } }
      })
      emit("reasoning_token", "First thought.")
      await expect(thought).toHaveText("First thought.")
      emit("reasoning_token", "\n" + "Thinking through this step. ".repeat(24))
      await expect(thought).toHaveText("Thinking through this step.")
      checkpoint.resolve()
      await expect(viewport.locator('[data-message-row="new-user"]')).toContainText(user.content)
      await expect(viewport.locator("[data-pending-user-message]")).toHaveCount(0)
      emit("reasoning_token", "\nAnother check.")
      await expect(thought).toHaveText("Another check.")
      const screenshot = info.outputPath("thinking.png")
      await page.screenshot({ path: screenshot })
      await info.attach("Thinking with a reconciled user message", { path: screenshot, contentType: "image/png" })
      const result = await trace.evaluate((probe) => probe.stop())
      expect(result.frames).toBeGreaterThan(1)
      expect(result.missing).toBe(0)
      expect(result.maxShift).toBeLessThanOrEqual(2)
      await expect(fold).toHaveAttribute("aria-expanded", "false")
      emit("token", "First visible reply.")
      await expect(viewport.getByText("First visible reply.", { exact: true })).toBeInViewport()
      expect(observation.pageErrors).toEqual([])
    } finally {
      receipt.resolve()
      checkpoint.resolve()
    }
  })
}

async function observeSubmittedUser(transcript: Locator, persistedMessageId: string) {
  await transcript.evaluate((element, messageId) => {
    const browser = element.ownerDocument.defaultView!
    const report = { armed: false, samples: 0, violations: [] as string[] }
    // Observe each committed DOM change, including the pending -> durable swap;
    // polling alone could miss a briefly missing or duplicated bubble.
    const sample = () => {
      const current = element.querySelectorAll(
        `[data-pending-user-message], [data-message-row="${messageId}"] [data-message-role="user"]`,
      )
      if (current.length === 1) report.armed = true
      if (report.armed) {
        report.samples += 1
        if (current.length !== 1) report.violations.push(`submitted user count: ${current.length}`)
      }
      for (const toggle of Array.from<{ getAttribute(name: string): string | null }>(element.querySelectorAll("[data-process-toggle]"))) {
        const content = element.ownerDocument.getElementById(toggle.getAttribute("aria-controls") ?? "")
        if (!content?.textContent?.trim()) report.violations.push("empty expandable process")
      }
      element.setAttribute("data-e2e-user-continuity", JSON.stringify(report))
    }
    new browser.MutationObserver(sample).observe(element, { childList: true, characterData: true, subtree: true })
    sample()
  }, persistedMessageId)
}

async function expectSubmittedUser(transcript: Locator, persistedMessageId: string, text: string) {
  const current = transcript.locator(
    `[data-pending-user-message], [data-message-row="${persistedMessageId}"] [data-message-role="user"]`,
  )
  await expect(current).toHaveCount(1)
  await expect(current).toBeVisible()
  await expect(current).toHaveText(text)
  await transcript.evaluate((element) => new Promise<void>((resolve) => {
    const browser = element.ownerDocument.defaultView!
    browser.requestAnimationFrame(() => browser.requestAnimationFrame(() => resolve()))
  }))
  const report = JSON.parse((await transcript.getAttribute("data-e2e-user-continuity"))!) as {
    armed: boolean; samples: number; violations: string[]
  }
  expect(report.armed).toBe(true)
  expect(report.samples).toBeGreaterThan(0)
  expect(report.violations).toEqual([])
}

async function expectStepArchived(process: Locator, reducedMotion: boolean) {
  const handoff = process.locator("[data-process-handoff]")
  if (!reducedMotion) {
    await expect(handoff).toHaveAttribute("aria-hidden", "true")
    await expect(handoff).toBeVisible()
    expect(await handoff.evaluate((element) => element.getAnimations().length)).toBeGreaterThan(0)
  } else {
    // Callers first observe the new step/status, so this is an immediate
    // post-commit assertion rather than a retry that could hide an animation.
    expect(await handoff.count()).toBe(0)
  }
  await expect(handoff).toHaveCount(0)
}

for (const receiptHasMessageId of [true, false]) {
  for (const firstTokenBeforeHistory of [false, true]) {
    test(`submitted user survives a stale history checkpoint ${firstTokenBeforeHistory ? "after" : "before"} the first token ${receiptHasMessageId ? "with a message receipt" : "without a message receipt"}`, async ({ page }) => {
      const prompt = "Repeat this exact request without hiding the new message."
      const admittedId = "newly-admitted-user"
      const admittedAt = "2026-10-06T00:01:00.000Z"
      const oldUser = { id: "older-identical-user", role: "user", content: prompt, created_at: at }
      const olderAnswer = {
        id: "stale-checkpoint-answer", role: "assistant",
        content: "An older completed answer arrives with the stale checkpoint.",
        created_at: "2026-10-06T00:00:01.000Z",
      }
      const staleHistory = [oldUser, olderAnswer]
      const freshHistory = [...staleHistory, { id: admittedId, role: "user", content: prompt, created_at: admittedAt }]
      const observation = await openProcessFixture(page, [oldUser])
      const submissionAck = deferred()
      const staleCheckpoint = deferred()
      let admitted = false
      let committed = false
      let delayedHistoryRequests = 0
      let submissions = 0
      let submission: { message: string; session_id: string } | undefined
      await page.route("**/api/v1/chat", async (route) => {
        submission = route.request().postDataJSON()
        submissions += 1
        await submissionAck.promise
        admitted = true
        await route.fulfill({ json: {
          session_id: sessionId, status: "started",
          ...(receiptHasMessageId ? { message_id: admittedId } : {}),
        } })
      })
      await page.route(`**/api/v1/history/${sessionId}*`, async (route) => {
        if (!admitted) return route.fulfill({ json: { session_id: sessionId, messages: [oldUser] } })
        if (committed) return route.fulfill({ json: { session_id: sessionId, messages: freshHistory } })
        delayedHistoryRequests += 1
        await staleCheckpoint.promise
        return route.fulfill({ json: { session_id: sessionId, messages: staleHistory } })
      })
      let socket: WebSocketRoute | undefined
      let subscriptions = 0
      let sequence = 0
      await page.routeWebSocket(/.*/, (webSocket) => {
        socket = webSocket
        webSocket.onMessage((raw) => {
          const frame = JSON.parse(String(raw)) as { type?: string; ch?: string }
          if (frame.type === "hello") webSocket.send(JSON.stringify({ type: "welcome" }))
          if (frame.type === "ping") webSocket.send(JSON.stringify({ type: "pong" }))
          if (frame.type === "subscribe" && frame.ch === `agent.${sessionId}`) subscriptions += 1
        })
      })
      const emit = (event: Record<string, unknown>) => socket!.send(JSON.stringify({ ch: `agent.${sessionId}`, seq: ++sequence, event }))

      await page.goto(standaloneScenario.entryUrl)
      const transcript = page.locator("[data-message-list-content]").first()
      await expect(transcript.locator('[data-message-row="older-identical-user"]')).toContainText(prompt)
      await observeSubmittedUser(transcript, admittedId)
      await page.getByRole("textbox", { name: "消息", exact: true }).fill(prompt)
      await page.getByRole("button", { name: "发送消息", exact: true }).click()
      await expect.poll(() => submissions).toBe(1)
      expect(submission).toMatchObject({ message: prompt, session_id: sessionId })
      submissionAck.resolve()
      await expect.poll(() => subscriptions).toBe(1)
      await expect.poll(() => delayedHistoryRequests).toBeGreaterThan(0)
      await expectSubmittedUser(transcript, admittedId, prompt)
      await expect(transcript.locator("[data-process-toggle], [data-process-content]")).toHaveCount(0)
      await expect(transcript.locator("[data-process-shimmer]")).toHaveText("思考中…")

      emit({ type: "execution_started", run_id: "fixture-admitted-run", started_at: admittedAt })
      emit({ type: "context_compression_status", phase: "before_execute", status: "started" })
      const status = transcript.locator("[data-process-status]")
      const notice = page.getByTestId("context-compression-notice").getByRole("status")
      await expect(notice).toHaveText("正在压缩较早消息。")
      await expect(notice.locator(".lucide-loader-circle")).toHaveCount(1)
      await expect(status).toHaveCount(0)
      await expect(transcript.locator("[data-process-shimmer]")).toHaveCount(0)
      await expect(transcript.locator("[data-process-toggle], [data-process-content]")).toHaveCount(0)
      await expectSubmittedUser(transcript, admittedId, prompt)
      emit({ type: "context_compression_status", phase: "before_execute", status: "completed" })
      await expect(notice.locator(".lucide-loader-circle")).toHaveCount(0)
      await expect(status).toHaveAttribute("role", "status")
      await expect(status).toHaveText("思考中…")
      await expect(transcript.locator("[data-process-toggle], [data-process-content]")).toHaveCount(0)

      const firstBody = "The live answer remains visible during user-message hydration."
      if (firstTokenBeforeHistory) {
        emit({ type: "token", content: firstBody })
        await expect(transcript.locator('[data-message-role="assistant"]')).toContainText(firstBody)
        await expectSubmittedUser(transcript, admittedId, prompt)
      }
      staleCheckpoint.resolve()
      // This extra older assistant row proves the stale response was applied;
      // an identical prompt already in history is not proof of this admission.
      await expect(transcript.locator('[data-message-row="stale-checkpoint-answer"]')).toContainText(olderAnswer.content)
      await expect(transcript.locator("[data-pending-user-message]")).toHaveCount(1)
      await expectSubmittedUser(transcript, admittedId, prompt)
      await expect(transcript.locator('[data-message-role="user"]').filter({ hasText: prompt })).toHaveCount(2)
      await expect(transcript.locator("[data-process-toggle], [data-process-content]")).toHaveCount(0)
      if (!firstTokenBeforeHistory) {
        emit({ type: "token", content: firstBody })
        await expect(transcript.locator('[data-message-role="assistant"]').last()).toContainText(firstBody)
        await expectSubmittedUser(transcript, admittedId, prompt)
      }

      committed = true
      emit({ type: "message_appended", session_id: sessionId, message_id: admittedId, role: "user", created_at: admittedAt })
      await expect(transcript.locator(`[data-message-row="${admittedId}"]`)).toContainText(prompt)
      await expect(transcript.locator("[data-pending-user-message]")).toHaveCount(0)
      await expectSubmittedUser(transcript, admittedId, prompt)
      await expect(transcript.locator('[data-message-role="user"]').filter({ hasText: prompt })).toHaveCount(2)
      await expect(transcript.locator('[data-message-role="assistant"]').last()).toContainText(firstBody)

      emit({ type: "reasoning_token", content: "A real reasoning detail makes the later activity inspectable." })
      const process = transcript.locator("[data-process-activity]")
      await expect(process).toHaveCount(1)
      await expect(process.locator("[data-process-toggle]")).toHaveCount(1)
      await expandProcessDetails(process)
      await expect(process.getByRole("region", { name: "思考过程", exact: true })).toContainText("A real reasoning detail")
      await expectSubmittedUser(transcript, admittedId, prompt)
      expect(submissions).toBe(1)
      expect(subscriptions).toBe(1)
      expect(observation.pageErrors).toEqual([])
      expect(observation.consoleErrors).toEqual([])
    })
  }
}

for (const reducedMotion of [false, true]) {
  test(`running tool previews settle into inspectable activity${reducedMotion ? " with reduced motion" : ""}`, async ({ page }, testInfo) => {
    await page.emulateMedia({ reducedMotion: reducedMotion ? "reduce" : "no-preference" })
    const observation = await openProcessFixture(page)
    let socket: WebSocketRoute | undefined
    let subscriptions = 0
    let sequence = 0
    let stops = 0
    await page.routeWebSocket(/.*/, (webSocket) => {
      socket = webSocket
      webSocket.onMessage((raw) => {
        const frame = JSON.parse(String(raw)) as { type?: string; ch?: string; session_id?: string }
        if (frame.type === "hello") webSocket.send(JSON.stringify({ type: "welcome" }))
        if (frame.type === "ping") webSocket.send(JSON.stringify({ type: "pong" }))
        if (frame.type === "subscribe" && frame.ch === `agent.${sessionId}`) subscriptions += 1
        if (frame.type === "stop" && frame.session_id === sessionId) stops += 1
      })
    })
    const emit = (event: Record<string, unknown>) => socket!.send(JSON.stringify({ ch: `agent.${sessionId}`, seq: ++sequence, event }))
    const startTool = (id: string, name: string, args: Record<string, unknown>) => emit({ type: "tool_start", tool_call_id: id, tool_name: name, arguments: args })
    const finishTool = (id: string, result: string) => emit({ type: "tool_complete", tool_call_id: id, result: { success: true, result } })

    await page.goto(standaloneScenario.entryUrl)
    await expectFixtureSessionReady(page)
    await page.getByRole("textbox", { name: "消息", exact: true }).fill("Read the file, then run and search while keeping the process simple.")
    await page.getByRole("button", { name: "发送消息", exact: true }).click()
    await expect.poll(() => subscriptions).toBe(1)
    const transcript = page.locator("[data-message-list-content]").first()
    const process = transcript.locator("[data-process-activity]")
    await expect(process).toHaveCount(1)
    await expect(process.locator("[data-process-status]")).toHaveAttribute("role", "status")
    await expect(process.locator("[data-process-shimmer]")).toHaveText("思考中…")
    await expect(process.locator("[data-process-toggle], [data-process-content]")).toHaveCount(0)

    startTool("progressive-read", "Read", { file_path: "/tmp/progressive-file.md" })
    const toggle = process.locator("[data-process-toggle]")
    const current = process.locator("[data-process-current]")
    await expect(toggle).toHaveAttribute("aria-expanded", "false")
    await expect(current.locator("[data-tool-call-preview]")).toBeVisible()
    await expect(current).toContainText("progressive-file.md")
    await expect(current.locator("button")).toHaveCount(0)
    await expect(process.locator("[data-process-shimmer]")).toHaveCount(0)
    const contentId = await toggle.getAttribute("aria-controls")
    if (!reducedMotion && testInfo.project.name === "desktop-chromium") {
      // Keep the foreground step readable in the requested demonstration video.
      await page.waitForTimeout(900)
      const screenshotPath = testInfo.outputPath("process-current-step.png")
      await page.screenshot({ path: screenshotPath })
      await testInfo.attach("Foreground file-reading preview (WebSocket fixture)", { path: screenshotPath, contentType: "image/png" })
    }
    finishTool("progressive-read", "The original file contents remain in the folded process.")
    await expect(toggle).toHaveAccessibleName("思考中…")
    await expectStepArchived(process, reducedMotion)
    await expect(current).toHaveCount(0)
    await expect(toggle).toHaveAttribute("aria-expanded", "false")
    await expectThinking(process, "思考中…", reducedMotion)
    await toggle.click()
    await expect(process.locator("[data-tool-call-toggle], [data-tool-call-entry-toggle]")).toHaveCount(0)
    await expect(process.locator("[data-tool-call-entry-detail]")).toBeVisible()
    await expect(process.locator("[data-tool-call-entry-detail]")).toContainText("The original file contents")
    await toggle.click()

    startTool("progressive-bash", "Bash", { command: "printf 'progressive-demo'" })
    await expect(current).toBeVisible()
    await expect(current).toContainText("progressive-demo")
    await expect(toggle).toHaveAttribute("aria-expanded", "false")
    await expect(process.locator("[data-process-shimmer]")).toHaveCount(0)
    // A newer tool becomes the foreground step even before the previous tool's
    // completion arrives. Its later result must remain in the same process.
    startTool("progressive-grep", "Grep", { pattern: "needle", path: "/tmp/progressive-file.md" })
    await expect(current).toContainText("needle")
    await expectStepArchived(process, reducedMotion)
    await expect(current).toContainText("needle")
    const brief = process.locator("[data-process-brief]")
    await expect(brief).toHaveText("正在运行 2 个工具…")
    await testInfo.attach("concurrent-tool-count", { body: await process.screenshot(), contentType: "image/png" })
    emit({ type: "tool_lifecycle", tool_call_id: "progressive-bash", tool_name: "Bash", phase: "finished", elapsed_ms: 10 })
    await expect(brief).not.toContainText("正在运行 2 个工具")
    await expect(current).toContainText("needle")
    finishTool("progressive-bash", "The delayed command result remains inspectable.")
    await expect(current).toContainText("needle")
    await expect(process.locator("[data-process-shimmer]")).toHaveCount(0)
    emit({ type: "reasoning_token", content: "A real thought arrives while the final search is still running.\n" })
    await expect(current).toContainText("needle")
    await expect(process.locator("[data-process-shimmer]")).toHaveCount(0)
    emit({ type: "tool_lifecycle", tool_call_id: "progressive-grep", tool_name: "Grep", phase: "finished", elapsed_ms: 25 })
    if (!reducedMotion) {
      const completedPreview = process.locator("[data-process-handoff]")
      await expect(completedPreview).toContainText("needle")
      // The snapshot reflects completion, even when a reasoning part follows
      // the tools in the live history; it must not keep a stale running badge.
      expect(await completedPreview.innerText()).not.toContain("运行中…")
    }
    await expectStepArchived(process, reducedMotion)
    await expect(current).toHaveCount(0)
    await expect(brief).toHaveText("正在处理工具结果…")
    finishTool("progressive-grep", "The search result remains inspectable after handoff.")
    await expect(toggle).toHaveAccessibleName("思考中…")
    await expect(toggle).toHaveAttribute("aria-controls", contentId!)
    const reasoning = "The latest real thought remains readable after every tool is folded."
    emit({ type: "reasoning_token", content: reasoning })
    await expectThinking(process, reasoning, reducedMotion)
    if (!reducedMotion && testInfo.project.name === "desktop-chromium") {
      const screenshotPath = testInfo.outputPath("process-thinking-after-handoff.png")
      await page.screenshot({ path: screenshotPath })
      await testInfo.attach("Thinking after tool handoff (WebSocket fixture)", { path: screenshotPath, contentType: "image/png" })
      await page.waitForTimeout(2400)
    }
    await expandProcessDetails(process)
    await expect(process.locator("[data-tool-call-toggle]")).toHaveCount(0)
    await expect(process.locator("[data-tool-call-entry-detail]")).toHaveCount(3)
    await expect(process.locator("[data-tool-call-entry-detail]").nth(0)).toContainText("The original file contents")
    await expect(process.locator("[data-tool-call-entry-detail]").nth(1)).toContainText("The delayed command result")
    await expect(process.locator("[data-tool-call-entry-detail]").nth(2)).toContainText("The search result")
    await expect(process.getByRole("region", { name: "思考过程", exact: true })).toContainText(reasoning)
    await toggle.click()
    emit({ type: "token", content: "The assistant answer stays visible after the progressive process." })
    await expect(transcript.locator('[data-message-role="assistant"]')).toContainText("The assistant answer stays visible")
    await expect(transcript.locator("[data-process-shimmer], [data-process-current], [data-process-handoff]")).toHaveCount(0)
    expect(subscriptions).toBe(1)
    await page.getByRole("button", { name: "停止生成", exact: true }).click()
    await expect.poll(() => stops).toBe(1)
    await expect(page.getByRole("button", { name: "停止生成", exact: true })).toHaveCount(0)
    expect(observation.pageErrors).toEqual([])
    expect(observation.consoleErrors).toEqual([])
  })
}

for (const reducedMotion of [false, true]) {
  test(`streamed tools and reasoning share stable activity boundaries${reducedMotion ? " with reduced motion" : ""}`, async ({ page }, testInfo) => {
    await page.emulateMedia({ reducedMotion: reducedMotion ? "reduce" : "no-preference" })
    const observation = await openProcessFixture(page)
    let socket: WebSocketRoute | undefined
    let subscriptions = 0
    let sequence = 0
    await page.routeWebSocket(/.*/, (webSocket) => {
      socket = webSocket
      webSocket.onMessage((raw) => {
        const frame = JSON.parse(String(raw)) as { type?: string; ch?: string }
        if (frame.type === "hello") webSocket.send(JSON.stringify({ type: "welcome" }))
        if (frame.type === "ping") webSocket.send(JSON.stringify({ type: "pong" }))
        if (frame.type === "subscribe" && frame.ch === `agent.${sessionId}`) subscriptions += 1
      })
    })
    const emit = (event: Record<string, unknown>) => {
      socket!.send(JSON.stringify({ ch: `agent.${sessionId}`, seq: ++sequence, event }))
    }
    const startTool = (id: string, name: string, args: Record<string, unknown>) => emit({ type: "tool_start", tool_call_id: id, tool_name: name, arguments: args })
    const finishTool = (id: string, result: string) => emit({ type: "tool_complete", tool_call_id: id, result: { success: true, result } })

    await page.goto(standaloneScenario.entryUrl)
    await expectFixtureSessionReady(page)
    const input = page.getByRole("textbox", { name: "消息", exact: true })
    await expect(input).toBeVisible()
    await input.fill("Inspect the two tool rounds and explain the result.")
    await page.getByRole("button", { name: "发送消息", exact: true }).click()
    await expect.poll(() => subscriptions).toBe(1)
    const transcript = page.locator("[data-message-list-content]").first()
    const processes = transcript.locator("[data-process-activity]")
    const first = processes.first()
    const firstToggle = first.locator("[data-process-toggle]")

    startTool("live-read", "Read", { file_path: "/tmp/process.md" })
    await expect(processes).toHaveCount(1)
    await expect(firstToggle).toHaveAttribute("aria-expanded", "false")
    await expect(firstToggle).toHaveAccessibleName("处理过程")
    await expect(first.locator("[data-process-brief]")).toHaveText("1 次工具调用")
    await expect(first.locator("[data-process-current]")).toContainText("process.md")
    await expect(first.locator("[data-process-shimmer]")).toHaveCount(0)
    const firstContentId = await firstToggle.getAttribute("aria-controls")
    finishTool("live-read", "First tool result is preserved.")
    const firstReasoning = "## Initial analysis\n**First** real reasoning checkpoint."
    emit({ type: "reasoning_token", content: firstReasoning })
    await expectThinking(first, "First real reasoning checkpoint.", reducedMotion)
    await expandProcessDetails(first)
    await expect(first.getByRole("region", { name: "思考过程", exact: true })).toHaveText(firstReasoning)
    await expect(first.locator("[data-tool-call-entry-detail]")).toContainText("First tool result is preserved.")

    startTool("live-grep", "Grep", { pattern: "process", path: "/tmp/process.md" })
    await expect(processes).toHaveCount(1)
    await expect(firstToggle).toHaveAccessibleName("处理过程")
    await expect(firstToggle).toHaveAttribute("aria-expanded", "true")
    await expect(firstToggle).toHaveAttribute("aria-controls", firstContentId!)
    await expect(first.locator("[data-process-shimmer]")).toHaveCount(0)
    await expect(first.locator("[data-process-brief]")).toHaveText("2 次工具调用")
    finishTool("live-grep", "Second tool result is preserved.")
    const secondReasoning = "## Latest check\n**Second** real reasoning checkpoint."
    emit({ type: "reasoning_token", content: secondReasoning })
    await expectThinking(first, "Second real reasoning checkpoint.", reducedMotion)
    await expect(processes).toHaveCount(1)
    await expandProcessDetails(first)
    await expect(first.locator("[data-reasoning-toggle]")).toHaveCount(2)
    await expect(first.getByRole("region", { name: "思考过程", exact: true }).nth(1)).toHaveText(secondReasoning)
    await expect(first.locator("[data-tool-call-entry-detail]").nth(1)).toContainText("Second tool result is preserved.")
    await expect(first.getByRole("region", { name: "思考过程", exact: true }).first()).toHaveText(firstReasoning)
    if (!reducedMotion && testInfo.project.name === "desktop-chromium") {
      // Deliberately record one full sweep, with the stable real reasoning
      // excerpt visible; this pause is visual evidence, not synchronization.
      await testInfo.attach("Active reasoning text shimmer (WebSocket fixture)", { body: await page.screenshot(), contentType: "image/png" })
      await page.waitForTimeout(2400)
    }

    const firstBody = "Visible assistant body before the next tool round."
    emit({ type: "token", content: `${firstBody}\n\n` })
    await expect(transcript.locator('[data-message-role="assistant"]')).toContainText(firstBody)
    await expect(processes).toHaveCount(1)
    await expect(first.locator("[data-process-shimmer]")).toHaveCount(0)
    await expect(firstToggle).toHaveAttribute("aria-expanded", "true")

    startTool("live-bash", "Bash", { command: "printf 'verification'" })
    await expect(processes).toHaveCount(2)
    const second = processes.nth(1)
    const secondToggle = second.locator("[data-process-toggle]")
    await expect(secondToggle).toHaveAttribute("aria-expanded", "false")
    await expect(second.locator("[data-process-shimmer]")).toHaveCount(0)
    finishTool("live-bash", "Third tool result is preserved.")
    const thirdReasoning = "## After the visible body\n**Third** real reasoning checkpoint."
    emit({ type: "reasoning_token", content: thirdReasoning })
    await expectThinking(second, "Third real reasoning checkpoint.", reducedMotion)
    await expect(first.locator("[data-process-shimmer]")).toHaveCount(0)
    await expandProcessDetails(second)
    await expect(second.getByRole("region", { name: "思考过程", exact: true })).toHaveText(thirdReasoning)
    await expect(second.locator("[data-tool-call-entry-detail]")).toContainText("Third tool result is preserved.")
    await firstToggle.click()
    await secondToggle.click()
    const secondContentId = await secondToggle.getAttribute("aria-controls")
    expect(secondContentId).not.toBe(firstContentId)
    const compactHeight = (await secondToggle.boundingBox())!.height
    // Several real tokens update the same summary without reopening or
    // remounting either activity; the newest complete sentence is visible.
    for (const content of ["\nEarlier streaming thought.", "\nLatest ", "streamed ", "checkpoint."]) {
      emit({ type: "reasoning_token", content })
    }
    await expectThinking(second, "Latest streamed checkpoint.", reducedMotion)
    await expect(processes).toHaveCount(2)
    await expect(firstToggle).toHaveAttribute("aria-expanded", "false")
    await expect(secondToggle).toHaveAttribute("aria-expanded", "false")
    await expect(firstToggle).toHaveAttribute("aria-controls", firstContentId!)
    await expect(secondToggle).toHaveAttribute("aria-controls", secondContentId!)
    expect((await secondToggle.boundingBox())!.height).toBe(compactHeight)
    // Hidden details remain mounted, retaining the user's previous inspection.
    await secondToggle.click()
    await expect(second.getByRole("region", { name: "思考过程", exact: true })).toContainText("Latest streamed checkpoint.")
    await expect(second.locator("[data-tool-call-entry-detail]")).toContainText("Third tool result is preserved.")
    await secondToggle.click()
    const secondBody = "Visible assistant body after the next tool round."
    emit({ type: "token", content: secondBody })
    await expect(transcript.locator('[data-message-role="assistant"]').nth(1)).toContainText(secondBody)
    await expect(transcript.locator("[data-process-shimmer]")).toHaveCount(0)
    await expectBodiesOutsideProcesses(transcript, [firstBody, secondBody])
    await expectMessageSurfaces(transcript)
    expect(subscriptions).toBe(1)
    expect(observation.pageErrors).toEqual([])
    expect(observation.consoleErrors).toEqual([])
    await testInfo.attach("Continuous activity with visible body boundaries", { body: await page.screenshot({ animations: "disabled" }), contentType: "image/png" })
  })
}

test("history fetches only the expanded reasoning and releases it on collapse", async ({ page }, testInfo) => {
  const first = "1." + "a".repeat(43)
  const last = "3." + "b".repeat(43)
  const history = [
    { id: "question", role: "user", content: "Inspect both records.", created_at: at },
    { id: "reused", role: "assistant", content: "", created_at: at,
      tool_calls: [{ id: "read-1", type: "function", function: { name: "Read", arguments: "{}" } }] },
    { id: "result", role: "tool", tool_call_id: "read-1", content: "ok", created_at: at },
    { id: "reused", role: "assistant", content: "Inspection complete.", phase: "final_answer", created_at: at },
  ]
  const observation = await openProcessFixture(page, history, true)
  const reads: string[] = []
  await page.route(`**/api/v1/history/${sessionId}`, async (route) => {
    expect(route.request().headers().prefer).toBe("bamboo-reasoning=defer")
    await route.fulfill({ json: {
      session_id: sessionId, messages: history, history_start_index: 0, next_before_message_id: null,
      truncated: false, is_delta: false, total_message_count: history.length, reasoning_refs: { 1: first, 3: last },
    } })
  })
  await page.route(`**/api/v1/sessions/${sessionId}/history/reasoning/*`, async (route) => {
    const reference = new URL(route.request().url()).pathname.split("/").at(-1)!
    reads.push(reference)
    const response = reads.length === 1 ? { reference: last, reasoning: "Wrong occurrence" }
      : { reference, reasoning: reference === first ? "Inspect the first record." : "Review the result." }
    await route.fulfill({ json: response })
  })
  await page.goto(standaloneScenario.entryUrl)
  const transcript = page.locator("[data-message-list-content]").first()
  const turn = transcript.locator("[data-turn-toggle]")
  await turn.click()
  const process = transcript.locator("[data-process-toggle]")
  await process.click()
  const toggles = transcript.locator("[data-reasoning-toggle]")
  await expect(toggles).toHaveCount(2)
  expect(reads).toEqual([])
  await toggles.first().click()
  const firstRegion = page.locator(`[id="${await toggles.first().getAttribute("aria-controls")}"]`)
  await firstRegion.getByRole("button", { name: "重试" }).click()
  await expect(firstRegion).toHaveText("Inspect the first record.")
  await expect(transcript).not.toContainText("Wrong occurrence")
  expect(reads).toEqual([first, first])
  await toggles.first().click()
  await expect(firstRegion).toBeEmpty()
  await toggles.last().click()
  await expect(transcript.getByText("Review the result.", { exact: true })).toBeVisible()
  expect(reads).toEqual([first, first, last])
  await testInfo.attach("Selected reasoning", { body: await page.screenshot({ animations: "disabled", scale: "css" }), contentType: "image/png" })
  await turn.click()
  await expect(transcript).not.toContainText("Review the result.")
  await page.reload()
  await expect(transcript.getByText("Inspection complete.", { exact: true })).toBeVisible()
  expect(reads).toHaveLength(3)
  expect(observation.pageErrors).toEqual([])
  expect(observation.consoleErrors).toEqual([])
})

test("output limit notice stays on the partial answer after reload and out of copied text", async ({ page, context }, testInfo) => {
  const partial = "第一步是打开文件，然后"
  const history = [
    { id: "question", role: "user", content: "怎么查看日志？", created_at: at },
    { id: "partial", role: "assistant", phase: "final_answer", content: partial, created_at: at,
      metadata: { output_truncated: true, turn_stats: { completed_at: at, total_tokens: 320 } } },
    { id: "followup", role: "user", content: "继续", created_at: at },
    { id: "complete", role: "assistant", phase: "final_answer", content: "搜索错误信息。", created_at: at,
      metadata: { output_truncated: "false" } },
  ]
  const observation = await openProcessFixture(page, history, true)
  await page.goto(standaloneScenario.entryUrl)
  const row = page.locator('[data-message-row="partial"]')
  const check = async () => {
    await expect(row.getByRole("note")).toHaveText("回答已达到输出上限，可能不完整。你可以让助手继续。")
    await expect(row.getByRole("note")).toBeVisible()
    await expect(page.locator('[data-message-row="complete"] [role="note"]')).toHaveCount(0)
    await expect(row.locator("[data-turn-stats]")).toHaveText("320 个 token")
  }
  await check()
  if (testInfo.project.name === "desktop-chromium") {
    await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: standaloneScenario.origin })
    await row.getByRole("button", { name: "复制", exact: true }).press("Enter")
    await expect.poll(() => page.evaluate("navigator.clipboard.readText()")).toBe(partial)
  }
  await page.reload()
  await check()
  expect(observation.pageErrors).toEqual([])
  expect(observation.consoleErrors).toEqual([])
  await testInfo.attach("Output limit notice", { body: await page.screenshot(), contentType: "image/png" })
})

test("user-to-final duration and tokens stay with the completed turn after reload", async ({ page }, testInfo) => {
  const history = [
    { id: "old-user", role: "user", content: "Earlier request", created_at: at },
    { id: "old-reply", role: "assistant", phase: "final_answer", content: "Earlier reply",
      created_at: "2026-10-06T00:00:02.000Z" },
    { id: "tool-user", role: "user", content: "Read the result", created_at: at },
    { id: "tool-call", role: "assistant", content: "", created_at: "2026-10-06T00:00:04.000Z",
      tool_calls: [{ id: "read", function: { name: "Read", arguments: "{}" } }] },
    { id: "tool-result", role: "tool", tool_call_id: "read", content: "Read complete.",
      created_at: "2026-10-06T00:00:09.000Z" },
    { id: "tool-reply", role: "assistant", phase: "final_answer", content: "The result is ready.",
      created_at: "2026-10-06T00:00:12.000Z",
      metadata: { turn_stats: { completed_at: "2026-10-06T00:00:26.000Z", total_tokens: 1_234 } } },
    { id: "direct-user", role: "user", content: "Confirm it", created_at: "2026-10-06T00:00:41.000Z" },
    { id: "direct-reply", role: "assistant", phase: "final_answer", content: "Confirmed.",
      created_at: "2026-10-06T00:00:45.000Z",
      metadata: { turn_stats: { completed_at: "2026-10-06T00:00:50.000Z", total_tokens: 320 } } },
  ]
  const observation = await openProcessFixture(page, history, true)
  await page.goto(standaloneScenario.entryUrl)
  const transcript = page.locator("[data-message-list-content]").first()
  const divider = transcript.locator("[data-turn-toggle]")
  const stats = (id: string) => transcript.locator(`[data-message-row="${id}"] [data-turn-stats]`)
  const expectStats = async () => {
    await expect(divider).toHaveAccessibleName("处理了 26秒 · 1 次工具调用 · 1,234 个 token")
    await expect(stats("direct-reply")).toHaveText("320 个 token")
    const row = transcript.locator('[data-message-row="direct-reply"]')
    // The whole row moves during disclosure. Compare its children in the same frame.
    const { answer, usage, actions } = await row.evaluate(element => {
      const rect = (selector: string) => element.querySelector(selector)!.getBoundingClientRect().toJSON()
      return {
        answer: rect('[data-message-role="assistant"]'),
        usage: rect("[data-turn-stats]"),
        actions: rect("[data-message-actions]"),
      }
    })
    expect(usage.y).toBeGreaterThanOrEqual(answer.y + answer.height)
    expect(usage.x).toBeCloseTo(answer.x, 0)
    if (testInfo.project.name === "desktop-chromium") {
      expect(actions.x).toBeGreaterThanOrEqual(answer.x + answer.width)
      expect(actions.y + actions.height).toBeLessThanOrEqual(usage.y)
    } else {
      expect(actions.y).toBeGreaterThanOrEqual(usage.y + usage.height)
    }
    await expect(stats("old-reply")).toHaveCount(0)
    await expect(stats("tool-reply")).toHaveCount(0)
  }

  await expectStats()
  await divider.click()
  await expect(divider).toHaveAttribute("aria-expanded", "true")
  await expectStats()
  await page.reload()
  await expect(divider).toHaveAttribute("aria-expanded", "false")
  await expectStats()
  expect(observation.pageErrors).toEqual([])
  expect(observation.consoleErrors).toEqual([])
  await testInfo.attach("Turn duration and token totals", {
    body: await page.screenshot({ animations: "disabled" }), contentType: "image/png",
  })
})

test("completed history merges tools and reasoning while preserving each assistant body", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" })
  const firstReasoning = "Saved initial reasoning remains complete."
  const secondReasoning = "Saved latest reasoning remains complete."
  const thirdReasoning = "Saved reasoning after the body remains complete."
  const firstBody = "Saved assistant body separates the two activities."
  const secondBody = "Saved final assistant body remains visible."
  const call = (id: string, name: string, second: number) => ({
    id: `${id}-message`, role: "assistant", content: "", created_at: `2026-10-06T00:00:${String(second).padStart(2, "0")}.000Z`,
    tool_calls: [{ id, function: { name, arguments: JSON.stringify({ file_path: `/tmp/${id}.md` }) } }],
  })
  const result = (id: string, content: string, second: number) => ({ id: `${id}-result`, role: "tool", tool_call_id: id, content, created_at: `2026-10-06T00:00:${String(second).padStart(2, "0")}.000Z` })
  const thought = (id: string, reasoning: string, second: number) => ({ id, role: "assistant", content: "", reasoning, metadata: { reasoning }, created_at: `2026-10-06T00:00:${String(second).padStart(2, "0")}.000Z` })
  const history = [
    { id: "saved-user", role: "user", content: "Keep the process together until a visible answer.", created_at: at },
    call("saved-read", "Read", 1), result("saved-read", "Saved first tool result.", 3), thought("saved-thought-one", firstReasoning, 4),
    call("saved-grep", "Grep", 5), result("saved-grep", "Saved second tool result.", 7), thought("saved-thought-two", secondReasoning, 8),
    { id: "saved-body-one", role: "assistant", content: firstBody, created_at: "2026-10-06T00:00:09.000Z" },
    call("saved-check", "Read", 10), result("saved-check", "Saved third tool result.", 12), thought("saved-thought-three", thirdReasoning, 13),
    { id: "saved-body-two", role: "assistant", content: secondBody, created_at: "2026-10-06T00:00:14.000Z" },
  ]
  const observation = await openProcessFixture(page, history, true)
  await page.goto(standaloneScenario.entryUrl)
  const transcript = page.locator("[data-message-list-content]").first()
  // The finished turn folds its whole middle behind one divider; only the
  // final conclusion stays in reading flow.
  const divider = transcript.locator("[data-turn-toggle]")
  await expect(divider).toHaveCount(1)
  await expect(divider).toHaveAttribute("aria-expanded", "false")
  // The divider and final answer mount before the reader requests any detailed rows.
  await expect(divider).toHaveAccessibleName("处理了 14秒 · 3 次工具调用")
  const fold = transcript.locator("[data-turn-collapse]")
  await expect(fold.locator(".turn-collapse-content")).toHaveAttribute("inert", "")
  await expect(fold.locator("[data-process-activity], [data-message-row]")).toHaveCount(0)
  const visibleAssistantBodies = transcript.locator('[data-message-role="assistant"]:visible')
  await expect(visibleAssistantBodies).toHaveCount(1)
  await expect(visibleAssistantBodies).toContainText(secondBody)
  expect(await visibleAssistantBodies.evaluate(
    (element) => element.closest("[data-turn-collapse]") === null && element.closest("[data-process-activity]") === null,
  )).toBe(true)
  await expectMessageSurfaces(transcript)
  const actions = transcript.locator("[data-message-actions]")
  await expect(actions).toHaveCount(2)
  expect(await actions.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-message-actions"))))
    .toEqual(["saved-user", "saved-body-two"])
  for (const [id, role, follows] of [["saved-user", "user", true], ["saved-body-two", "assistant", false]] as const) {
    const row = transcript.locator(`[data-message-row="${id}"]`)
    expect(await row.evaluate((element, { role, follows }) => {
      const body = element.querySelector(`[data-message-role="${role}"]`)!
      const buttons = element.querySelector("[data-message-actions]")!
      return !!(buttons.compareDocumentPosition(body) & (follows ? Node.DOCUMENT_POSITION_FOLLOWING : Node.DOCUMENT_POSITION_PRECEDING))
    }, { role, follows })).toBe(true)
  }

  // Expanding the divider restores the original processes and the intermediate body.
  await divider.click()
  await expect(fold.locator(".turn-collapse-content")).not.toHaveAttribute("inert", "")
  const processes = transcript.locator("[data-process-activity]")
  await expect(processes).toHaveCount(2)
  for (let index = 0; index < 2; index += 1) {
    await expect(processes.nth(index).locator("[data-process-toggle]")).toHaveAccessibleName("处理过程")
    await expect(processes.nth(index).locator("[data-process-toggle]")).toHaveAttribute("aria-expanded", "false")
  }
  await expect(processes.first().locator("[data-process-brief]")).toHaveText(secondReasoning)
  await expect(processes.nth(1).locator("[data-process-brief]")).toHaveText(thirdReasoning)
  await expect(transcript.locator("[data-process-shimmer]")).toHaveCount(0)
  const firstProcess = processes.first()
  await expect(firstProcess.locator("[data-tool-call-entry]")).toHaveCount(0)
  await firstProcess.locator("[data-process-toggle]").click()
  const size = () => transcript.evaluate((element) => {
    const user = element.querySelector('[data-history-entry-key="message-saved-user"]')!.getBoundingClientRect()
    const owner = element.querySelector('[data-history-entry-key="collapsed-turn-saved-body-two"]')!.getBoundingClientRect()
    const final = element.querySelector('[data-history-entry-key="message-saved-body-two"]')!.getBoundingClientRect()
    return { userHeight: user.height, ownerHeight: owner.height, nextOffset: final.top - owner.top }
  })
  const before = await size()
  await firstProcess.locator("[data-tool-call-entry-toggle]").first().click()
  await expect(firstProcess.locator("[data-tool-call-entry-detail]").first()).toBeVisible()
  await expect.poll(async () => (await size()).nextOffset).toBeGreaterThan(before.nextOffset)
  const after = await size()
  expect(after.userHeight).toBe(before.userHeight)
  expect(after.ownerHeight).toBeGreaterThan(before.ownerHeight)
  await expandProcessDetails(processes.first())
  const firstThoughts = processes.first().getByRole("region", { name: "思考过程", exact: true })
  await expect(firstThoughts).toHaveCount(2)
  await expect(firstThoughts.nth(0)).toHaveText(firstReasoning)
  await expect(firstThoughts.nth(1)).toHaveText(secondReasoning)
  await expect(processes.first().locator("[data-tool-call-entry-detail]").nth(0)).toContainText("Saved first tool result.")
  await expect(processes.first().locator("[data-tool-call-entry-detail]").nth(1)).toContainText("Saved second tool result.")
  await expandProcessDetails(processes.nth(1))
  await expect(processes.nth(1).getByRole("region", { name: "思考过程", exact: true })).toHaveText(thirdReasoning)
  await expect(processes.nth(1).locator("[data-tool-call-entry-detail]")).toContainText("Saved third tool result.")
  await expect(fold.locator(`[data-message-row="saved-body-one"]`)).toContainText(firstBody)
  await expect(fold.locator('[data-message-role="assistant"]')).toHaveCount(1)
  await expect(fold.locator("[data-message-actions]")).toHaveCount(0)
  const inspected = await firstThoughts.first().elementHandle()
  await divider.click()
  await expect(fold.locator(".turn-collapse-content")).toHaveAttribute("inert", "")
  await divider.press("Enter")
  await expect(firstThoughts.first()).toBeVisible()
  expect(await firstThoughts.first().evaluate((region, previous) => region === previous, inspected)).toBe(true)
  expect(observation.pageErrors).toEqual([])
  expect(observation.consoleErrors).toEqual([])
})

test("saved background progress stays visible on reload until the final answer", async ({ page }, testInfo) => {
  const progressBody = "The artifact is building in the background."
  const finalBody = "The artifact passed verification."
  const history = [
    { id: "background-user", role: "user", content: "Build and verify the artifact.", created_at: at },
    {
      id: "background-progress", role: "assistant", phase: "commentary",
      content: progressBody, created_at: "2026-10-06T00:00:01.000Z",
    },
    {
      id: "background-tool", role: "assistant", content: "", created_at: "2026-10-06T00:00:02.000Z",
      tool_calls: [{ id: "read-build-output", function: { name: "write_stdin", arguments: "{}" } }],
    },
    {
      id: "background-result", role: "tool", tool_call_id: "read-build-output",
      content: "running", created_at: "2026-10-06T00:00:03.000Z",
    },
    {
      id: "background-wait", role: "assistant", phase: "final_answer",
      content: "The build moved to background monitoring.", created_at: "2026-10-06T00:00:04.000Z",
      metadata: { runtime_kind: "background_exec_wait", source: "runtime", exec_session_id: "fixture-build" },
    },
  ]
  const observation = await openProcessFixture(page, history)
  const transcript = page.locator("[data-message-list-content]").first()
  const progress = transcript.locator('[data-message-row="background-progress"]')
  const notice = transcript.locator('[data-runtime-notice="background_exec_wait"]')
  const divider = transcript.locator("[data-turn-toggle]")

  await page.goto(standaloneScenario.entryUrl)
  await expect(notice).toBeVisible()
  await expect(progress).toBeVisible()
  await expect(divider).toHaveCount(0)

  await page.reload()
  await expect(notice).toBeVisible()
  await expect(progress).toBeVisible()
  await expect(divider).toHaveCount(0)
  await testInfo.attach("Progress visible after reload", {
    body: await page.screenshot({ animations: "disabled" }),
    contentType: "image/png",
  })

  history.push({
    id: "background-final", role: "assistant", phase: "final_answer",
    content: finalBody, created_at: "2026-10-06T00:00:05.000Z",
  })
  await page.reload()
  const fold = transcript.locator('[data-turn-collapse="collapsed-turn-background-final"]')
  await expect(fold).toHaveCount(1)
  await expect(divider).toHaveCount(1)
  await expect(divider).toHaveAttribute("aria-expanded", "false")
  await expect(fold.locator('[data-message-row="background-progress"]')).toHaveCount(0)
  await expect(transcript.getByText(finalBody, { exact: true })).toBeVisible()
  await testInfo.attach("Progress folded after the final reply", {
    body: await page.screenshot({ animations: "disabled" }),
    contentType: "image/png",
  })
  await divider.click()
  await expect(progress).toBeVisible()
  expect(observation.pageErrors).toEqual([])
  expect(observation.consoleErrors).toEqual([])
})

for (const motion of ["normal", "reduced", "VDI"] as const) {
  test(`reasoning disclosure preserves inspection and keyboard focus in ${motion} motion mode`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: motion === "reduced" ? "reduce" : "no-preference" })
    const reasoning = "原始思考  保留空格。\n  The complete thought remains selectable.\n".repeat(8)
    const finishedAt = "2026-10-06T00:01:05.000Z"
    const history = [
      { id: "disclosure-user", role: "user", content: "Inspect the original reasoning.", created_at: at },
      { id: "disclosure-thought", role: "assistant", content: "", reasoning, metadata: { reasoning }, created_at: at },
      {
        id: "disclosure-call", role: "assistant", content: "", created_at: at,
        tool_calls: [{ id: "disclosure-read", function: { name: "Read", arguments: JSON.stringify({ file_path: "/tmp/disclosure.md" }) } }],
      },
      { id: "disclosure-result", role: "tool", tool_call_id: "disclosure-read", content: "The original tool result.", created_at: finishedAt },
      { id: "disclosure-answer", role: "assistant", content: "The answer remains outside the process.", created_at: finishedAt },
    ]
    const observation = await openProcessFixture(page, history, true)
    await page.goto(standaloneScenario.entryUrl)
    await expectFixtureSessionReady(page)
    if (motion === "VDI") await page.locator("body").evaluate((body) => { body.setAttribute("data-vdi-safe", "true") })
    // The finished turn folds its middle behind one divider; open it before
    // interacting with the nested process disclosure.
    const turnDivider = page.locator("[data-message-list-content]").first().locator("[data-turn-toggle]")
    await expect(turnDivider).toHaveCount(1)
    await turnDivider.click()
    await expect(turnDivider).toHaveAttribute("aria-expanded", "true")
    const process = page.locator("[data-message-list-content]").first().locator("[data-process-activity]")
    const toggle = process.locator("[data-process-toggle]")
    const content = process.locator("[data-process-content]")
    const contentId = await toggle.getAttribute("aria-controls")
    await expect(content).toHaveAttribute("aria-hidden", "true")
    await expect(content).toHaveAttribute("inert", "")
    await expect(content).toHaveCSS("visibility", "hidden")
    await expect(toggle).toHaveCSS("font-variant-numeric", "tabular-nums")
    await expect(toggle).toHaveClass(/rounded-sm text-xs/)
    const transition = await content.evaluate((element) => element.ownerDocument.defaultView!.getComputedStyle(element).transitionProperty)
    if (motion === "normal") expect(transition).toContain("grid-template-rows")
    else expect(transition).toBe("none")

    await toggle.focus()
    await page.keyboard.press("Enter")
    await expect(toggle).toHaveAttribute("aria-expanded", "true")
    await expect(content).toHaveCSS("visibility", "visible")
    await expect(content).not.toHaveAttribute("inert", "")
    const chevron = toggle.locator(".process-activity-icon")
    await expect(chevron).toHaveCSS("rotate", "90deg")
    await expect(chevron).toHaveCSS("width", "14px")
    await expect(chevron).toHaveCSS("transition-property", motion === "normal" ? "rotate" : "none")
    await expect(chevron).toHaveCSS("transition-duration", motion === "normal" ? "0.22s" : "0s")
    const reasoningToggle = process.locator("[data-reasoning-toggle]")
    await expect(reasoningToggle).toHaveClass(/rounded-sm text-xs/)
    const reasoningChevron = reasoningToggle.locator(".reasoning-chevron")
    await expect(reasoningChevron).toHaveCSS("width", "14px")
    await expect(reasoningChevron).toHaveClass(/duration-\(--motion-normal\).*ease-\(--motion-ease\)/)
    await reasoningToggle.focus()
    await page.keyboard.press("Space")
    const reasoningId = await reasoningToggle.getAttribute("aria-controls")
    const region = process.locator(`[id="${reasoningId}"]`)
    await expect(region).toBeVisible()
    expect(await region.textContent()).toBe(reasoning)
    await region.evaluate((element) => {
      element.setAttribute("data-e2e-inspection", "retained")
      element.scrollTop = 24
    })
    await region.focus()
    await expect(region).toHaveCSS("outline-style", "solid")
    await expect(region).toHaveCSS("outline-width", "2px")
    await expect(region).toHaveCSS("outline-offset", "-2px")
    // A programmatic controlled close leaves focus inside until the panel
    // restores its trigger; pointer clicks would focus the trigger themselves.
    await toggle.evaluate((element) => (element as unknown as { click(): void }).click())
    await expect(toggle).toBeFocused()
    await expect(content).toHaveAttribute("aria-hidden", "true")
    await expect(content).toHaveAttribute("inert", "")
    await expect(content).toHaveCSS("visibility", "hidden")
    await page.keyboard.press("Tab")
    expect(await content.evaluate((element) => element.contains(element.ownerDocument.activeElement))).toBe(false)

    // Reverse before each preceding transition settles. The original region,
    // nested inspection choice and scroll position all survive the reversal.
    await toggle.evaluate(async (element) => {
      const button = element as unknown as { click(): void }
      const browser = element.ownerDocument.defaultView!
      for (let index = 0; index < 5; index += 1) {
        button.click()
        await new Promise<void>((resolve) => browser.requestAnimationFrame(() => resolve()))
      }
    })
    await expect(toggle).toHaveAttribute("aria-expanded", "true")
    await expect(toggle).toHaveAttribute("aria-controls", contentId!)
    await expect(reasoningToggle).toHaveAttribute("aria-expanded", "true")
    await expect(reasoningToggle).toHaveAttribute("aria-controls", reasoningId!)
    await expect(region).toHaveAttribute("data-e2e-inspection", "retained")
    await expect(region).toBeVisible()
    expect(await region.evaluate((element) => element.scrollTop)).toBe(24)
    expect(await region.textContent()).toBe(reasoning)
    if (motion !== "normal") {
      for (const panel of await process.locator("[data-disclosure-panel]").all()) {
        await expect(panel).toHaveCSS("transition-property", "none")
        expect(await panel.evaluate((element) => element.getAnimations().length)).toBe(0)
      }
    }
    expect(observation.pageErrors).toEqual([])
    expect(observation.consoleErrors).toEqual([])
  })
}

test("a saved single-tool activity reveals its raw result with one disclosure", async ({ page }, testInfo) => {
  const result = "Original file contents are directly inspectable after opening the process."
  const answer = "The final assistant answer stays outside the single-tool activity."
  const history = [
    { id: "single-tool-user", role: "user", content: "Read the file and explain it.", created_at: at },
    {
      id: "single-tool-call", role: "assistant", content: "", created_at: at,
      tool_calls: [{ id: "single-read", function: { name: "Read", arguments: JSON.stringify({ file_path: "/tmp/single-read.md" }) } }],
    },
    { id: "single-tool-result", role: "tool", tool_call_id: "single-read", content: result, created_at: at },
    { id: "single-tool-answer", role: "assistant", content: answer, created_at: at },
  ]
  const observation = await openProcessFixture(page, history, true)
  await page.goto(standaloneScenario.entryUrl)
  const transcript = page.locator("[data-message-list-content]").first()
  // Open the finished turn's folded middle first, then the process layer.
  const turnDivider = transcript.locator("[data-turn-toggle]")
  await expect(turnDivider).toHaveCount(1)
  await turnDivider.click()
  const process = transcript.locator("[data-process-activity]")
  await expect(process).toHaveCount(1)
  const toggle = process.locator("[data-process-toggle]")
  await expect(toggle).toHaveAttribute("aria-expanded", "false")
  await toggle.click()
  await expect(process.locator("[data-tool-call-toggle], [data-tool-call-entry-toggle]")).toHaveCount(0)
  await expect(process.locator("[data-tool-call-entry-detail]")).toBeVisible()
  await expect(process.locator("[data-tool-call-entry-detail]")).toContainText(result)
  await expect(transcript.locator('[data-message-role="assistant"]')).toBeVisible()
  await expect(transcript.locator('[data-message-role="assistant"]')).toContainText(answer)
  expect(await transcript.locator('[data-message-role="assistant"]').evaluate((element) => element.closest("[data-process-activity]") === null)).toBe(true)
  const screenshotPath = testInfo.outputPath("process-single-tool.png")
  await page.screenshot({ path: screenshotPath })
  await testInfo.attach("Single-tool details after one disclosure", { path: screenshotPath, contentType: "image/png" })
  expect(observation.pageErrors).toEqual([])
  expect(observation.consoleErrors).toEqual([])
})
