import { expect, test, type Page, type WebSocketRoute } from "@playwright/test"
import { actorSnapshotFixture } from "../src/test/fixtures/actorSnapshot.js"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"

const rootId = "all-surface-session", at = "2026-10-16T00:00:00Z"
const cursor = (revision: number) => `at1-${"a".repeat(64)}-${revision}`
const user = (id: string) => ({ id, role: "user", content: id, created_at: at })
const spawn = (id: string, childId: string, compact = false) => [{
  id, role: "assistant", content: "", created_at: at,
  tool_calls: [{ id, function: { name: "sub_agent", arguments: JSON.stringify(compact
    ? { intent: "chat", message: "Bounded assignment" }
    : { action: "create", title: childId }) } }],
}, { id: `${id}-result`, role: "tool", tool_call_id: id, content: JSON.stringify(compact
  ? { actor_id: childId } : { child_session_id: childId, parent_session_id: rootId }), tool_success: true, created_at: at }]

async function fixture(page: Page, snapshot = actorSnapshotFixture(rootId, 3, cursor(1)), serverVersion?: string) {
  await page.addInitScript((id) => { localStorage.setItem("bodhi_onboarded_v1", "1"); localStorage.setItem("lotus_next_last_session", id) }, rootId)
  const observation = await installArtifactRuntime(page, standaloneScenario, [], { serverVersion })
  // Observe requests even when this fixture fulfills them before the fallback runtime.
  const requests: string[] = []
  page.on("request", (request) => requests.push(request.url()))
  for (const [index, status] of (["succeeded", "failed", "cancelled"] as const).entries()) {
    Object.assign(snapshot.nodes[index + 1], {
      logical_state: status === "failed" ? "failed" : "cold",
      revision: { session_metadata_version: 7, actor_directory_revision: 2 },
      activation: { activation_id: `${String(index + 1).repeat(8)}-aaaa-4aaa-8aaa-aaaaaaaaaaaa`, attempt: 1, status },
    })
  }
  const rows = snapshot.nodes.map((node) => ({ id: node.actor_id, title: node.title, title_version: 1,
    kind: node.role, parent_session_id: node.parent_actor_id, root_session_id: rootId, spawn_depth: node.depth,
    pinned: false, model: "fixture-model", model_ref: { provider: "fixture-provider", model: "fixture-model" },
    created_at: at, updated_at: at, last_activity_at: at, message_count: 1, has_attachments: false,
    is_running: true, last_run_status: "completed", permission_mode: "default", bypass_permissions: false,
    subagent_count: node.role === "root" ? snapshot.nodes.length - 1 : 0,
    ...(node.role === "root" ? { root_orchestration_only: true, thinking_mode: "ultra", root_mode_transition_epoch: 1, root_mode_birth_token: "a".repeat(64) } : {}),
  }))
  const history: unknown[] = [user("First turn"), ...spawn("create-1", "actor-0"), ...spawn("create-2", "actor-1", true),
    { id: "answer-1", role: "assistant", content: "First turn answer", created_at: at },
    user("Second turn"), ...spawn("create-3", "actor-2")]
  let socket: WebSocketRoute | undefined, sockets = 0, sequence = 0, reads = 0, denied = false
  let treeChannel: string | undefined, treeCursor: string | undefined
  const channels = new Set<string>()
  await page.routeWebSocket(/.*/, (ws) => {
    socket = ws; sockets += 1
    ws.onMessage((message) => {
      const frame = JSON.parse(String(message))
      if (frame.type === "hello") ws.send(JSON.stringify({ type: "welcome" }))
      if (frame.type === "ping") ws.send(JSON.stringify({ type: "pong" }))
      if (frame.type === "subscribe") channels.add(frame.ch)
      if (frame.type === "subscribe_tree") {
        treeChannel = frame.ch
        treeCursor = frame.cursor
        ws.send(JSON.stringify({ ch: frame.ch, seq: Number(snapshot.stream_cursor!.split("-").at(-1)), control: { type: "actor_snapshot_required", reason: "initial", cursor: snapshot.stream_cursor } }))
      }
    })
  })
  await page.route("**/api/v1/**", (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === `/api/v1/actors/${rootId}/snapshot`) {
      reads += 1
      return denied ? route.fulfill({ status: 403, json: { error: { type: "forbidden", message: "denied fixture" } } }) : route.fulfill({ json: snapshot })
    }
    if (path === "/api/v1/sessions") {
      const kind = new URL(route.request().url()).searchParams.get("kind")
      const sessions = rows.filter((row) => !kind || row.kind === kind)
      return route.fulfill({ json: { sessions, total: sessions.length, limit: 200, offset: 0 } })
    }
    const row = rows.find((item) => path === `/api/v1/sessions/${item.id}`)
    if (row) return route.fulfill({ json: { session: row } })
    if (path === `/api/v1/history/${rootId}`) return route.fulfill({ json: { session_id: rootId, messages: history } })
    const child = rows.slice(1).find((item) => path === `/api/v1/history/${item.id}` || path === `/api/v1/sessions/${item.id}/history`)
    if (child) return route.fulfill({ json: { session_id: child.id, projection: "messages", is_delta: false,
      truncated: false, total_message_count: 1,
      messages: [{ id: "child-transcript", role: "assistant", content: `Transcript for ${child.id}`, created_at: at }],
    } })
    if (path === "/api/v1/runs/active") return route.fulfill({ json: { sessions: rows[0].is_running
      ? [{ session_id: rootId, run_id: "fixture-parent", started_at: at, round_count: 1, last_critical_events: [], running_child_session_ids: rows.slice(1).map((row) => row.id) }] : [] } })
    return route.fallback()
  })
  return { snapshot, rows, history, observation, channels, requests,
    get reads() { return reads }, get sockets() { return sockets },
    get treeSubscribed() { return treeChannel !== undefined },
    get treeCursor() { return treeCursor },
    setDenied(value: boolean) { denied = value },
    finishRun() { rows[0].is_running = false },
    emit(event: object) { socket!.send(JSON.stringify({ ch: `agent.${rootId}`, seq: ++sequence, event })) },
    refresh(reason = "changed") { socket!.send(JSON.stringify({ ch: treeChannel, seq: Number(snapshot.stream_cursor!.split("-").at(-1)), control: { type: "actor_snapshot_required", reason, cursor: snapshot.stream_cursor } })) },
    reconnect() { socket!.close() },
  }
}

test("conversation progress follows live work and opens only the chosen task or child", async ({ page }, info) => {
  const state = await fixture(page)
  const items = [
    { id: "start", description: "Outline", status: "completed", notes: "", depends_on: [] },
    { id: "edit", description: "Check the menu", status: "in_progress", notes: "Try a phone", depends_on: ["start"] },
    { id: "verify", description: "Test keyboard access", status: "blocked", notes: "", depends_on: ["edit"] },
    { id: "other", description: "Translation", status: "pending", notes: "", depends_on: [] },
  ]
  await page.route("**/api/v1/task/" + rootId, route => route.fulfill({ json: { session_id: rootId, items, version: 1 } }))
  await page.emulateMedia({ reducedMotion: "no-preference" })
  await page.goto(standaloneScenario.entryUrl)
  const tasks = page.locator("[data-progress-card=tasks]")
  const agents = page.locator("[data-progress-card=agents]")
  const taskToggle = tasks.locator(".progress-toggle")
  const agentToggle = agents.locator(".progress-toggle")
  const edit = page.locator("[data-progress-task=edit]")
  const agent = page.locator('[data-progress-agent="actor-1"]')
  const panel = page.locator("#right-workbench")
  const close = panel.getByRole("button", { name: "收起工作面板" })
  const draft = page.locator("#lotus-message-input")
  const childReads = () => state.requests.filter(url => /\/(?:sessions\/actor-\d+\/history|history\/actor-\d+)/.test(new URL(url).pathname))
  await expect(tasks.locator(".progress-count")).toHaveText("1 / 4")
  const fill = tasks.locator(".progress-track > span")
  await expect(fill).toHaveCSS("transform", "matrix(0.25, 0, 0, 1, 0, 0)")
  await expect(fill).toHaveCSS("transition-duration", "0.22s, 0.14s")
  await expect(agents.locator(".progress-track")).not.toHaveAttribute("data-complete")
  await expect(agents.locator(".progress-count")).toHaveText("1 / 3")
  await taskToggle.click()
  await expect(page.locator("[data-progress-task]")).toHaveCount(2)
  await expect(page.locator("[data-progress-task=verify]")).toContainText("受阻")
  await agentToggle.click()
  await expect(agent).toContainText("失败")
  await expect(page.locator('[data-progress-agent="actor-2"]')).toContainText("已取消")
  await draft.click()
  await expect(agent).toBeHidden()
  await draft.fill("Keep my draft")
  await expect.poll(() => state.treeSubscribed && state.channels.has("agent." + rootId)).toBe(true)
  Object.assign(state.snapshot.nodes[2], { logical_state: "active", revision: { session_metadata_version: 8, actor_directory_revision: 3 },
    activation: { activation_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", attempt: 2, status: "running" } })
  state.snapshot.stream_cursor = cursor(2)
  state.refresh()
  await expect(agents.locator(".progress-heading")).toHaveAccessibleDescription("本会话已完成 1 / 3 · 运行中")
  const pulse = agents.locator(".activity-pulse")
  await expect.poll(() => pulse.evaluate(el => getComputedStyle(el, "::after").animationName)).toBe("activity-breathe")
  await page.emulateMedia({ reducedMotion: "reduce" })
  await expect.poll(() => pulse.evaluate(el => getComputedStyle(el, "::after").animationName)).toBe("none")
  await expect(draft).toBeFocused()
  expect(childReads()).toEqual([])
  await taskToggle.click()
  await edit.press("Enter")
  const selected = panel.locator("[data-task-id=edit]")
  await expect(selected).toHaveAttribute("aria-expanded", "true")
  await expect(panel.getByText("Try a phone")).toBeVisible()
  await expect(panel.locator("[data-task-id=other]")).toHaveCount(0)
  state.emit({ type: "task_list_item_progress", session_id: rootId, item_id: "edit", status: "completed", version: 2, tool_calls_count: 1 })
  await expect(selected).toContainText("已完成")
  await expect(tasks.locator(".progress-count")).toHaveText("2 / 4")
  await expect(fill).toHaveCSS("transform", "matrix(0.5, 0, 0, 1, 0, 0)")
  await expect(fill).toHaveCSS("transition-duration", "0s")
  await expect(tasks.locator(".progress-track")).not.toHaveAttribute("data-complete")
  if (info.project.name !== "desktop-chromium") await close.click()
  await taskToggle.click()
  await page.locator("[data-progress-task=verify]").click()
  await expect(panel.locator("[data-task-id=verify]")).toHaveAttribute("aria-expanded", "true")
  if (info.project.name !== "desktop-chromium") await close.click()
  await tasks.locator(".progress-heading").click()
  await expect(panel.locator("[data-task-id=other]")).toBeVisible()
  await close.click()
  expect(childReads()).toEqual([])
  await agentToggle.click()
  await expect(agent).toContainText("运行中")
  await agent.press("Enter")
  await expect(panel.getByText("Transcript for actor-1")).toBeVisible()
  expect(childReads().every(url => url.includes("/sessions/actor-1/history"))).toBe(true)
  await close.click()
  await expect(draft).toHaveText("Keep my draft")
  await expect(page.locator("[data-turn-toggle]").first()).toHaveAttribute("aria-expanded", "false")
  expect(state.observation.pageErrors).toEqual([])
})

test("the running toolbar and progress controls stay aligned as the workbench opens", async ({ page }, info) => {
  test.skip(!info.project.name.startsWith("desktop"), "docked workbench")
  await page.setViewportSize({ width: 2056, height: 1000 })
  await page.emulateMedia({ reducedMotion: "reduce" })
  const state = await fixture(page)
  const model = "auto/long-provider/deepseek-flash"
  Object.assign(state.rows[0]!, {
    model, model_ref: { provider: "fixture-provider", model },
    token_usage: {
      system_tokens: 10000, summary_tokens: 0, window_tokens: 310000, total_tokens: 320000,
      max_context_tokens: 1000000, budget_limit: 950000, truncation_occurred: false, segments_removed: 0,
      provider_prompt_usage: { input_tokens: 320000, cache_creation_input_tokens: 0, cache_read_input_tokens: 320000 },
    },
  })
  await page.route("**/api/v1/sessions/" + rootId, route =>
    route.fulfill({ json: { session: state.rows[0] }, headers: { ETag: '"1"' } }))
  await page.goto(standaloneScenario.entryUrl)
  const column = page.locator("[data-composer-column]").first()
  const progress = column.locator("[data-progress-card=agents]")
  const heading = progress.locator(".progress-heading")
  const toggle = progress.locator(".progress-toggle")
  await expect(column.locator("[data-progress-card]")).toHaveCount(1)
  await expect(column.getByTestId("model-effort-picker")).toHaveAttribute("title", /auto\/long-provider\/deepseek-flash/)
  await expect(column.locator("[data-prefix-cache]")).toBeVisible()
  const surface = column.locator("[data-composer-surface]")
  const initial = (await surface.boundingBox())!
  const background = () => progress.evaluate(el => getComputedStyle(el).backgroundColor)
  const idle = await background()
  for (const open of [false, true]) {
    if (open) await heading.click()
    await expect(heading).toHaveAttribute("aria-expanded", String(open))
    await expect(toggle).toHaveAttribute("aria-expanded", "false")
    await expect.poll(() => column.evaluate(el => {
      const rect = (selector: string) => el.querySelector(selector)!.getBoundingClientRect()
      const card = rect("[data-progress-card]")
      const input = rect("[data-composer-surface]")
      const name = rect("[data-model-name]")
      const cache = rect("[data-prefix-cache]")
      const timing = rect(".composer-delivery select")
      const picker = rect("[data-testid=model-effort-picker]")
      return {
        docked: card.left >= rect("[data-live-activity]").right && card.right <= input.right && card.bottom <= input.top,
        adjacent: name.left >= cache.right && name.left - cache.right <= 24,
        aligned: timing.height === picker.height && rect("[data-composer-toolbar]").height === timing.height,
      }
    })).toEqual({ docked: true, adjacent: true, aligned: true })
  }
  await expect.poll(background).not.toBe(idle)
  expect((await surface.boundingBox())!.height).toBe(initial.height)
  await toggle.click()
  await expect(column.locator(".progress-toggle")).toHaveAttribute("aria-expanded", "true")
  await expect(page.locator("[data-progress-preview=agents]")).toBeVisible()
  await expect(heading).toHaveAttribute("aria-expanded", "true")
  await page.keyboard.press("Escape")
  await column.evaluate(el => { el.style.maxWidth = "600px" })
  await expect(column.locator("[data-prefix-cache]")).toBeHidden()
  await expect(column.locator(".composer-delivery select")).toBeVisible()
  await expect.poll(async () => (await surface.boundingBox())!.height).toBe(initial.height)
  expect(state.observation.pageErrors).toEqual([])
})

test("task and agent progress stays in one line while previews float above the editor", async ({ page }) => {
  const state = await fixture(page)
  const items = [
    { id: "start", description: "Outline", status: "completed", notes: "", depends_on: [] },
    { id: "edit", description: "Check the menu", status: "in_progress", notes: "", depends_on: ["start"] },
  ]
  await page.route("**/api/v1/task/" + rootId, route => route.fulfill({ json: { session_id: rootId, items, version: 1 } }))
  await page.emulateMedia({ reducedMotion: "reduce" })
  await page.goto(standaloneScenario.entryUrl)
  const group = page.locator("[data-composer-column] [data-composer-progress]")
  const tasks = group.locator("[data-progress-card=tasks]")
  const agents = group.locator("[data-progress-card=agents]")
  const taskToggle = tasks.locator(".progress-toggle")
  const agentToggle = agents.locator(".progress-toggle")
  const panel = page.locator("#right-workbench")
  const input = page.locator("#lotus-message-input")
  await expect.poll(() => state.treeSubscribed && state.channels.has("agent." + rootId)).toBe(true)
  await expect(taskToggle).toHaveAccessibleName("展开 · 任务图")
  await expect(agentToggle).toHaveAccessibleName("展开 · 子代理")
  await expect(agents.locator(".progress-count")).toHaveText("1 / 3")
  await expect(agents.locator(".progress-heading")).toHaveAccessibleDescription("本会话已完成 1 / 3 · 失败")
  await expect(page.locator("[data-history-viewport] [data-progress-card]")).toHaveCount(0)
  const surface = page.locator("[data-composer-surface]")
  const preview = page.locator("[data-progress-preview]")
  await expect(preview).toHaveCount(0)
  await input.fill("Keep this draft")
  const initial = (await group.boundingBox())!, editor = (await surface.boundingBox())!
  const activity = (await page.locator("[data-live-activity]").boundingBox())!
  expect(initial.x).toBeGreaterThanOrEqual(activity.x + activity.width)
  expect(initial.y + initial.height / 2).toBeCloseTo(activity.y + activity.height / 2, 0)
  expect(initial.height).toBeLessThanOrEqual(36)
  expect(editor.y - initial.y - initial.height).toBeLessThanOrEqual(8)
  const first = (await tasks.boundingBox())!, second = (await agents.boundingBox())!
  expect(first.y).toBeCloseTo(second.y, 1)
  expect(first.x + first.width).toBeLessThanOrEqual(second.x)
  expect(first.x).toBeGreaterThanOrEqual(editor.x)
  expect(second.x + second.width).toBeLessThanOrEqual(editor.x + editor.width)
  await agentToggle.press("Enter")
  await expect(agentToggle).toHaveAccessibleName("收起 · 子代理")
  await expect(preview).toHaveAttribute("data-progress-preview", "agents")
  await expect(preview.locator(".progress-step").first()).toBeFocused()
  const floating = (await preview.boundingBox())!
  expect(floating.y + floating.height).toBeLessThanOrEqual(initial.y)
  expect(Math.abs(floating.x + floating.width / 2 - editor.x - editor.width / 2)).toBeLessThan(1)
  expect(await surface.boundingBox()).toEqual(editor)
  await expect(panel).toBeHidden()
  await page.keyboard.press("Escape")
  await expect(agentToggle).toBeFocused()
  await expect(preview).toHaveCount(0)
  state.emit({ type: "task_list_item_progress", session_id: rootId, item_id: "edit", status: "completed", version: 2, tool_calls_count: 1 })
  await expect(tasks.locator(".progress-count")).toHaveText("2 / 2")
  await expect(tasks.locator(".progress-track[data-complete] > span")).toHaveCSS("transform", "matrix(1, 0, 0, 1, 0, 0)")
  await expect(tasks.locator(".progress-symbol svg")).toBeVisible()
  await expect(tasks.locator(".activity-pulse")).toHaveCount(0)
  expect(await surface.boundingBox()).toEqual(editor)
  await expect(taskToggle).toHaveAttribute("aria-expanded", "false")
  await expect(preview).toHaveCount(0)
  await taskToggle.press("Space")
  await expect(preview).toHaveAttribute("data-progress-preview", "tasks")
  await taskToggle.click()
  await expect(preview).toHaveCount(0)
  await tasks.locator(".progress-heading").press("Tab")
  await expect(taskToggle).toBeFocused()
  await tasks.locator(".progress-heading").click()
  await expect(panel.locator("[data-task-id=edit]")).toBeVisible()
  await panel.getByRole("button", { name: "收起工作面板" }).click()
  await expect(taskToggle).toHaveAttribute("aria-expanded", "false")
  await agentToggle.click()
  await expect(preview).toHaveAttribute("data-progress-preview", "agents")
  await input.click()
  await expect(preview).toHaveCount(0)
  await expect(input).toBeFocused()
  await expect(input).toHaveText("Keep this draft")
  expect(state.observation.pageErrors).toEqual([])
})

test("progress stays in one line below the goal and loop header when reading earlier messages", async ({ page }) => {
  const state = await fixture(page, undefined, "2026.11.33")
  const messages = Array.from({ length: 40 }, (_, i) => user("Earlier message " + i))
  await page.route("**/api/v1/history/" + rootId, route => route.fulfill({ json: {
    session_id: rootId, messages, gold_config: { enabled: true, goal: "Check the layout", resume_after_restart: false },
  } }))
  await page.route("**/api/v1/sessions/" + rootId + "/loop", route => route.fulfill({ json: {
    session_id: rootId, loop: { state: "paused", prompt: "Check build", mode: "fixed", interval_seconds: 300,
      next_fire_at: null, last_run_status: null, expires_at: new Date(Date.now() + 604_800_000).toISOString() },
  } }))
  await page.route("**/api/v1/task/" + rootId, route => route.fulfill({ json: { session_id: rootId, items: [
    { id: "edit", description: "Check the menu", status: "in_progress", notes: "", depends_on: [] },
  ], version: 1 } }))
  await page.goto(standaloneScenario.entryUrl)
  const group = page.locator("[data-composer-progress]")
  const features = page.locator("[data-session-feature-trigger]")
  await expect(features).toHaveAccessibleName(/目标.*循环/)
  await expect(group.locator(".progress-count")).toHaveText(["0 / 1", "1 / 3"])
  await expect.poll(() => state.channels.has("agent." + rootId)).toBe(true)
  for (const id of ["first", "second"]) {
    state.emit({ type: "tool_start", tool_call_id: id, tool_name: "Read", arguments: { file_path: `/tmp/${id}.md` } })
  }
  const active = page.locator("[data-activity-toggle]")
  await expect(active).toHaveAccessibleDescription(/second.md.*2.*2 次工具调用/)
  for (const width of [500, 390, 320]) {
    await page.setViewportSize({ width, height: 740 })
    // The desktop sidebar releases its reserved width on the resize notification.
    // Take one frame's measurements after the chat owns the full narrow viewport.
    await expect(page.locator("#sidebar-panel")).toHaveCSS("width", "0px")
    const tool = active.locator("[data-process-current] span").first()
    await expect(tool).toBeVisible()
    await expect.poll(() => tool.evaluate(el => el.clientWidth > 0 && el.scrollWidth <= el.clientWidth)).toBe(true)
    const { bar, plans, editor } = await group.evaluate(element => {
      const rect = (selector: string) => element.ownerDocument.querySelector(selector)!.getBoundingClientRect().toJSON()
      return { bar: element.getBoundingClientRect().toJSON(), plans: rect("[data-session-feature-trigger]"), editor: rect("[data-composer-surface]") }
    })
    expect(plans.x).toBeGreaterThanOrEqual(0)
    expect(plans.x + plans.width).toBeLessThanOrEqual(width)
    expect(plans.y + plans.height).toBeLessThan(bar.y)
    expect(bar.x).toBeGreaterThanOrEqual(editor.x)
    expect(bar.x + bar.width).toBeLessThanOrEqual(editor.x + editor.width)
    expect(bar.y + bar.height).toBeLessThanOrEqual(editor.y)
    const scope = group.locator(".progress-scope")
    await expect(scope).toBeVisible()
    await expect(scope).toHaveText("本会话已完成")
    expect(await scope.evaluate(label => {
      const box = label.getBoundingClientRect()
      const mount = label.closest("[data-progress-mount]")!.getBoundingClientRect()
      return box.left >= mount.left && box.right <= mount.right && label.scrollWidth <= label.clientWidth
    })).toBe(true)
    expect(await group.locator(".progress-count").evaluateAll(labels =>
      labels.every(label => label.scrollWidth <= label.clientWidth))).toBe(true)
  }
  const viewport = page.locator("[data-history-viewport]")
  await expect.poll(() => viewport.evaluate(node => node.scrollTop)).toBeGreaterThan(0)
  const before = await group.boundingBox()
  await viewport.press("Home")
  await expect.poll(() => viewport.evaluate(node => node.scrollTop)).toBe(0)
  expect(await group.boundingBox()).toEqual(before)
  await features.click()
  await expect(page.locator("[data-session-feature-panel]")).toBeVisible()
  expect(state.observation.pageErrors).toEqual([])
})

test("folded tasks announce activity and blockers without reopening on updates", async ({ page }) => {
  const state = await fixture(page)
  const items = [
    { id: "edit", description: "Check the menu", status: "in_progress", notes: "", depends_on: [] },
    { id: "review", description: "Review", status: "pending", notes: "", depends_on: [] },
  ]
  await page.route("**/api/v1/task/" + rootId, route => route.fulfill({ json: { session_id: rootId, items, version: 1 } }))
  await page.goto(standaloneScenario.entryUrl)
  const tasks = page.locator("[data-progress-card=tasks]")
  const toggle = tasks.locator(".progress-toggle")
  const heading = tasks.locator(".progress-heading")
  await expect.poll(() => state.channels.has("agent." + rootId)).toBe(true)
  await expect(heading).toHaveAccessibleDescription("已完成 0 / 2 · 进行中")
  await expect(heading.locator(".activity-pulse")).toBeVisible()
  state.emit({ type: "task_list_item_progress", session_id: rootId, item_id: "review", status: "blocked", version: 2, tool_calls_count: 1 })
  await expect(heading).toHaveAccessibleDescription("已完成 0 / 2 · 受阻")
  await expect(heading).toHaveAttribute("title", /受阻/)
  await expect(toggle).toHaveAttribute("aria-expanded", "false")
  state.emit({ type: "task_list_item_progress", session_id: rootId, item_id: "edit", status: "completed", version: 3, tool_calls_count: 1 })
  await expect(heading).toHaveAccessibleDescription("已完成 1 / 2 · 受阻")
  await expect(page.locator("[data-progress-preview]")).toHaveCount(0)
  expect(state.observation.pageErrors).toEqual([])
})

test("saved terminal states survive unordered legacy events and reconnect without completing a newer activation", async ({ page }, testInfo) => {
  const state = await fixture(page)
  await page.goto(standaloneScenario.entryUrl)
  const card = (id: string) => page.locator(`[data-subagent-id="${id}"]`).first()
  // The finished first turn folds its spawn records behind the turn divider;
  // open that fold to reach the child conversation rows.
  const turnDivider = page.locator("[data-turn-toggle]").first()
  await expect(turnDivider).toHaveAttribute("aria-expanded", "false")
  await turnDivider.focus(); await turnDivider.press("Enter")
  await expect(turnDivider).toHaveAttribute("aria-expanded", "true")
  await expect(card("actor-0")).toHaveAttribute("data-subagent-status", "done")
  await expect(card("actor-1")).toHaveAttribute("data-subagent-status", "error")
  await expect(card("actor-2")).toHaveAttribute("data-subagent-status", "cancelled")
  const open = card("actor-0").getByRole("button", { name: "打开 actor-0 的会话" })
  await expect(open).toHaveAccessibleDescription("完成")
  await expect.poll(() => state.channels.has(`agent.${rootId}`)).toBe(true)
  const node = state.snapshot.nodes[1]
  Object.assign(node, { logical_state: "active", revision: { session_metadata_version: 8, actor_directory_revision: 3 },
    activation: { activation_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", attempt: 2, status: "running" } })
  state.snapshot.stream_cursor = cursor(2); state.refresh()
  await expect(card("actor-0")).toHaveAttribute("data-subagent-status", "running")
  const beforeOldEvents = state.reads
  for (const status of ["completed", "cancelled", "error", "completed"]) state.emit({ type: "sub_agent_completed", parent_session_id: rootId, child_session_id: "actor-0", status })
  await expect.poll(() => state.reads).toBeGreaterThan(beforeOldEvents)
  await expect(card("actor-0")).toHaveAttribute("data-subagent-status", "running")
  const beforeReconnect = state.reads
  state.reconnect()
  await expect.poll(() => state.sockets).toBeGreaterThan(1)
  await expect.poll(() => state.reads).toBeGreaterThan(beforeReconnect)
  await expect(card("actor-0")).toHaveAttribute("data-subagent-status", "running")
  Object.assign(node, { logical_state: "cold", activation: { ...node.activation!, status: "succeeded" } })
  node.revision.session_metadata_version += 1; state.snapshot.stream_cursor = cursor(3); state.refresh()
  await expect(card("actor-0")).toHaveAttribute("data-subagent-status", "done")
  await expect(open).toHaveAccessibleDescription("完成")
  await expect(card("actor-2").getByRole("button")).toHaveAccessibleDescription("已取消")
  await page.screenshot({ path: testInfo.outputPath("subagent-terminal-states.png"), animations: "disabled" })
  expect(state.observation.pageErrors).toEqual([])
  expect(state.observation.httpRequests.some(({ method, url }) => method === "POST" && /execute|dispatch/.test(new URL(url).pathname))).toBe(false)
})

test("a tree gap leaves running transcript cards and the subagent tree stationary until a covering read", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium", "The transcript and subagent tree must be visible together")
  const state = await fixture(page)
  const running = [state.snapshot.nodes[1], state.snapshot.nodes[3]]
  for (const node of running) {
    node.logical_state = "active"
    node.activation!.status = "running"
  }
  state.history.unshift(...Array.from({ length: 12 }, (_, index) => user(`Earlier turn ${index}`)))

  let heldReads = 0
  let waitForSnapshot: Promise<void> | undefined
  await page.route(`**/api/v1/actors/${rootId}/snapshot?*`, async (route) => {
    if (waitForSnapshot) {
      heldReads += 1
      await waitForSnapshot
    }
    await route.fulfill({ json: state.snapshot })
  })

  await page.goto(standaloneScenario.entryUrl)
  await page.getByRole("button", { name: "查看子代理树", exact: true }).click()
  const pane = page.locator("[data-subagents-pane]")
  const treeRow = pane.locator('[data-actor-id="actor-0"]')
  await expect(treeRow.locator("[data-actor-status]")).toHaveAttribute("data-actor-status", "running")

  const viewport = page.locator("[data-chat-body] [data-history-viewport]")
  const first = viewport.locator('[data-subagent-id="actor-0"]')
  const second = viewport.locator('[data-subagent-id="actor-2"]')
  const anchor = viewport.getByText("Second turn", { exact: true })
  await viewport.locator('[data-history-entry-key="collapsed-turn-answer-1"] [data-turn-toggle]').click()
  await expect(first).toHaveAttribute("data-subagent-status", "running")
  await expect(second).toHaveAttribute("data-subagent-status", "running")
  const open = first.getByRole("button", { name: "打开 actor-0 的会话" })
  await open.focus()
  await expect(first).toBeInViewport()
  await expect(second).toBeInViewport()
  await expect(anchor).toBeInViewport()
  await expect.poll(() => state.treeSubscribed).toBe(true)
  await page.evaluate(async () => { await document.fonts.ready })
  await page.screenshot({ path: testInfo.outputPath("subagent-refresh-before.png"), animations: "disabled" })

  const elements = {
    viewport: await viewport.elementHandle(), first: await first.elementHandle(), second: await second.elementHandle(),
    anchor: await anchor.elementHandle(), treeRow: await treeRow.elementHandle(),
    treeScroll: await pane.locator("[data-actor-tree-scroll]").elementHandle(),
  }
  const frameProbe = await page.evaluateHandle(({ viewport, first, second, anchor, treeRow, treeScroll }) => {
    const round = (value: number) => Math.round(value)
    const sample = () => ({
      cards: [first, second].map((card) => ({
        connected: card.isConnected,
        status: card.getAttribute("data-subagent-status"),
        top: round(card.getBoundingClientRect().top),
        height: round(card.getBoundingClientRect().height),
      })),
      anchorConnected: anchor.isConnected,
      anchorTop: round(anchor.getBoundingClientRect().top - viewport.getBoundingClientRect().top),
      transcriptScroll: round(viewport.scrollTop),
      distanceFromBottom: round(viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop),
      treeConnected: treeRow.isConnected,
      treeTop: round(treeRow.getBoundingClientRect().top),
      treeHeight: round(treeRow.getBoundingClientRect().height),
      treeViewportHeight: round(treeScroll.getBoundingClientRect().height),
      treeScroll: round(treeScroll.scrollTop),
    })
    const frames = [sample()]
    let nextFrame: number
    const collect = () => {
      frames.push(sample())
      nextFrame = requestAnimationFrame(collect)
    }
    nextFrame = requestAnimationFrame(collect)
    return { frames, stop: () => cancelAnimationFrame(nextFrame) }
  }, elements)
  const frameCount = () => frameProbe.evaluate(({ frames }) => frames.length)
  await expect.poll(frameCount).toBeGreaterThanOrEqual(2)
  const { before, startIndex } = await frameProbe.evaluate(({ frames }) => ({ before: frames.at(-1)!, startIndex: frames.length }))
  expect(before.transcriptScroll).toBeGreaterThan(0)
  expect(before.cards.every((card) => card.connected && card.status === "running" && card.height > 0)).toBe(true)

  let releaseSnapshot!: () => void
  waitForSnapshot = new Promise<void>((resolve) => { releaseSnapshot = resolve })
  try {
    state.snapshot.stream_cursor = cursor(2)
    state.refresh("gap")
    await expect.poll(() => heldReads).toBeGreaterThanOrEqual(2)
    await expect(pane.locator("[data-actor-gap]")).toBeVisible()
    const progress = page.locator("[data-progress-card=agents]")
    await expect(progress.locator(".activity-pulse, .progress-track")).toHaveCount(0)
    await expect(progress.locator(".progress-heading")).toContainText("未确认")
    await expect.poll(frameCount).toBeGreaterThanOrEqual(startIndex + 6)
    await expect(page.locator("[data-subagent-error]")).toBeVisible()
    const noticeIndex = await frameCount()
    await expect.poll(frameCount).toBeGreaterThanOrEqual(noticeIndex + 6)
    await page.screenshot({ path: testInfo.outputPath("subagent-refresh-held.png"), animations: "disabled" })
    await expect(pane.locator("[data-team-overview]")).toHaveAttribute("aria-busy", "true")
    const during = await frameProbe.evaluate(({ frames }, start) => frames.slice(start), startIndex)
    const firstChange = during.find((frame) => JSON.stringify(frame) !== JSON.stringify(before))
    expect(firstChange ?? before).toEqual(before)
    await expect(open).toBeFocused()
  } finally {
    running[0].logical_state = "cold"
    running[0].activation!.status = "succeeded"
    running[0].revision.actor_directory_revision = 3
    waitForSnapshot = undefined
    releaseSnapshot()
    await frameProbe.evaluate(({ stop }) => stop())
  }

  await expect(first).toHaveAttribute("data-subagent-status", "done")
  await expect(second).toHaveAttribute("data-subagent-status", "running")
  await expect(open).toBeFocused()
  await expect(page.locator("[data-progress-card=agents] .progress-count")).toHaveText("1 / 3")
  await expect(pane.locator("[data-actor-gap]")).toHaveCount(0)
  await expect(treeRow.locator("[data-actor-status]")).toHaveAttribute("data-actor-status", "completed")
  await page.screenshot({ path: testInfo.outputPath("subagent-refresh-recovered.png"), animations: "disabled" })
  expect(state.observation.pageErrors).toEqual([])
})

test("repeated subagent refreshes preserve scrolled historical messages with the workbench closed", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium", "Main transcript desktop reading regression")
  const state = await fixture(page)
  const child = state.snapshot.nodes[3]
  child.logical_state = "active"
  child.activation!.status = "running"
  const detail = "A saved observation from an earlier turn remains visible while the subagent works. "
  state.history.unshift(...Array.from({ length: 72 }, (_, index) => ({
    ...user(`earlier-reading-${index}`),
    content: `Earlier reading message ${index}${index % 3 === 0 ? `\n${detail.repeat(3 + index % 5).trim()}` : ""}`,
  })))

  let snapshotReads = 0
  let hold: Promise<void> | undefined
  await page.route(`**/api/v1/actors/${rootId}/snapshot?*`, async (route) => {
    snapshotReads += 1
    await hold
    await route.fulfill({ json: state.snapshot })
  })
  await page.goto(standaloneScenario.entryUrl)
  const workbench = page.locator("#right-workbench")
  const viewport = page.locator("[data-chat-body] [data-history-viewport]")
  const card = viewport.locator('[data-subagent-id="actor-2"]')
  await expect(workbench).toBeHidden()
  await expect(card).toHaveAttribute("data-subagent-status", "running")
  await expect.poll(() => state.treeCursor).toBe(cursor(1))
  await viewport.hover()
  await page.mouse.wheel(0, -1040)
  await expect(page.getByRole("button", { name: "滚动到底部", exact: true })).toBeVisible()
  const anchorText = await viewport.evaluate((element) => {
    const { top, bottom } = element.getBoundingClientRect()
    return [...element.querySelectorAll('[data-message-role="user"]')].find((message) => {
      const bounds = message.getBoundingClientRect()
      return message.textContent?.startsWith("Earlier reading message ") && bounds.top >= top + 40 && bounds.bottom <= bottom
    })?.textContent
  })
  expect(anchorText).toBeTruthy()
  const anchor = viewport.getByText(anchorText!, { exact: true })
  await expect(anchor).toBeInViewport()
  await page.evaluate(async () => { await document.fonts.ready })

  const trace = await page.evaluateHandle(({ viewport, anchor }) => {
    const sample = () => ({
      connected: anchor.isConnected,
      textTop: Math.round(anchor.getBoundingClientRect().top - viewport.getBoundingClientRect().top),
      scrollTop: Math.round(viewport.scrollTop),
      scrollHeight: viewport.scrollHeight,
      viewportHeight: viewport.clientHeight,
    })
    const samples = [sample()]
    let frame: number
    const collect = () => {
      samples.push(sample())
      frame = requestAnimationFrame(collect)
    }
    frame = requestAnimationFrame(collect)
    return { samples, stop: () => cancelAnimationFrame(frame) }
  }, { viewport: await viewport.elementHandle(), anchor: await anchor.elementHandle() })
  const frameCount = () => trace.evaluate(({ samples }) => samples.length)
  await expect.poll(frameCount).toBeGreaterThanOrEqual(6)
  const { baseline, startIndex } = await trace.evaluate(({ samples }) => ({ baseline: samples.at(-1)!, startIndex: samples.length }))
  expect(baseline.scrollTop).toBeGreaterThan(0)
  expect(baseline.scrollHeight - baseline.scrollTop - baseline.viewportHeight).toBeGreaterThan(500)

  const notice = page.locator("[data-subagent-error]")
  const noticeLayouts: Array<{ inTranscript: boolean; position: string }> = []
  const stopTrace = () => trace.evaluate(({ samples, stop }, start) => {
    stop()
    return samples.slice(start)
  }, startIndex)
  let during: Awaited<ReturnType<typeof stopTrace>>
  try {
    for (const revision of [2, 3, 4]) {
      const previousReads = snapshotReads
      let release!: () => void
      hold = new Promise<void>((resolve) => { release = resolve })
      try {
        state.snapshot.stream_cursor = cursor(revision)
        state.refresh("gap")
        await expect.poll(() => snapshotReads).toBeGreaterThan(previousReads)
        await expect(notice).toBeVisible()
        const noticeIndex = await frameCount()
        await expect.poll(frameCount).toBeGreaterThanOrEqual(noticeIndex + 6)
        noticeLayouts.push(await notice.evaluate((element) => ({
          inTranscript: !!element.closest("[data-history-viewport]"), position: getComputedStyle(element.parentElement!).position,
        })))
        if (revision === 2) await page.screenshot({ path: testInfo.outputPath("subagent-refresh-closed-held.png"), animations: "disabled" })
        await expect(workbench).toBeHidden()
      } finally {
        hold = undefined
        release()
      }
      await expect.poll(() => state.treeCursor).toBe(cursor(revision))
      await expect(notice).toHaveCount(0)
    }
  } finally {
    during = await stopTrace()
    await testInfo.attach("historical-message-refresh-frames", {
      body: JSON.stringify({ anchorText, baseline, during, noticeLayouts }), contentType: "application/json",
    })
  }
  const firstChange = during.find((frame) => JSON.stringify(frame) !== JSON.stringify(baseline))
  expect(firstChange ?? baseline).toEqual(baseline)
  expect(noticeLayouts).toEqual(Array(3).fill({ inTranscript: false, position: "absolute" }))
  await page.getByRole("button", { name: "滚动到底部", exact: true }).click()
  await expect(card).toHaveAttribute("data-subagent-status", "running")
  expect(state.observation.pageErrors).toEqual([])
})

test("new turns, status refreshes and reload keep old cards at their originating activity", async ({ page }, testInfo) => {
  const state = await fixture(page)
  await page.goto(standaloneScenario.entryUrl)
  const origin = (id: string) => page.locator(`[data-subagent-id="${id}"]`).first().evaluate((node) => node.closest("[data-history-entry-key]")?.getAttribute("data-history-entry-key"))
  // The finished first turn folds its middle behind the divider keyed by the
  // turn's summary; the spawn records and their cards live inside that fold.
  // Reveal the folded middle before interacting with its cards.
  const turn = page.locator('[data-history-entry-key="collapsed-turn-answer-1"] [data-turn-toggle]')
  await turn.click()
  await expect.poll(() => origin("actor-0")).toBe("collapsed-turn-answer-1")
  await expect.poll(() => origin("actor-1")).toBe("collapsed-turn-answer-1")
  await expect.poll(() => origin("actor-2")).toBe("activity-create-3")
  const open = page.locator('[data-subagent-id="actor-0"]').first().getByRole("button", { name: "打开 actor-0 的会话" })
  await expect(open).toBeVisible()
  const ids = await page.locator('[data-history-entry-key="collapsed-turn-answer-1"] [data-subagent-id]').evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-subagent-id")))
  state.history.push(user("Third turn"), { id: "tasks", role: "assistant", content: "", created_at: at,
    tool_calls: [{ id: "tasks", function: { name: "TaskList", arguments: "{}" } }] })
  await expect.poll(() => state.channels.has(`agent.${rootId}`)).toBe(true)
  state.emit({ type: "message_appended", session_id: rootId })
  await expect(page.getByText("Third turn", { exact: true })).toBeVisible()
  await expect.poll(() => origin("actor-0")).toBe("collapsed-turn-answer-1")
  expect(await page.locator('[data-history-entry-key="collapsed-turn-answer-1"] [data-subagent-id]').evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-subagent-id")))).toEqual(ids)
  await expect(open).toBeVisible()
  await page.reload()
  await expect(turn).toHaveAttribute("aria-expanded", "false")
  await turn.click()
  await expect.poll(() => origin("actor-0")).toBe("collapsed-turn-answer-1")
  await expect.poll(() => origin("actor-2")).toBe("activity-create-3")
  await page.screenshot({ path: testInfo.outputPath("subagent-stable-turns.png"), animations: "disabled" })
  expect(state.observation.pageErrors).toEqual([])
})

test("a denied snapshot shows unconfirmed states and an explicit retry", async ({ page }) => {
  const state = await fixture(page); state.setDenied(true)
  await page.goto(standaloneScenario.entryUrl)
  await expect(page.locator("[data-subagent-error]")).toBeVisible()
  const progress = page.locator("[data-progress-card=agents]")
  await expect(progress).toContainText("未确认")
  await expect(progress.locator("[data-progress-agent], .progress-track")).toHaveCount(0)
  await page.locator("[data-turn-toggle]").first().press("Enter")
  await expect(page.locator('[data-subagent-id="actor-0"]').first()).toHaveAttribute("data-subagent-status", "unknown")
  state.setDenied(false)
  await page.getByRole("button", { name: "刷新代理状态" }).click()
  await expect(page.locator('[data-subagent-id="actor-0"]').first()).toHaveAttribute("data-subagent-status", "done")
  await expect(page.locator("[data-subagent-error]")).toHaveCount(0)
})

test("the child conversation row follows its creating activity from live output to recorded history", async ({ page }) => {
  const state = await fixture(page)
  state.history.splice(1)
  await page.goto(standaloneScenario.entryUrl)
  const transcript = page.locator("[data-message-list-content]")
  await expect(transcript.getByText("First turn", { exact: true })).toBeVisible()
  await expect.poll(() => state.channels.has(`agent.${rootId}`)).toBe(true)

  const birthCall = "handoff-create"
  state.emit({ type: "tool_start", tool_call_id: birthCall, tool_name: "sub_agent", arguments: { action: "create" } })
  state.emit({ type: "tool_complete", tool_call_id: birthCall, result: { success: true, result: JSON.stringify({ child_session_id: "actor-0" }) } })
  state.emit({ type: "token", content: "Birth answer" })

  const card = transcript.locator('[data-subagent-id="actor-0"]')
  const open = card.getByRole("button", { name: "打开 actor-0 的会话" })
  await expect(transcript.locator('[data-process-activity] + [data-subagent-group] [data-subagent-id="actor-0"]')).toBeVisible()
  await expect(transcript.locator('[data-history-entry-key] [data-subagent-id="actor-0"]')).toHaveCount(0)
  await expect(card).toHaveCount(1)
  await expect(open).toBeVisible()
  await expect(transcript.getByText("Birth answer", { exact: true })).toBeVisible()
  expect(await card.evaluate((node) => {
    const answer = [...node.closest("[data-message-list-content]")!.querySelectorAll('[data-message-role="assistant"]')]
      .find((body) => body.textContent === "Birth answer")
    return !!answer && !!(node.compareDocumentPosition(answer) & Node.DOCUMENT_POSITION_FOLLOWING)
  })).toBe(true)

  state.history.push(...spawn(birthCall, "actor-0"), {
    id: "birth-summary", role: "assistant", phase: "final_answer", content: "Birth answer", created_at: at,
  })
  state.finishRun()
  state.emit({ type: "complete", content: "" })
  state.emit({ type: "message_appended", session_id: rootId })
  const fold = transcript.locator('[data-history-entry-key="collapsed-turn-birth-summary"]')
  await fold.locator("[data-turn-toggle]").click()
  await expect(fold.locator('[data-subagent-id="actor-0"]')).toHaveCount(1)
  await expect(card).toHaveCount(1)
  await expect(open).toBeVisible()
  const persistedCard = await card.elementHandle()

  const actor = state.snapshot.nodes[1]
  Object.assign(actor, { logical_state: "active", revision: { session_metadata_version: 8, actor_directory_revision: 3 },
    activation: { activation_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", attempt: 2, status: "running" } })
  state.snapshot.stream_cursor = cursor(2)
  state.refresh()
  await expect(card).toHaveAttribute("data-subagent-status", "running")
  expect(await card.evaluate((element, original) => element === original, persistedCard)).toBe(true)
  Object.assign(actor, { logical_state: "cold", activation: { ...actor.activation!, status: "cancelled" } })
  actor.revision.session_metadata_version += 1
  state.snapshot.stream_cursor = cursor(3)
  state.refresh()
  await expect(card).toHaveAttribute("data-subagent-status", "cancelled")
  await expect(fold.locator('[data-subagent-id="actor-0"]')).toHaveCount(1)
  await open.press("Enter")
  await expect(page.locator("#right-workbench").getByText("Transcript for actor-0", { exact: true })).toBeVisible()
  expect(state.observation.pageErrors).toEqual([])
})

test("a remounted child row opens the original transcript in one click without prefetching it", async ({ page }, testInfo) => {
  const state = await fixture(page)
  await page.goto(standaloneScenario.entryUrl)
  // Reveal the finished first turn's folded middle before using its cards.
  await page.locator("[data-turn-toggle]").first().click()
  const card = page.locator('[data-subagent-id="actor-0"]').first()
  const open = card.getByRole("button", { name: "打开 actor-0 的会话" })
  await expect(open).toBeVisible()
  const childReads = () => state.requests.filter((url) => ["/api/v1/history/actor-0", "/api/v1/sessions/actor-0/history"].includes(new URL(url).pathname)).length
  expect(childReads()).toBe(0)
  state.history.push(...Array.from({ length: 100 }, (_, index) => user(`Later turn ${index}`)))
  await expect.poll(() => state.channels.has(`agent.${rootId}`)).toBe(true)
  state.emit({ type: "message_appended", session_id: rootId })
  const content = page.locator("[data-message-list-content]")
  await expect(page.getByText("Later turn 99", { exact: true })).toBeAttached()
  await content.evaluate((node) => { node.parentElement!.scrollTop = node.parentElement!.scrollHeight })
  await expect(card).toHaveCount(0)
  // Release the existing bottom pin through actual reader input.
  await content.locator("..").hover({ position: { x: 32, y: 12 } })
  await page.mouse.wheel(0, -100000)
  await expect(open).toBeVisible()
  expect(childReads()).toBe(0)
  const bounds = await open.boundingBox()
  expect(bounds!.x).toBeGreaterThanOrEqual(0)
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(page.viewportSize()!.width)
  await page.screenshot({ path: testInfo.outputPath("subagent-conversation-row.png"), animations: "disabled" })
  const mainHeading = page.locator('header[role="banner"] h1')
  const activeTitle = await mainHeading.textContent()
  await open.click()
  await expect(page.locator("#right-workbench").getByText("Transcript for actor-0", { exact: true })).toBeVisible()
  await expect(mainHeading).toHaveText(activeTitle!)
  expect(childReads()).toBeGreaterThan(0)
  expect(state.requests.some((url) => new URL(url).pathname === "/api/v1/history/actor-0")).toBe(false)
  expect(state.observation.pageErrors).toEqual([])
})

test("an unanchored child opens directly with Space", async ({ page }, testInfo) => {
  const state = await fixture(page)
  state.history.splice(1, 2)
  await page.goto(standaloneScenario.entryUrl)
  const card = page.locator('[data-subagent-id="actor-0"]').first()
  await expect(card).toHaveAttribute("data-subagent-status", "done")
  expect(await card.evaluate((node) => node.closest("[data-history-entry-key]")?.getAttribute("data-history-entry-key") ?? null)).toBeNull()
  await expect(card.locator("..", { has: page.getByText("无法确认发起轮次。", { exact: true }) })).toBeVisible()
  const open = card.getByRole("button", { name: "打开 actor-0 的会话" })
  await open.focus()
  await open.press("Space")
  await expect(page.locator("#right-workbench").getByText("Transcript for actor-0", { exact: true })).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath("subagent-open-conversation.png"), animations: "disabled" })
  expect(state.observation.pageErrors).toEqual([])
})

test("pages finished unanchored subagents and opens the selected older transcript", async ({ page }, testInfo) => {
  const snapshot = actorSnapshotFixture(rootId, 149, cursor(1))
  const children = snapshot.nodes.slice(1)
  for (const node of children) {
    node.parent_actor_id = rootId
    node.depth = 1
  }
  const state = await fixture(page, snapshot)
  state.history.splice(0, state.history.length, user("Review work"))
  for (const [index, node] of children.entries()) {
    const status = index === 147 ? "running" : index === 148 ? "reserved" : "succeeded"
    node.logical_state = status === "succeeded" ? "cold" : "active"
    node.revision.actor_directory_revision = 2
    node.activation = { activation_id: `${String(index + 1).padStart(8, "0")}-aaaa-4aaa-8aaa-aaaaaaaaaaaa`, attempt: 1, status }
    state.rows[index + 1].created_at = new Date(Date.parse(at) + index * 1_000).toISOString()
  }
  await page.goto(standaloneScenario.entryUrl)
  const group = page.locator("[data-subagent-group]").filter({ has: page.locator('[data-subagent-id="actor-148"]') })
  const card = (id: string) => group.locator(`[data-subagent-id="${id}"]`)
  const tabs = group.getByRole("navigation", { name: "已结束的子会话分页" })
  const finished = group.locator('[data-subagent-status="done"]')
  const older = card("actor-126")
  const reads = () => state.requests.filter((url) => [
    "/api/v1/history/actor-126", "/api/v1/sessions/actor-126/history",
  ].includes(new URL(url).pathname)).length
  await expect(finished).toHaveCount(20)
  await expect(card("actor-146")).toHaveCount(1)
  await expect(older).toHaveCount(0)
  await expect(card("actor-147")).toHaveAttribute("data-subagent-status", "running")
  await expect(card("actor-148")).toHaveAttribute("data-subagent-status", "queued")
  const previous = tabs.getByRole("button", { name: "上一页" })
  await expect(previous).toBeDisabled()

  const viewport = page.locator("[data-message-list-content]").locator("..")
  await viewport.hover({ position: { x: 32, y: 12 } })
  await page.mouse.wheel(0, -100000)
  await expect(tabs).toBeInViewport()
  const next = tabs.getByRole("button", { name: "下一页" })
  await next.focus()
  await next.press("Enter")
  await expect(tabs.getByText("已结束子会话 · 第 2 页，共 8 页", { exact: true })).toBeVisible()
  await expect(finished).toHaveCount(20)
  await expect(card("actor-146")).toHaveCount(0)
  await expect(card("actor-147")).toHaveCount(1)
  await expect(card("actor-148")).toHaveCount(1)
  await tabs.scrollIntoViewIfNeeded()
  await expect(tabs).toBeInViewport()
  const screenshot = await page.screenshot({ path: testInfo.outputPath("finished-subagent-pages.png"), animations: "disabled" })
  await testInfo.attach("Finished subagent page", { body: screenshot, contentType: "image/png" })

  await previous.click()
  await expect(card("actor-146")).toBeVisible()
  await next.click()
  await expect(older).toBeVisible()
  const runningRow = card("actor-147").getByRole("button", { name: "打开 actor-147 的会话" })
  await runningRow.focus()
  await expect.poll(() => state.treeSubscribed).toBe(true)
  const recent = children[147]
  recent.logical_state = "cold"
  recent.activation!.status = "succeeded"
  recent.revision.session_metadata_version += 1
  state.snapshot.stream_cursor = cursor(2)
  state.refresh()
  await expect(card("actor-147")).toHaveAttribute("data-subagent-status", "done")
  await expect(runningRow).toBeFocused()
  await expect(tabs.getByText("已结束子会话 · 第 1 页，共 8 页", { exact: true })).toBeVisible()
  await next.click()
  await expect(card("actor-147")).toHaveCount(0)

  const open = older.getByRole("button", { name: "打开 actor-126 的会话" })
  await expect(open).toBeVisible()
  expect(reads()).toBe(0)
  if (testInfo.project.use.hasTouch) await open.tap()
  else await open.click()
  await expect(page.locator("#right-workbench").getByText("Transcript for actor-126", { exact: true })).toBeVisible()
  expect(reads()).toBeGreaterThan(0)
  expect(state.observation.pageErrors).toEqual([])
})

test("loading earlier messages restores each configured subagent to its creating turn", async ({ page }) => {
  // Two historical children have no creation records on either page.
  const state = await fixture(page, actorSnapshotFixture(rootId, 5, cursor(1)))
  state.finishRun()
  const options = [
    { role: "explorer", max_total_secs: 45 },
    { model: "relay:custom-child", reasoning_effort: "max" },
    { write_paths: ["src/sidebar.ts"] },
  ]
  const earlier = options.flatMap((optional, index) => {
    const id = `delegate-${index}`
    const args = { intent: "chat", message: `Assignment ${index}`, ...optional }
    return [
      user(`Request ${index}`),
      { id, role: "assistant", content: "", created_at: at,
        tool_calls: [{ id, function: { name: "SubAgent", arguments: JSON.stringify(args) } }] },
      { id: `${id}-result`, role: "tool", tool_call_id: id, tool_success: true, created_at: at,
        content: JSON.stringify({ actor_id: `actor-${index}`, observed_status: "running_in_background" }) },
      { id: `answer-${index}`, role: "assistant", content: `Answer ${index}`, created_at: at },
    ]
  })
  const recent = Array.from({ length: 100 }, (_, i) => ({ ...user(`Recent ${i}`), created_at: "2026-10-16T01:00:00Z" }))
  state.rows[0].message_count = earlier.length + recent.length
  await page.route(url => url.pathname === `/api/v1/history/${rootId}`, route => {
    const older = new URL(route.request().url()).searchParams.get("before_message_id") === "older"
    return route.fulfill({ json: {
      session_id: rootId, total_message_count: state.rows[0].message_count, is_delta: false,
      messages: older ? earlier : recent, history_start_index: older ? 0 : earlier.length,
      next_before_message_id: older ? null : "older",
    } })
  })
  await page.goto(standaloneScenario.entryUrl)
  const list = page.locator("[data-chat-body] [data-history-viewport]")
  const load = list.getByRole("button", { name: "加载更早消息", exact: true })
  await expect(list.getByText("Recent 99", { exact: true })).toBeVisible()
  await list.hover({ position: { x: 40, y: 48 } })
  await page.mouse.wheel(0, -100_000)
  await expect(load).toBeInViewport()
  await expect(list.locator("[data-cleared-subagents-brief]")).toHaveText("5 个历史子会话")
  await load.click()
  await expect(load).toHaveCount(0)
  await list.hover({ position: { x: 40, y: 48 } })
  await page.mouse.wheel(0, -100_000)
  await expect(list.getByText("Request 0", { exact: true })).toBeInViewport()
  await expect(list.locator("[data-subagent-id]")).toHaveCount(0)
  for (const index of options.keys()) {
    const turn = list.locator(`[data-turn-collapse$=":answer-${index}"]`)
    await turn.locator("[data-turn-toggle]").click()
    await expect(turn.locator("[data-subagent-id]")).toHaveCount(1)
    await expect(turn.locator(`[data-subagent-id="actor-${index}"]`)).toBeVisible()
  }
  const retained = list.locator("[data-cleared-subagents]")
  await expect(retained.locator("[data-cleared-subagents-brief]")).toHaveText("2 个历史子会话")
  await retained.getByRole("button").click()
  await expect(retained.locator("[data-subagent-id]")).toHaveCount(2)
  await expect(retained.locator('[data-subagent-id="actor-3"]')).toBeVisible()
  await expect(retained.locator('[data-subagent-id="actor-4"]')).toBeVisible()
  await list.locator('[data-turn-collapse$=":answer-1"] [data-subagent-id="actor-1"] button').click()
  await expect(page.locator("[data-subagent-transcript-pane]")).toContainText("Transcript for actor-1")
  expect(state.observation.pageErrors).toEqual([])
})

for (const mode of ["one", "all", "none", "approval"] as const) {
  test(`Worker branch intent survives a live update: ${mode}`, async ({ page }, info) => {
    test.skip(info.project.name === "tablet-chromium", "Desktop and phone Worker tree")
    const state = await fixture(page)
    const child = state.snapshot.nodes[2]
    Object.assign(child, { parent_actor_id: "actor-0", depth: 2, logical_state: "active", placement_class: "local" })
    child.activation!.status = "running"
    Object.assign(state.rows[2], { parent_session_id: "actor-0", spawn_depth: 2 })
    await page.goto(standaloneScenario.entryUrl)
    await expect.poll(() => state.treeSubscribed && state.channels.has("agent." + rootId)).toBe(true)
    const openTree = page.getByRole("button", { name: "查看子代理树", exact: true })
    await openTree.click()
    const pane = page.locator("[data-subagents-pane]")
    const tree = pane.getByRole("tree")
    const row = (index: number) => tree.locator(`[data-actor-id="actor-${index}"]`)
    await expect(row(1)).toBeVisible()
    if (mode === "all") await pane.locator("[data-branch-toggle]").click()
    else if (mode !== "none") await row(0).locator("[data-actor-toggle]").click()
    if (mode !== "none") await expect(row(0)).toContainText("已折叠 1 名 · 运行中 1")

    if (mode === "approval") {
      await tree.focus()
      state.emit({ type: "child_approval_requested", child_session_id: "actor-1", request_id: "review",
        tool_name: "Bash", permission: "execute_command", resource: "npm run test:e2e" })
      await expect(row(0)).toContainText("待授权 1")
      await expect(row(0)).toHaveAttribute("aria-expanded", "false")
      await expect(row(0)).not.toContainText("运行中")
      await expect(row(2)).not.toContainText("待授权")
      await expect(tree).toBeFocused()
      await expect(row(1)).toHaveCount(0)
    } else {
      const arrived = actorSnapshotFixture(rootId, 4).nodes[4]
      Object.assign(arrived, { parent_actor_id: "actor-2", depth: 2, logical_state: "active", placement_class: "local",
        revision: { session_metadata_version: 7, actor_directory_revision: 2 },
        activation: { ...child.activation, activation_id: "44444444-aaaa-4aaa-8aaa-aaaaaaaaaaaa" } })
      state.snapshot.nodes.push(arrived)
      state.snapshot.snapshot_id = "as1-" + "b".repeat(64)
      state.snapshot.stream_cursor = cursor(2)
      state.refresh()
      const check = async () => {
        await expect(row(0)).toHaveAttribute("aria-expanded", String(mode === "none"))
        await expect(row(2)).toHaveAttribute("aria-expanded", String(mode !== "all"))
        await expect(row(3)).toHaveCount(mode === "all" ? 0 : 1)
      }
      await check()
      await page.reload()
      await check()
    }
    expect(state.requests.some(url => /\/(history\/actor-|sessions\/actor-\d+\/history|subagents\/team\/)/.test(url))).toBe(false)
    expect(state.observation.pageErrors).toEqual([])
  })
}

test("a child approval stays with its selected transcript across split and compact layouts", async ({ page }, info) => {
  const state = await fixture(page)
  const names = ["首屏加载优化", "请求去重", "回归测试", "缓存检查"]
  for (const [index, name] of names.entries()) {
    state.rows[index].title = name
    state.snapshot.nodes[index].title = name
  }
  const child = state.snapshot.nodes[2]
  Object.assign(child, { logical_state: "active", placement_class: "local", parent_actor_id: "actor-0", depth: 2 })
  child.activation!.status = "running"
  Object.assign(state.rows[2], { parent_session_id: "actor-0", spawn_depth: 2 })
  const responses: unknown[] = []
  await page.route("**/api/v1/child-approval/actor-1", route => {
    responses.push(route.request().postDataJSON())
    return route.fulfill({ json: { delivered: true } })
  })
  await page.goto(standaloneScenario.entryUrl)
  await expect.poll(() => state.channels.has("agent." + rootId)).toBe(true)
  state.emit({ type: "child_approval_requested", child_session_id: "actor-1", request_id: "check",
    tool_name: "Bash", permission: "execute_command", resource: "npm run test:e2e" })
  await expect(page.locator("[data-chat-body] [data-approval-presentation]")).toContainText("npm run test:e2e")
  await page.getByRole("button", { name: "查看子代理树", exact: true }).click()
  const panel = page.locator("#right-workbench")
  const pane = panel.locator("[data-subagents-pane]")
  const tree = pane.getByRole("tree")
  const detail = pane.locator("[data-subagents-detail]")
  if (info.project.name === "desktop-chromium") await panel.getByRole("button", { name: "最大化工作面板" }).click()
  await pane.locator("[data-search-toggle]").click()
  await pane.locator("[data-subagents-search]").fill("回归")
  const row = tree.getByRole("treeitem", { name: /回归测试/ })
  await expect(row).toHaveAttribute("aria-level", "3")
  await expect(row).toContainText("待授权")
  await expect(tree.getByRole("treeitem", { name: /缓存检查/ })).toHaveCount(0)
  expect(state.requests.some(url => /sessions\/actor-\d+\/history/.test(url))).toBe(false)
  await pane.locator("[data-search-toggle]").click()
  await expect(tree.locator('[data-actor-id="actor-0"]')).toHaveAttribute("aria-expanded", "true")
  await row.click()
  const card = detail.locator("[data-subagent-approval]")
  await expect(detail).toContainText("Transcript for actor-1")
  await expect(card).toContainText("npm run test:e2e")
  await expect(detail.locator("[data-child-summary]")).toHaveText("待授权")
  if (info.project.name === "desktop-chromium") {
    await expect(tree).toBeVisible()
    await expect(row).toHaveAttribute("aria-selected", "true")
    expect((await tree.boundingBox())!.x + (await tree.boundingBox())!.width).toBeLessThanOrEqual((await detail.boundingBox())!.x)
  } else if (info.project.name === "phone-chromium") await expect(tree).toBeHidden()
  expect(await pane.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  await info.attach("Subagent approval", { body: await panel.screenshot({ animations: "disabled" }), contentType: "image/png" })
  await detail.getByRole("button", { name: "下一个子代理" }).click()
  await expect(detail).toContainText("Transcript for actor-2")
  await expect(card).toHaveCount(0)
  await detail.getByRole("button", { name: "上一个子代理" }).click()
  await card.getByRole("button", { name: "批准", exact: true }).click()
  await expect.poll(() => responses).toEqual([{ request_id: "check", approved: true }])
  await expect(page.locator("[data-approval-presentation]")).toHaveCount(0)
  await detail.locator("[data-return-to-tree]").click()
  await expect(tree).toBeFocused()
  await pane.locator("[data-subagents-filter=completed]").click()
  await expect(row).toHaveCount(0)
  await expect(tree.getByRole("treeitem", { name: /请求去重/ })).toBeVisible()
  expect(state.observation.pageErrors).toEqual([])
})

for (const count of [4, 48]) test(`delegation scope and session history with ${count} children`, async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-chromium", "Compare chat and the workbench side by side")
  const state = await fixture(page, actorSnapshotFixture(rootId, count, cursor(1)))
  const current = state.snapshot.nodes[1]
  current.title = "清点蓝色表单"
  current.logical_state = "active"
  current.activation!.status = "running"
  for (const node of state.snapshot.nodes.slice(2)) {
    node.logical_state = null
    node.activation = null
    node.revision.actor_directory_revision = 2
    node.title = `核对历史记录 ${node.actor_id}。请逐行检查上次清点留下的表格，汇总每种颜色的数量并解释所有不一致的原因。`
  }
  state.history.splice(0, state.history.length, user("这次请只清点蓝色表单"), ...spawn("current", "actor-0"))
  await page.goto(standaloneScenario.entryUrl)
  const card = page.locator('[data-subagent-id="actor-0"]')
  const group = page.locator("[data-subagent-group]").filter({ has: card })
  const agents = page.locator("[data-progress-card=agents]")
  await expect(card).toHaveAttribute("data-subagent-status", "running")
  await expect(agents.locator(".progress-count")).toHaveText(`0 / ${count}`)
  await agents.locator(".progress-heading").click()
  const pane = page.locator("[data-subagents-pane]")
  await expect(pane.locator("[data-subagents-filter=running]")).toHaveAccessibleName(/1$/)
  await expect(pane.locator("[data-team-overview]")).toContainText(String(count + 1))
  await expect(group).toContainText("本次委派 · 1 个子代理")
  await expect(agents.locator(".progress-scope")).toHaveText("本会话已完成")
  await expect(pane.locator("[data-team-overview]")).toContainText("含主代理")
  await expect(pane).toContainText(`${count - 1} 项缺少执行状态。刷新可查看最新报告。`)
  const history = page.locator("[data-subagent-records]")
  const direct = state.snapshot.nodes.filter(node => node.parent_actor_id === rootId).length
  await expect(history.locator("summary")).toContainText(`其他直属子代理 · ${direct - 1} 项状态未确认`)
  const earlier = history.locator('[data-subagent-id="actor-1"]')
  await expect(earlier).toBeHidden()
  await history.locator("summary").press("Enter")
  await expect(earlier).toBeVisible()
  await history.locator("summary").press("Space")
  await expect(earlier).toBeHidden()
  const sibling = count > 8 ? "actor-8" : "actor-1"
  await info.attach("delegation", { body: await group.screenshot(), contentType: "image/png" })
  await info.attach("session-progress", { body: await agents.screenshot(), contentType: "image/png" })
  await info.attach("subagent-tree", { body: await pane.screenshot(), contentType: "image/png" })
  const retained = pane.locator(`[data-actor-id="${sibling}"]`)
  await expect(retained.locator("[data-actor-title]")).toHaveText("核对历史记录 " + sibling)
  await expect(retained.locator("[data-actor-placement]")).toHaveCount(0)
  const running = pane.locator("[data-subagents-filter=running]")
  await running.press("Space")
  await expect(retained).toBeHidden()
  await expect(pane.locator("[role=treeitem]")).toHaveCount(2)
  await expect(agents.locator(".progress-count")).toHaveText(`0 / ${count}`)
  const other = pane.locator("[data-subagents-filter=other]")
  await other.press("Enter")
  await expect(retained).toBeVisible()
  await expect(other).toHaveAttribute("aria-pressed", "true")
  await pane.locator("[data-subagents-filter=all]").press("Enter")
  await expect(other).toHaveAttribute("aria-pressed", "false")
  await expect.poll(() => state.treeSubscribed).toBe(true)
  current.logical_state = "cold"
  current.activation!.status = "succeeded"
  current.revision.actor_directory_revision = 3
  state.snapshot.stream_cursor = cursor(2)
  state.refresh()
  await expect(card).toHaveAttribute("data-subagent-status", "done")
  await expect(agents.locator(".progress-count")).toHaveText(`1 / ${count}`)
  await expect(running).toHaveAccessibleName(/0$/)
  await expect(pane.locator("[data-subagents-filter=completed]")).toHaveAccessibleName(/1$/)
  await agents.locator(".progress-toggle").click()
  await expect(page.locator("[data-progress-agent]").first()).toHaveAttribute("data-progress-agent", "actor-0")
  await page.keyboard.press("Escape")
  const tree = pane.getByRole("tree")
  await tree.press("Home")
  await tree.press("ArrowDown")
  await tree.press("ArrowDown")
  await tree.press("Enter")
  const details = pane.locator("[data-subagent-instructions]")
  await details.locator("summary").press("Enter")
  await expect(details.locator("p")).toHaveText(state.snapshot.nodes.find(node => node.actor_id === sibling)!.title)
  await pane.locator("[data-return-to-tree]").press("Enter")
  await expect(pane.getByRole("tree")).toBeFocused()
  expect(state.observation.pageErrors).toEqual([])
})
