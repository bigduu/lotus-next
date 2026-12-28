import { expectComposerText } from "./support/composer.js"
import { installResizeDiagnostics } from "./support/resizeDiagnostics.js"
import { expectInspectorGeometry } from "./support/inspectorGeometry.js"
import { expect, test, type Page, type WebSocketRoute } from "@playwright/test"
import { actorSnapshotFixture, actorSnapshotV2Fixture } from "../src/test/fixtures/actorSnapshot.js"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"

const rootId = "all-surface-session"
const childId = "actor-64"
const at = "2026-09-26T00:00:00.000Z"
const snapshot = actorSnapshotFixture(rootId)
const sessions = snapshot.nodes.map((node) => ({
  id: node.actor_id, title: node.title, title_version: 1, kind: node.role, pinned: false,
  root_session_id: rootId, parent_session_id: node.parent_actor_id, spawn_depth: node.depth,
  model: "fixture-model", model_ref: { provider: "fixture-provider", model: "fixture-model" },
  created_at: at, updated_at: at, last_activity_at: at, message_count: 0,
  has_attachments: false, is_running: false, last_run_status: "completed",
  permission_mode: "default", bypass_permissions: false, subagent_count: node.role === "root" ? 128 : 0,
}))
const frame = (value: unknown): Record<string, unknown> => value && typeof value === "object" ? value as Record<string, unknown> : {}
async function prepare(page: Page, sessionRows = sessions, historyChildId = childId) {
  await page.addInitScript((id) => { localStorage.setItem("bodhi_onboarded_v1", "1"); localStorage.setItem("lotus_next_last_session", id) }, rootId)
  const observation = await installArtifactRuntime(page, standaloneScenario)
  const requests: string[] = []
  page.on("request", (request) => requests.push(request.url()))
  await page.route("**/api/v1/**", (route) => {
    const url = new URL(route.request().url())
    if (url.pathname === "/api/v1/sessions") {
      const selected = sessionRows.filter((item) => !url.searchParams.get("kind") || item.kind === url.searchParams.get("kind"))
      return route.fulfill({ json: { sessions: selected, total: selected.length, limit: 200, offset: 0 } })
    }
    const item = sessionRows.find((session) => url.pathname === `/api/v1/sessions/${session.id}`)
    if (item) return route.fulfill({ json: { session: { ...item, ...(item.kind === "root" ? {
      root_orchestration_only: false, thinking_mode: "standard", root_mode_transition_epoch: 0, root_mode_birth_token: "a".repeat(64),
    } : {}) } } })
    if (url.pathname === `/api/v1/task/${rootId}`) return route.fulfill({ json: { session_id: rootId, items: [] } })
    if (url.pathname === `/api/v1/sessions/${historyChildId}/history` && url.searchParams.get("projection") === "messages") {
      return route.fulfill({ json: { session_id: historyChildId, projection: "messages", is_delta: false,
        truncated: false, total_message_count: 1,
        messages: [{ id: "selected-child-message", role: "assistant", content: "isolated selected child answer", created_at: at }],
      } })
    }
    return route.fallback()
  })
  return { observation, requests }
}
async function openInspector(page: Page) {
  await page.getByRole("button", { name: "打开侧边面板" }).click()
  await page.locator("#right-workbench").getByRole("button", { name: /检查器.*查看当前会话/ }).click()
  const panel = page.locator("[data-actor-snapshot-panel]")
  await expect(panel.getByRole("tree")).toBeHidden()
  await panel.locator(".inspector-label[aria-expanded=false]").click()
  return panel
}

test("Inspector shows historical actors as unconfirmed beside current actors", async ({ page }, info) => {
  const { observation } = await prepare(page)
  const source = actorSnapshotFixture(rootId, 2)
  Object.assign(source.nodes[2], { title: "Historical child", revision: { session_metadata_version: 3, actor_directory_revision: 2 } })
  await page.route(`**/api/v1/actors/${rootId}/snapshot?*`, (route) => route.fulfill({ json: source }))

  await page.goto(standaloneScenario.entryUrl)
  const panel = await openInspector(page)
  await expect(panel.getByRole("tree")).toBeVisible()
  await expect(panel.locator('[data-actor-id="actor-1"]')).toHaveAttribute("aria-label", /Historical child.*未确认/)
  await expect(panel.locator('[data-actor-id="actor-0"] [data-actor-status]')).toHaveAttribute("data-actor-status", "running")
  await expect(panel.getByRole("alert")).toHaveCount(0)
  expect(observation.pageErrors).toEqual([])
  await page.screenshot({ path: info.outputPath("historical-actor-inspector.png"), animations: "disabled" })
})

test("normal tree refreshes keep Inspector and child side-chat content stationary", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium", "shared desktop right-pane regression")
  await prepare(page)
  let socket: WebSocketRoute | undefined
  const subscriptions: string[] = []
  await page.routeWebSocket(/.*/, (ws) => {
    socket = ws
    ws.onMessage((message) => {
      const value = frame(JSON.parse(String(message)))
      if (value.type === "hello") ws.send(JSON.stringify({ type: "welcome" }))
      if (value.type === "ping") ws.send(JSON.stringify({ type: "pong" }))
      if (value.type === "subscribe_tree") subscriptions.push(String(value.ch))
    })
  })
  let revision = 7
  let pendingRead = false
  let release: (() => void) | undefined
  const cursor = () => `at1-${"a".repeat(64)}-${revision}`
  await page.route(`**/api/v1/actors/${rootId}/snapshot?*`, async (route) => {
    if (pendingRead) await new Promise<void>((resolve) => { release = resolve })
    await route.fulfill({ json: actorSnapshotFixture(rootId, 128, cursor()) })
  })
  await page.goto(standaloneScenario.entryUrl)
  const panel = await openInspector(page)
  await expect(panel.getByRole("tree")).toBeVisible()
  const workbench = page.locator("#right-workbench")
  const tree = panel.getByRole("tree")
  const verifyRefresh = async (target: ReturnType<Page["locator"]>) => {
    await expect.poll(() => subscriptions.length).toBeGreaterThan(0)
    const before = await target.boundingBox()
    expect(before).not.toBeNull()
    pendingRead = true
    release = undefined
    revision += 1
    socket!.send(JSON.stringify({ ch: subscriptions.at(-1), seq: revision,
      control: { type: "actor_snapshot_required", reason: "changed", cursor: cursor() } }))
    await expect.poll(() => !!release).toBe(true)
    await expect(workbench.locator("[data-actor-gap]")).toHaveCount(0)
    const during = await target.boundingBox()
    expect(during?.y).toBe(before?.y)
    expect(during?.height).toBe(before?.height)
    pendingRead = false
    release!()
    await expect.poll(async () => (await target.boundingBox())?.y).toBe(before?.y)
    await expect(workbench.locator("[data-actor-gap]")).toHaveCount(0)
  }
  await verifyRefresh(tree)
  await page.screenshot({ path: testInfo.outputPath("actor-refresh-stable-inspector.png") })
  await panel.locator('[data-actor-id="actor-0"] [data-actor-toggle]').click()
  await panel.locator('[data-actor-id="actor-8"] [data-actor-toggle]').click()
  await panel.locator(`[data-actor-id="${childId}"]`).click()
  const side = workbench.locator("[data-subagent-transcript-pane] .overflow-y-auto")
  await expect(workbench.getByText("isolated selected child answer")).toBeVisible()
  await verifyRefresh(side)
  await page.screenshot({ path: testInfo.outputPath("actor-refresh-stable-side-chat.png") })
})

test("129 persistent actors render recursively without expanding the content subscription scope", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === "tablet-chromium", "desktop and phone acceptance")
  const { observation, requests } = await prepare(page)
  let reads = 0; let identity = snapshot.snapshot_id
  await page.route(`**/api/v1/actors/${rootId}/snapshot?*`, (route) => {
    reads += 1
    expect(route.request().method()).toBe("GET")
    expect(new URL(route.request().url()).searchParams.get("subtree_id")).toBe(rootId)
    return route.fulfill({ json: { ...snapshot, snapshot_id: identity } })
  })
  await page.goto(standaloneScenario.entryUrl)
  const panel = await openInspector(page)
  const tree = panel.getByRole("tree", { name: "代理会话结构" })
  await expect(tree).toBeVisible()
  await expect(panel.locator('[data-actor-id="actor-0"]')).toHaveAttribute("aria-label", /运行中，远端，健康状态未知/)
  await panel.locator('[data-actor-id="actor-0"] [data-actor-toggle]').click()
  await panel.locator('[data-actor-id="actor-8"] [data-actor-toggle]').click()
  await expect(panel.locator(`[data-actor-id="${childId}"]`)).toHaveAttribute("aria-level", "4")
  await expect(panel.locator("[data-actor-tree-virtual]")).toHaveJSProperty("offsetHeight", 129 * 54)
  expect(await panel.getByRole("treeitem").count()).toBeLessThan(30)
  expect(reads).toBe(2) // Inline status and Inspector each authorize one read.
  expect(observation.clientFrames.some((value) => frame(value).type === "subscribe" && String(frame(value).ch).startsWith("actor.actor-"))).toBe(false)
  expect(requests.some((url) => /\/history\//.test(new URL(url).pathname) && !url.includes(rootId))).toBe(false)
  expect(requests.some((url) => /\/sessions\/actor-[^/]+\/history/.test(new URL(url).pathname))).toBe(false)
  expect(observation.clientFrames.some((value) => frame(value).type === "subscribe" && /^message\.actor-/.test(String(frame(value).ch)))).toBe(false)
  await page.screenshot({ path: testInfo.outputPath("actor-tree-depth-three.png") })

  await panel.locator(`[data-actor-id="${childId}"]`).click()
  const workbench = page.locator("#right-workbench")
  await expect(workbench.locator("[data-subagent-transcript-pane]")).toBeVisible()
  await expect(workbench.getByText("isolated selected child answer")).toBeVisible()
  await expect(workbench.getByRole("textbox", { name: "消息", exact: true })).toHaveCount(0)
  await expect.poll(() => observation.clientFrames.some((value) => frame(value).type === "subscribe" && frame(value).ch === `message.${childId}`)).toBe(true)
  await expect.poll(() => observation.clientFrames.some((value) => frame(value).type === "subscribe" && frame(value).ch === `actor.${childId}`)).toBe(true)
  expect(observation.clientFrames.filter((value) => frame(value).type === "subscribe" && frame(value).ch === `actor.${childId}`)).toHaveLength(1)
  expect(observation.clientFrames.some((value) => frame(value).type === "subscribe" && frame(value).ch === `agent.${childId}`)).toBe(false)
  expect(requests.some((url) => new URL(url).pathname === `/api/v1/history/${childId}`)).toBe(false)
  const projected = requests.filter((url) => new URL(url).pathname === `/api/v1/sessions/${childId}/history`)
  expect(projected.length).toBeGreaterThan(0)
  expect(projected.every((url) => new URL(url).searchParams.get("projection") === "messages")).toBe(true)
  await page.screenshot({ path: testInfo.outputPath("actor-selected-message-projection.png") })

  await workbench.getByRole("tab", { name: "检查器" }).click()
  await expect(panel.locator(`[data-actor-id="${childId}"]`)).toHaveAttribute("aria-selected", "true")
  await expect.poll(() => observation.clientFrames.some((value) => frame(value).type === "unsubscribe" && frame(value).ch === `message.${childId}`)).toBe(true)
  identity = `as1-${"0".repeat(64)}`
  await panel.getByRole("button", { name: "刷新代理结构" }).click()
  await expect(panel).toHaveAttribute("aria-busy", "false")
  await expect(panel.locator(`[data-actor-id="${childId}"]`)).toHaveAttribute("aria-selected", "true")
  await panel.locator(`[data-actor-id="${rootId}"]`).click()
  await expect(panel.locator(`[data-actor-id="${rootId}"]`)).toHaveAttribute("aria-selected", "true")
  await workbench.getByRole("tab", { name: "子代理" }).click()
  await expect(workbench.locator("[data-subagent-transcript-pane]")).toHaveCount(0)
  await expect(workbench.getByText("isolated selected child answer")).toHaveCount(0)
  await workbench.getByRole("tab", { name: "检查器" }).click()
  // Only a selected child needs its path revealed when returning to the Inspector.
  const structure = panel.locator(".inspector-label")
  await expect(structure).toHaveAttribute("aria-expanded", "false")
  await structure.click()
  await expect(panel.locator(`[data-actor-id="${rootId}"]`)).toHaveAttribute("aria-selected", "true")
  expect(observation.webSocketUrls).toHaveLength(1)
  expect(observation.webSocketUrls[0]).toContain("/v2/stream")
  expect(observation.protocolErrors).toEqual([]); expect(observation.pageErrors).toEqual([])
  expect(await page.locator("html").evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1)
})

// Synthetic strict public DTOs exercise the built production hook/transport.
// This is successor-activation UI acceptance, not a second real Host execution.
const activationA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
const activationB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
const treeCursor = (revision: number) => `at1-${"a".repeat(64)}-${revision}`

test("running Inspector siblings stay first without displacing actors already running", async ({ page }, testInfo) => {
  let revision = 7
  const current = actorSnapshotFixture(rootId, 4, treeCursor(revision))
  const updateChild = (index: number, status: "running" | "succeeded" | "failed", attempt = 1) => {
    const node = current.nodes.find((item) => item.actor_id === `actor-${index}`)!
    node.logical_state = status === "succeeded" ? "cold" : status === "failed" ? "failed" : "active"
    node.revision.actor_directory_revision = revision
    node.activation = { activation_id: attempt === 1 ? activationA : activationB, attempt, status }
  }
  updateChild(0, "succeeded")
  updateChild(1, "running")
  updateChild(2, "failed")
  updateChild(3, "running")
  const titles = ["初步检查", "修复数据集", "旧任务", "验证结果"]
  current.nodes.forEach((node, index) => { node.title = index === 0 ? "Subagent 排序验证" : titles[index - 1] })
  const { observation } = await prepare(page, sessions.filter((session) => current.nodes.some((node) => node.actor_id === session.id)))
  await page.route(`**/api/v1/actors/${rootId}/snapshot?*`, (route) => route.fulfill({ json: current }))
  await page.goto(standaloneScenario.entryUrl)
  const panel = await openInspector(page)
  const tree = panel.getByRole("tree")
  const actorOrder = () => tree.getByRole("treeitem").evaluateAll((items) => items.map((item) => item.getAttribute("data-actor-id")))
  const refresh = async () => {
    revision += 1
    current.snapshot_id = `as1-${revision.toString(16).padStart(64, "0")}`
    current.stream_cursor = treeCursor(revision)
    await panel.getByRole("button", { name: "刷新代理结构" }).click()
    await expect(panel).toHaveAttribute("aria-busy", "false")
  }

  await expect.poll(actorOrder).toEqual([rootId, "actor-1", "actor-3", "actor-0", "actor-2"])
  await expect(panel.locator('[data-actor-id="actor-1"]')).toHaveAttribute("aria-posinset", "1")
  await tree.focus()
  await page.keyboard.press("Home")
  await page.keyboard.press("ArrowDown")
  await page.keyboard.press("ArrowDown")
  const activeRow = panel.locator('[data-actor-id="actor-3"]')
  await expect(tree).toHaveAttribute("aria-activedescendant", (await activeRow.getAttribute("id"))!)
  await page.screenshot({ path: testInfo.outputPath("running-subagents-first.png") })

  // A fresh activation joins behind the two already-running siblings.
  updateChild(0, "running", 2)
  await refresh()
  await expect.poll(actorOrder).toEqual([rootId, "actor-1", "actor-3", "actor-0", "actor-2"])
  current.nodes.reverse()
  await refresh()
  await expect.poll(actorOrder).toEqual([rootId, "actor-1", "actor-3", "actor-0", "actor-2"])

  updateChild(1, "succeeded")
  await refresh()
  await expect.poll(actorOrder).toEqual([rootId, "actor-3", "actor-0", "actor-1", "actor-2"])
  await expect(tree).toHaveAttribute("aria-activedescendant", (await activeRow.getAttribute("id"))!)
  await expect(panel.locator(`[data-actor-id="${rootId}"]`)).toHaveAttribute("aria-selected", "true")
  expect(observation.pageErrors).toEqual([])
  expect(observation.protocolErrors).toEqual([])
})

function activationSnapshot(activationId: string, attempt: number,
  status: "reserved" | "running" | "succeeded", revision: number) {
  const value = actorSnapshotFixture(rootId, 128, treeCursor(revision))
  return { ...value, snapshot_id: `as1-${revision.toString(16).padStart(64, "0")}`,
    nodes: value.nodes.map((node) => node.actor_id !== childId ? node : {
      ...node, logical_state: status === "succeeded" ? "cold" : "active", placement_class: "remote",
      revision: { ...node.revision, actor_directory_revision: revision },
      activation: { activation_id: activationId, attempt, status },
    }),
  }
}
const actorEvent = (activationId: string, attempt: number, seq: number) => ({
  ch: `actor.${childId}`, seq, event: {
    type: "actor_changed", actor_id: childId, root_actor_id: rootId, parent_actor_id: "actor-8",
    activation_id: activationId, attempt, event_id: `ae1-${seq.toString(16).padStart(64, "0")}`, class: "lifecycle",
  },
})

// Inline status and Inspector share a physical tree interest. A newer cursor
// updates that interest; it is not an additional channel subscription. Actor
// content interests still belong only to Inspector or the selected preview.
function expectBoundedInterests(frames: unknown[], channel: string, finalBalance: number) {
  let balance = 0
  let treeCursor: unknown
  for (const raw of frames) {
    const value = frame(raw)
    if (value.ch !== channel) continue
    if (value.type === "subscribe") balance += 1
    if (value.type === "subscribe_tree") {
      if (balance === 1) expect(value.cursor, "an active tree resubscribe must advance its cursor").not.toBe(treeCursor)
      treeCursor = value.cursor; balance = 1
    }
    if (value.type === "unsubscribe") balance -= 1
    expect(balance, `one physical interest for ${channel}`).toBeGreaterThanOrEqual(0)
    expect(balance, `one physical interest for ${channel}`).toBeLessThanOrEqual(1)
  }
  expect(balance, `remaining interests for ${channel}`).toBe(finalBalance)
}

test("selected Child follows successor activation and fences late frames across Root and close navigation", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === "tablet-chromium", "desktop and phone acceptance")
  const { observation, requests } = await prepare(page)
  let socket: WebSocketRoute | undefined
  const serverFrames: unknown[] = []
  await page.routeWebSocket(/.*/, (ws) => {
    socket = ws
    observation.webSocketUrls.push(ws.url())
    ws.onMessage((raw) => {
      const value = frame(JSON.parse(String(raw)))
      observation.clientFrames.push(value)
      if (value.type === "hello") ws.send(JSON.stringify({ type: "welcome" }))
      if (value.type === "ping") ws.send(JSON.stringify({ type: "pong" }))
    })
  })
  // Observe delivery without replacing the production onmessage handler. The
  // test still uses the routed socket and the built v2Stream/hook unmodified.
  await page.addInitScript(() => {
    type Socket = { addEventListener: (type: string, listener: (event: { data: string }) => void) => void }
    const browser = globalThis as unknown as {
      WebSocket: new (url: string, protocols?: string | string[]) => Socket
      __actorAcceptanceFrames: string[]
    }
    browser.__actorAcceptanceFrames = []
    const OriginalWebSocket = browser.WebSocket
    browser.WebSocket = class extends OriginalWebSocket {
      constructor(url: string, protocols?: string | string[]) {
        super(url, protocols)
        this.addEventListener("message", (event) => browser.__actorAcceptanceFrames.push(event.data))
      }
    }
  })
  const receivedFrames = () => page.evaluate(() => (globalThis as unknown as {
    __actorAcceptanceFrames: string[]
  }).__actorAcceptanceFrames)
  const send = async (value: unknown) => {
    serverFrames.push(value)
    const payload = JSON.stringify(value)
    const occurrence = serverFrames.filter((item) => JSON.stringify(item) === payload).length
    socket!.send(payload)
    await expect.poll(async () => (await receivedFrames()).filter((item) => item === payload).length,
      { message: "the exact routed frame reached the production socket" }).toBe(occurrence)
  }
  const sent = (type: string, ch: string) => observation.clientFrames.filter((raw) => frame(raw).type === type && frame(raw).ch === ch)
  const actor = `actor.${childId}`, tree = `tree.${rootId}`, message = `message.${childId}`
  const reads = () => requests.filter((url) => new URL(url).pathname === `/api/v1/actors/${rootId}/snapshot`).length
  let current = activationSnapshot(activationA, 1, "running", 7)
  const snapshots: ReturnType<typeof activationSnapshot>[] = []
  await page.route(`**/api/v1/actors/${rootId}/snapshot?*`, (route) => {
    snapshots.push(current)
    return route.fulfill({ json: current })
  })
  // After an explicit receive receipt, socket dispatch and hook invalidation
  // are synchronous/microtask-based. Drain two browser turns before asserting no
  // HTTP read; a stable label alone would miss an unnecessary stale refresh.
  const settleFrames = () => page.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")
  try {
    await page.goto(standaloneScenario.entryUrl)
    const panel = await openInspector(page)
    await panel.locator('[data-actor-id="actor-0"] [data-actor-toggle]').click()
    await panel.locator('[data-actor-id="actor-8"] [data-actor-toggle]').click()
    const selected = panel.locator(`[data-actor-id="${childId}"]`)
    await expect(selected).toHaveAttribute("aria-label", /运行中，远端/)
    await selected.click()
    const workbench = page.locator("#right-workbench")
    await expect(workbench.getByText("isolated selected child answer")).toBeVisible()
    await expect.poll(() => sent("subscribe", actor).length).toBe(1)
    await expect.poll(() => sent("subscribe", message).length).toBe(1)
    const activity = `activity.${childId}`
    const activityToggle = workbench.locator("[data-child-activity] button")
    await expect.poll(() => sent("subscribe", activity).length).toBe(1)
    await activityToggle.click()
    await expect(activityToggle).toHaveAttribute("aria-expanded", "true")
    await workbench.getByRole("tab", { name: "检查器", exact: true }).click()
    await expect.poll(() => sent("unsubscribe", activity).length).toBe(1)
    await expect(workbench.locator("[data-child-tool-list]")).toHaveCount(0)
    await expect(selected).toHaveAttribute("aria-selected", "true")
    await expect.poll(() => sent("subscribe", actor).length).toBe(2)
    await expect.poll(() => sent("unsubscribe", actor).length).toBe(1)
    await expect.poll(() => sent("unsubscribe", message).length).toBe(1)
    await expect(panel).toHaveAttribute("aria-busy", "false")

    // Establish the numeric Actor cursor before any event. Tree cursors are a
    // separate authority and must not fabricate an Actor replay position.
    let before = reads()
    await send({ ch: actor, seq: 1, control: { type: "actor_snapshot_required", reason: "initial", cursor: 1 } })
    await expect.poll(reads).toBe(before + 1)
    await expect(panel).toHaveAttribute("aria-busy", "false")
    await expect(workbench.locator("[data-actor-gap]")).toHaveCount(0)

    // A committed tree snapshot installs B for the same persistent Child.
    current = activationSnapshot(activationB, 2, "reserved", 8)
    before = reads()
    await send({ ch: tree, seq: 8, control: { type: "actor_snapshot_required", reason: "changed", cursor: current.stream_cursor } })
    await expect.poll(reads).toBe(before + 2) // Both active read views share the tree channel.
    await expect(selected).toHaveAttribute("aria-label", /排队中，远端/)
    await expect(selected).toHaveAttribute("aria-selected", "true")
    expect(snapshots.at(-1)!.nodes.find((node) => node.actor_id === childId)!.activation).toEqual({
      activation_id: activationB, attempt: 2, status: "reserved",
    })
    expect(sent("subscribe", actor)).toHaveLength(2)

    before = reads()
    await send(actorEvent(activationA, 1, 2))
    await settleFrames()
    expect(reads(), "late A must not invalidate the already-authorized B snapshot").toBe(before)
    await expect(selected).toHaveAttribute("aria-label", /排队中，远端/)
    await expect(workbench.locator("[data-actor-gap]")).toHaveCount(0)

    current = activationSnapshot(activationB, 2, "running", 9)
    await send(actorEvent(activationB, 2, 3))
    await expect.poll(reads).toBe(before + 2) // The newer proof also invalidates inline status.
    await expect(selected).toHaveAttribute("aria-label", /运行中，远端/)
    await expect(panel).toHaveAttribute("aria-busy", "false")
    before = reads()
    await send(actorEvent(activationB, 2, 3))
    await settleFrames()
    expect(reads(), "duplicate B must not invalidate the snapshot again").toBe(before)
    await expect(selected).toHaveAttribute("aria-label", /运行中，远端/)
    await expect(workbench.locator("[data-actor-gap]")).toHaveCount(0)

    current = activationSnapshot(activationB, 2, "succeeded", 10)
    await send(actorEvent(activationB, 2, 4))
    await expect.poll(reads).toBe(before + 2)
    await expect(selected).toHaveAttribute("aria-label", /已完成，远端/)
    await expect(selected).toHaveAttribute("aria-selected", "true")
    expect(snapshots.at(-1)!.nodes.find((node) => node.actor_id === childId)!.activation).toEqual({
      activation_id: activationB, attempt: 2, status: "succeeded",
    })
    await page.screenshot({ path: testInfo.outputPath("actor-successor-b-completed.png") })

    before = reads()
    await send({ ch: actor, seq: 5, control: { type: "actor_snapshot_required", reason: "gap", cursor: 5 } })
    const gap = panel.locator(`[data-actor-gap="transport_gap"][data-actor-gap-origin="${childId}"]`)
    await expect(gap).toBeVisible()
    await expect.poll(reads).toBe(before + 1)
    await expect(panel).toHaveAttribute("aria-busy", "false")
    await panel.getByRole("button", { name: "刷新代理结构" }).click()
    await expect.poll(reads).toBe(before + 2)
    await expect(panel).toHaveAttribute("aria-busy", "false")
    await expect(gap, "successful B snapshots cannot repair retained Actor replay loss").toBeVisible()

    await panel.locator(`[data-actor-id="${rootId}"]`).click()
    await expect(panel.locator(`[data-actor-id="${rootId}"]`)).toHaveAttribute("aria-selected", "true")
    await expect.poll(() => sent("unsubscribe", actor).length).toBe(2)
    before = reads()
    await send(actorEvent(activationB, 2, 6))
    await settleFrames()
    expect(reads(), "departed Child frames must not refresh the selected Root").toBe(before)
    await expect(gap, "Root selection must preserve the Child gap origin").toBeVisible()
    await expect(workbench.locator("[data-subagent-transcript-pane]")).toHaveCount(0)

    await workbench.getByRole("button", { name: "收起工作面板", exact: true }).click()
    await expect(panel).toHaveCount(0)
    before = reads()
    await send(actorEvent(activationB, 2, 7))
    await settleFrames()
    expect(reads(), "closed Inspector must ignore late Actor callbacks").toBe(before)
    await send({ ch: tree, seq: 11, control: { type: "actor_snapshot_required", reason: "gap", cursor: treeCursor(11) } })
    await expect.poll(reads).toBe(before + 1) // The still-visible inline status view owns this tree read.
    await expect(page.locator("[data-subagent-error]")).toBeVisible()
    for (const channel of [actor, message, `actor.${rootId}`]) expectBoundedInterests(observation.clientFrames, channel, 0)
    expectBoundedInterests(observation.clientFrames, tree, 1)
    expect(sent("subscribe", actor)).toHaveLength(2)
    expect(sent("subscribe", message)).toHaveLength(1)
    expect(sent("subscribe", `agent.${childId}`)).toHaveLength(0)
    expect(observation.webSocketUrls).toHaveLength(1)
    expect(observation.webSocketUrls[0]).toContain("/v2/stream")
    expect(observation.pageErrors).toEqual([])
  } finally {
    await testInfo.attach("actor-successor-public-wire-receipts", {
      body: JSON.stringify({ clientFrames: observation.clientFrames, serverFrames,
        receivedFrames: (await receivedFrames()).map((item) => JSON.parse(item)), snapshots,
        snapshotRequests: requests.filter((url) => new URL(url).pathname === `/api/v1/actors/${rootId}/snapshot`) }, null, 2),
      contentType: "application/json",
    })
  }
})

test("child side chat follows automatic corrections and pauses only for upward reading", async ({ page }, testInfo) => {
  test.skip(!testInfo.project.name.startsWith("desktop-"), "shared desktop scroll regression")
  await installResizeDiagnostics(page)
  await prepare(page)
  let socket: WebSocketRoute | undefined
  const subscriptions: string[] = []
  await page.routeWebSocket(/.*/, (ws) => {
    socket = ws
    ws.onMessage((raw) => {
      const value = frame(JSON.parse(String(raw)))
      if (value.type === "hello") ws.send(JSON.stringify({ type: "welcome" }))
      if (value.type === "ping") ws.send(JSON.stringify({ type: "pong" }))
      if (value.type === "subscribe") subscriptions.push(String(value.ch))
    })
  })
  await page.route(`**/api/v1/actors/${rootId}/snapshot?*`, (route) => route.fulfill({ json: snapshot }))
  let holdHistory: Promise<void> | undefined
  await page.route(`**/api/v1/sessions/${childId}/history?*`, async (route) => {
    await holdHistory
    return route.fulfill({ json: {
      session_id: childId, projection: "messages", is_delta: false, truncated: false, total_message_count: 1,
      messages: [{ id: "child-long-message", role: "assistant", content: "Child answer paragraph.\n\n".repeat(120), created_at: at }],
    } })
  })
  await page.goto(standaloneScenario.entryUrl)
  const panel = await openInspector(page)
  await panel.locator('[data-actor-id="actor-0"] [data-actor-toggle]').click()
  await panel.locator('[data-actor-id="actor-8"] [data-actor-toggle]').click()
  await panel.locator(`[data-actor-id="${childId}"]`).click()
  const workbench = page.locator("#right-workbench")
  const area = workbench.locator("[data-subagent-transcript-pane] .overflow-y-auto")
  const gap = () => area.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)
  await expect(workbench.locator(".assistant-streamdown")).toContainText("Child answer paragraph.")
  await expect.poll(() => subscriptions.includes(`message.${childId}`)).toBe(true)
  await expect.poll(gap).toBeLessThanOrEqual(2)
  let version = 0
  let live = ""
  const grow = async () => {
    version += 1
    live += `Child update ${version}.\n\n` + "More child output.\n\n".repeat(12)
    socket!.send(JSON.stringify({ ch: `message.${childId}`, seq: version, event: {
      type: "snapshot", version, history_committed: false,
      messages: [{ id: "child-live-tail", content: live, created_at: at }],
    } }))
    await expect(workbench.locator(".assistant-streamdown").last()).toContainText(`Child update ${version}.`)
  }
  await area.evaluate((el) => { el.scrollTop -= 64 })
  await expect.poll(gap).toBeLessThanOrEqual(2)
  await grow()
  await expect.poll(gap).toBeLessThanOrEqual(2)
  await area.hover()
  await page.mouse.wheel(0, -250)
  const jump = workbench.getByRole("button", { name: "滚动到底部", exact: true })
  await expect(jump).toBeVisible()
  await grow()
  // Virtualized history may adjust its offset while measuring rows. It must
  // stay in paused reading rather than following the newly appended bottom.
  await expect(jump).toBeVisible()
  expect(await gap()).toBeGreaterThan(2)
  await jump.click()
  await expect.poll(gap).toBeLessThanOrEqual(2)
  expect(await page.evaluate(() => (globalThis as unknown as { __resizeDiagnostics: { errors: unknown[] } }).__resizeDiagnostics.errors)).toEqual([])
  await page.screenshot({ path: testInfo.outputPath("child-bottom-follow-restored.png") })

  await area.hover()
  await page.mouse.wheel(0, -Math.round(await area.evaluate((el) => el.scrollHeight / 2)))
  await expect(jump).toBeVisible()
  const savedTop = await area.evaluate((el) => el.scrollTop)
  expect(savedTop).toBeGreaterThan(64)
  await workbench.locator("[data-return-to-tree]").click()
  await expect(area).toHaveCount(0)
  let releaseHistory!: () => void
  holdHistory = new Promise<void>((resolve) => { releaseHistory = resolve })
  try {
    await workbench.locator(`[data-subagents-pane] [data-actor-id="${childId}"]`).click()
    await expect.poll(() => subscriptions.filter((channel) => channel === `message.${childId}`).length).toBe(2)
    await grow() // A live snapshot mounts the transcript before its saved history arrives.
  } finally {
    releaseHistory()
  }
  await expect(workbench.locator(".assistant-streamdown").first()).toContainText("Child answer paragraph.")
  await expect.poll(async () => Math.abs(await area.evaluate((el) => el.scrollTop) - savedTop)).toBeLessThanOrEqual(2)
  await expect(jump).toBeVisible()
})

test("team usage joins live members only and opens their conversation", async ({ page }, info) => {
  test.skip(info.project.name === "tablet-chromium", "desktop and phone acceptance")
  await page.clock.install()
  const { observation } = await prepare(page, sessions, "actor-0")
  const source = actorSnapshotFixture(rootId, 2)
  source.nodes[1].title = "Review pagination"
  source.nodes[2].title = "Test retries"
  let reads = 0
  await page.route(`**/api/v1/actors/${rootId}/snapshot?*`, route => route.fulfill({ json: source }))
  await page.route(`**/api/v1/subagents/team/${rootId}`, route => {
    reads++
    return route.fulfill({ json: { contributions: [
      { session_id: "actor-0", counts: { finding: 1, evidence: 2 } },
      { session_id: "actor-1", counts: { claim: 1 }, state: "waiting" },
      { session_id: "foreign", counts: { claim: 99 } },
    ] } })
  })
  await page.route("**/api/v1/metrics/sessions?limit=256", route => route.fulfill({ json: [
    { session_id: rootId, total_token_usage: { total_tokens: 4500 } },
    { session_id: "actor-0", total_token_usage: { total_tokens: 1500 } },
    { session_id: "foreign", total_token_usage: { total_tokens: 700000 } },
  ] }))
  await page.goto(standaloneScenario.entryUrl)
  await openInspector(page)
  const panel = page.locator("#right-workbench")
  await panel.getByRole("button", { name: "打开工作面板标签页" }).click()
  await page.getByRole("menuitem", { name: "子代理", exact: true }).click()
  const overview = panel.locator("[data-team-overview]")
  await expect(overview).toContainText("3 名成员 · 1 名运行中")
  expect(reads).toBe(0)
  await overview.getByRole("button", { name: /团队用量与贡献/ }).click()
  await expect(overview).toContainText("6,000 tokens")
  await expect(overview).toContainText("已统计 2/3")
  await expect(overview).toContainText("发现 1 · 验证证据 2")
  await expect(overview).toContainText("等待团队唤醒")
  await expect(overview).not.toContainText("99")
  expect(await overview.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1)
  await info.attach("Team overview", { body: await panel.screenshot(), contentType: "image/png" })
  await overview.getByRole("button", { name: "Review pagination" }).click()
  await expect(panel.locator("[data-subagent-transcript-pane]")).toContainText("isolated selected child answer")
  await expect(overview).toBeHidden()
  await page.clock.fastForward(31_000)
  expect(reads).toBe(1)
  await panel.locator("[data-return-to-tree]").click()
  await expect(overview.getByRole("button", { name: /^团队用量与贡献/ })).toHaveAttribute("aria-expanded", "true")
  await expect.poll(() => reads).toBe(2)
  expect(observation.pageErrors).toEqual([])
})

for (const status of [413, 503] as const) {
  test(`Inspector and Subagents agree on recovery for a ${status} structure read`, async ({ page }, info) => {
    test.skip(info.project.name === "tablet-chromium", "desktop and phone acceptance")
    const { observation } = await prepare(page)
    let reads = 0
    let failed = true
    await page.route(`**/api/v1/actors/${rootId}/snapshot?*`, route => {
      expect(route.request().method()).toBe("GET")
      reads++
      if (failed) return route.fulfill({ status, json: status === 413
        ? { schema_version: 1, error: "budget_exceeded" } : { error: "unavailable" } })
      return route.fulfill({ json: actorSnapshotFixture(rootId, 1) })
    })
    await page.goto(standaloneScenario.entryUrl)
    const composer = page.getByRole("textbox", { name: "消息", exact: true }).first()
    const draft = "保留这条草稿"
    await composer.fill(draft)
    const inspector = await openInspector(page)
    const workbench = page.locator("#right-workbench")
    const subagents = workbench.locator("[data-subagents-pane]")
    const guidance = subagents.getByText("选择一个子代理后加载其消息历史。")
    const empty = subagents.getByText("当前会话暂无子代理")
    for (const panel of [inspector, subagents]) {
      if (panel === subagents) {
        failed = true
        await workbench.getByRole("button", { name: "打开工作面板标签页" }).click()
        await page.getByRole("menuitem", { name: "子代理", exact: true }).click()
      }
      await expect(panel.getByRole("alert")).toContainText(status === 413 ? "超过当前读取上限" : "Bamboo 服务暂时不可用")
      const refresh = panel.getByRole("button", { name: "刷新代理结构" })
      const retry = panel.getByRole("button", { name: "重试", exact: true })
      await expect(panel.getByRole("treeitem")).toHaveCount(0)
      if (panel === subagents) {
        await info.attach(`Subagents ${status}`, { body: await subagents.screenshot(), contentType: "image/png" })
        await expect(guidance).toHaveCount(0)
        await expect(empty).toHaveCount(0)
      }
      await expect(refresh).toHaveCount(0)
      if (status === 413) {
        await expect(retry).toHaveCount(0)
      } else {
        const before = reads
        failed = false
        await retry.click()
        await expect(panel.getByRole("treeitem")).toHaveCount(2)
        await expect(refresh).toBeEnabled()
        await expect(panel.getByRole("alert")).toHaveCount(0)
        if (panel === subagents) await expect(guidance).toBeVisible()
        expect(reads).toBe(before + 1)
      }
    }
    await workbench.getByRole("button", { name: "收起工作面板", exact: true }).click()
    await expectComposerText(composer, draft)
    expect(observation.pageErrors).toEqual([])
  })
}

test("budget and transient refresh errors expose distinct actor tree states", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === "tablet-chromium", "desktop and phone acceptance")
  const { observation } = await prepare(page)
  let release!: () => void
  const pending = new Promise<void>((resolve) => { release = resolve })
  let errorStatus: 413 | 503 | null = 413
  await page.route(`**/api/v1/actors/${rootId}/snapshot?*`, async (route) => {
    if (errorStatus === 413) { await pending; return route.fulfill({ status: 413, json: { schema_version: 1, error: "budget_exceeded" } }) }
    if (errorStatus === 503) return route.fulfill({ status: 503, json: { error: "unavailable" } })
    return route.fulfill({ json: actorSnapshotFixture(rootId, 0) })
  })
  await page.goto(standaloneScenario.entryUrl)
  const panel = await openInspector(page)
  await expect(panel).toHaveAttribute("aria-busy", "true")
  await expect(panel.getByText("正在载入代理结构…")).toBeVisible()
  await expect(panel.getByRole("treeitem")).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath("actor-snapshot-loading.png") })
  release()
  await expect(panel.getByRole("alert")).toContainText("超过当前读取上限")
  await expect(panel.getByRole("treeitem")).toHaveCount(0)
  await expect(panel.getByText("代理结构尚未确认。")).toHaveCount(0)
  const refresh = panel.getByRole("button", { name: "刷新代理结构" })
  const retry = panel.getByRole("button", { name: "重试", exact: true })
  await expect(refresh).toHaveCount(0)
  await expect(retry).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath("actor-snapshot-budget-error.png") })
  errorStatus = null
  await page.reload()
  await panel.locator(".inspector-label[aria-expanded=false]").click()
  await expect(panel.getByRole("treeitem")).toHaveCount(1)
  await refresh.scrollIntoViewIfNeeded()
  const tree = panel.getByRole("tree")
  const treeBounds = await tree.boundingBox()
  errorStatus = 503
  await refresh.click()
  const notice = panel.getByRole("button", { name: "代理结构暂时无法确认。" })
  await expect(notice).toBeVisible()
  await expect(panel.getByRole("treeitem")).toHaveCount(1)
  await expect(refresh).toBeVisible()
  expect(await tree.boundingBox()).toEqual(treeBounds)
  await notice.click()
  const details = page.locator("[data-actor-notice-details]")
  await expect(details).toContainText("Bamboo 服务暂时不可用")
  await page.screenshot({ path: testInfo.outputPath("actor-snapshot-transient-error.png"), animations: "disabled" })
  errorStatus = null
  await details.getByRole("button", { name: "重试", exact: true }).click()
  await expect(panel.getByRole("treeitem")).toHaveCount(1)
  await expect(notice).toHaveCount(0)
  await expect(panel.getByRole("alert")).toHaveCount(0)
  expect(observation.pageErrors).toEqual([])
})


// Negotiated public evidence only. These fixtures do not claim a native stop.
test("native stop evidence survives reload and a successor clears only its own diagnosis", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === "tablet-chromium", "desktop and narrow diagnostic acceptance")
  const { observation, requests } = await prepare(page)
  let current = actorSnapshotV2Fixture("stop_unconfirmed", rootId)
  await page.route(`**/api/v1/actors/${rootId}/snapshot?*`, (route) => {
    expect(route.request().method()).toBe("GET")
    expect(route.request().headers().accept).toBe("application/vnd.bamboo.actor-snapshot.v2+json;profile=inspector, application/vnd.bamboo.actor-snapshot.v2+json, application/json;q=0.9")
    expect(new URL(route.request().url()).searchParams.toString()).toBe(`subtree_id=${rootId}`)
    return route.fulfill({ contentType: "application/vnd.bamboo.actor-snapshot.v2+json", body: JSON.stringify(current) })
  })
  await page.goto(standaloneScenario.entryUrl)
  let panel = await openInspector(page)
  const row = () => panel.locator('[data-actor-id="actor-0"]')
  await expect(row()).toHaveAttribute("aria-label", /停止未确认/)
  await expect(row()).not.toHaveAttribute("aria-label", /运行中|已完成|已取消/)
  await page.screenshot({ path: testInfo.outputPath("native-stop-unconfirmed.png") })
  await page.reload()
  panel = page.locator("[data-actor-snapshot-panel]")
  // An open Inspector is restored for this session; wait for lazy hydration
  // rather than clicking the now-renamed close-panel toggle during startup.
  await expect(panel).toBeVisible()
  await panel.locator(".inspector-label[aria-expanded=false]").click()
  await expect(row()).toHaveAttribute("aria-label", /停止未确认/)

  current = actorSnapshotV2Fixture("stopped", rootId)
  await panel.getByRole("button", { name: "刷新代理结构" }).click()
  await expect(row()).toHaveAttribute("aria-label", /任务已停止，结果待确认/)
  await expect(row()).not.toHaveAttribute("aria-label", /已完成|已取消/)
  current = actorSnapshotV2Fixture("running", rootId, null)
  current.nodes[1].revision.actor_directory_revision = 3
  current.nodes[1].activation = { activation_id: activationB, attempt: 2, status: "running" }
  await panel.getByRole("button", { name: "刷新代理结构" }).click()
  await expect(row()).toHaveAttribute("aria-label", /运行中/)
  await expect(row()).not.toHaveAttribute("aria-label", /停止未确认|结果待确认/)
  current = actorSnapshotV2Fixture("stop_unconfirmed", rootId)
  await panel.getByRole("button", { name: "刷新代理结构" }).click()
  await expect(panel.locator('[data-actor-gap="snapshot_regression"]')).toBeVisible()
  await expect(row()).toHaveAttribute("aria-label", /运行中/)
  await expect(row()).not.toHaveAttribute("aria-label", /停止未确认/)
  expect(requests.some((url) => /\/sessions\/actor-[^/]+\/history/.test(new URL(url).pathname))).toBe(false)
  expect(observation.clientFrames.some((value) => frame(value).type === "subscribe" && /^(actor|message)\.actor-/.test(String(frame(value).ch)))).toBe(false)
  expect(observation.httpRequests.filter((request) => /\/(stop|cancel|retry)(?:\?|$)/.test(request.url))).toEqual([])
  expect(observation.protocolErrors).toEqual([])
  expect(observation.pageErrors).toEqual([])
  expect(await page.locator("html").evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1)
})

test("one expiry read cannot invent a stop or keep polling unchanged native evidence", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium", "shared hook timer acceptance")
  await prepare(page)
  await page.clock.install()
  let reads = 0
  await page.route(`**/api/v1/actors/${rootId}/snapshot?*`, (route) => {
    reads += 1
    return route.fulfill({ contentType: "application/vnd.bamboo.actor-snapshot.v2+json",
      body: JSON.stringify(actorSnapshotV2Fixture("running", rootId)) })
  })
  await page.goto(standaloneScenario.entryUrl)
  const panel = await openInspector(page)
  await expect(panel.locator('[data-actor-id="actor-0"]')).toHaveAttribute("aria-label", /运行中/)
  await page.clock.runFor(1_000)
  await expect.poll(() => reads).toBe(4) // One initial + one expiry read per active view.
  await page.clock.runFor(60_000)
  expect(reads).toBe(4)
  await expect(panel.locator('[data-actor-id="actor-0"]')).toHaveAttribute("aria-label", /运行中/)
  await expect(panel.locator('[data-actor-id="actor-0"]')).not.toHaveAttribute("aria-label", /停止未确认|已取消/)
})

test("long Actor gap text stays readable through repeated refresh and keyboard focus", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === "tablet-chromium", "desktop and narrow Inspector geometry")
  const longChildId = `child-${"a".repeat(128)}`
  const source = actorSnapshotV2Fixture("stopped", rootId)
  Object.assign(source.nodes[1], { actor_id: longChildId, title: "Long-token Child" })
  const { observation } = await prepare(page, [sessions[0], { ...sessions[1], id: longChildId, title: "Long-token Child" }], longChildId)
  let reads = 0
  await page.route(`**/api/v1/actors/${rootId}/snapshot?*`, (route) => {
    reads += 1
    return route.fulfill({ contentType: "application/vnd.bamboo.actor-snapshot.v2+json", body: JSON.stringify(source) })
  })
  let socket: WebSocketRoute | undefined
  const actor = `actor.${longChildId}`
  let actorInterests = 0
  await page.routeWebSocket(/.*/, (ws) => {
    socket = ws
    ws.onMessage((raw) => {
      const value = frame(JSON.parse(String(raw)))
      if (value.type === "hello") ws.send(JSON.stringify({ type: "welcome" }))
      if (value.type === "ping") ws.send(JSON.stringify({ type: "pong" }))
      if (value.type === "subscribe" && value.ch === actor) {
        actorInterests += 1
        ws.send(JSON.stringify({ ch: actor, seq: 1, control: { type: "actor_snapshot_required", reason: "initial", cursor: 1 } }))
      }
    })
  })
  await page.goto(standaloneScenario.entryUrl)
  const panel = await openInspector(page)
  await expect(panel.getByRole("tree")).toBeVisible()
  await expectInspectorGeometry(panel, testInfo, "before-gap")
  await panel.locator(`[data-actor-id="${longChildId}"]`).click()
  await expect(page.locator("[data-subagent-transcript-pane]")).toBeVisible()
  await page.locator("#right-workbench").getByRole("tab", { name: "检查器", exact: true }).click()
  await expect.poll(() => actorInterests).toBe(2)
  await expect(panel).toHaveAttribute("aria-busy", "false")
  socket!.send(JSON.stringify({ ch: actor, seq: 2, control: { type: "actor_snapshot_required", reason: "gap", cursor: 2 } }))
  const gap = panel.locator('[data-actor-gap="transport_gap"]')
  await expect(gap).toContainText(longChildId)
  await expect(panel).toHaveAttribute("aria-busy", "false")
  const originalText = await gap.textContent()
  await expectInspectorGeometry(panel, testInfo, "gap-before-refresh")
  const refresh = panel.getByRole("button", { name: "刷新代理结构" })
  for (let index = 0; index < 2; index += 1) {
    const before = reads
    await refresh.click()
    await expect.poll(() => reads).toBeGreaterThan(before)
    await expect(panel).toHaveAttribute("aria-busy", "false")
    await expect(gap).toHaveText(originalText!)
    await expectInspectorGeometry(panel, testInfo, `gap-after-refresh-${index + 1}`)
  }
  await panel.getByRole("tree").focus()
  await page.keyboard.press("Shift+Tab")
  await expect(refresh).toBeFocused()
  await expectInspectorGeometry(panel, testInfo, "gap-keyboard-focus")
  const before = reads
  await page.keyboard.press("Enter")
  await expect.poll(() => reads).toBeGreaterThan(before)
  await expect(panel).toHaveAttribute("aria-busy", "false")
  await expect(gap).toHaveText(originalText!)
  await expectInspectorGeometry(panel, testInfo, "gap-keyboard-refresh")
  const notice = gap.getByRole("button", { name: "代理结构暂时无法确认。" })
  await notice.focus()
  await page.keyboard.press("Enter")
  const details = page.locator("[data-actor-notice-details]")
  await expect(details).toBeVisible()
  await expect(details).toHaveText(originalText!)
  await expectInspectorGeometry(panel, testInfo, "gap-details")
  await page.screenshot({ path: testInfo.outputPath("actor-gap-readable-after-refresh.png"), animations: "disabled" })
  await page.keyboard.press("Escape")
  await expect(details).toBeHidden()
  await expect(notice).toBeFocused()
  expect(observation.pageErrors).toEqual([])
})
