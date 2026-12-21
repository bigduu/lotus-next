import { expect, test, type Page, type WebSocketRoute } from "@playwright/test"
import { actorSnapshotFixture } from "../src/test/fixtures/actorSnapshot.js"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"
import { expectComposerText } from "./support/composer.js"
import { installResizeDiagnostics } from "./support/resizeDiagnostics.js"
import { closeSettings, settingsSurface } from "./support/settingsNavigation.js"

const primary = "all-surface-session"
const other = "synthetic-other-session"
const at = "2026-10-28T00:00:00.000Z"
const prompts = ["Synthetic first question", "Synthetic first follow-up", "Synthetic second follow-up"]
const answers = ["Synthetic completed answer one.", "Synthetic completed answer two.", "Synthetic completed answer three."]
const otherAnswer = "Synthetic other session answer."
const monitoredHandle = "e9511561-7f99-4389-a7de-0c9e7a39ffe7"
const monitoredRun = "fixture-background-run"
const commandFailure = "fatal: artifact download failed"
const testInvocation = {
  summary: { kind: "test", name: "npm run test:unit" },
  command: "npm run test:unit -- --grep " + "lifecycle_case".repeat(8),
  script: null,
}
const scriptPath = "./scripts/check-artifact.sh"
const scriptInvocation = {
  summary: { kind: "script", name: "check-artifact.sh" },
  command: "bash " + scriptPath + " --format=json",
  script: {
    path: scriptPath,
    content: ["#!/usr/bin/env bash", "set -euo pipefail", "artifact_sha256=" + "192fa87c".repeat(12),
      'printf "Checking artifact %s\\n" "$artifact_sha256"'].join("\n"),
    truncated: false,
  },
}
const commandLog = ["Downloading build artifact…", `sha256:${"192fa87c".repeat(12)}`].join("\n")

type FixtureMessage = {
  id: string; role: "user" | "assistant" | "tool"; content: string; created_at: string
  phase?: "commentary" | "final_answer"
  content_parts?: Array<{ type: "text"; text: string } | { type: "image_url"; image_url: { url: string } }>
  tool_calls?: Array<{ id: string; type: string; function: { name: string; arguments: string } }>
  tool_call_id?: string; tool_success?: boolean
  metadata?: Record<string, unknown>
}
const item = (id: string, role: FixtureMessage["role"], content: string): FixtureMessage => ({ id, role, content, created_at: at })
const backgroundShell = (id: string) => {
  const args = { command: `fixture ${id}`, run_in_background: true }
  const result = JSON.stringify({ bash_id: id, status: "running", command: args.command })
  const history = [
    { ...item(`call-${id}`, "assistant", ""), tool_calls: [{ id, type: "function",
      function: { name: "Bash", arguments: JSON.stringify(args) } }] },
    { ...item(`result-${id}`, "tool", result), tool_call_id: id, tool_success: true },
  ]
  return { id, args, result, history }
}
const otherHistory = [item("other-user", "user", "Other session question"), item("other-answer", "assistant", otherAnswer)]
const toolHistory = (index: number): FixtureMessage[] => [
  { ...item(`tool-call-${index}`, "assistant", ""), tool_calls: [{ id: `tool-${index}`, type: "function",
    function: { name: "Read", arguments: JSON.stringify({ file_path: "/synthetic/example.txt" }) } }] },
  { ...item(`tool-result-${index}`, "tool", "Synthetic tool result"), tool_call_id: `tool-${index}`, tool_success: true },
]
const gate = () => {
  let release!: () => void
  const promise = new Promise<void>((resolve) => { release = resolve })
  return { promise, release }
}

async function prepare(page: Page, options: {
  otherMessages?: FixtureMessage[]
  waitingForCommand?: boolean
  commandStop?: "cancelled" | "unavailable"
  commandOutput?: "test" | "script" | "legacy" | "unconfirmed"
} = {}) {
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_next_last_session", "all-surface-session")
    localStorage.setItem("lotus_ui_locale_v1", "zh-CN")
    localStorage.setItem("copilot_ui_theme_v1", "light")
  })
  const observation = await installArtifactRuntime(page, standaloneScenario)
  let waitingForCommand = Boolean(options.waitingForCommand || options.commandStop || options.commandOutput)
  const invocation = options.commandOutput === "test" ? testInvocation : options.commandOutput === "script" ? scriptInvocation : null
  let commandFailed = false, allowWelcome = true, heldWelcome: WebSocketRoute | undefined
  const commandReadBirths: (string | undefined)[] = []
  const histories: Record<string, FixtureMessage[]> = {
    [primary]: waitingForCommand ? [item("wait-user", "user", prompts[0]), ...toolHistory(1)] : [],
    [other]: options.otherMessages ?? otherHistory,
  }
  if (options.commandStop || options.commandOutput) {
    histories[primary].push({
      ...item("command-wait", "assistant", "A command was transferred to background monitoring."),
      metadata: { runtime_kind: "background_exec_wait", source: "runtime", exec_session_id: monitoredHandle,
        ...(options.commandOutput ? { run_id: monitoredRun } : {}),
        ...(invocation ? { background_exec_summary: invocation.summary } : {}) },
    })
  }
  let running = false, socket: WebSocketRoute | undefined, seq = 0, feedSeq = 0, subscriptions = 0
  let holdNextHistory = false, delayedHistoryRequests = 0, releasedHistoryResponses = 0
  let holdIndex = false, delayedIndexRequests = 0, connections = 0
  const indexGate = gate()
  let heldSnapshot: FixtureMessage[] = []
  const held = gate(), commandStop = gate(), writes: { path: string; body: unknown }[] = [], executions: string[] = []
  const generationStops: string[] = []
  const channels = new Set<string>()
  const makeSession = (id: string, title: string) => ({
    id, title, title_version: 1, kind: "root", root_session_id: id, parent_session_id: null,
    model: "fixture-model", model_ref: { provider: "fixture-provider", model: "fixture-model" },
    created_at: at, updated_at: at, last_activity_at: at, message_count: histories[id].length,
    is_running: id === primary && running,
    ...(id === primary && waitingForCommand
      ? { last_run_status: "suspended", activity: "waiting_bash" }
      : { last_run_status: id === primary
        ? running ? "running" : options.commandStop === "cancelled" ? "cancelled" : commandFailed ? "error" : "completed"
        : "completed" }),
    permission_mode: "default", has_pending_question: false, spawn_depth: 0, pinned: false,
    bypass_permissions: false, root_orchestration_only: false, thinking_mode: "standard", reasoning_effort: "medium",
    root_mode_transition_epoch: 0, root_mode_birth_token: "a".repeat(64),
  })
  const sessions = () => [makeSession(primary, "Synthetic lifecycle A"), makeSession(other, "Synthetic lifecycle B")]
  await page.routeWebSocket(/.*/, (ws) => {
    socket = ws
    ws.onMessage((raw) => {
      const frame = JSON.parse(String(raw)) as { type?: string; ch?: string; session_id?: string }
      if (frame.type === "hello") {
        connections += 1
        if (allowWelcome) ws.send(JSON.stringify({ type: "welcome" }))
        else heldWelcome = ws
      }
      if (frame.type === "ping") ws.send(JSON.stringify({ type: "pong" }))
      if (frame.type === "stop" && frame.session_id) generationStops.push(frame.session_id)
      if (frame.type === "subscribe" && frame.ch) {
        channels.add(frame.ch)
        if (frame.ch === `agent.${primary}`) subscriptions += 1
      }
      if (frame.type === "unsubscribe" && frame.ch) channels.delete(frame.ch)
    })
  })
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname
    const method = request.method()
    if (method !== "GET") writes.push({ path, body: request.postData() ? request.postDataJSON() : null })
    if (options.commandOutput && method === "GET"
      && path === `/api/v1/sessions/${primary}/runs/${monitoredRun}/background-commands/${monitoredHandle}`) {
      commandReadBirths.push(request.headers()["bamboo-session-created-at"])
      const unconfirmed = options.commandOutput === "unconfirmed"
      return route.fulfill({ json: {
        schema_version: 1, session_id: primary, session_created_at: at, run_id: monitoredRun,
        command_id: monitoredHandle, observed_at: at,
        ...(invocation ? { invocation } : {}),
        observation: {
          status: commandFailed ? "failed" : unconfirmed ? "unconfirmed" : "running",
          exit_code: commandFailed ? 7 : null,
          output: commandFailed || unconfirmed ? commandLog : "checking build cache",
          last_output_at: at, finished_at: commandFailed ? at : null,
          output_truncated: false, error: commandFailed || unconfirmed ? commandFailure : null,
        },
      } })
    }
    if (options.commandStop && method === "POST" && path === `/api/v1/sessions/${primary}/background-command-wait/cancel`) {
      await commandStop.promise
      if (options.commandStop === "unavailable") return route.fulfill({ status: 404 })
      waitingForCommand = false
      return route.fulfill({ json: { status: "cancelled", exec_session_id: monitoredHandle } })
    }
    if (options.commandStop && method === "GET" && path === `/api/v1/sessions/${primary}/guidance`) {
      return route.fulfill({ json: { messages: [{
        id: "pending-guidance", text: "Queued independently", created_at: at, mode: "after_run",
      }] } })
    }
    if (method === "GET" && path === "/api/v1/sessions") {
      const childIndex = url.searchParams.get("kind") === "child"
      if (holdIndex && !childIndex) {
        delayedIndexRequests += 1
        await indexGate.promise
      }
      const selected = childIndex ? [] : sessions()
      return route.fulfill({ json: { sessions: selected, total: selected.length, limit: 200, offset: 0 } })
    }
    const selected = sessions().find(({ id }) => path === `/api/v1/sessions/${id}`)
    if (method === "GET" && selected) return route.fulfill({ json: { session: selected }, headers: { ETag: '"1"' } })
    for (const id of [primary, other]) {
      if (method === "GET" && path === `/api/v1/history/${id}`) {
        const snapshot = [...histories[id]]
        if (id === primary && holdNextHistory) {
          holdNextHistory = false
          heldSnapshot = snapshot
          delayedHistoryRequests += 1
          await held.promise
          await route.fulfill({ json: { session_id: id, messages: snapshot } })
          releasedHistoryResponses += 1
          return
        }
        return route.fulfill({ json: { session_id: id, messages: snapshot } })
      }
      if (method === "GET" && path === `/api/v1/task/${id}`) return route.fulfill({ json: { session_id: id, items: [] } })
      if (method === "GET" && path === `/api/v1/respond/${id}/pending`) return route.fulfill({ json: { has_pending_question: false } })
      if (method === "GET" && path === `/api/v1/actors/${id}/snapshot`) return route.fulfill({ json: actorSnapshotFixture(id, 0) })
    }
    if (method === "POST" && path === "/api/v1/chat") {
      const body = request.postDataJSON() as { message: string; session_id: string }
      const index = histories[primary].filter(({ role }) => role === "user").length
      expect(body).toMatchObject({ session_id: primary, message: prompts[index] })
      const messageId = `user-${index + 1}`
      histories[primary].push(item(messageId, "user", prompts[index]))
      running = true
      const runId = `synthetic-run-${executions.length + 1}`
      executions.push(runId)
      return route.fulfill({ json: { status: "started", session_id: primary, run_id: runId, message_id: messageId } })
    }
    return route.fallback()
  })
  await page.goto(standaloneScenario.entryUrl)
  await expect(page.getByRole("banner")).toContainText("Synthetic lifecycle A")
  await expect(page.getByRole("textbox", { name: "消息", exact: true })).toBeVisible()
  const emit = (event: object) => socket!.send(JSON.stringify({ ch: `agent.${primary}`, seq: ++seq, event }))
  return { observation, writes, executions, channels, emit, generationStops, releaseCommandStop: commandStop.release,
    get subscriptions() { return subscriptions },
    commandReadBirths,
    disconnectCommandReader() {
      allowWelcome = false
      return socket!.close({ code: 1012, reason: "fixture reader offline" })
    },
    reconnectCommandReader() {
      allowWelcome = true
      heldWelcome?.send(JSON.stringify({ type: "welcome" }))
      heldWelcome = undefined
    },
    failCommandWhileAway() { commandFailed = true; waitingForCommand = false },
    finishWithoutEvents() {
      waitingForCommand = false
      histories[primary].push(item("after-command", "assistant", "The monitored job reported failure."))
    },
    get connections() { return connections },
    get delayedIndexRequests() { return delayedIndexRequests },
    holdSessionIndex() { holdIndex = true },
    releaseSessionIndex: indexGate.release,
    disconnect() { return socket!.close({ code: 1012, reason: "fixture network interruption" }) },
    finishCommandWait() { waitingForCommand = false },
    get delayedHistoryRequests() { return delayedHistoryRequests },
    get releasedHistoryResponses() { return releasedHistoryResponses },
    get heldSnapshot() { return heldSnapshot },
    holdNextHistory() { holdNextHistory = true },
    releaseHistory() { held.release() },
    complete(closeChannel = true) {
      running = false
      emit({ type: "complete" })
      if (closeChannel) socket!.send(JSON.stringify({ ch: `agent.${primary}`, seq: ++seq, control: { type: "terminal" } }))
    },
    persistResponse(...messages: FixtureMessage[]) {
      histories[primary] = [...histories[primary].filter(({ role }) => role === "user"), ...messages]
    },
    publishCanonical() {
      histories[primary] = prompts.flatMap((prompt, index) => [
        item(`user-${index + 1}`, "user", prompt), item(`answer-${index + 1}`, "assistant", answers[index]),
      ])
    },
    persistTool(index: number) { histories[primary].push(...toolHistory(index)) },
    publishCanonicalWithTools() {
      histories[primary] = prompts.slice(0, 2).flatMap((prompt, index) => [
        item(`user-${index + 1}`, "user", prompt), ...toolHistory(index + 1),
        item(`answer-${index + 1}`, "assistant", answers[index]),
      ])
    },
    notifyCanonical(messageId = "answer-3") {
      const event = { type: "message_appended", session_id: primary, message_id: messageId }
      socket!.send(JSON.stringify({ ch: "feed", seq: ++feedSeq, event: { seq: feedSeq, ts: at, session_id: primary, event } }))
    },
  }
}

async function revealSidebar(page: Page) {
  const entry = page.getByRole("button", { name: "新建会话", exact: true })
  const bounds = await entry.boundingBox()
  if (!bounds || bounds.x < 0 || bounds.x + bounds.width > (page.viewportSize()?.width ?? Infinity)) {
    await page.getByRole("button", { name: "菜单", exact: true }).click()
  }
}

async function expectAnswers(page: Page, expected: readonly string[]) {
  const transcript = page.locator("[data-message-list-content]").first()
  for (const answer of expected) {
    const body = transcript.locator('[data-message-role="assistant"]').filter({ hasText: answer })
    await expect(body).toHaveCount(1)
    await expect(body).toBeVisible()
    expect(await body.evaluate((element) => element.closest("[data-process-activity]") === null)).toBe(true)
  }
  for (const answer of answers.filter((value) => !expected.includes(value))) {
    await expect(transcript.getByText(answer, { exact: true })).toHaveCount(0)
  }
}

test("returning from a long session mounts the start of a cached transcript that fits", async ({ page }, info) => {
  // Enough rows to exceed overscan but short enough to clamp the initial
  // bottom write to zero on a tall display.
  await page.setViewportSize({ width: page.viewportSize()!.width, height: 1600 })
  const otherMessages = Array.from({ length: 96 }, (_, index) =>
    item("long-" + index, index % 2 ? "assistant" : "user", "Long transcript " + index))
  const f = await prepare(page, { otherMessages })
  f.persistResponse(...Array.from({ length: 8 }, (_, index) =>
    item("fits-" + index, index % 2 ? "assistant" : "user", "Short transcript " + index)))
  f.notifyCanonical("fits-7")
  const area = page.locator("[data-chat-body] [data-history-viewport]")
  const first = area.locator('[data-message-row="fits-0"]')
  const last = area.locator('[data-message-row="fits-7"]')
  await expect(last).toBeInViewport()
  await revealSidebar(page)
  await page.locator(`[data-sidebar-session="${other}"]`).getByRole("button", { name: "Synthetic lifecycle B", exact: true }).click()
  await expect(area.locator('[data-message-row="long-95"]')).toBeInViewport()
  await area.hover()
  await page.mouse.wheel(0, -900)
  await expect(page.getByRole("button", { name: "滚动到底部" })).toBeVisible()
  f.holdNextHistory()
  try {
    await revealSidebar(page)
    await page.locator(`[data-sidebar-session="${primary}"]`).getByRole("button", { name: "Synthetic lifecycle A", exact: true }).click()
    await expect.poll(() => f.delayedHistoryRequests).toBe(1)
    await expect(last).toBeInViewport()
    expect(await area.evaluate((element) => element.scrollTop)).toBe(0)
    await expect(first).toBeInViewport()
    await info.attach("Cached transcript before refresh", { body: await area.screenshot(), contentType: "image/png" })
  } finally {
    f.releaseHistory()
  }
  await expect.poll(() => f.releasedHistoryResponses).toBe(1)
  await expect(first).toBeInViewport()
})

for (const detached of [false, true]) {
  test(`returning to cached long history restores the first visible frame (${detached ? "reading earlier" : "following latest"})`, async ({ page }, info) => {
    const f = await prepare(page)
    const messages = Array.from({ length: 96 }, (_, index) => item(`switch-${index}`, index % 2 ? "assistant" : "user",
      `Saved message ${index}. ` + "More wrapped text. ".repeat(index % 7 * 4)))
    f.persistResponse(...messages)
    f.notifyCanonical("switch-95")
    const area = page.locator("[data-chat-body] [data-history-viewport]")
    await expect(area.locator('[data-message-row="switch-95"]')).toBeInViewport()
    if (detached) {
      await area.hover()
      await page.mouse.wheel(0, -1550)
      await expect(page.getByRole("button", { name: "滚动到底部" })).toBeVisible()
    }
    const sessionButton = (id: string, title: string) => page.locator(`[data-sidebar-session="${id}"]`)
      .getByRole("button", { name: title, exact: true })
    await revealSidebar(page)
    const leave = sessionButton(other, "Synthetic lifecycle B")
    // Touch scroll compensation can still run while opening the sidebar.
    // Capture the frame at navigation, just before Lotus handles the click.
    const departure = await leave.evaluateHandle((button) => {
      let anchor: { key: string; offset: number } | undefined
      button.addEventListener("click", () => {
        const viewport = document.querySelector("[data-chat-body] [data-history-viewport]")!
        const top = viewport.getBoundingClientRect().top
        const row = [...viewport.querySelectorAll<HTMLElement>("[data-history-entry-key]")].find((r) => r.getBoundingClientRect().bottom > top)
        if (row) anchor = { key: row.dataset.historyEntryKey!, offset: row.getBoundingClientRect().top - top }
      }, { capture: true, once: true })
      return () => anchor
    })
    await leave.click()
    const anchor = await departure.evaluate((read) => read()!)
    expect(anchor).toBeDefined()
    await expect(area.getByText(otherAnswer, { exact: true })).toBeInViewport()
    f.holdNextHistory()
    const trace = await page.evaluateHandle(({ key, offset }) => {
      let visibleFrames = 0, missing = 0, maxShift = 0, renderedOldest = false, raf = 0
      const sample = () => {
        const viewport = document.querySelector("[data-chat-body] [data-history-viewport]")
        const rows = viewport?.querySelectorAll<HTMLElement>('[data-history-entry-key^="message-switch-"]')
        if (viewport && rows?.length) {
          renderedOldest ||= !!viewport.querySelector('[data-message-row="switch-0"]')
          if (getComputedStyle(rows[0]).visibility === "visible") {
            visibleFrames += 1
            const row = [...rows].find((r) => r.dataset.historyEntryKey === key)
            if (!row) missing += 1
            else maxShift = Math.max(maxShift, Math.abs(row.getBoundingClientRect().top - viewport.getBoundingClientRect().top - offset))
          }
        }
        raf = requestAnimationFrame(sample)
      }
      sample()
      return { stop() { cancelAnimationFrame(raf); return { visibleFrames, missing, maxShift, renderedOldest } } }
    }, anchor)
    try {
      await revealSidebar(page)
      await sessionButton(primary, "Synthetic lifecycle A").click()
      await expect.poll(() => f.delayedHistoryRequests).toBe(1)
      await expect(area.locator(`[data-history-entry-key="${anchor.key}"]`)).toBeInViewport()
      const screenshot = info.outputPath("restored-viewport.png")
      await page.screenshot({ path: screenshot })
      await info.attach("Restored transcript before the fresh history response", { path: screenshot, contentType: "image/png" })
    } finally {
      f.releaseHistory()
    }
    await expect.poll(() => f.releasedHistoryResponses).toBe(1)
    const result = await trace.evaluate((probe) => probe.stop())
    expect(result.visibleFrames).toBeGreaterThan(0)
    expect(result.renderedOldest).toBe(false)
    expect(result.missing).toBe(0)
    expect(result.maxShift).toBeLessThanOrEqual(2)
  })
}

test("waits for generation to finish and the focused composer to be idle before predicting", async ({ page }, info) => {
  await page.addInitScript(() => localStorage.setItem("lotus_draft_completion", "true"))
  const f = await prepare(page)
  const input = page.getByRole("textbox", { name: "消息", exact: true })
  const stop = page.getByRole("button", { name: "停止生成", exact: true })
  const ghost = input.locator("[data-draft-completion]")
  const draft = "再帮我解释"
  const suffix = "一下第二个结果。"
  const predictions: unknown[] = []
  await page.route("**/api/v1/chat/draft-completion", async (route) => {
    predictions.push(route.request().postDataJSON())
    await route.fulfill({ json: { suffix } })
  })
  await page.clock.install()
  await page.clock.pauseAt(Date.now() + 1_000)

  await input.fill(prompts[0])
  await input.press("Enter")
  await expect.poll(() => f.channels.has(`agent.${primary}`)).toBe(true)
  await expect(stop).toBeVisible()
  f.emit({ type: "token", content: answers[0] })
  await input.fill(draft)
  await expect(input).toBeFocused()
  await page.clock.runFor(1_000)
  await expect(page.locator(".assistant-streamdown-streaming")).toContainText(answers[0])
  await expect(ghost).toHaveCount(0)
  expect(predictions).toEqual([])
  await info.attach("Focused composer during generation", { body: await page.screenshot(), contentType: "image/png" })

  f.persistResponse(item("answer-1", "assistant", answers[0]))
  f.complete()
  await expect(stop).toHaveCount(0)
  await expect(input).toBeFocused()
  await page.clock.runFor(650)
  await expect(ghost).toHaveCount(0)
  expect(predictions).toEqual([])
  await page.clock.runFor(100)
  await expect(ghost).toHaveText(suffix)
  await expectComposerText(input, draft)
  await info.attach("Prediction after the idle delay", { body: await page.screenshot(), contentType: "image/png" })

  const revisedDraft = `${draft}完成后`
  await input.fill(revisedDraft)
  await page.clock.runFor(400)
  await input.blur()
  await page.clock.runFor(1_000)
  await expect(ghost).toHaveCount(0)
  expect(predictions).toEqual([{ draft, session_id: primary }])

  await input.focus()
  await page.clock.runFor(650)
  await expect(ghost).toHaveCount(0)
  await page.clock.runFor(100)
  await expect(ghost).toHaveText(suffix)
  expect(predictions).toEqual([{ draft, session_id: primary }, { draft: revisedDraft, session_id: primary }])
  expect(f.observation.pageErrors).toEqual([])
})

async function recordParagraphReveals(page: Page) {
  await page.locator("[data-message-list-content]").evaluate((list) => {
    const batches: string[][] = []
    Object.assign(globalThis, { testParagraphReveals: batches })
    const browser = list.ownerDocument.defaultView!
    new browser.MutationObserver(() => {
      const batch = [...list.querySelectorAll(".assistant-streamdown-streaming p")]
        .filter((paragraph) => paragraph.getAnimations().length > 0)
        .map((paragraph) => paragraph.textContent ?? "")
      if (batch.length) batches.push(batch)
    }).observe(list, { childList: true, subtree: true, characterData: true })
  })
  return () => page.evaluate(() =>
    (globalThis as typeof globalThis & { testParagraphReveals: string[][] }).testParagraphReveals,
  )
}

test("settings pauses live prose and accumulated paragraphs reveal together without moving the reader", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" })
  const f = await prepare(page)
  const input = page.getByRole("textbox", { name: "消息", exact: true })
  await input.fill(prompts[0])
  await page.getByRole("button", { name: "发送消息", exact: true }).click()
  await expect.poll(() => f.channels.has(`agent.${primary}`)).toBe(true)
  f.notifyCanonical("user-1")
  await expect(page.locator('[data-message-row="user-1"]')).toBeVisible()
  const settings = settingsSurface(page)
  const openSettings = async () => {
    await revealSidebar(page)
    await page.getByRole("button", { name: "系统设置", exact: true }).click()
    await expect(settings).toBeVisible()
  }
  const paragraphs = page.locator(".assistant-streamdown-streaming p")
  const scroll = page.locator("[data-message-list-content]").locator("..")
  const revealBatches = await recordParagraphReveals(page)
  const initial = Array.from({ length: 36 }, (_, index) =>
    `第 ${index + 1} 段。A complete paragraph from the first live batch.`)

  await openSettings()
  f.emit({ type: "token", content: initial.join("\n\n") })
  // Cover an entire steady-state text publication interval.
  await new Promise((resolve) => setTimeout(resolve, 160))
  await expect(paragraphs).toHaveCount(0)
  await closeSettings(settings)
  await expect(paragraphs).toHaveText(initial)
  await expect.poll(revealBatches).toContainEqual(initial.slice(-12))
  await expect.poll(() => scroll.evaluate((element) =>
    element.scrollHeight - element.clientHeight - element.scrollTop,
  )).toBeLessThanOrEqual(2)

  await scroll.evaluate((element) => {
    const browser = element.ownerDocument.defaultView!
    element.dispatchEvent(new browser.WheelEvent("wheel", { deltaY: -300 }))
    element.scrollTop -= 300
  })
  const jump = page.getByRole("button", { name: "滚动到底部", exact: true })
  await expect(jump).toBeVisible()
  const readingAnchor = () => scroll.evaluate((element) => {
    const top = element.getBoundingClientRect().top
    const paragraph = [...element.querySelectorAll(".assistant-streamdown-streaming p")]
      .find((candidate) => candidate.getBoundingClientRect().bottom > top)
    return paragraph && { text: paragraph.textContent, offset: Math.round(paragraph.getBoundingClientRect().top - top) }
  })
  const readingPosition = await readingAnchor()
  expect(readingPosition?.text).toBeTruthy()

  await openSettings()
  const tail = ["后来第一段。", "后来第二段。", "后来第三段。"]
  for (const paragraph of tail) f.emit({ type: "token", content: `\n\n${paragraph}` })
  await new Promise((resolve) => setTimeout(resolve, 160))
  await expect(paragraphs).toHaveText(initial)
  expect(f.channels.has(`agent.${primary}`)).toBe(true)
  await closeSettings(settings)
  await expect(paragraphs).toHaveText([...initial, ...tail])
  await expect.poll(revealBatches).toContainEqual(tail)
  await expect(jump).toBeVisible()
  await expect.poll(readingAnchor).toEqual(readingPosition)
  expect(f.observation.pageErrors).toEqual([])
})

test("a completion alongside settings close settles the accumulated answer once", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" })
  await installResizeDiagnostics(page)
  const f = await prepare(page)
  const input = page.getByRole("textbox", { name: "消息", exact: true })
  await input.fill(prompts[0])
  await page.getByRole("button", { name: "发送消息", exact: true }).click()
  await expect.poll(() => f.channels.has(`agent.${primary}`)).toBe(true)
  const prefix = Array.from({ length: 24 }, (_, index) => `可见段落 ${index + 1}。`)
  const revealBatches = await recordParagraphReveals(page)
  f.emit({ type: "token", content: prefix.join("\n\n") })
  await expect(page.locator(".assistant-streamdown-streaming p")).toHaveText(prefix)
  expect(await revealBatches()).toEqual([])
  // WebKit can report a resize loop when the initial send changes the
  // composer and history layout. Check for errors from this transition.
  const errorsBeforeSettings = [...f.observation.pageErrors]

  await revealSidebar(page)
  await page.getByRole("button", { name: "系统设置", exact: true }).click()
  const settings = settingsSurface(page)
  await expect(settings).toBeVisible()
  const ending = "恢复时收到的最后一段。"
  const suffix = `\n\n${ending}`
  f.emit({ type: "token", content: suffix })
  f.persistResponse(item("settings-final-answer", "assistant", prefix.join("\n\n") + suffix))
  await settings.getByRole("button", { name: "返回聊天", exact: true }).evaluate((button) => (button as HTMLElement).click())
  f.complete()

  const settled = page.locator(".assistant-streamdown").filter({ hasText: ending })
  await expect(settled).toHaveCount(1)
  await expect(settled.locator("p")).toHaveText([...prefix, ending])
  await expect(settled).toBeVisible()
  await expect(page.locator(".assistant-streamdown-streaming")).toHaveCount(0)
  await expect.poll(() => f.channels.has(`agent.${primary}`)).toBe(false)
  if (f.observation.pageErrors.length > errorsBeforeSettings.length) {
    const diagnostics = await page.evaluate(() =>
      (globalThis as typeof globalThis & { __resizeDiagnostics: { errors: unknown[] } }).__resizeDiagnostics.errors,
    )
    await test.info().attach("resize-deliveries", { body: JSON.stringify(diagnostics, null, 2), contentType: "application/json" })
  }
  expect(f.observation.pageErrors).toEqual(errorsBeforeSettings)
})

async function captureShellNotifications(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem("lotus_notify_enabled_v1", "1")
    const messages: Array<{ title: string; body?: string }> = []
    Object.defineProperty(globalThis, "testShellNotifications", { value: messages })
    Object.defineProperty(globalThis, "Notification", { value: class {
      static permission = "granted"
      constructor(title: string, options?: { body?: string }) {
        messages.push({ title, body: options?.body })
      }
    } })
  })
  return () => page.evaluate(() => (globalThis as typeof globalThis & {
    testShellNotifications: Array<{ title: string; body?: string }>
  }).testShellNotifications)
}

test("server-projected command wait keeps observation active and shows the right status", async ({ page }, info) => {
  await page.clock.install()
  const f = await prepare(page, { waitingForCommand: true })
  await expect(page.getByText("正在等待后台命令完成…", { exact: true })).toBeVisible()
  await expect(page.getByText("等待子会话完成", { exact: true })).toHaveCount(0)
  await expect(page.getByText("思考中…", { exact: true })).toHaveCount(0)
  await expect(page.getByRole("button", { name: /^停止(?:生成|后台命令)$/ })).toHaveCount(0)
  await expect.poll(() => f.channels.has(`agent.${primary}`)).toBe(true)
  await page.clock.fastForward(2_100)
  await expect.poll(() => f.channels.has(`agent.${primary}`)).toBe(true)
  expect(f.executions).toEqual([])
  await page.screenshot({ path: info.outputPath("waiting-for-command.png") })
})

test("an open background wait recovers missed completion without opening command details", async ({ page }) => {
  await page.clock.install()
  const f = await prepare(page, { commandOutput: "test" })
  const wait = page.getByText("正在等待后台命令完成…", { exact: true })
  await expect(wait).toBeVisible()
  await expect.poll(() => f.channels.has(`agent.${primary}`)).toBe(true)
  // Keep both WebSocket subscriptions open and silent during completion.
  // Stall the periodic index refresh too, so only session detail can recover.
  f.holdSessionIndex()
  f.finishWithoutEvents()
  await page.clock.fastForward(30_000)
  await expect.poll(() => f.delayedIndexRequests).toBeGreaterThan(0)
  await expect(wait).toHaveCount(0)
  await expectAnswers(page, ["The monitored job reported failure."])
  f.releaseSessionIndex()
  expect(f.connections).toBe(1)
  expect(f.commandReadBirths).toEqual([])
  expect(f.executions).toEqual([])
  expect(f.generationStops).toEqual([])
})

const commandChunk = "**/assets/BackgroundCommandDetails-*.js"

test("closing delayed command details prevents a late observation and supports reopening", async ({ page }) => {
  const f = await prepare(page, { commandOutput: "script" })
  const hold = gate()
  await page.route(commandChunk, async route => {
    await hold.promise
    await route.fallback()
  })
  const opener = page.getByRole("button", { name: "查看命令详情 · check-artifact.sh", exact: true })
  const detail = page.getByRole("dialog", { name: "命令详情" })
  const loaded = page.waitForResponse(commandChunk)
  try {
    await opener.press("Enter")
    await expect(detail.getByRole("status")).toHaveText("加载中…")
    await expect(detail.getByRole("button", { name: "关闭", exact: true })).toBeFocused()
    await page.keyboard.press("Escape")
    await expect(detail).toHaveCount(0)
    await expect(opener).toBeFocused()
  } finally {
    hold.release()
  }
  await loaded
  await expect(detail).toHaveCount(0)
  expect(f.commandReadBirths).toEqual([])
  await opener.press("Enter")
  await expect(detail.locator("[data-background-command-output]")).toHaveText("checking build cache")
  await expect(detail.locator(":focus")).toHaveCount(1)
  await page.keyboard.press("Escape")
  await expect(opener).toBeFocused()
  expect(f.observation.pageErrors).toEqual([])
})

test("a failed command details download leaves the conversation usable", async ({ page }, info) => {
  const f = await prepare(page, { commandOutput: "script" })
  const navigations: string[] = []
  page.on("framenavigated", frame => { if (frame === page.mainFrame()) navigations.push(frame.url()) })
  await page.route(commandChunk, route => route.abort("failed"))
  const opener = page.getByRole("button", { name: "查看命令详情 · check-artifact.sh", exact: true })
  await opener.click()
  const detail = page.getByRole("dialog", { name: "命令详情" })
  await expect(detail.getByRole("alert")).toContainText("命令详情")
  await info.attach("Command details download failed", { body: await detail.screenshot(), contentType: "image/png" })
  await detail.getByRole("button", { name: "关闭", exact: true }).click()
  await expect(detail).toHaveCount(0)
  await expect(opener).toBeFocused()
  await expect(page.getByRole("textbox", { name: "消息", exact: true })).toBeVisible()
  expect(navigations).toEqual([])
  expect(f.commandReadBirths).toEqual([])
  expect(f.observation.pageErrors).toEqual([])
})

test("an unconfirmed background command still shows the captured output and error", async ({ page }) => {
  await prepare(page, { commandOutput: "unconfirmed" })
  await page.getByRole("button", { name: "查看命令详情 · 后台命令", exact: true }).click()
  const detail = page.getByRole("dialog", { name: "命令详情" })
  await expect(detail.getByRole("status")).toHaveText("命令状态待确认")
  await expect(detail.getByText(commandFailure, { exact: true })).toBeVisible()
  await expect(detail.locator("[data-background-command-output]")).toHaveText(commandLog)
  await expect(detail.getByText("确认时间", { exact: true })).toHaveCount(0)
})

test("a live command confirms a clean exit once without replaying on reopen", async ({ page }) => {
  await prepare(page, { commandOutput: "script" })
  const inspect = page.getByRole("button", { name: "查看命令详情 · check-artifact.sh", exact: true })
  const detail = page.getByRole("dialog", { name: "命令详情" })
  const icon = detail.locator("[data-command-icon]")
  const motions = await page.evaluateHandle(() => {
    const durations: number[] = []
    const animate = Element.prototype.animate
    Element.prototype.animate = function (...args) {
      const animation = animate.apply(this, args)
      if (this.hasAttribute("data-command-icon")) durations.push(Number(animation.effect?.getTiming().duration))
      return animation
    }
    return durations
  })
  await inspect.click()
  await expect(icon).toHaveAttribute("data-command-icon", "running")
  await page.route("**/background-commands/" + monitoredHandle, route => route.fulfill({ json: {
    schema_version: 1, session_id: primary, session_created_at: at, run_id: monitoredRun,
    command_id: monitoredHandle, observed_at: at, invocation: scriptInvocation,
    observation: { status: "completed", exit_code: 0, output: "verified", last_output_at: at,
      finished_at: at, output_truncated: false, error: null },
  } }))
  await expect(icon).toHaveAttribute("data-command-icon", "completed")
  await expect.poll(() => motions.jsonValue()).toEqual([220])
  await page.keyboard.press("Escape")
  await expect(detail).toHaveCount(0)
  await inspect.click()
  await expect(icon).toHaveAttribute("data-command-icon", "completed")
  await expect(detail.locator("[data-background-command-output]")).toHaveText("verified")
  expect(await motions.jsonValue()).toEqual([220])
})

test("a background command exposes its saved failure after the reader reconnects and reloads", async ({ page }, info) => {
  if (info.project.name.startsWith("phone")) await page.setViewportSize({ width: 320, height: 740 })
  const f = await prepare(page, { commandOutput: "script" })
  const inspect = page.getByRole("button", { name: "查看命令详情 · check-artifact.sh", exact: true })
  await expect(inspect).toHaveCount(1)
  await expect(inspect.getByText("脚本", { exact: true })).toBeVisible()
  await inspect.click()
  const detail = page.getByRole("dialog", { name: "命令详情" })
  const command = detail.locator("[data-background-command-invocation]")
  const script = detail.locator("[data-background-command-script]")
  await expect(command).toHaveText(scriptInvocation.command)
  await expect(script).toBeHidden()
  await detail.getByText("脚本内容", { exact: true }).click()
  await expect(script).toHaveText(scriptInvocation.script.content)
  await expect(detail.getByText("checking build cache", { exact: true })).toBeVisible()

  await f.disconnectCommandReader()
  await expect(detail.getByText("上次确认的结果", { exact: true })).toBeVisible()
  await expect(detail.getByText("checking build cache", { exact: true })).toBeVisible()
  await expect(script).toHaveText(scriptInvocation.script.content)
  f.failCommandWhileAway()
  f.reconnectCommandReader()
  await expect(detail.getByText("退出码 7", { exact: true })).toBeVisible()
  await expect(detail.locator("[data-command-icon]")).toHaveAttribute("data-command-icon", "failed")
  await expect(detail.getByText(commandFailure, { exact: true })).toBeVisible()
  await expect(page.locator('[role="alert"]').getByText("消息已发送，但生成中断", { exact: true })).toBeVisible()
  await expect(page.getByText("思考中…", { exact: true })).toHaveCount(0)
  const output = detail.locator("[data-background-command-output]")
  await expect(output).toHaveText(commandLog)
  for (const block of [command, output, script]) {
    expect(await block.evaluate((element) => element.scrollWidth)).toBe(await block.evaluate((element) => element.clientWidth))
  }
  const dialogBox = await detail.boundingBox()
  const outputBox = await output.boundingBox()
  expect(outputBox!.x - dialogBox!.x).toBeGreaterThanOrEqual(12)
  expect(dialogBox!.x + dialogBox!.width - outputBox!.x - outputBox!.width).toBeGreaterThanOrEqual(12)
  await expect(page.locator("html")).toHaveJSProperty("scrollWidth", page.viewportSize()!.width)
  await expect(detail.getByText("上次确认的结果", { exact: true })).toHaveCount(0)
  await page.screenshot({ path: info.outputPath("background-script-details.png"), animations: "disabled", scale: "css" })

  await detail.getByRole("button", { name: "关闭", exact: true }).click()
  await expect(inspect).toBeFocused()
  await page.reload()
  await inspect.click()
  await expect(detail.getByText("退出码 7", { exact: true })).toBeVisible()
  await expect(command).toHaveText(scriptInvocation.command)
  await detail.getByText("脚本内容", { exact: true }).click()
  await expect(script).toHaveText(scriptInvocation.script.content)
  expect(f.commandReadBirths.length).toBeGreaterThanOrEqual(3)
  expect([...new Set(f.commandReadBirths)]).toEqual([at])
  expect(f.executions).toEqual([])
})

for (const kind of ["test", "legacy"] as const) {
  test("a background command card opens the recorded details (" + kind + ")", async ({ page }, info) => {
    if (info.project.name.startsWith("phone")) await page.setViewportSize({ width: 320, height: 740 })
    const f = await prepare(page, { commandOutput: kind })
    const title = kind === "test" ? testInvocation.summary.name : "后台命令"
    const inspect = page.getByRole("button", { name: "查看命令详情 · " + title, exact: true })
    await expect(inspect.locator("[data-background-command-name]")).toHaveText(title)
    if (kind === "test") {
      await expect(inspect.getByText("测试", { exact: true })).toBeVisible()
      await page.screenshot({ path: info.outputPath("background-test-card.png"), animations: "disabled", scale: "css" })
    }
    expect(f.commandReadBirths).toHaveLength(0)
    await inspect.click()
    const detail = page.getByRole("dialog", { name: "命令详情" })
    await expect(detail.getByText("checking build cache", { exact: true })).toBeVisible()
    const command = detail.locator("[data-background-command-invocation]")
    if (kind === "test") {
      await expect(command).toHaveText(testInvocation.command)
      expect(await command.evaluate((element) => element.scrollWidth)).toBe(await command.evaluate((element) => element.clientWidth))
    } else {
      await expect(command).toHaveCount(0)
    }
    await expect(detail.getByText("脚本内容", { exact: true })).toHaveCount(0)
    await expect(page.locator("html")).toHaveJSProperty("scrollWidth", page.viewportSize()!.width)
    expect(f.executions).toEqual([])
  })
}

for (const finishesOffline of [false, true]) {
  test(`a background wait stays unconfirmed through reconnect (finished offline=${finishesOffline})`, async ({ page }, info) => {
    const f = await prepare(page, { waitingForCommand: true })
    const wait = page.getByText("正在等待后台命令完成…", { exact: true })
    const unconfirmed = page.getByText("后台命令状态待确认", { exact: true })
    await expect(wait).toBeVisible()
    await expect.poll(() => f.connections).toBe(1)
    await revealSidebar(page)
    const row = page.locator(`[data-sidebar-session="${primary}"]`).first()
    const runningBadge = row.locator("[data-session-running]")
    const unconfirmedBadge = row.locator("[data-session-activity-unconfirmed]")
    await expect(runningBadge).toBeVisible()

    f.holdSessionIndex()
    await f.disconnect()
    if (finishesOffline) f.finishCommandWait()
    await expect(unconfirmed).toBeVisible()
    await expect(unconfirmedBadge).toBeVisible()
    await expect(row.getByRole("button", { name: "Synthetic lifecycle A", exact: true }))
      .toHaveAccessibleDescription(/任务状态待确认/)
    await expect(runningBadge).toHaveCount(0)

    await expect.poll(() => f.connections).toBeGreaterThan(1)
    await expect.poll(() => f.delayedIndexRequests).toBeGreaterThan(0)
    await expect(unconfirmed).toBeVisible()
    await expect(unconfirmedBadge).toBeVisible()
    await page.screenshot({ path: info.outputPath("background-command-status-unconfirmed.png"), animations: "disabled" })

    f.releaseSessionIndex()
    await expect(unconfirmed).toHaveCount(0)
    await expect(unconfirmedBadge).toHaveCount(0)
    await expect(wait).toHaveCount(finishesOffline ? 0 : 1)
    await expect(runningBadge).toHaveCount(finishesOffline ? 0 : 1)
    expect(f.executions).toEqual([])
  })
}

for (const outcome of ["cancelled", "unavailable"] as const) {
  test(`stopping a monitored command handles a service response of ${outcome}`, async ({ page }, info) => {
    const f = await prepare(page, { commandStop: outcome })
    const wait = page.getByText("正在等待后台命令完成…", { exact: true })
    const stop = page.getByRole("button", { name: "停止后台命令", exact: true })
    const queue = page.getByText("队列中 1", { exact: true })

    await expect(wait).toBeVisible()
    await expect(queue).toBeVisible()
    await stop.click()
    await expect(stop).toBeDisabled()
    await expect(page.getByText("正在停止后台命令…", { exact: true })).toBeVisible()
    await expect(wait).toBeVisible()
    await page.screenshot({ path: info.outputPath("stopping-background-command.png"), animations: "disabled" })
    f.releaseCommandStop()

    if (outcome === "cancelled") {
      await expect(wait).toHaveCount(0)
      await expect(stop).toHaveCount(0)
    } else {
      await expect(page.getByRole("alert").filter({ hasText: "未能确认后台命令已停止。请刷新会话后重试。" })).toBeVisible()
      await expect(wait).toBeVisible()
      await expect(stop).toBeEnabled()
    }
    await expect(queue).toBeVisible()
    await page.screenshot({ path: info.outputPath(`background-command-stop-${outcome}.png`), animations: "disabled" })
    expect(f.writes.filter(({ path }) => path.includes("/cancel") || path.includes("/stop/") || path.includes("/guidance"))).toEqual([{
      path: `/api/v1/sessions/${primary}/background-command-wait/cancel`, body: { exec_session_id: monitoredHandle },
    }])
    expect(f.generationStops).toEqual([])
    expect(f.executions).toEqual([])
  })
}

test("the final background shell delivers its backend notification after the answer settles", async ({ page }) => {
  const messages = await captureShellNotifications(page)
  const f = await prepare(page)
  const channel = `agent.${primary}`
  await page.getByRole("textbox", { name: "消息", exact: true }).fill(prompts[0])
  await page.getByRole("button", { name: "发送消息", exact: true }).click()
  await expect.poll(() => f.channels.has(channel)).toBe(true)

  const shell = backgroundShell("final-shell")
  f.emit({ type: "tool_start", tool_call_id: shell.id, tool_name: "Bash", arguments: shell.args })
  f.emit({ type: "tool_complete", tool_call_id: shell.id, result: { success: true, result: shell.result } })
  const answer = item("answer-1", "assistant", answers[0])
  f.emit({ type: "token", content: answers[0] })
  f.persistResponse(...shell.history, answer)
  f.complete(false)
  await expect(page.getByRole("button", { name: "停止生成", exact: true })).toHaveCount(0)
  await expectAnswers(page, [answers[0]])
  await expect(page.getByRole("banner")).toContainText("Synthetic lifecycle A")

  f.emit({ type: "bash_completed", bash_id: shell.id, status: "completed", exit_code: 0 })
  expect(f.channels.has(channel)).toBe(true)
  expect(await messages()).toEqual([])
  const notice = { title: "Background command finished", body: "fixture final-shell — completed, exit 0" }
  f.emit({
    type: "notification", session_id: primary, id: "final-shell-notification", dedup_key: `bash:${shell.id}`,
    category: "background_task_completed", priority: "normal", created_at: at, ...notice,
  })
  await expect.poll(messages).toEqual([notice])
  await expect.poll(() => f.channels.has(channel)).toBe(false)
})

test("background shell outcomes still reach their cards after the answer completes", async ({ page }, info) => {
  const messages = await captureShellNotifications(page)
  const f = await prepare(page)
  const channel = `agent.${primary}`
  await page.getByRole("textbox", { name: "消息", exact: true }).fill(prompts[0])
  await page.getByRole("button", { name: "发送消息", exact: true }).click()
  await expect.poll(() => f.channels.has(channel)).toBe(true)

  const launched = [backgroundShell("shell-ok"), backgroundShell("shell-failed")]
  for (const { id, args, result } of launched) {
    f.emit({ type: "tool_start", tool_call_id: id, tool_name: "Bash", arguments: args })
    f.emit({ type: "tool_complete", tool_call_id: id, result: { success: true, result } })
  }
  const history = launched.flatMap(({ history }) => history)
  const answer = item("answer-1", "assistant", answers[0])
  f.emit({ type: "token", content: answers[0] })
  f.persistResponse(...history, answer)
  f.complete(false)
  await expect(page.getByRole("button", { name: "停止生成", exact: true })).toHaveCount(0)
  await expect(page.getByRole("textbox", { name: "消息", exact: true })).toBeEditable()
  await expectAnswers(page, [answers[0]])

  const running = page.getByText("后台运行中…", { exact: true })
  const succeeded = page.getByText("已完成 · exit 0", { exact: true })
  const failed = page.getByText("失败 · exit 7", { exact: true })
  const discoveredLate = page.getByText("失败 · exit 3", { exact: true })
  const openActivity = async (shellCount: number) => {
    await expect(page.locator('[data-message-row="answer-1"]')).toContainText(answers[0])
    const turn = page.locator("[data-turn-toggle]").first()
    await expect(turn).toHaveAccessibleName(new RegExp(`${shellCount} 次工具调用$`))
    if (await turn.getAttribute("aria-expanded") === "false") await turn.click()
    const toggle = page.locator("[data-process-toggle]").first()
    if (await toggle.getAttribute("aria-expanded") === "false") await toggle.click()
  }
  const selectSession = async (name: "A" | "B") => {
    const title = `Synthetic lifecycle ${name}`
    const id = name === "A" ? primary : other
    await revealSidebar(page)
    await page.locator(`[data-sidebar-session="${id}"]`).getByRole("button", { name: title, exact: true }).click()
    await expect(page.getByRole("banner")).toContainText(title)
  }

  await openActivity(2)
  await expect(running).toHaveCount(2)
  expect(f.channels.has(channel)).toBe(true)
  const success = { type: "bash_completed", bash_id: "shell-ok", status: "completed", exit_code: 0 }
  const failure = { type: "bash_completed", bash_id: "shell-failed", status: "error", exit_code: 7 }
  f.emit(success)
  const successNotice = { title: "Background command finished", body: "fixture shell-ok — completed, exit 0" }
  f.emit({ type: "notification", session_id: primary, dedup_key: "bash:shell-ok", ...successNotice })
  await expect(succeeded).toBeVisible()
  await expect(running).toHaveCount(1)

  await selectSession("B")
  expect(f.channels.has(channel)).toBe(true)
  // This completion reaches the shared subscription before the pane discovers
  // the launch in canonical history. The other shell keeps the wire open.
  const lateShell = backgroundShell("shell-late")
  const lateOutcome = { type: "bash_completed", bash_id: lateShell.id, status: "error", exit_code: 3 }
  f.emit(lateOutcome)
  const lateNotice = { title: "Background command failed", body: "fixture shell-late — failed, exit 3" }
  f.emit({ type: "notification", session_id: primary, dedup_key: `bash:${lateShell.id}`, ...lateNotice })
  await expect.poll(messages).toEqual([successNotice, lateNotice])
  f.persistResponse(...history, ...lateShell.history, answer)
  await selectSession("A")
  f.notifyCanonical(`result-${lateShell.id}`)
  await openActivity(3)
  await expect(discoveredLate).toBeVisible()
  await expect(running).toHaveCount(1)
  expect(f.subscriptions).toBe(1)

  await selectSession("B")
  expect(f.channels.has(channel)).toBe(true)
  f.emit(failure)
  const failureNotice = { title: "Background command failed", body: "fixture shell-failed — failed, exit 7" }
  f.emit({ type: "notification", session_id: primary, dedup_key: "bash:shell-failed", ...failureNotice })
  await expect.poll(messages).toEqual([successNotice, lateNotice, failureNotice])
  await expect.poll(() => f.channels.has(channel)).toBe(false)
  await selectSession("A")
  await expectAnswers(page, [answers[0]])
  await openActivity(3)
  await expect(succeeded).toBeVisible()
  await expect(failed).toBeVisible()
  expect(f.subscriptions).toBe(1)

  // Reload opens one observation for unresolved canonical launches. The
  // backend replays the terminal outcomes on the agent channel.
  await page.reload()
  await expect.poll(() => f.subscriptions).toBe(2)
  f.emit(success)
  f.emit(failure)
  f.emit(lateOutcome)
  await expect.poll(() => f.channels.has(channel)).toBe(false)
  await expectAnswers(page, [answers[0]])
  await openActivity(3)
  await expect(succeeded).toBeVisible()
  await expect(failed).toBeVisible()
  await expect(discoveredLate).toBeVisible()
  await expect(running).toHaveCount(0)
  await page.screenshot({ path: info.outputPath("background-shell-outcomes.png"), animations: "disabled" })
  expect(f.executions).toEqual(["synthetic-run-1"])
  expect(f.observation.pageErrors).toEqual([])
})

test("completed answers survive compression, stale history, follow-ups, session switch and canonical reload", async ({ page }, info) => {
  test.setTimeout(100_000)
  const f = await prepare(page)
  const transcript = page.locator("[data-message-list-content]").first()
  const send = async (index: number) => {
    const composer = page.getByRole("textbox", { name: "消息", exact: true })
    await composer.fill(prompts[index])
    await page.getByRole("button", { name: "发送消息", exact: true }).click()
    await expect.poll(() => f.executions.length).toBe(index + 1)
    await expect.poll(() => f.subscriptions).toBeGreaterThanOrEqual(index + 1)
    f.emit({ type: "execution_started", run_id: f.executions[index], started_at: at })
  }
  const finish = async (index: number) => {
    f.emit({ type: "token", content: answers[index] })
    await expectAnswers(page, answers.slice(0, index + 1))
    f.complete()
    await expect(page.getByRole("button", { name: "发送消息", exact: true })).toBeVisible({ timeout: 15_000 })
    await expectAnswers(page, answers.slice(0, index + 1))
  }

  await send(0)
  await finish(0)
  await send(1)
  f.emit({ type: "context_compression_status", phase: "before_execute", status: "started" })
  await expect(page.getByTestId("context-compression-notice").getByRole("status")).toHaveText("正在压缩较早消息。")
  await expect(transcript.locator("[data-process-shimmer]")).toHaveCount(0)
  f.emit({ type: "context_compression_status", phase: "before_execute", status: "completed" })
  f.emit({ type: "context_summarized", summary: "Synthetic model-only summary", messages_summarized: 2, tokens_saved: 1000,
    usage_before_percent: 90, usage_after_percent: 40, trigger_type: "synthetic-only" })
  await expectAnswers(page, answers.slice(0, 1))
  f.holdNextHistory()
  f.emit({ type: "session_history_committed", session_id: primary })
  await expect.poll(() => f.delayedHistoryRequests).toBe(1)
  await finish(1)
  await send(2)
  await finish(2)
  expect(f.heldSnapshot.map(({ id }) => id)).toEqual(["user-1", "user-2"])
  f.releaseHistory()
  await expect.poll(() => f.releasedHistoryResponses).toBe(1)
  // Give the delivered old response and the resulting render an opportunity
  // to run before checking that the newer transcript still wins.
  await transcript.evaluate((element) => new Promise<void>((resolve) => {
    const browser = element.ownerDocument.defaultView!
    browser.requestAnimationFrame(() => browser.requestAnimationFrame(() => resolve()))
  }))
  await expectAnswers(page, answers)
  await page.screenshot({ path: info.outputPath("before-session-switch.png"), animations: "disabled" })

  await revealSidebar(page)
  await page.locator(`[data-sidebar-session="${other}"]`).getByRole("button", { name: "Synthetic lifecycle B", exact: true }).click()
  await expect(page.getByRole("banner")).toContainText("Synthetic lifecycle B")
  await expect(page.getByText(otherAnswer, { exact: true })).toHaveCount(1)
  await expectAnswers(page, [])
  await revealSidebar(page)
  await page.locator(`[data-sidebar-session="${primary}"]`).getByRole("button", { name: "Synthetic lifecycle A", exact: true }).click()
  await expect(page.getByRole("banner")).toContainText("Synthetic lifecycle A")
  await expectAnswers(page, answers)
  await expect(page.getByText(otherAnswer, { exact: true })).toHaveCount(0)
  await page.screenshot({ path: info.outputPath("after-session-switch.png"), animations: "disabled" })

  f.publishCanonical()
  await expect.poll(() => f.channels.has("feed")).toBe(true)
  f.notifyCanonical()
  for (let index = 0; index < answers.length; index++) {
    await expect(transcript.locator(`[data-message-row="answer-${index + 1}"]`)).toContainText(answers[index])
  }
  await expectAnswers(page, answers)
  await expect(transcript.locator('[data-message-row^="completed-answer-handoff-"]')).toHaveCount(0)
  const beforeReload = await transcript.locator('[data-message-role="assistant"]').allTextContents()
  await page.screenshot({ path: info.outputPath("canonical-before-reload.png"), animations: "disabled" })
  await page.reload()
  await expect(page.getByRole("banner")).toContainText("Synthetic lifecycle A")
  await expectAnswers(page, answers)
  await expect.poll(() => transcript.locator('[data-message-role="assistant"]').allTextContents()).toEqual(beforeReload)
  await expect(transcript.locator('[data-message-row^="completed-answer-handoff-"]')).toHaveCount(0)
  await page.screenshot({ path: info.outputPath("canonical-after-reload.png"), animations: "disabled" })

  expect(f.executions).toEqual(["synthetic-run-1", "synthetic-run-2", "synthetic-run-3"])
  expect(f.writes.filter(({ path }) => path === "/api/v1/chat")).toHaveLength(3)
  expect(f.writes.filter(({ path }) => path !== "/api/v1/chat")).toEqual([])
  expect(f.observation.pageErrors).toEqual([])
  expect(f.observation.consoleErrors).toEqual([])
  expect(f.observation.failedRequests).toEqual([])
  expect(f.observation.errorResponses).toEqual([])
})


test("canonical assistant parts replace the handoff and survive initial history loading", async ({ page }, info) => {
  const f = await prepare(page)
  const attachmentPath = `/api/v1/sessions/${primary}/attachments/reply.png`
  const pixel = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64")
  await page.route(`**${attachmentPath}`, (route) => route.fulfill({ body: pixel, contentType: "image/png" }))
  await page.getByRole("textbox", { name: "消息", exact: true }).fill(prompts[0])
  const send = page.getByRole("button", { name: "发送消息", exact: true })
  await send.click()
  await expect.poll(() => f.executions.length).toBe(1)
  await expect.poll(() => f.channels.has(`agent.${primary}`)).toBe(true)
  f.emit({ type: "execution_started", run_id: f.executions[0], started_at: at })
  f.emit({ type: "token", content: answers[0] })
  await expectAnswers(page, answers.slice(0, 1))
  f.complete()
  await expect(send).toBeVisible({ timeout: 15_000 })
  await expectAnswers(page, answers.slice(0, 1))
  await revealSidebar(page)
  await page.getByRole("button", { name: "Synthetic lifecycle B", exact: true }).click()
  await expect(page.getByRole("banner")).toContainText("Synthetic lifecycle B")
  await revealSidebar(page)
  await page.getByRole("button", { name: "Synthetic lifecycle A", exact: true }).click()
  await expect(page.getByRole("banner")).toContainText("Synthetic lifecycle A")
  const transcript = page.locator("[data-message-list-content]").first()
  const handoff = transcript.locator('[data-message-row^="completed-answer-handoff-"]')
  await expect(handoff).toHaveCount(1)
  f.persistResponse(
    { ...item("canonical-parts-text", "assistant", ""), phase: "final_answer",
      content_parts: [{ type: "text", text: answers[0] }] },
    { ...item("canonical-parts-image", "assistant", ""), phase: "final_answer",
      content_parts: [{ type: "image_url", image_url: { url: `bamboo-attachment://${primary}/reply.png` } }] },
    { ...item("canonical-duplicated-text", "assistant", answers[1]), phase: "final_answer",
      content_parts: [{ type: "text", text: answers[1] }] },
  )
  await expect.poll(() => f.channels.has("feed")).toBe(true)
  f.notifyCanonical("canonical-duplicated-text")

  const assertCanonical = async () => {
    await expect(transcript.locator('[data-message-row="canonical-parts-text"] [data-message-role="assistant"]')).toHaveText(answers[0])
    const image = transcript.locator('[data-message-row="canonical-parts-image"]').getByRole("img", { name: "attachment-reply.png" })
    await expect(image).toHaveAttribute("src", `${standaloneScenario.origin}${attachmentPath}`)
    await expect(image).toBeVisible()
    await expect.poll(() => image.evaluate((element) => (element as HTMLImageElement).naturalWidth)).toBe(1)
    await expect(transcript.locator('[data-message-row="canonical-duplicated-text"] [data-message-role="assistant"]')).toHaveText(answers[1])
    await expectAnswers(page, answers.slice(0, 2))
    await expect(handoff).toHaveCount(0)
  }
  await assertCanonical()
  await page.reload()
  await assertCanonical()
  await info.attach("Canonical assistant parts after reload", { body: await page.screenshot({ animations: "disabled" }), contentType: "image/png" })
  await transcript.locator('[data-message-row="canonical-parts-image"]').getByRole("button", { name: "attachment-reply.png" }).click()
  const preview = page.getByRole("dialog").locator(`img[src$="${attachmentPath}"]`)
  await expect(preview).toBeVisible()
  expect(f.observation.pageErrors).toEqual([])
  expect(f.observation.failedRequests).toEqual([])
})

test("completed answers remain outside folded tool activity after compression and follow-up", async ({ page }, info) => {
  test.setTimeout(70_000)
  const f = await prepare(page)
  const transcript = page.locator("[data-message-list-content]").first()
  const process = transcript.locator("[data-process-activity]")
  const activities = transcript.locator("[data-turn-toggle], [data-process-activity]:not([inert] *)")
  for (let index = 0; index < 2; index++) {
    await page.getByRole("textbox", { name: "消息", exact: true }).fill(prompts[index])
    await page.getByRole("button", { name: "发送消息", exact: true }).click()
    await expect.poll(() => f.executions.length).toBe(index + 1)
    await expect.poll(() => f.subscriptions).toBeGreaterThanOrEqual(index + 1)
    if (index === 1) {
      f.emit({ type: "context_compression_status", phase: "before_execute", status: "started" })
      await expect(page.getByTestId("context-compression-notice").getByRole("status")).toHaveText("正在压缩较早消息。")
      await expect(transcript.locator("[data-process-shimmer]")).toHaveCount(0)
      f.emit({ type: "context_compression_status", phase: "before_execute", status: "completed" })
      f.emit({ type: "context_summarized", summary: "Synthetic model-only summary", messages_summarized: 2,
        tokens_saved: 1000, usage_before_percent: 90, usage_after_percent: 40, trigger_type: "synthetic-only" })
      await expectAnswers(page, answers.slice(0, 1))
    }
    f.emit({ type: "tool_start", tool_call_id: `tool-${index + 1}`, tool_name: "Read",
      arguments: { file_path: "/synthetic/example.txt" } })
    await expect(activities).toHaveCount(index + 1)
    await expect(process.last().locator("[data-process-toggle]")).toHaveAttribute("aria-expanded", "false")
    f.emit({ type: "tool_complete", tool_call_id: `tool-${index + 1}`, result: { success: true, result: "Synthetic tool result" } })
    f.emit({ type: "token", content: answers[index] })
    await expectAnswers(page, answers.slice(0, index + 1))
    f.persistTool(index + 1)
    f.complete()
    await expect(page.getByRole("button", { name: "发送消息", exact: true })).toBeVisible({ timeout: 15_000 })
    await expect(activities).toHaveCount(index + 1)
    await expectAnswers(page, answers.slice(0, index + 1))
    for (const toggle of await process.locator("[data-process-toggle]").all()) await expect(toggle).toHaveAttribute("aria-expanded", "false")
  }
  await page.screenshot({ path: info.outputPath("folded-activity-before-canonical.png"), animations: "disabled" })
  f.publishCanonicalWithTools()
  await expect.poll(() => f.channels.has("feed")).toBe(true)
  f.notifyCanonical("answer-2")
  await expect(transcript.locator('[data-message-row="answer-1"]')).toContainText(answers[0])
  await expect(transcript.locator('[data-message-row="answer-2"]')).toContainText(answers[1])
  const turns = transcript.locator("[data-turn-toggle]")
  await expect(turns).toHaveCount(2)
  await expect(process).toHaveCount(0)
  await expectAnswers(page, answers.slice(0, 2))
  await expect(transcript.locator('[data-message-row^="completed-answer-handoff-"]')).toHaveCount(0)
  for (const toggle of await turns.all()) await expect(toggle).toHaveAttribute("aria-expanded", "false")
  await page.screenshot({ path: info.outputPath("folded-activity-after-canonical.png"), animations: "disabled" })
  expect(f.writes.filter(({ path }) => path === "/api/v1/chat")).toHaveLength(2)
  expect(f.writes.filter(({ path }) => path !== "/api/v1/chat")).toEqual([])
  expect(f.observation.pageErrors).toEqual([])
  expect(f.observation.consoleErrors).toEqual([])
  expect(f.observation.failedRequests).toEqual([])
  expect(f.observation.errorResponses).toEqual([])
})

test("returning to an idle chat reads its queue once until execution starts", async ({ page }) => {
  const f = await prepare(page)
  f.persistResponse(item("cached", "assistant", "Previously loaded answer."))
  f.notifyCanonical("cached")
  const transcript = page.locator("[data-chat-body] [data-history-viewport]")
  await expect(transcript.getByText("Previously loaded answer.", { exact: true })).toBeVisible()
  await revealSidebar(page)
  await page.locator(`[data-sidebar-session="${other}"]`).getByRole("button", { name: "Synthetic lifecycle B", exact: true }).click()
  await expect(transcript.getByText(otherAnswer, { exact: true })).toBeVisible()

  f.persistResponse(item("fresh", "assistant", "Updated while away."))
  f.holdNextHistory()
  const firstQueueResponse = gate()
  let reads = 0
  await page.route(`**/api/v1/sessions/${primary}/guidance`, async (route) => {
    if (route.request().method() !== "GET") return route.fallback()
    reads += 1
    // Keep the first poll outstanding so its regular interval cannot elapse.
    await firstQueueResponse.promise
    return route.fulfill({ json: { messages: [] } })
  })
  try {
    await revealSidebar(page)
    await page.locator(`[data-sidebar-session="${primary}"]`).getByRole("button", { name: "Synthetic lifecycle A", exact: true }).click()
    await expect.poll(() => f.delayedHistoryRequests).toBe(1)
    await expect(transcript.getByText("Previously loaded answer.", { exact: true })).toBeVisible()
    await expect.poll(() => reads).toBeGreaterThan(0)
    f.releaseHistory()
    await expect(transcript.getByText("Updated while away.", { exact: true })).toBeVisible()
    expect(reads).toBe(1)

    await page.getByRole("textbox", { name: "消息", exact: true }).fill(prompts[0])
    await page.getByRole("button", { name: "发送消息", exact: true }).click()
    await expect.poll(() => f.executions.length).toBe(1)
    await expect.poll(() => reads).toBe(2)
  } finally {
    f.releaseHistory()
    firstQueueResponse.release()
  }
})

test("a saved answer gains and clears its output limit notice without changing the text", async ({ page }, info) => {
  const f = await prepare(page)
  const answer = item("limit-answer", "assistant", "A saved answer.")
  f.persistResponse(answer)
  f.notifyCanonical(answer.id)
  const row = page.locator('[data-message-row="limit-answer"]')
  await expect(row).toContainText("A saved answer.")
  const notice = row.getByText(/回答已达到输出上限/)
  await expect(notice).toHaveCount(0)

  f.persistResponse({ ...answer, metadata: { output_truncated: true } })
  f.notifyCanonical(answer.id)
  await expect(notice).toBeVisible()
  await info.attach("Saved output limit notice", { body: await row.screenshot(), contentType: "image/png" })
  f.persistResponse(answer)
  f.notifyCanonical(answer.id)
  await expect(notice).toHaveCount(0)
  await expect(row).toContainText("A saved answer.")
})
