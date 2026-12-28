import { readFile } from "node:fs/promises"
import { createHash } from "node:crypto"
import { expect, test, type Locator, type Page, type TestInfo, type WebSocketRoute } from "@playwright/test"
import { uiEnUs } from "../src/shared/i18n/resources/ui-en-US.js"
import { uiZhCn } from "../src/shared/i18n/resources/ui-zh-CN.js"
import type { TaskList } from "../src/services/chat/AgentService.js"
import { actorSnapshotFixture } from "../src/test/fixtures/actorSnapshot.js"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"

const primary = "all-surface-session"
const background = "compression-background-a"
const comparison = "compression-comparison-b"
const at = "2026-10-21T00:00:00Z"
const privateDetail = "synthetic-private-diagnostic-never-render"
type CopyKey = keyof typeof uiEnUs

function session(id: string, title: string, running: boolean) {
  return {
    id, title, title_version: 1, kind: "root", root_session_id: id, parent_session_id: null,
    spawn_depth: 0, pinned: false, created_at: at, updated_at: at, last_activity_at: at,
    model: "fixture-model", model_ref: { provider: "fixture-provider", model: "fixture-model" },
    message_count: 1, subagent_count: 0, is_running: running,
    last_run_status: running ? "running" : "completed", has_pending_question: false,
    permission_mode: "default", bypass_permissions: false, root_orchestration_only: false,
    thinking_mode: "standard", root_mode_transition_epoch: 0, root_mode_birth_token: "a".repeat(64),
  }
}

async function prepare(page: Page, info: TestInfo, { multipleSessions = false, running = true, tasks, compactionStatus, history = false, originalMessage }: {
  originalMessage?: string
  history?: boolean
  compactionStatus?: () => Promise<object>
  multipleSessions?: boolean
  running?: boolean
  tasks?: ReadonlyMap<string, TaskList>
} = {}) {
  const phone = info.project.name === "phone-chromium"
  const locale = phone ? "zh-CN" : "en-US"
  const theme = phone ? "dark" : "light"
  await page.emulateMedia({ colorScheme: theme })
  await page.addInitScript(({ locale, theme }) => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", locale)
    localStorage.setItem("copilot_ui_theme_v1", theme)
    localStorage.setItem("lotus_next_last_session", "all-surface-session")
  }, { locale, theme })
  const observation = await installArtifactRuntime(page, standaloneScenario, [], { bootstrapRequestState: "local_bypass" })
  const sessions = multipleSessions ? [
    session(primary, "Compression main", false),
    session(background, "Background compression A", true),
    session(comparison, "Idle comparison B", false),
  ] : [session(primary, "Synthetic context feedback", running)]
  const requests: { method: string; path: string }[] = []
  const clientFrames: Record<string, unknown>[] = []
  const events: { sessionId: string; event: object }[] = []
  const protocolErrors: string[] = []
  const channels = new Set<string>()
  const sequence = new Map<string, number>()
  let feedSequence = 0
  let socket: WebSocketRoute | undefined
  await page.routeWebSocket(/.*/, (ws) => {
    socket = ws
    let welcomed = false
    ws.onMessage((raw) => {
      const frame = JSON.parse(String(raw)) as Record<string, unknown>
      clientFrames.push(frame)
      if (frame.type === "hello") {
        expect(frame).toEqual({ type: "hello" })
        welcomed = true
        ws.send(JSON.stringify({ type: "welcome" }))
      }
      if (frame.type === "ping") ws.send(JSON.stringify({ type: "pong" }))
      if (frame.type === "subscribe" && typeof frame.ch === "string") {
        if (!welcomed) protocolErrors.push("subscribe before welcome")
        channels.add(frame.ch)
      }
      if (frame.type === "unsubscribe" && typeof frame.ch === "string") channels.delete(frame.ch)
      if (frame.type === "stop") {
        const stopped = sessions.find(({ id }) => id === frame.session_id)
        if (stopped) { stopped.is_running = false; stopped.last_run_status = "completed" }
        // Transport dispatch only: no synthetic summary-cancellation receipt.
      }
    })
  })
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname
    requests.push({ method: request.method(), path })
    if (request.method() !== "GET") {
      await route.fulfill({ status: 501, json: { error: "Unexpected write in synthetic compression fixture" } })
      return
    }
    if (compactionStatus && path === `/api/v1/sessions/${primary}/compact`) {
      return route.fulfill({ json: await compactionStatus() })
    }
    if (path === "/api/v1/sessions") {
      const selected = url.searchParams.get("kind") === "child" ? [] : sessions
      return route.fulfill({ json: {
        sessions: selected, total: selected.length, limit: 200, offset: 0,
        features: history ? ["session_compaction_history"] : compactionStatus ? ["session_compaction_status"] : undefined,
      } })
    }
    const selected = sessions.find(({ id }) => path === `/api/v1/sessions/${id}`)
    if (selected) return route.fulfill({ json: { session: selected }, headers: { ETag: '"1"' } })
    const id = sessions.find(({ id }) => [
      `/api/v1/history/${id}`, `/api/v1/task/${id}`, `/api/v1/respond/${id}/pending`, `/api/v1/actors/${id}/snapshot`,
    ].includes(path))?.id
    if (id && path === `/api/v1/history/${id}`) return route.fulfill({ json: { session_id: id, messages: [
      { id: `fixture-history-${id}`, role: "user", content: originalMessage ?? "Synthetic context feedback acceptance", created_at: at },
    ] } })
    if (id && path === `/api/v1/task/${id}`) return route.fulfill({ json: tasks?.get(id) ?? { session_id: id, items: [] } })
    if (id && path === `/api/v1/respond/${id}/pending`) return route.fulfill({ json: { has_pending_question: false } })
    if (id && path === `/api/v1/actors/${id}/snapshot`) return route.fulfill({ json: actorSnapshotFixture(id, 0) })
    return route.fallback()
  })
  await page.goto(standaloneScenario.entryUrl, { waitUntil: "domcontentloaded" })
  await expect(page.getByRole("textbox", { name: phone ? "消息" : "Messages", exact: true }).first()).toBeVisible()
  if (theme === "dark") await expect(page.locator("html")).toHaveClass(/\bdark\b/)
  else await expect(page.locator("html")).not.toHaveClass(/\bdark\b/)
  if (!multipleSessions && running) await expect.poll(() => channels.has(`agent.${primary}`)).toBe(true)
  const copy = (key: CopyKey) => phone ? uiZhCn[key] : uiEnUs[key]
  const emit = (event: object, sessionId = primary) => {
    events.push({ sessionId, event })
    const ch = `agent.${sessionId}`, seq = (sequence.get(ch) ?? 0) + 1
    sequence.set(ch, seq)
    socket!.send(JSON.stringify({ ch, seq, event }))
    return seq
  }
  const status = (value: string, sessionId = primary) => emit({ type: "context_compression_status", phase: "preflight", status: value }, sessionId)
  const budget = (percent: number, sessionId = primary) => emit({ type: "token_budget_updated", usage: {
    system_tokens: 10_000, summary_tokens: 0, window_tokens: percent * 10_000 - 10_000,
    total_tokens: percent * 10_000, max_context_tokens: 1_000_000, budget_limit: 950_000,
    truncation_occurred: false, segments_removed: 0,
  } }, sessionId)
  const summary = (sessionId = primary) => emit({
    type: "context_summarized", summary: privateDetail, messages_summarized: 12, tokens_saved: 500_000,
    usage_before_percent: 90, usage_after_percent: 40, trigger_type: "synthetic-only",
  }, sessionId)
  const emitChange = async (event: object, sessionId = primary) => {
    await expect.poll(() => channels.has("feed")).toBe(true)
    const seq = ++feedSequence
    socket!.send(JSON.stringify({ ch: "feed", seq, event: {
      seq, ts: at, session_id: sessionId, event,
    } }))
    // A real consumer cursor proves this later frame was applied, so all prior
    // agent frames on the ordered socket have reached the application's parser.
    await expect.poll(() => page.locator("html").evaluate((element) =>
      element.ownerDocument.defaultView!.localStorage.getItem("lotus_account_feed_cursor_v1"),
    )).toBe(String(seq))
  }
  const barrier = () => emitChange({ type: "task_list_updated", session_id: primary })
  const reconnect = async () => {
    const previousSocket = socket!
    channels.clear()
    await previousSocket.close({ code: 4000, reason: "Synthetic connection drop" })
    await expect.poll(() => socket !== previousSocket && channels.has("feed")).toBe(true)
  }
  return { page, info, phone, theme, locale, observation, requests, clientFrames, events, protocolErrors, channels, barrier,
    copy, emit, emitChange, reconnect, status, budget, summary,
    notice: page.getByTestId("context-compression-notice"),
  }
}

type Fixture = Awaited<ReturnType<typeof prepare>>

async function observeCompletionChecks(page: Page) {
  await page.addInitScript(() => {
    type AnimatedElement = {
      matches(selector: string): boolean
      closest(selector: string): unknown
      getAttribute(name: string): string | null
      setAttribute(name: string, value: string): void
    }
    const { Element: { prototype } } = globalThis as unknown as {
      Element: { prototype: { animate(this: AnimatedElement, ...args: unknown[]): unknown } }
    }
    const original = prototype.animate
    prototype.animate = function (...args) {
      if (this.matches("svg.lucide-check") && this.closest("#right-workbench")) {
        const count = Number(this.getAttribute("data-e2e-check-plays") ?? "0") + 1
        this.setAttribute("data-e2e-check-plays", String(count))
      }
      return original.apply(this, args)
    }
  })
}

test("Session DAG opens in the workbench, fits a large graph and shows live task details", async ({ page }, info) => {
  await observeCompletionChecks(page)
  const f = await prepare(page, info)
  await page.emulateMedia({ reducedMotion: "no-preference" })
  const shortcut = page.getByRole("button", { name: f.copy("session_task_dag_open"), exact: true })
  const card = page.getByRole("region", { name: f.copy("session_task_dag_title"), exact: true })
  await expect(shortcut).toHaveCount(0)
  const task = { notes: "", status: "completed", depends_on: [] }
  const items = [
    { ...task, id: "prepare", description: "Prepare the evidence" },
    { ...task, id: "review", description: "Review each component", depends_on: ["prepare"] },
    { ...task, id: "bamboo", description: "Check Bamboo source", parent_id: "review", depends_on: ["review"] },
    { ...task, id: "lotus", description: "Check Lotus source", status: "in_progress", parent_id: "review", depends_on: ["review"] },
    { ...task, id: "notes", description: "Review the notes", status: "pending", parent_id: "review" },
    { ...task, id: "config", description: "Check configuration", status: "pending", parent_id: "review", depends_on: ["review"] },
    { ...task, id: "report", description: "Combine the findings", status: "pending", depends_on: ["bamboo", "lotus"] },
    { ...task, id: "verify", description: "Verify the findings", status: "pending", depends_on: ["report"] },
    { ...task, id: "send", description: "Send the report", status: "pending", depends_on: ["verify"] },
    { ...task, id: "archive", description: "Archive the report", status: "pending", depends_on: ["send"] },
    { ...task, id: "handoff", description: "Record the handoff", status: "pending", depends_on: ["archive"] },
    { ...task, id: "close", description: "Close the review", status: "pending", depends_on: ["handoff"] },
  ]
  f.emit({ type: "task_list_updated", task_list: { session_id: primary, title: "Evidence review", items, created_at: at, updated_at: at }, version: 3 })
  await expect(shortcut).toBeVisible()
  await expect(card).toHaveCount(0)
  await shortcut.click()
  const workbench = page.locator("#right-workbench")
  const tab = workbench.getByRole("tab", { name: f.copy("session_task_dag_title"), exact: true })
  await expect(tab).toHaveAttribute("aria-selected", "true")
  await expect(card).toBeVisible()
  await expect(card.getByText(f.phone ? "已完成 3 / 12" : "3 of 12 complete", { exact: true })).toBeVisible()
  const graph = card.getByRole("region", { name: f.copy("session_task_dag_dependencies"), exact: true })
  await expect(graph.locator("path[marker-end]")).toHaveCount(11)
  await expect(graph.locator("path[data-edge-from][stroke-dasharray]")).toHaveCount(1)
  const pulse = graph.locator(".activity-pulse")
  const halo = () => pulse.evaluate(element => getComputedStyle(element, "::after").animationName)
  const flow = graph.locator("path.task-flow")
  await expect.poll(halo).toBe("activity-breathe")
  await expect(flow).toHaveCSS("animation-name", "task-flow")
  await expect(graph.locator("[data-task-lead]")).toHaveAttribute("data-task-id", "lotus")
  await expect(flow).toHaveCSS("animation-duration", await pulse.evaluate(element => getComputedStyle(element, "::after").animationDuration))
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, value: true })
    document.dispatchEvent(new Event("visibilitychange"))
  })
  await expect(flow).toHaveCSS("animation-play-state", "paused")
  await page.evaluate(() => {
    Reflect.deleteProperty(document, "hidden")
    document.dispatchEvent(new Event("visibilitychange"))
  })
  await expect(flow).toHaveCSS("animation-play-state", "running")
  await expect(flow).toHaveAttribute("d", (await graph.locator("[data-edge-to=lotus]").getAttribute("d"))!)
  await expect(flow).toHaveAttribute("pathLength", "100")
  await page.emulateMedia({ reducedMotion: "reduce" })
  await expect.poll(halo).toBe("none")
  await expect(flow).toBeHidden()
  await page.evaluate(() => { document.body.dataset.vdiSafe = "true" })
  await page.emulateMedia({ reducedMotion: "no-preference" })
  await expect.poll(halo).toBe("none")
  await expect(flow).toBeHidden()
  await page.evaluate(() => { delete document.body.dataset.vdiSafe })
  await expect.poll(halo).toBe("activity-breathe")
  await expect(flow).toBeVisible()
  const prepareNode = graph.getByRole("button", { name: /Prepare the evidence/ })
  const reviewNode = graph.getByRole("button", { name: /Review each component/ })
  const savedCheck = prepareNode.locator("svg.lucide-check")
  await expect(savedCheck).toHaveCount(1)
  expect(await savedCheck.getAttribute("data-e2e-check-plays")).toBeNull()
  const [first, second, canvas] = await Promise.all([prepareNode.boundingBox(), reviewNode.boundingBox(), graph.boundingBox()])
  expect(first!.y).toBeLessThan(second!.y)
  expect(first!.x).toBeGreaterThanOrEqual(canvas!.x)
  expect(first!.x + first!.width).toBeLessThanOrEqual(canvas!.x + canvas!.width)
  const zoom = (key: "session_task_dag_zoom_in" | "session_task_dag_zoom_out" | "session_task_dag_fit") =>
    card.getByRole("button", { name: f.copy(key), exact: true }).click()
  const nodeScale = () => prepareNode.evaluate(element => element.getBoundingClientRect().width / (element as HTMLElement).offsetWidth)
  await expect.poll(nodeScale).toBeLessThan(1)
  const initial = await nodeScale()
  expect(initial).toBeGreaterThanOrEqual(0.649)
  const connected = () => graph.evaluate(element => {
    const nodes = new Map(Array.from(element.querySelectorAll<HTMLElement>("[data-task-id]"), node =>
      [node.dataset.taskId, node.getBoundingClientRect()] as const))
    const paths = element.querySelectorAll<SVGPathElement>("path[data-edge-from]")
    return paths.length === 12 && Array.from(paths).every(path => {
      const source = nodes.get(path.dataset.edgeFrom)!
      const target = nodes.get(path.dataset.edgeTo)!
      const matrix = path.getScreenCTM()!
      const start = path.getPointAtLength(0).matrixTransform(matrix)
      const length = path.getTotalLength()
      const end = path.getPointAtLength(length)
      const marker = path.getAttribute("marker-end")
      if (marker) {
        const head = document.getElementById(marker.slice(5, -1)) as SVGMarkerElement | null
        if (head?.getAttribute("markerUnits") !== "userSpaceOnUse" || head.refX.baseVal.value !== 0 ||
          head.refY.baseVal.value !== head.viewBox.baseVal.height / 2) return false
        // The last five graph units must approach the arrow base vertically.
        const shaft = path.getPointAtLength(length - 5)
        if (Math.abs(shaft.x - end.x) > 0.05 || end.y - shaft.y < 4.9) return false
        end.y += head.markerWidth.baseVal.value
      }
      const tip = end.matrixTransform(matrix)
      return start.x >= source.left && start.x <= source.right && Math.abs(start.y - source.bottom) < 1 &&
        tip.x >= target.left && tip.x <= target.right && Math.abs(tip.y - target.top) < 4
    })
  })
  await expect.poll(connected).toBe(true)
  await zoom("session_task_dag_zoom_in")
  await expect.poll(nodeScale).toBeCloseTo(initial * 1.25, 2)
  await zoom("session_task_dag_zoom_out")
  await expect.poll(nodeScale).toBeCloseTo(initial, 2)

  if (info.project.name === "desktop-chromium") {
    const separator = page.getByRole("separator", { name: f.copy("resize_workbench"), exact: true })
    const before = (await workbench.boundingBox())!
    const handle = (await separator.boundingBox())!
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2)
    await page.mouse.down()
    await page.mouse.move(handle.x - 115, handle.y + handle.height / 2, { steps: 6 })
    await page.mouse.up()
    await expect.poll(async () => (await workbench.boundingBox())!.width).toBeGreaterThan(before.width + 95)

    await expect.poll(nodeScale).toBeCloseTo(initial, 2)
    await zoom("session_task_dag_zoom_in")
    await zoom("session_task_dag_zoom_in")
    await expect.poll(connected).toBe(true)
    const viewport = (await graph.boundingBox())!
    const beforePan = await graph.evaluate((element) => ({ x: element.scrollLeft, y: element.scrollTop }))
    expect(viewport.height).toBeGreaterThan(400)
    await page.mouse.move(viewport.x + viewport.width - 25, viewport.y + viewport.height - 25)
    await page.mouse.down()
    await page.mouse.move(viewport.x + viewport.width - 85, viewport.y + viewport.height - 135, { steps: 6 })
    await page.mouse.up()
    await expect.poll(() => graph.evaluate((element) => element.scrollLeft)).toBeGreaterThan(beforePan.x + 30)
    await expect.poll(() => graph.evaluate((element) => element.scrollTop)).toBeGreaterThan(beforePan.y + 50)

    await card.getByRole("button", { name: f.copy("session_task_dag_expand") }).click()
    const expanded = page.getByRole("dialog", { name: f.copy("workbench_c2730bc7"), exact: true })
    await expect(expanded).toBeVisible()
    await expect.poll(async () => (await expanded.boundingBox())!.width).toBe(page.viewportSize()!.width)
  }

  await zoom("session_task_dag_fit")
  await expect.poll(() => graph.evaluate((element) =>
    element.scrollWidth - element.clientWidth <= 1 && element.scrollHeight - element.clientHeight <= 1,
  )).toBe(true)
  await expect.poll(connected).toBe(true)
  await reviewNode.click()
  await expect(graph.locator('[data-edge-from="review"][opacity="1"]')).toHaveCount(4)
  await expect.poll(connected).toBe(true)
  await expect(graph.locator('[data-edge-to="report"][opacity="0.28"]')).toHaveCount(2)
  const steps = card.getByRole("list", { name: f.copy("session_task_dag_steps"), exact: true })
  await expect(steps.getByRole("listitem")).toHaveCount(4)
  const lotus = steps.getByRole("listitem").filter({ hasText: "Check Lotus source" })
  await expect(lotus).toContainText(f.copy("ticket_in_progress_5026a63b"))
  const completion = { type: "task_list_item_progress", session_id: primary, item_id: "lotus",
    status: "completed", tool_calls_count: 1, version: 4 }
  f.emit(completion)
  await expect(lotus).toContainText(f.copy("completed_f28461bb"))
  await expect(pulse).toHaveCount(0)
  await expect(flow).toHaveCount(0)
  const check = graph.getByRole("button", { name: /Check Lotus source/ }).locator("svg.lucide-check")
  await expect(check).toHaveAttribute("data-e2e-check-plays", "1")
  await f.emitChange(completion)
  await expect(check).toHaveAttribute("data-e2e-check-plays", "1")
  await expect(card.getByText(f.phone ? "已完成 4 / 12" : "4 of 12 complete", { exact: true })).toBeVisible()
  await zoom("session_task_dag_fit")
  await capture(f, "session-task-dag")
  if (info.project.name === "desktop-chromium") {
    await card.getByRole("button", { name: f.copy("session_task_dag_restore") }).click()
    await expect(workbench).not.toHaveAttribute("aria-modal", "true")
    await expect(steps).toBeVisible()
    await capture(f, "session-task-dag-docked")
  }
  await card.getByRole("button", { name: f.copy("project_work_close_details"), exact: true }).focus()
  await page.keyboard.press("Enter")
  await expect(reviewNode).toBeFocused()
  await expect(steps).toHaveCount(0)

  // The picker locates a branch even when a distant card is too small to read.
  const finder = card.getByRole("button", { name: f.copy("task_map_find") })
  await finder.click()
  await page.getByRole("menuitem", { name: /Check Lotus source/ }).click()
  await expect(graph.locator("[data-task-id]")).toHaveCount(3)
  await expect(graph.locator("[data-task-id=lotus]")).toHaveAttribute("aria-expanded", "true")
  await expect(graph.locator("[data-edge-from=review][data-edge-to=lotus]")).toHaveCount(1)
  await expect(graph.locator("[data-edge-from=lotus][data-edge-to=report]")).toHaveCount(1)
  // A refreshed conversation record must keep the same task and view selected.
  const branchScale = () => reviewNode.evaluate(node => node.getBoundingClientRect().width / (node as HTMLElement).offsetWidth)
  await zoom("session_task_dag_zoom_in")
  await expect.poll(branchScale).toBeGreaterThan(1)
  const title = "Updated evidence review"
  await f.emitChange({ type: "session_title_updated", session_id: primary, title, title_version: 2 })
  await expect(page.locator("h1[data-session-title]")).toHaveText(title)
  expect(await branchScale()).toBeGreaterThan(1)
  await expect(graph.locator("[data-task-id=lotus]")).toHaveAttribute("aria-expanded", "true")
  await expect(graph.locator("[data-task-id]")).toHaveCount(3)
  const back = card.getByRole("button", { name: f.copy("task_map_all") })
  await back.click()
  await expect.poll(connected).toBe(true)
  await card.getByRole("button", { name: f.copy("task_map_focus") }).click()
  await reviewNode.click()
  await expect(graph.locator("[data-task-id]")).toHaveCount(6)
  await expect(graph.locator("[data-edge-from=review]")).toHaveCount(4)
  await back.focus()
  await page.keyboard.press("Escape")
  await expect.poll(connected).toBe(true)
  await expect(steps).toBeVisible()
  await card.getByRole("button", { name: f.copy("task_map_focus") }).click()
  await f.emitChange({ type: "task_list_updated", version: 5,
    task_list: { session_id: primary, title: "New plan", items: items.slice(-2), created_at: at, updated_at: at } })
  await expect(graph.locator("[data-task-id]")).toHaveCount(2)
  await expect(back).toHaveCount(0)
  await expect(steps).toHaveCount(0)
  await verifyIsolation(f)
})

test("Session DAG keeps task states current on the idle feed and after reconnect with reduced motion", async ({ page }, info) => {
  await observeCompletionChecks(page)
  const f = await prepare(page, info, { running: false })
  await page.emulateMedia({ reducedMotion: "reduce" })
  const card = page.getByRole("region", { name: f.copy("session_task_dag_title"), exact: true })
  const shortcut = page.getByRole("button", { name: f.copy("session_task_dag_open"), exact: true })
  await expect(shortcut).toHaveCount(0)
  await page.getByRole("button", { name: f.copy("open_side_panel_732ea38b"), exact: true }).click()
  await page.getByRole("button", { name: `${f.copy("session_task_dag_title")} ${f.copy("session_task_dag_description")}`, exact: true }).click()
  await expect(card.getByText(f.copy("session_task_dag_empty"))).toBeVisible()

  const task = { id: "review", description: "Review the saved evidence", status: "pending", notes: "", depends_on: [] }
  const saved = { session_id: primary, title: "Remote plan", items: [task], created_at: at, updated_at: at }
  await f.emitChange({ type: "task_list_updated", task_list: saved, version: 5 })
  const review = card.getByRole("button", { name: /Review the saved evidence/ })
  await expect(review).toContainText(f.copy("session_task_dag_pending"))
  const completed = f.phone ? "已完成 1 / 1" : "1 of 1 complete"
  const progress = { type: "task_list_item_progress", session_id: primary, item_id: task.id, tool_calls_count: 1 }
  const reviewCheck = review.locator("svg.lucide-check")
  await f.emitChange({ ...progress, status: "in_progress", version: 6 })
  await expect(review).toContainText(f.copy("ticket_in_progress_5026a63b"))
  expect(await review.locator(".activity-pulse").evaluate(dot => getComputedStyle(dot, "::after").animationName)).toBe("none")
  await f.emitChange({ ...progress, status: "blocked", version: 7 })
  await f.emitChange({ ...progress, status: "completed", version: 6 })
  await expect(review).toContainText(f.copy("session_task_dag_blocked"))
  await expect(review.locator(".activity-pulse")).toHaveCount(0)
  await expect(reviewCheck).toHaveCount(0)
  await f.emitChange({ ...progress, status: "completed", version: 8 })
  await expect(review).toContainText(f.copy("completed_f28461bb"))
  await expect(reviewCheck).toHaveCount(1)
  expect(await reviewCheck.getAttribute("data-e2e-check-plays")).toBeNull()
  await f.emitChange({ type: "task_list_updated", task_list: saved, version: 4 })
  await f.emitChange({ ...progress, status: "in_progress", version: 5 })
  await expect(card.getByText(completed, { exact: true })).toBeVisible()

  const followUp = { ...task, id: "follow-up", description: "Follow up on the evidence", status: "blocked", depends_on: [task.id] }
  await page.route(`**/api/v1/task/${primary}`, (route) => route.fulfill({
    json: { ...saved, items: [{ ...task, status: "completed" }, followUp], version: 9 },
  }))
  await f.reconnect()
  await expect(card.getByRole("button", { name: /Follow up on the evidence/ }))
    .toContainText(f.copy("session_task_dag_blocked"))
  await expect(card.getByText(f.phone ? "已完成 1 / 2" : "1 of 2 complete", { exact: true })).toBeVisible()
  expect(f.clientFrames).not.toContainEqual(expect.objectContaining({ type: "subscribe", ch: `agent.${primary}` }))
  await verifyIsolation(f)
})

test("only the visible Session hydrates its task shortcut after navigation and Settings", async ({ page }, info) => {
  const saved: TaskList = { session_id: primary, title: "Review plan", created_at: at, updated_at: at,
    items: [{ id: "review", description: "Review the visible session", status: "in_progress", depends_on: [], notes: "" }] }
  const f = await prepare(page, info, { multipleSessions: true, tasks: new Map([[primary, saved]]) })
  const shortcut = page.getByRole("button", { name: f.copy("session_task_dag_open"), exact: true })
  const dag = page.locator("#right-workbench").getByRole("region", { name: f.copy("session_task_dag_title"), exact: true })
  const requests = () => f.requests.filter(({ method, path }) => method === "GET" && path.startsWith("/api/v1/task/"))
    .map(({ path }) => path.split("/").at(-1))
  const select = async (title: string) => {
    if (f.phone) await page.getByRole("banner").getByRole("button", { name: f.copy("menu_4ce4cafd"), exact: true }).click()
    await page.getByRole("button", { name: title, exact: true }).click()
    await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible()
  }
  await expect(shortcut).toBeVisible()
  await expect.poll(requests).toEqual([primary])
  await expect(dag).toHaveCount(0)
  await shortcut.click()
  await expect(dag.getByRole("button", { name: /Review the visible session/ })).toBeVisible()
  await page.locator("#right-workbench").getByRole("button", { name: f.copy("collapse_workbench_739b282d"), exact: true }).click()
  await expect(dag).toHaveCount(0)

  await select("Idle comparison B")
  await expect(shortcut).toHaveCount(0)
  await expect.poll(requests).toEqual([primary, comparison])
  await select("Compression main")
  await expect(shortcut).toBeVisible()
  await expect.poll(requests).toEqual([primary, comparison, primary])

  await page.keyboard.press("Control+k")
  const search = page.getByPlaceholder(f.copy("search_sessions_or_actions_b2a0f9e8"), { exact: true })
  const settingsTitle = f.copy("system_settings_68ea5dd4")
  await search.fill(settingsTitle)
  await search.press("Enter")
  const settings = page.getByRole("main", { name: settingsTitle, exact: true })
  await expect(settings).toBeVisible()
  await expect(shortcut).toHaveCount(0)
  await f.emitChange({ type: "session_history_committed", session_id: primary })
  expect(requests()).toEqual([primary, comparison, primary])
  await settings.getByRole("button", { name: f.copy("back_to_chat_5b8ac6b1"), exact: true }).click()
  await expect(shortcut).toBeVisible()
  await expect.poll(requests).toEqual([primary, comparison, primary, primary])
  await verifyIsolation(f)
})

test("Inspector keeps a saved Task status when an older live update arrives", async ({ page }, info) => {
  test.skip(info.project.name === "phone-chromium", "Exercises the desktop workbench Inspector")
  const f = await prepare(page, info)
  const task = { id: "verify", description: "Verify source evidence", status: "completed", depends_on: [], notes: "" }
  await page.route(`**/api/v1/task/${primary}`, (route) => route.fulfill({ json: {
    session_id: primary, title: "Saved plan", items: [task], version: 48,
    created_at: at, updated_at: at, progress: { completed: 1, total: 1, percentage: 100 },
  } }))
  await page.getByRole("button", { name: "Open side panel", exact: true }).click()
  await page.getByRole("button", { name: "Inspector View current session", exact: true }).click()
  await expect(page.locator("[data-inspector-tasks]")).toHaveAttribute("aria-expanded", "true")
  const item = page.getByRole("tabpanel", { name: "Inspector", exact: true })
    .getByRole("listitem").filter({ hasText: task.description })
  await expect(item).toHaveText(/^✓\s*Verify source evidence$/)
  await expect.poll(() => f.channels.has(`agent.${primary}`)).toBe(true)

  const progress = (version: number) => f.emit({
    type: "task_list_item_progress", session_id: primary, item_id: task.id,
    status: "in_progress", tool_calls_count: 2, version,
  })
  progress(47)
  await f.barrier()
  await expect(item).toHaveText(/^✓\s*Verify source evidence$/)
  await capture(f, "inspector-rejected-stale-task-progress")

  progress(49)
  await expect(item).toContainText(task.description)
  await expect(item.getByRole("img", { name: "In progress", exact: true })).toHaveClass(/activity-pulse/)
  await verifyIsolation(f)
})

test("Inspector distinguishes an earlier evaluation from live Task progress", async ({ page }, info) => {
  test.skip(info.project.name === "phone-chromium", "Exercises the desktop workbench Inspector")
  const task: TaskList["items"][number] = {
    id: "verify", description: "Verify source evidence", status: "in_progress", depends_on: [], notes: "",
  }
  const initial: TaskList = {
    session_id: primary, title: "Evidence review", items: [task],
    version: 48, created_at: at, updated_at: at,
  }
  const f = await prepare(page, info, { tasks: new Map([[primary, initial]]) })
  await page.getByRole("button", { name: "Open side panel", exact: true }).click()
  await page.getByRole("button", { name: "Inspector View current session", exact: true }).click()
  const panel = page.getByRole("tabpanel", { name: "Inspector", exact: true })
  await expect(page.locator("[data-inspector-tasks]")).toHaveAttribute("aria-expanded", "true")
  const item = panel.getByRole("listitem").filter({ hasText: task.description })
  await expect(item.getByRole("img", { name: "In progress", exact: true })).toBeVisible()

  const complete = (reasoning: string, generation?: number) => f.emit({
    type: "task_evaluation_completed", session_id: primary, updates_count: 1, generation, reasoning,
  })
  const updateTask = (version: number, status: typeof task.status) => f.emitChange({
    type: "task_list_updated", version, task_list: { ...initial, version, items: [{ ...task, status }] },
  })
  const lastEvaluation = panel.getByRole("heading", { name: "Last task evaluation", exact: true })
  const earlierHeading = panel.getByRole("heading", { name: "Evaluation based on earlier task state", exact: true })
  const earlierReason = "Applied 1 task update(s): verify -> blocked"
  complete(earlierReason, 48)
  await expect(lastEvaluation).toBeVisible()
  await expect(panel.getByText(earlierReason, { exact: true })).toBeVisible()

  // The Host emits the evaluation against v48 before publishing its applied v49 result.
  await updateTask(49, "blocked")
  await expect(item.getByRole("img", { name: "Blocked", exact: true })).toBeVisible()
  await expect(earlierHeading).toBeVisible()
  await expect(panel.getByText(earlierReason, { exact: true })).toBeVisible()

  await updateTask(50, "in_progress")
  await expect(item).toContainText(task.description)
  await expect(item.locator(".activity-pulse")).toBeVisible()
  await expect(item.getByRole("img", { name: "In progress", exact: true })).toBeVisible()
  await expect(earlierHeading).toBeVisible()
  await expect(panel.getByText(earlierReason, { exact: true })).toBeVisible()
  await capture(f, "inspector-earlier-task-evaluation")

  f.emit({ type: "task_evaluation_started", session_id: primary, items_count: 1, generation: 50 })
  complete(earlierReason, 48)
  await f.barrier()
  await expect(panel.getByText(f.copy("evaluating_task_progress_602a2eb0"), { exact: true })).toBeVisible()
  await expect(panel.getByText(earlierReason, { exact: true })).toHaveCount(0)

  const currentReason = "Applied 1 task update(s): verify -> in_progress"
  complete(currentReason, 50)
  await expect(lastEvaluation).toBeVisible()
  await expect(panel.getByText(currentReason, { exact: true })).toBeVisible()
  await expect(earlierHeading).toHaveCount(0)

  await f.emitChange({
    type: "task_list_item_progress", session_id: primary, item_id: task.id, status: "completed",
    tool_calls_count: 1, version: 51,
  })
  await expect(item).toHaveText(/^✓\s*Verify source evidence$/)
  await expect(earlierHeading).toBeVisible()
  await expect(panel.getByText(currentReason, { exact: true })).toBeVisible()

  complete("Received feedback from an older Host")
  await expect(lastEvaluation).toBeVisible()
  await expect(panel.getByText("Received feedback from an older Host", { exact: true })).toBeVisible()
  await expect(item).toHaveText(/^✓\s*Verify source evidence$/)
  await verifyIsolation(f)
})

test("Inspector recovers a committed Task plan when live progress overtakes the read", async ({ page }, info) => {
  test.skip(info.project.name === "phone-chromium", "Exercises the desktop workbench Inspector")
  const f = await prepare(page, info)
  const read = { id: "read", description: "Read the source", status: "pending", depends_on: [], notes: "" }
  const report = { ...read, id: "report", description: "Record the new evidence" }
  const baseline = { session_id: primary, title: "Saved plan", items: [read], created_at: at, updated_at: at }
  const committed = { ...baseline, items: [{ ...read, status: "completed" }, report], version: 3 }
  f.emit({ type: "task_list_updated", task_list: baseline, version: 2 })
  await f.barrier()

  let release!: () => void
  const firstReply = new Promise<void>((resolve) => { release = resolve })
  let requests = 0
  await page.route(`**/api/v1/task/${primary}`, async (route) => {
    requests += 1
    if (requests === 1) await firstReply
    await route.fulfill({ json: committed })
  })
  await page.getByRole("button", { name: "Open side panel", exact: true }).click()
  await page.getByRole("button", { name: "Inspector View current session", exact: true }).click()
  const panel = page.getByRole("tabpanel", { name: "Inspector", exact: true })
  await expect(page.locator("[data-inspector-tasks]")).toHaveAttribute("aria-expanded", "true")
  const reading = panel.getByRole("listitem").filter({ hasText: read.description })
  await expect.poll(() => requests).toBe(1)
  f.emit({
    type: "task_list_item_progress", session_id: primary, item_id: read.id,
    status: "in_progress", tool_calls_count: 2, version: 4,
  })
  await expect(reading).toContainText(read.description)
  await expect(reading.getByRole("img", { name: "In progress", exact: true })).toHaveClass(/activity-pulse/)
  await expect(panel.getByText(report.description, { exact: true })).toHaveCount(0)
  release()

  await expect(panel.getByText(report.description, { exact: true })).toBeVisible()
  await expect(reading).toHaveText(/^✓\s*Read the source$/)
  await expect(reading.locator(".activity-pulse")).toHaveCount(0)
  expect(requests).toBe(2)
  await capture(f, "inspector-recovered-missed-committed-plan")
  await verifyIsolation(f)
})

async function expectUsage(f: Fixture, percent: number, within: Page | Locator = f.page) {
  const usage = within.getByRole("button", { name: f.phone ? "上下文用量" : "Context usage", exact: true })
  await expect(usage).toHaveAttribute("title", new RegExp(`\\(${percent}%\\)`))
  return usage
}
async function capture(f: Fixture, name: string) {
  await expect(f.page.locator("body")).not.toContainText(privateDetail)
  await expect.poll(() => f.page.evaluate(() => {
    const viewport = globalThis as unknown as { document: { documentElement: { scrollWidth: number } }; innerWidth: number }
    return viewport.document.documentElement.scrollWidth <= viewport.innerWidth
  })).toBe(true)
  const screenshot = f.info.outputPath(`${name}.png`)
  const bytes = await f.page.screenshot({ path: screenshot, animations: "disabled" })
  await f.info.attach(name, { path: screenshot, contentType: "image/png" })
  await f.info.attach(`${name}-metadata`, { contentType: "application/json", body: JSON.stringify({
    name, fixture: "Built production app; fully intercepted synthetic HTTP and WebSocket events",
    source: JSON.parse(await readFile("dist/lotus-next-manifest.json", "utf8")),
    viewport: f.page.viewportSize(), theme: f.theme, locale: f.locale, mock: true, real_provider_execution: false,
    screenshot_sha256: createHash("sha256").update(bytes).digest("hex"),
  }) })
}
async function verifyIsolation(f: Fixture) {
  expect(f.requests.filter(({ method }) => method !== "GET")).toEqual([])
  expect(f.clientFrames.filter(({ type }) => type === "execute" || type === "chat")).toEqual([])
  expect(f.protocolErrors).toEqual([])
  expect(f.observation.pageErrors).toEqual([])
  expect(f.observation.consoleErrors).toEqual([])
  expect(f.observation.failedRequests).toEqual([])
  expect(f.observation.errorResponses).toEqual([])
  await f.info.attach("synthetic-events-and-network", { contentType: "application/json", body: JSON.stringify({
    requests: f.requests, staticRequests: f.observation.staticUrls, clientFrames: f.clientFrames, events: f.events,
    pageErrors: f.observation.pageErrors, consoleErrors: f.observation.consoleErrors, protocolErrors: f.protocolErrors,
    transport_cross_run_attribution: "unsupported: producer events have no required run/attempt identity",
  }, null, 2) })
}

test("pre-start failure and deferral remain visible without a summary animation", async ({ page }, info) => {
  const f = await prepare(page, info)
  const usage = page.getByRole("button", { name: f.copy("context_usage_06d7b2e3"), exact: true })
  await expect(usage).toHaveCount(0)
  await expect(f.notice).toHaveCount(0)
  f.status(`failed_candidate_plan:${privateDetail}`)
  await expect(f.notice).toHaveText(f.copy("context_compression_notice_failed_candidate"))
  await expect(f.notice.locator(".lucide-loader-circle")).toHaveCount(0)
  const answer = "Synthetic answer continues."
  f.emit({ type: "token", content: answer })
  await expect(page.locator(".assistant-streamdown")).toContainText(answer)
  await expect(f.notice).toHaveText(f.copy("context_compression_notice_failed_candidate"))
  await expect(usage).toHaveCount(0)
  f.budget(94)
  await expectUsage(f, 94)
  await expect(f.notice).toHaveText(f.copy("context_compression_notice_failed_candidate"))
  f.status("deferred_tool_protocol")
  await expect(f.notice).toHaveText(f.copy("context_compression_notice_deferred_tool"))
  f.budget(83)
  await expectUsage(f, 83)
  await expect(f.notice.locator(".lucide-loader-circle")).toHaveCount(0)
  await capture(f, "pre-start-deferred-with-real-budget")
  await verifyIsolation(f)
})

test("started progress and completion wait for actual whole-prompt budget", async ({ page }, info) => {
  const f = await prepare(page, info)
  f.budget(90)
  f.status("started")
  await expect(f.notice).toHaveText(f.copy("context_compression_notice_running"))
  const spinner = f.notice.locator(".lucide-loader-circle")
  await expect(spinner).toHaveCSS("animation-name", "spin")
  f.status(`map:1/3 ${privateDetail}`)
  f.emit({ type: "token", content: "Ordinary text does not finish compression." })
  await expect(f.notice).toHaveText(f.copy("compact_status_summarizing").replace("{{part}}", "1").replace("{{total}}", "3"))
  await expect(f.notice).not.toContainText(privateDetail)
  await capture(f, "started-progress")
  f.status("completed")
  f.summary()
  await expect(f.notice).toHaveText(f.copy("context_compression_notice_completed_waiting"))
  await expectUsage(f, 90)
  await expect(f.notice.locator(".lucide-loader-circle")).toHaveCount(0)
  await capture(f, "completed-waiting-for-prompt-budget")
  f.budget(80)
  await expectUsage(f, 80)
  await expect(f.notice).toHaveText(f.copy("context_compression_notice_completed"))
  f.summary()
  f.status("completed")
  await expect(f.notice).toHaveText(f.copy("context_compression_notice_completed"))
  await expectUsage(f, 80)
  await capture(f, "completed-with-actual-budget")
  await verifyIsolation(f)
})

test("an empty summary confirms the conversation was kept", async ({ page }, info) => {
  const f = await prepare(page, info)
  f.status("started")
  await expect(f.notice).toHaveText(f.copy("context_compression_notice_running"))
  f.status("failed_empty_summary")
  await expect(f.notice).toHaveText(f.locale === "zh-CN"
    ? "本次未能压缩上下文。聊天记录已保留。"
    : "Context compression could not finish. Your conversation history was preserved.")
  await expect(f.notice.locator(".lucide-loader-circle")).toHaveCount(0)
  await capture(f, "empty-summary-history-preserved")
  await verifyIsolation(f)
})

test("producer cancellation is distinct from a successful summary", async ({ page }, info) => {
  const f = await prepare(page, info)
  f.budget(90)
  f.status("started")
  await expect(f.notice.locator(".lucide-loader-circle")).toHaveCount(1)
  f.status("cancelled")
  f.summary()
  await expect(f.notice).toHaveText(f.copy("context_compression_notice_cancelled"))
  await expect(f.notice.locator(".lucide-loader-circle")).toHaveCount(0)
  await expectUsage(f, 90)
  await capture(f, "producer-confirmed-cancellation")
  await verifyIsolation(f)
})

test("local Stop remains unconfirmed and detached late frames cannot overwrite usage", async ({ page }, info) => {
  const f = await prepare(page, info)
  f.budget(90)
  f.status("started")
  await expect(f.notice).toHaveText(f.copy("context_compression_notice_running"))
  await page.getByRole("button", { name: f.phone ? "停止生成" : "Stop generation", exact: true }).click()
  await expect.poll(() => f.clientFrames.some(({ type, session_id }) => type === "stop" && session_id === primary)).toBe(true)
  await expect(f.notice).toHaveText(f.copy("context_compression_notice_unconfirmed"))
  await expect.poll(() => f.channels.has(`agent.${primary}`)).toBe(false)
  f.status("completed")
  f.summary()
  f.budget(40)
  // Confirm delivery through the actual browser socket before checking that a
  // detached subscription ignored it. A new subscription still needs run IDs.
  await f.barrier()
  await expect(f.notice).toHaveText(f.copy("context_compression_notice_unconfirmed"))
  await expectUsage(f, 90)
  await capture(f, "local-stop-ignores-detached-frames")
  await verifyIsolation(f)
})

test("compression feedback follows its session through sidebar navigation", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-chromium", "Desktop sidebar navigation")
  const f = await prepare(page, info, { multipleSessions: true })
  const active = page.locator(`[data-sidebar-session="${background}"]`)
    .getByRole("button", { name: "Background compression A", exact: true })
  const idle = page.getByRole("button", { name: "Idle comparison B", exact: true })
  await active.click()
  await expect.poll(() => f.channels.has("agent." + background)).toBe(true)
  f.budget(90, background)
  f.status("started", background)
  await expect(f.notice).toHaveText(f.copy("context_compression_notice_running"))
  await expectUsage(f, 90)
  await idle.click()
  await expect(f.notice).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Context usage", exact: true })).toHaveCount(0)
  f.status("completed", background)
  f.summary(background)
  f.budget(80, background)
  await f.barrier()
  await expect(f.notice).toHaveCount(0)
  await capture(f, "other-session-hides-background-feedback")
  await active.click()
  await expect.poll(() => f.channels.has("agent." + background)).toBe(true)
  // A new scoped observation can restore live feedback after a rebind.
  f.status("started", background)
  await expect(f.notice).toHaveText(f.copy("context_compression_notice_running"))
  f.status("completed", background)
  f.summary(background)
  f.budget(80, background)
  await expectUsage(f, 80)
  await expect(f.notice).toHaveText(f.copy("context_compression_notice_completed"))
  await capture(f, "background-session-shows-own-budget")
  await verifyIsolation(f)
})

test("context ring and pressure card reveal capacity without opening goal settings", async ({ page }, info) => {
  const f = await prepare(page, info)
  const usage = page.getByRole("button", { name: f.copy("context_usage_06d7b2e3"), exact: true })
  const capacity = page.locator("[data-context-usage-details]")
  const card = page.locator(".conversation-work [data-result=capacity]")
  const pressure = (percent: number) => f.emit({ type: "token_budget_updated", usage: {
    system_tokens: 100, summary_tokens: 0, window_tokens: percent * 100 - 100,
    total_tokens: percent * 100, max_context_tokens: 10_000, budget_limit: 8_000,
    truncation_occurred: false, segments_removed: 0,
    context_pressure: { estimated_input_tokens: percent * 100, window_tokens: 10_000, trigger_tokens: 9_200, usage_percent: percent },
  } })
  f.budget(95)
  await expect(usage).toBeVisible()
  await expect(card).toHaveCount(0)
  await usage.click()
  await expect(capacity).toHaveAttribute("open")
  await expect(capacity.locator(":scope > summary")).toBeFocused()
  await expect(page.locator(".inspector-goal[open]")).toHaveCount(0)
  await expect(page.locator("[data-workbench-tab-handle]")).toBeHidden()
  await expect(page.getByRole("button", { name: f.copy("workbench_open_tabs") })).toHaveCount(0)
  await page.getByRole("button", { name: f.copy("collapse_workbench_739b282d"), exact: true }).click()
  pressure(91)
  await f.barrier()
  await expect(card).toHaveCount(0)
  pressure(92)
  await expect(card).toBeVisible()
  await expect(card).toContainText("92%")
  await expect(card).not.toContainText("9,200")
  await card.press("Enter")
  await expect(capacity).toHaveAttribute("open")
  await expect(capacity.locator(":scope > summary")).toBeFocused()
  await expect(capacity.locator(":scope > summary")).toContainText("92%")
  const breakdown = capacity.locator(".usage-exact")
  await expect(breakdown).not.toHaveAttribute("open")
  await expect(capacity.getByText(f.copy("usage_auto_summary").replace("{{percent}}", "92"))).toBeVisible()
  await breakdown.locator("summary").press("Enter")
  await expect(breakdown).toHaveAttribute("open")
  await expect(breakdown).toContainText("9,200")
  pressure(30)
  await expect(card).toHaveCount(0)
  await expect(capacity.locator(":scope > summary")).toContainText("30%")
  expect(f.observation.pageErrors).toEqual([])
})

test("terminal failure while the HTTP status endpoint is slow", async ({ page }, info) => {
  const active = {
    id: "current",
    strategy: "message_summary",
    phase: "summarizing",
    part: 2,
    total: 4,
    elapsed_ms: 38000,
    reused_parts: 1,
  }
  let current: typeof active | null = null,
    reads = 0
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  let slow = false
  const f = await prepare(page, info, {
    compactionStatus: async () => {
      ++reads
      if (slow) await gate
      return { session_id: primary, configured_strategy: "message_summary", active: current, applied: null }
    },
  })
  await expect.poll(() => reads).toBeGreaterThan(0)
  current = active
  f.status("started")
  await expect(f.notice).toContainText(f.copy("compact_status_elapsed").replace("{{seconds}}", "38"))
  await expect(f.notice).toContainText(f.copy("compact_status_reused").replace("{{count}}", "1"))
  await page.emulateMedia({ reducedMotion: "reduce" })
  await expect(f.notice.locator(".lucide-loader-circle")).toHaveCSS("animation-name", "none")
  await expect(page.getByText(f.copy("compressing_context_57b37811"), { exact: true })).toHaveCount(0)
  f.status("map:3/4 input=2048 output=4096 safe=8192 model_limit=16384")
  await f.barrier()
  await expect(f.notice).toContainText(
    f.copy("compact_status_summarizing").replace("{{part}}", "3").replace("{{total}}", "4"),
  )
  current = null
  slow = true
  const previous = reads
  f.status("failed_empty_summary")
  await f.barrier()
  await expect.poll(() => reads).toBeGreaterThan(previous)
  await expect(f.notice).toContainText(f.copy("context_compression_notice_empty_summary"))
  await expect(f.notice.locator(".lucide-loader-circle")).toHaveCount(0)
  await page.screenshot({ path: info.outputPath("terminal-slow-get.png") })
  release()
  await expect(f.notice).toHaveText(f.copy("context_compression_notice_empty_summary"))
  await expect(f.notice.locator(".lucide-loader-circle")).toHaveCount(0)
})

test("summary history edits preserve the composer and use a fresh revision", async ({ page }, info) => {
  const f = await prepare(page, info, { running: false, history: true })
  const original = "Release approved\nQA-7 completed"
  let content = original
  let revision = "initial"
  let reads = 0
  await page.route("**/api/v1/sessions/" + primary + "/compact/history*", async route => {
    if (route.request().method() === "POST") {
      expect(route.request().postDataJSON()).toEqual({ revision, action: "edit", content: "Do not release" })
      revision = "revised"
      content = "Do not release"
      return route.fulfill({ json: { session_id: primary, status: "updated" } })
    }
    reads++
    return route.fulfill({ json: {
      session_id: primary, revision, current: { content, tokens: revision === "initial" ? 10 : 6, updated_at: at,
        info: revision === "initial" ? { number: 1, origin: "generated" } : { number: 2, origin: "edited" } },
      capabilities: { pin: revision === "initial", edit: true, reopen: true, rebuild: revision === "initial", restore: true },
      review: { goals: 0, constraints: 1, withdrawn: 0, tasks: 1, partial: false, total: revision === "initial" ? 2 : 0,
        findings: revision === "initial" ? [
          { kind: "task_conflict", reference: "QA-7", source: null, line: 2 },
          { kind: "constraint_conflict", reference: "Do not release", source: "fixture-history-" + primary, line: 1 },
        ] : [] },
      versions: revision === "initial" ? [] : [{ content: original, tokens: 10, updated_at: at, version: 0, info: { number: 1, origin: "generated" } }],
      sources: [{ id: "fixture-history-" + primary, role: "user", preview: "Synthetic context feedback acceptance", truncated: false, pinned: false, can_pin: true, event: "event-1" }],
      events: [{ id: "event-1", strategy: "summary", created_at: at, first: "msg-1", last: "msg-9", messages: 9,
        projection: { before: 5120, after: 2000 },
        quality: { sources: 5, retained: 3, recovered: 1, missing: 1, redirected: 2, ambiguous: 1, notes: 1, generated_tokens: 7,
          examples: [
            { source: "fixture-history-" + primary, code: "CEDAR-713", outcome: "missing" },
            { source: "fixture-history-" + primary, code: "AZURE-517", outcome: "recovered" },
          ] },
        source_tokens: 3500, summary_tokens: 10, latency_ms: 1300, parts: [
          { first: "msg-1", last: "msg-5", tokens: 2500, reused: true, key: "part-1" },
          { first: "msg-6", last: "msg-9", tokens: 1000, reused: false, key: "part-2" },
        ] }],
    } })
  })
  const composer = page.getByRole("textbox", { name: f.phone ? "消息" : "Messages", exact: true }).first()
  await composer.fill("unsent draft")
  await page.getByRole("button", { name: f.copy("open_side_panel_732ea38b"), exact: true }).click()
  await page.getByRole("button", { name: f.copy("inspector_fc48a7f2") + " " + f.copy("view_current_session_ea4cbea5"), exact: true }).click()
  const panel = page.locator("[data-summary-history]")
  expect(reads).toBe(0)
  await panel.locator(":scope > summary").click()
  await expect(panel).toContainText(f.copy("summary_history_reused"))
  await expect(panel).toContainText(f.copy("summary_history_generated"))
  await panel.getByText(f.copy("summary_history_sources"), { exact: true }).click()
  await expect(panel.getByText("Synthetic context feedback acceptance")).toBeVisible()
  const rebuild = panel.getByRole("button", { name: f.copy("summary_history_retry"), exact: true })
  const pin = panel.getByRole("button", { name: f.copy("summary_history_pin"), exact: true })
  await expect(rebuild).toHaveCount(2)
  await expect(pin).toBeEnabled()
  await expect.poll(() => panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
  await panel.evaluate(el => el.scrollIntoView({ block: "start" }))
  await page.screenshot({ path: info.outputPath("history.png") })
  const review = panel.locator("[data-semantic-review]")
  await expect(review.getByText(f.copy("semantic_task_conflict"))).toBeVisible()
  await expect(review.locator('[data-semantic-kind="constraint_conflict"]')).toContainText("Release approved")
  await expect(review.locator('[data-semantic-kind="task_conflict"]')).toContainText("QA-7 completed")
  await expect(review.getByRole("button", { name: f.copy("summary_history_reveal") })).toHaveCount(1)
  await review.evaluate(el => el.scrollIntoView({ block: "center" }))
  await page.screenshot({ path: info.outputPath("semantic.png") })
  await panel.getByRole("button", { name: f.copy("summary_history_edit") }).click()
  await expect(review).toHaveCount(0)
  await panel.getByRole("textbox").fill("Do not release")
  await panel.getByRole("button", { name: f.copy("save_a3030bf8") }).click()
  await expect(panel.getByText("Do not release", { exact: true })).toBeVisible()
  await expect(review.locator("[data-semantic-kind]")).toHaveCount(0)
  await review.locator("summary").click()
  await expect(review.getByText(f.copy("semantic_clear"))).toBeVisible()
  await expect(panel.getByText(f.copy("summary_history_unsaved"))).toHaveCount(0)
  expect(reads).toBe(2)
  await expect(rebuild).toHaveCount(0)
  await expect(panel.getByText(f.copy("summary_history_pin"), { exact: true })).toHaveCount(0)
  await expect(panel.locator("[data-summary-projection]")).toContainText("3,120")
  await expect(panel.locator("[data-summary-quality]")).toContainText(f.copy("summary_check_missing") + " 1")
  await expect(panel).toContainText("v2")
  await panel.getByText(f.copy("summary_history_earlier"), { exact: true }).click()
  await panel.getByRole("button", { name: f.copy("summary_diff_show") }).click()
  const diff = panel.locator("[data-summary-diff]")
  await expect(diff).toContainText("-4 tokens")
  await expect(diff.locator('[data-change="removed"]')).toContainText("Release approved")
  await expect(diff.locator('[data-change="added"]')).toContainText("Do not release")
  await expect.poll(() => panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
  await panel.evaluate(el => el.scrollIntoView({ block: "start" }))
  await page.screenshot({ path: info.outputPath("versions.png") })
  const examples = panel.locator("[data-summary-examples]")
  await examples.locator("summary").click()
  await expect(examples.getByText("AZURE-517")).toBeVisible()
  await panel.locator("[data-summary-review]").evaluate(el => el.scrollIntoView({ block: "center" }))
  await page.screenshot({ path: info.outputPath("quality.png") })
  const reveal = examples.getByText("AZURE-517").locator("../..").getByRole("button", { name: f.copy("summary_history_reveal"), exact: true })
  await reveal.click()
  await expect(page.locator('[data-message-row="fixture-history-' + primary + '"]')).toBeFocused()
  if (info.project.name === "desktop-chromium") {
    await page.getByRole("button", { name: f.copy("collapse_workbench_739b282d"), exact: true }).click()
  }
  await expect(panel).toBeHidden()
  await expect.poll(() => composer.evaluate(el => el instanceof HTMLTextAreaElement ? el.value : el.textContent)).toBe("unsent draft")
})

test("an accepted review can be cancelled during chat after reopening history", async ({ page }, info) => {
  const f = await prepare(page, info, { history: true })
  const base = "**/api/v1/sessions/" + primary + "/compact/"
  const attempt = "accepted-1"
  const writes: string[] = []
  let status = "running"
  await page.route(base + "**", route => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    if (req.method() === "POST") {
      writes.push(path)
      status = "cancelled"
      return route.fulfill({ json: { session_id: primary, attempt, status } })
    }
    if (path.endsWith("/history")) return route.fulfill({ json: {
      session_id: primary, revision: "v1", current: { content: "Current summary", tokens: 10, updated_at: at },
      capabilities: { edit: true }, versions: [], events: [], sources: [],
      model_review: { provider: "demo", model: "test", ticket: "ticket", sources: 1, partial: false, attempt, status },
    } })
    if (path.endsWith("/review/" + attempt)) return route.fulfill({ json: { session_id: primary, attempt, running: true } })
    return route.fallback()
  })
  await page.getByRole("button", { name: f.copy("open_side_panel_732ea38b"), exact: true }).click()
  await page.getByRole("button", { name: f.copy("inspector_fc48a7f2") + " " + f.copy("view_current_session_ea4cbea5"), exact: true }).click()
  const panel = page.locator("[data-summary-history]")
  const toggle = panel.locator(":scope > summary")
  const edit = panel.getByRole("button", { name: f.copy("summary_history_edit") })
  const review = panel.locator("[data-model-review]")
  await toggle.click()
  await expect(edit).toBeDisabled()
  await expect(review).toContainText(f.copy("model_review_running"))
  await toggle.click()
  await expect(review).toHaveCount(0)
  await toggle.click()
  await review.getByRole("button", { name: f.copy("model_review_cancel") }).click()
  await expect.poll(() => writes).toEqual(["/api/v1/sessions/" + primary + "/compact/review/" + attempt + "/cancel"])
  await expect(panel).toContainText(f.copy("model_review_cancelled"))
  await expect(review).toHaveCount(0)
  await expect(edit).toBeDisabled()
  expect(f.clientFrames.some(frame => frame.type === "stop")).toBe(false)
  expect(f.channels.has("agent." + primary)).toBe(true)
  f.emit({ type: "token", content: "Chat still running" })
  await expect(page.locator(".assistant-streamdown")).toContainText("Chat still running")
})

test("optional background model review supports cancel, retry and source navigation without losing a draft", async ({ page }, info) => {
  const original = "给客户发报告之前，必须先让我看过，并拿到财务书面同意。"
  const f = await prepare(page, info, { running: false, history: true, originalMessage: original })
  const base = "**/api/v1/sessions/" + primary + "/compact/"
  const source = "fixture-history-" + primary
  const content = "Send the report after the user reviews it."
  let starts = 0
  let attempt: string | null = null
  let status = "idle"
  await page.route(url => url.pathname === "/api/v1/sessions/" + primary + "/compact/history" && url.searchParams.get("limit") === "5", route => route.fulfill({ json: {
    session_id: primary, revision: "review-v1", current: { content, tokens: 10, updated_at: at, info: { number: 1, origin: "generated" } },
    capabilities: { edit: true }, versions: [],
    events: [{ id: "event-1", strategy: "summary", created_at: at, first: source, last: source, messages: 1,
      source_tokens: 28, summary_tokens: 10, latency_ms: 930, parts: [] }],
    sources: [{ id: source, role: "user", preview: original, truncated: false, pinned: false, can_pin: false, event: "event-1" }],
    model_review: { provider: "Magpie", model: "auto/deepseek-flash", ticket: "ticket", sources: 1, partial: false, attempt, status,
      findings: status === "complete" ? [{ kind: "condition_lost", original, summary: content, source }] : undefined },
  } }))
  await page.route(base + "review", route => {
    expect(route.request().postDataJSON()).toEqual({ revision: "review-v1", ticket: "ticket", previous: attempt })
    attempt = "job-" + ++starts
    status = "running"
    return route.fulfill({ status: 202, json: { session_id: primary, revision: "review-v1", attempt } })
  })
  await page.route(base + "review/job-1/cancel", route => {
    status = "cancelled"
    return route.fulfill({ json: { session_id: primary, attempt, status } })
  })
  await page.route(base + "review/job-*", route => {
    if (starts === 2) status = "complete"
    return route.fulfill({ json: { session_id: primary, attempt, running: status === "running" } })
  })
  const composer = page.getByRole("textbox", { name: f.phone ? "消息" : "Messages", exact: true }).first()
  await composer.fill("draft during review")
  await page.getByRole("button", { name: f.copy("open_side_panel_732ea38b"), exact: true }).click()
  await page.getByRole("button", { name: f.copy("inspector_fc48a7f2") + " " + f.copy("view_current_session_ea4cbea5"), exact: true }).click()
  const panel = page.locator("[data-summary-history]")
  await panel.locator(":scope > summary").click()
  const review = panel.locator("[data-model-review]")
  await expect(review).toContainText("auto/deepseek-flash")
  expect(starts).toBe(0)
  await review.getByRole("button", { name: f.copy("model_review_start") }).click()
  await expect(review).toContainText(f.copy("model_review_running"))
  await expect(panel.getByRole("button", { name: f.copy("summary_history_edit") })).toBeEnabled()
  await page.emulateMedia({ reducedMotion: "reduce" })
  await expect(review.locator("svg")).toHaveCSS("animation-name", "none")
  await review.evaluate(el => el.scrollIntoView({ block: "center" }))
  await page.screenshot({ path: info.outputPath("review-running.png") })
  await review.getByRole("button", { name: f.copy("model_review_cancel") }).click()
  await expect(review).toContainText(f.copy("model_review_cancelled"))
  await review.getByRole("button", { name: f.copy("model_review_again") }).click()
  await expect(review).toContainText(original)
  await expect(review).toContainText(f.copy("model_review_condition"))
  await expect(review).toContainText(content)
  expect(starts).toBe(2)
  await expect.poll(() => panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
  await review.evaluate(el => el.scrollIntoView({ block: "center" }))
  await page.screenshot({ path: info.outputPath("model-review.png") })
  await review.getByRole("button", { name: f.copy("summary_history_reveal"), exact: true }).click()
  await expect(page.locator('[data-message-row="fixture-history-' + primary + '"]')).toBeFocused()
  if (info.project.name === "desktop-chromium") {
    await page.getByRole("button", { name: f.copy("collapse_workbench_739b282d"), exact: true }).click()
  }
  await expect(panel).toBeHidden()
  await expect.poll(() => composer.evaluate(el => el instanceof HTMLTextAreaElement ? el.value : el.textContent)).toBe("draft during review")
})

test("summary recovery is scoped to one live attempt and preserves the draft", async ({ page }, info) => {
  const recovery = {
    strategy: "message_summary", phase: "pre-turn", reason: "above_target", dispatch: "awaiting_choice",
    estimated_input_tokens: 98000, verified_input_tokens: 85000, trigger_tokens: 80000,
    input_limit: 96000, target_tokens: 25000, projected_tokens: 45000,
    retained_tokens: 18000, deferred: false, can_continue: true, can_compress_less: true,
  }
  const operation = { id: "live", strategy: "message_summary", elapsed_ms: 9000, background: false, cancellable: false }
  const idle = { session_id: primary, configured_strategy: "message_summary", active: null, applied: null }
  let state: object = idle
  const f = await prepare(page, info, { compactionStatus: async () => state })
  const composer = page.getByRole("textbox", { name: f.phone ? "消息" : "Messages", exact: true }).first()
  await composer.fill("Unsent draft")
  // A host with status support but no recovery extension must not
  // produce any action or claim the original turn was dispatched.
  f.status("failed_postcondition:" + privateDetail)
  await expect(f.notice).toHaveText(f.copy("context_compression_notice_failed_postcondition"))
  await expect(f.notice.getByRole("button")).toHaveCount(0)
  const actions: string[] = []
  await page.route("**/sessions/*/compact/live/recovery", route => {
    actions.push(route.request().postDataJSON().action)
    return route.fulfill({ status: 202, json: { status: "accepted", scope: "this_turn" } })
  })
  state = { ...idle, active: { ...operation, phase: "summarizing", part: 1, total: 2, can_watch_recovery: true } }
  f.status("started")
  await expect.poll(() => actions).toEqual(["watch"])
  state = { ...idle, active: { ...operation, phase: "validating", recovery } }
  await expect(f.notice).toContainText(f.copy("compact_recovery_pending"))
  const button = f.notice.getByRole("button", { name: f.copy("compact_recovery_continue") })
  await expect(button).toBeVisible()
  const less = f.notice.getByRole("button", { name: /45,000/ })
  await expect(less).toBeVisible()
  for (const control of [button, less]) {
    const box = await control.boundingBox()
    expect(box!.x).toBeGreaterThanOrEqual(0)
    expect(box!.x + box!.width).toBeLessThanOrEqual(page.viewportSize()!.width)
  }
  await page.screenshot({ path: info.outputPath("recovery.png") })
  await (f.phone ? button : less).click()
  await expect.poll(() => actions).toEqual(["watch", f.phone ? "continue" : "compress_less"])
  await expect(f.notice.getByRole("button")).toHaveCount(0)
  if (!f.phone) {
    state = { ...idle, applied: { id: "live", strategy: "message_summary", compressed_less: true } }
    await page.evaluate(() => window.dispatchEvent(new Event("focus")))
    await expect(f.notice).toContainText(f.copy("compact_recovery_saved"))
  }
  const ended = { ...recovery, dispatch: "continuing", can_continue: false, can_compress_less: false }
  state = { ...idle, last_attempt: { id: "next", recovery: ended, outcome: "failed" } }
  for (let i = 0; i < 4; i++) f.status("failed_postcondition:" + privateDetail)
  await expect(f.notice).toHaveCount(1)
  await expect(f.notice).toContainText(f.copy("compact_recovery_continued"))
  await expect(f.notice).not.toContainText(privateDetail)
  await expect(composer).toHaveAttribute("aria-busy", "false")
  await expect.poll(() => composer.evaluate(el => el instanceof HTMLTextAreaElement ? el.value : el.textContent)).toBe("Unsent draft")
  state = { ...idle, last_attempt: { id: "deadline", outcome: "timed_out",
    recovery: { ...ended, reason: "deadline", projected_tokens: null } } }
  f.status("failed_summary_deadline")
  await page.evaluate(() => window.dispatchEvent(new Event("focus")))
  await expect(f.notice).toContainText(f.copy("compact_recovery_timeout"))
  await expect(f.notice).not.toContainText("45,000")
  state = { ...idle, last_attempt: { id: "limit", outcome: "skipped",
    recovery: { ...ended, reason: "retained_input", dispatch: "cannot_fit", projected_tokens: null, estimated_input_tokens: 120000 } } }
  f.status("failed_candidate_plan")
  await page.evaluate(() => window.dispatchEvent(new Event("focus")))
  await expect(f.notice).toContainText(f.copy("compact_recovery_cannot_fit"))
  await expect(button).toHaveCount(0)
  await expect.poll(() => composer.evaluate(el => el instanceof HTMLTextAreaElement ? el.value : el.textContent)).toBe("Unsent draft")
  expect(f.requests.filter(request => request.method !== "GET")).toEqual([])
  expect(actions).toHaveLength(2)
})

test("a composed task answer follows this session's feed without regenerating its layout", async ({ page }, info) => {
  test.skip(info.project.name === "tablet-chromium", "covered on desktop and phone")
  const f = await prepare(page, info)
  const layout = { version: 2, source: "session.tasks", blocks: [
    { type: "row", children: [{ type: "metric", field: "blocked" }, { type: "stack", children: [{ type: "progress" }] }] },
    { type: "breakdown" }, { type: "tasks" },
  ] }
  const content = "```lotus-ui\n" + JSON.stringify(layout)
  f.emit({ type: "token", content })
  const card = page.locator(".task-view")
  await expect(page.locator('[data-streamdown="code-block"]')).toContainText("session.tasks")
  await expect(card).toHaveCount(0)
  f.emit({ type: "token", content: "\n```" })
  await expect(card).toContainText(f.copy("task_view_empty"))
  const items = [
    { id: "read", status: "completed", description: "Read specs", depends_on: [], notes: "" },
    { id: "edit", status: "blocked", description: "Apply changes", depends_on: ["read"], notes: "Needs feedback",
      blockers: [{ kind: "user_input", summary: "Missing approval", waiting_on: "Editor" }] },
  ]
  const task_list = { session_id: primary, items, title: "Test plan", created_at: at, updated_at: at }
  await f.emitChange({ type: "task_list_updated", task_list, version: 1 })
  await expect(card.locator("progress")).toHaveJSProperty("value", 1)
  await expect(card.locator("[data-metric=blocked] strong")).toHaveText("1")
  await card.locator("select").selectOption("blocked")
  await card.locator(".task-view-item summary").click()
  await expect(card).toContainText("Needs feedback")
  await expect(card).toContainText("Missing approval")
  await expect(card).toContainText("Editor")
  await expect(card.locator(".task-view-item")).toContainText("Read specs")
  const change = {
    type: "task_list_item_progress", item_id: "edit", status: "completed", version: 2, tool_calls_count: 1,
    item: { ...items[1], status: "completed", notes: "Merged", blockers: [], evidence: [{ kind: "note", summary: "Checks passed" }] },
  }
  await f.emitChange({ ...change, session_id: background }, background)
  await expect(card.locator("[data-metric=blocked] strong")).toHaveText("1")
  await f.emitChange({ ...change, session_id: primary })
  await expect(card.locator("progress")).toHaveJSProperty("value", 2)
  await expect(card.locator("[data-metric=blocked] strong")).toHaveText("0")
  await expect(card).toContainText(f.copy("task_view_no_match"))
  await f.emitChange({ type: "task_list_updated", task_list, version: 1 })
  await expect(card.locator("progress")).toHaveJSProperty("value", 2)
  await card.locator("select").selectOption("all")
  await expect(card.locator("[data-task-state=completed]")).toHaveCount(2)
  await card.locator(".task-view-item summary").click()
  await expect(card).toContainText("Checks passed")
  await expect(card).toContainText("Merged")
  await expect(card).not.toContainText("Missing approval")
  await expect(card).not.toContainText("Needs feedback")
  expect(await card.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  expect(f.observation.pageErrors).toEqual([])
})

test("summary history pages older events and only requests excerpts for the expanded event", async ({ page }, info) => {
  const f = await prepare(page, info, { running: false, history: true })
  const base = { session_id: primary, revision: "r1" }
  const events = Array.from({ length: 34 }, (_, i) => ({
    id: "e" + i, strategy: "summary", created_at: new Date(Date.parse(at) - i * 60000).toISOString(),
    first: "start-" + i, last: "end-" + i, messages: 11, source_tokens: 400, summary_tokens: 20, latency_ms: 100, parts: [],
  }))
  const sources = Array.from({ length: 11 }, (_, i) => ({
    id: "m" + i, event: "e33", role: "user", pinned: false, can_pin: true, truncated: false, preview: "Excerpt " + i,
  }))
  let sourceReads = 0
  await page.route("**/api/v1/sessions/" + primary + "/compact/history*", async route => {
    const query = new URL(route.request().url()).searchParams
    const event = query.get("event")
    const start = Number(query.get("cursor") ?? 0)
    expect(query.get("limit")).toBe(event ? "10" : "5")
    expect(query.get("revision")).toBe(event || start ? "r1" : null)
    if (event) {
      sourceReads++
      expect(event).toBe("e33")
      return route.fulfill({ json: { ...base, event, sources: sources.slice(start, start + 10), next_cursor: start ? null : "10" } })
    }
    return route.fulfill({ json: {
      ...base, events: events.slice(start, start + 5), next_cursor: start + 5 < events.length ? String(start + 5) : null,
      ...(start ? {} : { current: { content: "Current summary", updated_at: at, tokens: 2 }, capabilities: {}, versions: [], sources: [] }),
    } })
  })
  await page.getByRole("button", { name: f.copy("open_side_panel_732ea38b"), exact: true }).click()
  await page.getByRole("button", { name: f.copy("inspector_fc48a7f2") + " " + f.copy("view_current_session_ea4cbea5"), exact: true }).click()
  const panel = page.locator("[data-summary-history]")
  await panel.locator(":scope > summary").click()
  const rows = panel.locator("[data-compaction-event]")
  const older = panel.getByRole("button", { name: f.copy("summary_history_older") })
  await expect(rows).toHaveCount(5)
  await expect(panel.getByText("Current summary")).toBeVisible()
  await expect(panel.locator("[data-compaction-event][open]")).toHaveCount(1)
  await older.scrollIntoViewIfNeeded()
  await page.screenshot({ path: info.outputPath("history-page.png") })
  for (const n of [10, 15, 20, 25, 30, 34]) {
    await older.click()
    await expect(rows).toHaveCount(n)
  }
  await expect(older).toHaveCount(0)
  await rows.last().locator(":scope > summary").click()
  const toggle = rows.last().getByText(f.copy("summary_history_sources"), { exact: true })
  await expect(toggle).toBeVisible()
  expect(sourceReads).toBe(0)
  await toggle.click()
  await expect(rows.last().getByText("Excerpt 9", { exact: true })).toBeVisible()
  await expect(rows.last().getByText("Excerpt 10", { exact: true })).toHaveCount(0)
  await panel.getByRole("button", { name: f.copy("summary_history_more_sources") }).click()
  await expect(rows.last().getByText("Excerpt 10", { exact: true })).toBeVisible()
  expect(sourceReads).toBe(2)
  await expect.poll(() => panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
})
