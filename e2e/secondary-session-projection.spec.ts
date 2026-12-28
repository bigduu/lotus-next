import { expect, test, type Page, type WebSocketRoute } from "@playwright/test"
import { actorSnapshotFixture } from "../src/test/fixtures/actorSnapshot.js"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"

const rootId = "all-surface-session"
const otherRootId = "other-subagent-root"
const childId = "branch-child"
const nestedId = "nested-child"
const foreignChildId = "foreign-child"
const at = "2026-09-22T00:00:00.000Z"
const activeSnapshot = actorSnapshotFixture(rootId, 2)
Object.assign(activeSnapshot.nodes[0], { title: "Current root" })
Object.assign(activeSnapshot.nodes[1], { actor_id: childId, title: "Search branch" })
Object.assign(activeSnapshot.nodes[2], { actor_id: nestedId, parent_actor_id: childId, depth: 2, title: "Nested writer" })
const otherSnapshot = actorSnapshotFixture(otherRootId, 1)
Object.assign(otherSnapshot.nodes[0], { title: "Other root" })
Object.assign(otherSnapshot.nodes[1], { actor_id: foreignChildId, title: "Foreign child" })
const snapshots = [activeSnapshot, otherSnapshot]
const sessions = snapshots.flatMap(({ nodes }) => nodes.map((node) => ({
  id: node.actor_id, title: node.title, title_version: 1, kind: node.role, pinned: false,
  parent_session_id: node.parent_actor_id, root_session_id: node.root_actor_id, spawn_depth: node.depth,
  model: "fixture-model", model_ref: { provider: "fixture-provider", model: "fixture-model" },
  created_at: at, updated_at: at, last_activity_at: at, message_count: 1,
  subagent_count: node.role === "root" ? nodes.length - 1 : 0,
  is_running: false, last_run_status: "completed", permission_mode: "default", bypass_permissions: false,
  root_orchestration_only: false, thinking_mode: "standard", reasoning_effort: "medium",
  root_mode_transition_epoch: 0, root_mode_birth_token: "a".repeat(64),
})))

async function prepare(page: Page, legacyTarget?: string, content: "short" | "history" | "wide" = "short", initialId = rootId, onSocket?: (socket: WebSocketRoute) => void) {
  await page.addInitScript(({ rootId, initialId, legacyTarget, origin }) => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_next_last_session", initialId)
    if (legacyTarget) {
      const key = "lotus-next.workbench.v1:" + encodeURIComponent(origin + "/api/v1") + ":" + encodeURIComponent(rootId)
      localStorage.setItem(key, JSON.stringify({ version: 1, state: {
        open: true, tab: "session", tools: ["session"], order: ["tool:session"], secondSid: legacyTarget,
      } }))
    }
  }, { rootId, initialId, legacyTarget, origin: standaloneScenario.origin })
  const observation = await installArtifactRuntime(page, standaloneScenario)
  const projected: string[] = []
  let releaseNested!: () => void
  const holdNested = new Promise<void>((resolve) => { releaseNested = resolve })
  if (legacyTarget || content !== "short") releaseNested()
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname
    if (request.method() !== "GET") return route.fallback()
    if (path === "/api/v1/sessions") {
      const kind = url.searchParams.get("kind")
      const root = url.searchParams.get("root_session_id")
      const selected = sessions.filter((item) => (!kind || item.kind === kind) && (!root || item.root_session_id === root))
      return route.fulfill({ json: { sessions: selected, total: selected.length, limit: 200, offset: 0 } })
    }
    const snapshot = snapshots.find((item) => path === "/api/v1/actors/" + item.root_actor_id + "/snapshot")
    if (snapshot) return route.fulfill({ json: snapshot })
    const chosen = sessions.find((item) => path === "/api/v1/sessions/" + item.id)
    if (chosen) return route.fulfill({ json: { session: chosen }, headers: { ETag: '"1"' } })
    const main = initialId !== rootId && sessions.find((item) => path === "/api/v1/history/" + item.id)
    if (main) return route.fulfill({ json: { session_id: main.id, messages: [
      { id: main.id + "-main", role: "user", content: main.title + " main transcript", created_at: at },
    ] } })
    const history = sessions.find((item) => path === "/api/v1/sessions/" + item.id + "/history")
    if (history) {
      expect(url.searchParams.get("projection")).toBe("messages")
      projected.push(history.id)
      if (history.id === nestedId) await holdNested
      const columns = Array.from({ length: 12 }, (_, index) => "Column" + (index + 1))
      const wideMessage = [
        "Reading a narrow transcript. " + "long_identifier_".repeat(30),
        "", "| " + columns.join(" | ") + " |",
        "| " + columns.map(() => "---").join(" | ") + " |",
        "| " + columns.map(() => "Wide content").join(" | ") + " |",
        "", String.fromCharCode(96).repeat(3) + "text",
        "long_source_line_".repeat(40), String.fromCharCode(96).repeat(3),
      ].join("\n")
      const messages = content === "history" ? Array.from({ length: 64 }, (_, index) => ({
        id: history.id + "-" + index, role: index % 2 === 0 ? "user" : "assistant",
        content: history.title + " message " + index + ". " + "Reading context. ".repeat(12), created_at: at,
      })) : [{ id: history.id + "-answer", role: "assistant", content: content === "wide" ? wideMessage : history.title + " answer", created_at: at }]
      return route.fulfill({ json: {
        session_id: history.id, projection: "messages", is_delta: false, truncated: false,
        total_message_count: messages.length, messages,
      } })
    }
    return route.fallback()
  })
  if (onSocket) await page.routeWebSocket(/.*/, ws => {
    onSocket(ws)
    observation.webSocketUrls.push(ws.url())
    ws.onMessage(raw => {
      const message = JSON.parse(String(raw))
      observation.clientFrames.push(message)
      if (message.type === "hello") ws.send(JSON.stringify({ type: "welcome" }))
      if (message.type === "ping") ws.send(JSON.stringify({ type: "pong" }))
    })
  })
  await page.goto(standaloneScenario.entryUrl)
  return { observation, projected, releaseNested }
}

const frame = (value: unknown) => value as { type?: string; ch?: string }

test("shows nested work and confirmed board counts without preloading messages", async ({ page }, info) => {
  const { projected, observation } = await prepare(page, undefined, "history")
  const snapshot = actorSnapshotFixture(rootId, 6)
  const titles = ["发布检查", "检查支付链路", "验证重试策略", "核对回归结果", "校验超时边界", "检查发布环境", "复查告警规则"]
  const parents = [null, rootId, "actor-0", "actor-1", "actor-0", rootId, rootId]
  for (const [i, node] of snapshot.nodes.entries()) {
    node.title = titles[i]
    if (!i) continue
    node.parent_actor_id = parents[i]
    node.depth = [0, 1, 2, 3, 2, 1, 1][i]
    node.logical_state = i < 3 ? "active" : i === 6 ? "failed" : "cold"
    node.placement_class = "local"
    node.revision.actor_directory_revision = 2
    node.activation = { activation_id: i.toString().repeat(32), attempt: 1,
      status: i < 3 ? "running" : i === 6 ? "failed" : "succeeded" }
  }
  let reads = 0
  await page.route(`**/api/v1/actors/${rootId}/snapshot?*`, route => route.fulfill({ json: snapshot }))
  await page.route(`**/api/v1/subagents/team/${rootId}`, route => {
    reads++
    return route.fulfill({ json: { contributions: [
      { session_id: "actor-0", counts: { claim: 1 } },
      { session_id: "actor-1", counts: { finding: 2 } },
      { session_id: "actor-2", counts: { evidence: 3 }, content: "hidden board details" },
      { session_id: "actor-3", counts: { finding: 1 } },
      { session_id: "actor-4", counts: { evidence: 1 } },
      { session_id: "actor-5", counts: { blocker: 1 } },
    ] } })
  })
  await page.route("**/api/v1/metrics/sessions?limit=256", route => route.fulfill({ json: [] }))
  await page.getByRole("button", { name: "查看子代理树", exact: true }).click()
  const pane = page.locator("[data-subagents-pane]")
  const tree = pane.getByRole("tree")
  const branch = tree.getByRole("treeitem", { name: /检查支付链路/ })
  const child = tree.getByRole("treeitem", { name: /核对回归结果/ })
  await expect(child).toHaveAttribute("aria-level", "4")
  await expect(tree).not.toContainText("验证证据")
  expect(reads).toBe(0)
  await tree.press("Home")
  await tree.press("ArrowDown")
  await tree.press("ArrowLeft")
  await expect(branch).toHaveAttribute("aria-expanded", "false")
  await expect(branch).toContainText("已折叠 3 名 · 运行中 1")
  await expect(child).toHaveCount(0)
  await pane.screenshot({ path: info.outputPath("folded.png"), animations: "disabled" })
  await tree.press("ArrowRight")
  await expect(child).toBeVisible()
  await pane.getByRole("button", { name: /^团队用量与贡献/ }).click()
  await expect(child).toContainText("验证证据 3")
  await expect(pane).not.toContainText("hidden board details")
  expect(await tree.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  expect(await pane.locator("[data-subagents-list] h2, [data-actor-title], .subagent-row-status .truncate")
    .evaluateAll(nodes => nodes.filter(node => node.scrollWidth > node.clientWidth + 1).map(node => node.textContent))).toEqual([])
  expect(projected).toEqual([])
  expect(observation.httpRequests.some(({ url }) => /sessions\/actor-\d+\/history/.test(url))).toBe(false)
  expect(observation.pageErrors).toEqual([])
  await info.attach("Nested assignments and contributions", { body: await pane.screenshot({
    path: info.outputPath("nested.png"), animations: "disabled",
  }), contentType: "image/png" })
  await pane.getByRole("button", { name: /^团队用量与贡献/ }).click()
  await expect(child).not.toContainText("验证证据")
})

test("a restored nested Child returns to its immediate parent in the main transcript", async ({ page }) => {
  const { observation, projected, releaseNested } = await prepare(page, undefined, "short", nestedId)
  releaseNested()
  const parent = page.getByRole("button", { name: "子代理 · 返回父会话", exact: true })
  const transcript = page.locator("[data-chat-layout] [data-message-list-content]")
  await expect(page.getByRole("heading", { name: "Nested writer", exact: true })).toBeVisible()
  await expect(transcript).toContainText("Nested writer main transcript")
  await parent.click()
  await expect(page.getByRole("heading", { name: "Search branch", exact: true })).toBeVisible()
  await expect(transcript).toContainText("Search branch main transcript")
  await parent.click()
  await expect(page.getByRole("heading", { name: "Current root", exact: true })).toBeVisible()
  await expect(transcript).toContainText("Current root main transcript")
  await expect(parent).toHaveCount(0)
  expect(projected).toEqual([])
  expect(observation.pageErrors).toEqual([])
})

test("reads and quickly switches only between subagents in the active tree", async ({ page }, info) => {
  const { observation, projected, releaseNested } = await prepare(page)
  try {
    await page.getByRole("button", { name: "查看子代理树", exact: true }).click()
    const panel = page.locator("#right-workbench")
    const tree = panel.getByRole("tree")
    await expect(tree).toBeVisible()
    await expect(tree.getByRole("treeitem", { name: /Search branch/ })).toBeVisible()
    expect(projected).toEqual([])
    await expect(tree.getByRole("treeitem", { name: /Other root|Foreign child/ })).toHaveCount(0)
    await tree.getByRole("treeitem", { name: /Search branch/ }).click()
    await expect(panel.getByText("Search branch answer")).toBeVisible()
    await expect(panel.getByRole("textbox", { name: "消息", exact: true })).toHaveCount(0)

    const switcher = panel.getByRole("button", { name: "切换子代理", exact: true })
    await switcher.click()
    await expect(page.getByRole("option", { name: /Other root|Foreign child/ })).toHaveCount(0)
    const search = page.getByRole("combobox", { name: "搜索子代理", exact: true })
    await search.fill("Nested")
    const nested = page.getByRole("option", { name: /Nested writer.*Current root \/ Search branch/ })
    await expect(nested).toBeVisible()
    const triggerStyle = await switcher.evaluate((button) => {
      const { fontSize, fontWeight, lineHeight } = getComputedStyle(button)
      return { fontSize, fontWeight, lineHeight }
    })
    const title = nested.getByText("Nested writer", { exact: true })
    await expect(title).toHaveCSS("font-size", triggerStyle.fontSize)
    await expect(title).toHaveCSS("font-weight", triggerStyle.fontWeight)
    await expect(title).toHaveCSS("line-height", triggerStyle.lineHeight)
    await expect(search).toHaveCSS("font-size", triggerStyle.fontSize)
    await info.attach("filtered-subagent-picker", { body: await page.screenshot({ animations: "disabled" }), contentType: "image/png" })
    await search.press("Enter")
    await expect.poll(() => projected.includes(nestedId)).toBe(true)
    await expect(panel.getByText("Search branch answer")).toHaveCount(0)
    await switcher.click()
    await page.getByRole("option", { name: /Search branch.*Current root/ }).click()
    await expect(panel.getByText("Search branch answer")).toBeVisible()
    const late = page.waitForResponse((response) => response.url().includes("/sessions/" + nestedId + "/history"))
    releaseNested()
    await late
    await expect(panel.getByText("Nested writer answer")).toHaveCount(0)

    await switcher.click()
    await page.getByRole("option", { name: /Nested writer/ }).click()
    await expect(panel.getByText("Nested writer answer")).toBeVisible()
    await panel.getByRole("button", { name: "返回树", exact: true }).click()
    await expect(tree.getByRole("treeitem", { name: /Nested writer/ })).toHaveAttribute("aria-selected", "true")
    await expect(tree.getByRole("treeitem", { name: /Nested writer/ })).toHaveAttribute("aria-level", "3")
    for (const id of [childId, nestedId]) {
      await expect.poll(() => observation.clientFrames.some((value) => frame(value).type === "subscribe" && frame(value).ch === "message." + id)).toBe(true)
      await expect.poll(() => observation.clientFrames.some((value) => frame(value).type === "unsubscribe" && frame(value).ch === "message." + id)).toBe(true)
    }
    expect(projected.every((id) => id === childId || id === nestedId)).toBe(true)
    expect(observation.clientFrames.some((value) => [childId, nestedId].some((id) => frame(value).ch === "agent." + id))).toBe(false)
    expect(observation.httpRequests.some(({ url }) => [childId, nestedId, otherRootId].some((id) => new URL(url).pathname === "/api/v1/history/" + id))).toBe(false)
    expect(observation.pageErrors).toEqual([])
    expect(observation.protocolErrors).toEqual([])
  } finally {
    releaseNested()
  }
})

for (const [target, label] of [[nestedId, "a child in the tree"], [otherRootId, "another root"], [foreignChildId, "a child from another tree"]]) {
  test("migrates a legacy side selection for " + label, async ({ page }, info) => {
    test.skip(info.project.name !== "desktop-chromium", "Storage upgrade coverage")
    const { projected } = await prepare(page, target)
    const panel = page.locator("#right-workbench")
    await expect(panel.getByRole("tab", { name: "子代理", exact: true })).toHaveAttribute("aria-selected", "true")
    if (target === nestedId) {
      await expect(panel.getByText("Nested writer answer")).toBeVisible()
      expect(projected).toEqual([nestedId])
    } else {
      await expect(panel.getByRole("tree").getByRole("treeitem", { name: /Current root/ })).toBeVisible()
      await expect(panel.locator("[data-subagent-transcript-pane]")).toHaveCount(0)
      expect(projected).toEqual([])
    }
  })
}

test("restores the subagent view, expansion and reading anchor with its own session", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-chromium", "Desktop sidebar navigation and independent workbench views")
  await prepare(page, undefined, "history")
  const panel = page.locator("#right-workbench")
  const transcript = panel.locator("[data-subagent-transcript-pane] .overflow-y-auto")
  const openTree = () => page.getByRole("button", { name: "查看子代理树", exact: true }).click()
  const branch = panel.getByRole("treeitem", { name: /Search branch/ })
  const nested = panel.getByRole("treeitem", { name: /Nested writer/ })
  const switcher = panel.getByRole("button", { name: "切换子代理", exact: true })

  await openTree()
  await expect(nested).toHaveAttribute("aria-level", "3")
  await branch.locator("[data-actor-toggle]").click()
  await expect(nested).toHaveCount(0)
  await expect(branch).toContainText("已折叠 1 名")
  await page.reload({ waitUntil: "domcontentloaded" })
  await expect(branch).toHaveAttribute("aria-expanded", "false")
  await panel.getByRole("button", { name: "展开全部" }).click()
  await nested.click()
  await expect(transcript.getByText(/Nested writer message 63/)).toBeVisible()
  await transcript.hover()
  await page.mouse.wheel(0, -1200)
  await expect(panel.getByRole("button", { name: "滚动到底部", exact: true })).toBeVisible()
  const anchor = await transcript.evaluate((element) => {
    const top = element.getBoundingClientRect().top
    return [...element.querySelectorAll("[data-history-entry-key]")]
      .find((row) => row.getBoundingClientRect().bottom > top + 4)?.getAttribute("data-history-entry-key") ?? null
  })
  expect(anchor).toBeTruthy()

  await page.getByRole("button", { name: "Other root", exact: true }).click()
  await expect(panel).toBeHidden()
  await openTree()
  await expect(panel.getByRole("treeitem", { name: /Foreign child/ })).toBeVisible()
  await page.getByRole("button", { name: "Current root", exact: true }).click()
  await expect(switcher).toContainText("Nested writer")
  await expect(transcript.locator("[data-history-entry-key=" + JSON.stringify(anchor) + "]")).toBeInViewport()
  await panel.getByRole("button", { name: "收起工作面板", exact: true }).click()
  await expect(panel).toBeHidden()
  await page.getByRole("button", { name: "打开侧边面板", exact: true }).click()
  await expect(switcher).toContainText("Nested writer")
  await expect(transcript.locator("[data-history-entry-key=" + JSON.stringify(anchor) + "]")).toBeInViewport()
  await panel.getByRole("button", { name: "返回树", exact: true }).click()
  await expect(branch).toHaveAttribute("aria-expanded", "true")
  await expect(nested).toHaveAttribute("aria-selected", "true")

  await page.reload({ waitUntil: "domcontentloaded" })
  await expect(branch).toHaveAttribute("aria-expanded", "true")
  await expect(nested).toHaveAttribute("aria-selected", "true")
  await panel.getByRole("button", { name: "关闭子代理标签页", exact: true }).click()
  await expect(panel.getByText("还没有打开内容")).toBeVisible()
  await expect(panel.getByRole("tab", { name: "子代理", exact: true })).toHaveCount(0)
  await info.attach("restored-session-tree", { body: await page.screenshot({ animations: "disabled" }), contentType: "image/png" })
})

test("narrow tree and transcript fit the workbench while wide blocks scroll locally", async ({ page }, info) => {
  const desktop = info.project.name === "desktop-chromium"
  if (desktop) await page.setViewportSize({ width: 1080, height: 900 })
  const { observation } = await prepare(page, undefined, "wide")
  await page.getByRole("button", { name: "查看子代理树", exact: true }).click()
  const panel = page.locator("#right-workbench")
  if (desktop) await expect(panel).not.toHaveAttribute("aria-modal")
  else await expect(panel).toHaveAttribute("aria-modal", "true")
  if (info.project.name === "phone-chromium") {
    await expect.poll(async () => (await panel.boundingBox())!.width).toBeCloseTo(page.viewportSize()!.width, 0)
  }
  const tree = panel.getByRole("tree")
  await expect(tree.getByRole("treeitem", { name: /Search branch/ })).toHaveAttribute("aria-expanded", "true")
  await tree.getByRole("treeitem", { name: /Nested writer/ }).click()
  const transcript = panel.locator("[data-subagent-transcript-pane]")
  await expect(transcript.getByText(/Reading a narrow transcript/)).toBeVisible()
  const code = transcript.locator('[data-streamdown="code-block-body"]')
  const table = transcript.locator('[data-streamdown="table-wrapper"]').filter({ has: page.getByRole("table") })
  await expect(table.getByRole("columnheader")).toHaveCount(12)
  for (const [name, block] of [["code", code], ["table", table]] as const) {
    await expect(block).toBeVisible()
    await expect(block).toHaveCSS("overflow-x", "auto")
    await expect.poll(() => block.evaluate((element) => element.scrollWidth - element.clientWidth), { message: name + " scrolls within its block" }).toBeGreaterThan(10)
  }
  await expect.poll(() => transcript.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1)
  const before = await transcript.boundingBox()
  expect(before).not.toBeNull()
  expect(before!.x + before!.width).toBeLessThanOrEqual(page.viewportSize()!.width + 1)
  if (desktop) {
    const switcher = panel.getByRole("button", { name: "切换子代理", exact: true })
    await switcher.focus()
    await page.setViewportSize({ width: 1000, height: 900 })
    await expect(panel).toHaveAttribute("aria-modal", "true")
    await expect(switcher).toBeFocused()
    await expect(transcript.getByText(/Reading a narrow transcript/)).toBeVisible()
    await page.setViewportSize({ width: 1080, height: 900 })
    await expect(panel).not.toHaveAttribute("aria-modal")
    await expect(switcher).toBeFocused()
  }
  expect(observation.pageErrors).toEqual([])
  await info.attach("narrow-subagent-transcript", { body: await page.screenshot({ animations: "disabled" }), contentType: "image/png" })
})

test("selected child activity stays compact through tool bursts and terminal state without text", async ({ page }, info) => {
  await page.emulateMedia({ reducedMotion: "reduce" })
  let socket!: WebSocketRoute
  const { observation } = await prepare(page, undefined, "short", rootId, ws => { socket = ws })
  const current = structuredClone(activeSnapshot)
  const node = current.nodes[1]
  const activity = "activity." + childId
  const actor = "actor." + childId
  const sent = (type: string, ch = activity) => observation.clientFrames.filter(raw =>
    frame(raw).type === type && frame(raw).ch === ch).length
  let snapshots = 0
  let histories = 0
  await page.route("**/api/v1/actors/all-surface-session/snapshot?*", route => {
    snapshots++
    return route.fulfill({ json: current })
  })
  await page.route("**/api/v1/sessions/branch-child/history?*", route => {
    histories++
    expect(new URL(route.request().url()).search).toBe("?projection=messages")
    return route.fulfill({ json: { session_id: childId, projection: "messages", is_delta: false,
      truncated: false, total_message_count: 0, messages: [] } })
  })
  await page.getByRole("button", { name: "查看子代理树", exact: true }).click()
  const panel = page.locator("#right-workbench")
  await panel.getByRole("treeitem", { name: /Search branch/ }).click()
  const strip = panel.locator("[data-child-activity]")
  const status = strip.locator("[data-child-summary]")
  const toggle = strip.getByRole("button", { name: /活动记录/ })
  const list = strip.locator("[data-child-tool-list]")
  await expect(status).toHaveText("运行中 · 等待输出")
  await expect.poll(() => sent("subscribe")).toBe(1)
  await expect.poll(() => histories).toBe(1)
  await expect(toggle).toHaveAttribute("aria-expanded", "false")
  await page.screenshot({ path: info.outputPath("before-output.png"), animations: "disabled" })
  let seq = 0
  const send = (value: unknown) => socket.send(JSON.stringify(value))
  const call = (n: number, label: string, status = "running") => ({
    id: "aaaaaaaa-aaaa-4aaa-8aaa-" + n.toString().padStart(12, "0"),
    label, status, duration_ms: status === "running" ? null : 42,
  })
  const update = (calls: ReturnType<typeof call>[], activation = node.activation!) => send({
    ch: activity, seq: ++seq, event: { type: "child_activity", actor_id: childId, root_actor_id: rootId,
      parent_actor_id: rootId, activation_id: activation.activation_id, attempt: activation.attempt, truncated: false, calls },
  })
  const before = snapshots
  for (let i = 0; i < 80; i++) update([call(i, i % 2 ? "Read" : "Write")])
  await expect(status).toHaveText("运行中 · 读取文件")
  await expect(list).toHaveCount(0)
  await toggle.press("Enter")
  await expect(list.locator("[data-child-tool]")).toHaveCount(1)
  const started = call(79, "Read", "completed")
  const failed = call(80, "Grep", "failed")
  for (let i = 0; i < 80; i++) update([started, call(i + 100, i % 2 ? "Grep" : "Write")])
  update([started, failed, call(81, "exec_command")])
  await expect(list.locator("[data-child-tool=running]")).toHaveCount(1)
  await expect(list.locator("[data-child-tool=failed]")).toContainText("失败")
  await list.locator("summary").first().press("Space")
  await expect(list).toContainText("耗时 42 毫秒")
  await expect(list.locator("details[open]")).toHaveCount(1)
  // Global keyboard focus extends 7px outside a summary. Leave space
  // within the scroller and above the disclosed timing information.
  expect(await list.evaluate(element => {
    const bounds = element.getBoundingClientRect()
    const summary = element.querySelector("details[open] summary")!
    const box = summary.getBoundingClientRect()
    return Math.min(box.top - bounds.top, box.left - bounds.left, bounds.right - box.right,
      summary.nextElementSibling!.querySelector("code")!.getBoundingClientRect().top - box.bottom)
  })).toBeGreaterThanOrEqual(7)
  await page.screenshot({ path: info.outputPath("expanded.png"), animations: "disabled" })
  expect(histories).toBe(1)
  expect(snapshots).toBe(before)
  send({ ch: "message." + childId, seq: 1, event: { type: "snapshot", version: 1, history_committed: false, messages: [] } })
  send({ ch: "message." + childId, seq: 2, event: { type: "started", version: 2, message_id: "answer", created_at: at } })
  send({ ch: "message." + childId, seq: 3, event: { type: "delta", version: 3, message_id: "answer", offset: 0, content: "Visible answer", created_at: at } })
  await expect(panel.getByText("Visible answer")).toBeVisible()
  update([started, failed, call(81, "exec_command", "completed")])
  await expect(status).toHaveText("运行中 · 正在回答…")
  await expect(list.locator("details[open]")).toHaveCount(1)
  current.snapshot_id = "as1-" + "b".repeat(64)
  node.logical_state = "cold"
  node.activation!.status = "succeeded"
  node.revision.actor_directory_revision = 3
  send({ ch: actor, seq: 1, control: { type: "actor_snapshot_required", reason: "initial", cursor: 1 } })
  await expect(status).toHaveText("已完成")
  await expect(list.locator("[data-child-tool=completed]")).toHaveCount(2)
  await page.screenshot({ path: info.outputPath("completed.png"), animations: "disabled" })
  expect(observation.webSocketUrls).toHaveLength(1)
  expect(sent("subscribe", "agent." + childId)).toBe(0)
  await panel.getByRole("button", { name: "返回树", exact: true }).click()
  await expect.poll(() => sent("unsubscribe")).toBe(1)
  await expect(strip).toHaveCount(0)
  await panel.getByRole("treeitem", { name: /Search branch/ }).click()
  await expect.poll(() => sent("subscribe")).toBe(2)
  await expect(toggle).toHaveAttribute("aria-expanded", "true")
  await expect(list.locator("[data-child-tool]")).toHaveCount(0)
  update([failed]) // late tail of the previous subscription
  seq = 0
  update([started])
  await expect(list.locator("[data-child-tool=completed]")).toHaveCount(1)
  await expect(list.locator("[data-child-tool]")).toHaveCount(1)
  // A late visible replay may still be present when the actor advances.
  send({ ch: "message." + childId, seq: 1, event: { type: "snapshot", version: 1, history_committed: false,
    messages: [{ id: "earlier", content: "Earlier activation", created_at: at }] } })
  await expect(panel.getByText("Earlier activation")).toBeVisible()
  const previous = node.activation!
  current.snapshot_id = "as1-" + "c".repeat(64)
  node.logical_state = "active"
  node.revision.actor_directory_revision = 4
  node.activation = { activation_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", attempt: 2, status: "reserved" }
  send({ ch: actor, seq: 2, event: {
    type: "actor_changed", actor_id: childId, root_actor_id: rootId, parent_actor_id: rootId,
    activation_id: node.activation.activation_id, attempt: 2, event_id: "ae1-" + "b".repeat(64), class: "lifecycle",
  } })
  const gap = panel.locator(`[data-actor-gap-origin="${childId}"]`)
  await expect(gap).toBeVisible()
  await expect(status).toHaveText("排队中")
  await expect.poll(() => sent("subscribe")).toBe(3)
  await expect(list.locator("[data-child-tool]")).toHaveCount(0)
  update([started], previous)
  seq = 0
  update([failed])
  await expect(list.locator("[data-child-tool=failed]")).toHaveCount(1)
  await expect(list.locator("[data-child-tool=completed]")).toHaveCount(0)

  node.activation.status = "running"
  node.revision.actor_directory_revision = 5
  current.snapshot_id = "as1-" + "9".repeat(64)
  send({ ch: actor, seq: 3, control: { type: "actor_snapshot_required", reason: "initial", cursor: 3 } })
  await expect(status).toHaveText("运行中 · 等待输出")
  send({ ch: "message." + childId, seq: 2, event: { type: "started", version: 2, message_id: "second", created_at: at } })
  send({ ch: "message." + childId, seq: 3, event: { type: "delta", version: 3, message_id: "second", offset: 0, content: "New response", created_at: at } })
  await expect(status).toHaveText("运行中 · 正在回答…")

  // Replay for the previous Child remains unproven, even after a fresh
  // authorized tree establishes another Child's lifecycle.
  const nested = current.nodes[2]
  nested.activation = { activation_id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", attempt: 1, status: "running" }
  nested.logical_state = "active"
  nested.revision.actor_directory_revision = 1
  current.snapshot_id = "as1-" + "d".repeat(64)
  await panel.getByRole("button", { name: "切换子代理", exact: true }).click()
  await page.getByRole("option", { name: /Nested writer/ }).click()
  await expect.poll(() => sent("subscribe", "actor." + nestedId)).toBe(1)
  const refresh = (seq: number) => send({ ch: "actor." + nestedId, seq,
    control: { type: "actor_snapshot_required", reason: "initial", cursor: seq } })
  refresh(1)
  await expect.poll(() => sent("subscribe", "activity." + nestedId)).toBe(1)
  send({ ch: "activity." + nestedId, seq: 1, event: { type: "child_activity", actor_id: nestedId,
    root_actor_id: rootId, parent_actor_id: childId, activation_id: nested.activation.activation_id,
    attempt: 1, truncated: false, calls: [call(90, "Read")] } })
  await expect(status).toHaveText("运行中 · 读取文件")
  await expect(toggle).toHaveAttribute("aria-expanded", "false")
  nested.logical_state = "cold"
  nested.activation.status = "succeeded"
  nested.revision.actor_directory_revision = 2
  current.snapshot_id = "as1-" + "e".repeat(64)
  refresh(2)
  await expect(status).toHaveText("已完成")
  await expect(gap).toBeVisible()
  expect(observation.pageErrors).toEqual([])
})

test("activity updates preserve child reading position and release interests when hidden", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-chromium", "uses the desktop history wheel and workbench toggle")
  let socket!: WebSocketRoute
  const { observation, projected } = await prepare(page, undefined, "history", rootId, ws => { socket = ws })
  const channel = "activity." + childId
  const count = (type: string) => observation.clientFrames.filter(value => frame(value).type === type && frame(value).ch === channel).length
  await page.getByRole("button", { name: "查看子代理树", exact: true }).click()
  const panel = page.locator("#right-workbench")
  await panel.getByRole("treeitem", { name: /Search branch/ }).click()
  const transcript = panel.locator("[data-subagent-transcript-pane] .overflow-y-auto")
  const strip = panel.locator("[data-child-activity]")
  const toggle = strip.getByRole("button")
  await expect(transcript.getByText(/Search branch message 63/)).toBeVisible()
  await toggle.click()
  await transcript.hover()
  await page.mouse.wheel(0, -1200)
  await expect(panel.getByRole("button", { name: "滚动到底部", exact: true })).toBeVisible()
  const position = () => transcript.evaluate(element => {
    const top = element.getBoundingClientRect().top
    const row = [...element.querySelectorAll("[data-history-entry-key]")].find(item => item.getBoundingClientRect().bottom > top + 4)
    return [row?.getAttribute("data-history-entry-key"), Math.round((row?.getBoundingClientRect().top ?? 0) - top)]
  })
  const anchor = await position()
  expect(anchor[0]).toBeTruthy()
  const update = (seq: number) => socket.send(JSON.stringify({ ch: channel, seq, event: {
    type: "child_activity", actor_id: childId, parent_actor_id: rootId, root_actor_id: rootId,
    activation_id: activeSnapshot.nodes[1].activation!.activation_id, attempt: 1, truncated: false,
    calls: [{ id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", label: "Read", status: "running", duration_ms: null }],
  } }))
  update(1)
  await expect(strip.locator("[data-child-tool]")).toHaveCount(1)
  expect(await position()).toEqual(anchor)
  await panel.getByRole("button", { name: "收起工作面板", exact: true }).click()
  await expect.poll(() => count("unsubscribe")).toBe(1)
  await expect(strip).toHaveCount(0)
  update(2)
  await page.getByRole("button", { name: "打开侧边面板", exact: true }).click()
  await expect.poll(() => count("subscribe")).toBe(2)
  await expect(toggle).toHaveAttribute("aria-expanded", "true")
  await expect(strip.locator("[data-child-tool]")).toHaveCount(0)
  await expect(transcript.locator("[data-history-entry-key=" + JSON.stringify(anchor[0]) + "]")).toBeInViewport()
  expect(projected).toEqual([childId, childId])
  update(1)
  await expect(strip.locator("[data-child-tool]")).toHaveCount(1)
  await socket.close({ code: 1012, reason: "fixture Child reconnect" })
  await expect.poll(() => count("subscribe")).toBe(3)
  await expect(toggle).toHaveAttribute("aria-expanded", "true")
  await expect(strip.locator("[data-child-tool]")).toHaveCount(0)
  update(1)
  await expect(strip.locator("[data-child-tool]")).toHaveCount(1)
  expect(observation.webSocketUrls).toHaveLength(2)
  expect(observation.pageErrors).toEqual([])
})

test("a live answer can overtake the next activation snapshot", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-chromium", "wire ordering is independent of viewport")
  let socket!: WebSocketRoute
  const { observation } = await prepare(page, undefined, "history", rootId, ws => { socket = ws })
  await page.getByRole("button", { name: "查看子代理树", exact: true }).click()
  const panel = page.locator("#right-workbench")
  await panel.getByRole("treeitem", { name: /Search branch/ }).click()
  const status = panel.locator("[data-child-summary]")
  await expect(status).toHaveText("运行中 · 等待输出")
  const send = (value: unknown) => socket.send(JSON.stringify(value))
  const ch = "message." + childId
  const current = structuredClone(activeSnapshot)
  const activation_id = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
  current.snapshot_id = "as1-" + "b".repeat(64)
  current.nodes[1].activation = { activation_id, attempt: 2, status: "running" }
  current.nodes[1].revision.actor_directory_revision = 3
  let release!: () => void
  const blocked = new Promise<void>(resolve => { release = resolve })
  await page.route("**/api/v1/actors/all-surface-session/snapshot?*", async route => {
    await blocked
    await route.fulfill({ json: current })
  })
  send({ ch: "actor." + childId, seq: 1, event: {
    type: "actor_changed", actor_id: childId, root_actor_id: rootId, parent_actor_id: rootId,
    activation_id, attempt: 2, event_id: "ae1-" + "c".repeat(64), class: "lifecycle",
  } })
  await expect(status).toHaveText("未确认")
  send({ ch, seq: 1, event: { type: "snapshot", version: 1, history_committed: false, messages: [] } })
  send({ ch, seq: 2, event: { type: "started", version: 2, message_id: "next", created_at: at } })
  const append = (seq: number, offset: number, content: string) => send({ ch, seq,
    event: { type: "delta", version: seq, message_id: "next", offset, content, created_at: at } })
  append(3, 0, "Next")
  await expect(panel.getByText("Next", { exact: true })).toBeVisible()
  release()
  await expect.poll(() => observation.clientFrames.filter(value =>
    frame(value).type === "subscribe" && frame(value).ch === "activity." + childId).length).toBe(2)
  append(4, 4, " answer")
  await expect(panel.getByText("Next answer", { exact: true })).toBeVisible()
  await expect(status).toHaveText("运行中 · 正在回答…")
  expect(observation.pageErrors).toEqual([])
})
