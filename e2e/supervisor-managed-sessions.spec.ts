import { expect, test, type Page, type WebSocketRoute } from "@playwright/test"
import { actorSnapshotFixture } from "../src/test/fixtures/actorSnapshot.js"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"

const incarnation = "11111111-1111-4111-8111-111111111111"
async function fixture(page: Page, unconfirmed = false, managedTarget = false, supervisorRunning = false) {
  await page.addInitScript(() => localStorage.setItem("bodhi_onboarded_v1", "1"))
  const runtime = await installArtifactRuntime(page, standaloneScenario, [], { bootstrapRequestState: "local_bypass" })
  const supervisor = { session_id: "bamboo-default-supervisor", incarnation_id: incarnation }
  const histories = new Map([
    ["root-a", [{ id: "persisted-idle-answer", role: "assistant",
      content: "Persisted idle target result with original context", created_at: "2026-10-25T00:00:00Z" }]],
  ])
  if (managedTarget) {
    histories.set(supervisor.session_id, [{ id: "persisted-supervisor-answer", role: "assistant",
      content: "Following the managed session.", created_at: "2026-10-25T00:00:00Z" }])
  }
  const sessions = [supervisor.session_id, "root-a", "root-b"].map((id) => ({ id, title: id === supervisor.session_id ? "Supervisor" : `Target ${id}`,
    title_version: id === supervisor.session_id ? 0 : 1, kind: "root", root_session_id: id, parent_session_id: null, spawn_depth: 0, project_id: "p1", pinned: false,
    model: "target-owned-model", created_at: "2026-10-25T00:00:00Z", updated_at: "2026-10-25T00:00:00Z", last_activity_at: "2026-10-25T00:00:00Z",
    message_count: histories.get(id)?.length ?? 0, is_running: id === supervisor.session_id && supervisorRunning,
    has_pending_question: false, has_attachments: false, subagent_count: 0,
    root_orchestration_only: false, thinking_mode: "standard", root_mode_transition_epoch: 0,
    root_mode_birth_token: "a".repeat(64), permission_mode: "default", bypass_permissions: false }))
  let revision = 4
  const links: Array<{ session_id: string; link_revision: number; enabled: boolean; authorized: boolean; target_created_at: string; target_project_id: string; target_metadata_version: number }> = []
  const writes: unknown[] = []
  const historyReads: string[] = [], sessionMutations: string[] = []
  if (managedTarget) links.push({ session_id: "root-a", link_revision: revision, enabled: true, authorized: true,
    target_created_at: "2026-10-25T00:00:00Z", target_project_id: "p1", target_metadata_version: 0 })
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request(), path = new URL(request.url()).pathname
    if (request.method() !== "GET" && /^\/api\/v1\/(sessions|history|chat|execute)(?:\/|$)/.test(path)) sessionMutations.push(path)
    if (path === "/api/v1/supervisor/default/sessions") return route.fulfill({ json: { capabilities: { managed_sessions_http_v1: true },
      scope: { supervisor, state_revision: revision, allowed_projects: ["p1"] }, sessions: links,
      owner_authorization: { available: true, required: true, kind: "existing_access", http_registration: false, code: null } } })
    if (path.startsWith("/api/v1/supervisor/default/sessions/") && request.method() === "PUT") {
      const body = request.postDataJSON(); writes.push(body)
      expect(Object.keys(body).sort()).toEqual(["enabled", "expected_state_revision", "incarnation_id"])
      expect(body.incarnation_id).toBe(incarnation); expect(body.expected_state_revision).toBe(revision)
      revision += 1
      links.push({ session_id: path.split("/").at(-1)!, link_revision: revision, enabled: body.enabled, authorized: body.enabled,
        target_created_at: "2026-10-25T00:00:00Z", target_project_id: "p1", target_metadata_version: 0 })
      return unconfirmed ? route.fulfill({ status: 503, json: { code: "managed_sessions_outcome_unconfirmed" } })
        : route.fulfill({ json: { receipt: { supervisor, state_revision: revision, changed: true, link_revision: revision } } })
    }
    if (path === "/api/v1/sessions" && request.method() === "GET") {
      const rows = new URL(request.url()).searchParams.get("kind") === "child" ? [] : sessions
      return route.fulfill({ json: { sessions: rows, total: rows.length, limit: 100, offset: 0 } })
    }
    const selected = sessions.find((session) => path === `/api/v1/sessions/${session.id}`)
    if (selected && request.method() === "GET") return route.fulfill({ json: { session: selected }, headers: { ETag: '"0"' } })
    if (path === "/api/v1/supervisor/default" && request.method() === "POST") return route.fulfill({ json: { ...supervisor, created: false } })
    if (sessions.some((session) => path === `/api/v1/history/${session.id}`)) {
      const id = path.split("/").at(-1)!
      historyReads.push(id)
      return route.fulfill({ json: { session_id: id, messages: histories.get(id) ?? [] } })
    }
    const actor = sessions.find((session) => path === `/api/v1/actors/${session.id}/snapshot`)
    if (actor) return route.fulfill({ json: actorSnapshotFixture(actor.id, 0) })
    const task = sessions.find((session) => path === `/api/v1/task/${session.id}`)
    if (task) return route.fulfill({ json: { session_id: task.id, items: [] } })
    if (sessions.some((session) => path === `/api/v1/respond/${session.id}/pending`)) return route.fulfill({ json: { has_pending_question: false } })
    return route.fallback()
  })
  return { runtime, writes, historyReads, sessionMutations }
}
async function open(page: Page, phone: boolean) {
  await page.goto(standaloneScenario.entryUrl)
  if (phone) await page.getByRole("button", { name: "菜单", exact: true }).click()
  const row = page.locator("aside").first().getByRole("button", { name: "个人助手", exact: true }).locator("..")
  const trigger = row.getByRole("button", { name: "会话操作", exact: true })
  await trigger.click(); await page.getByRole("menuitem", { name: "管理会话", exact: true }).click()
  const dialog = page.getByRole("dialog", { name: "会话", exact: true })
  await expect(dialog.locator('[data-managed-session="root-a"]')).toBeVisible()
  return { dialog, trigger }
}
test("explicitly adds an existing independent session and preserves target settings", async ({ page }, info) => {
  const f = await fixture(page), { dialog, trigger } = await open(page, info.project.name === "phone-chromium")
  await expect(dialog).toContainText("target-owned-model"); expect(f.writes).toEqual([])
  await dialog.locator('[data-managed-session="root-a"]').getByRole("button", { name: "加入管理", exact: true }).click()
  await expect(dialog.getByTestId("managed-session-review")).toContainText("Target root-a")
  expect(f.writes).toEqual([])
  await dialog.getByRole("button", { name: "确认更改", exact: true }).click()
  await expect(dialog).toContainText("管理关系已保存并核实")
  await expect(dialog.locator('[data-managed-session="root-a"]')).toContainText("已授权")
  expect(f.writes).toEqual([{ incarnation_id: incarnation, expected_state_revision: 4, enabled: true }])
  const bounds = await dialog.boundingBox()
  expect(bounds!.x).toBeGreaterThanOrEqual(0); expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(page.viewportSize()!.width)
  await page.screenshot({ path: info.outputPath("supervisor-managed-sessions-saved.png"), animations: "disabled" })
  await dialog.press("Escape"); await expect(dialog).toBeHidden(); await expect(trigger).toBeFocused()
  expect(f.runtime.pageErrors).toEqual([])
})
test("unconfirmed management write refreshes once without replay or false success", async ({ page }, info) => {
  const f = await fixture(page, true), { dialog } = await open(page, info.project.name === "phone-chromium")
  await dialog.locator('[data-managed-session="root-b"]').getByRole("button", { name: "加入管理", exact: true }).click()
  await dialog.getByRole("button", { name: "确认更改", exact: true }).click()
  await expect(dialog).toContainText("请求结果尚未确认")
  await expect(dialog).not.toContainText("管理关系已保存并核实")
  await expect(dialog.locator('[data-managed-session="root-b"]')).toContainText("已授权")
  await dialog.getByRole("button", { name: "重新读取", exact: true }).click()
  await expect(dialog).toContainText("请求结果尚未确认"); expect(f.writes).toHaveLength(1)
  expect(f.runtime.pageErrors).toEqual([])
})
test("Inspector opens a cold idle managed target with its persisted history in the main chat", async ({ page }, info) => {
  const f = await fixture(page, false, true)
  await page.goto(standaloneScenario.entryUrl)
  await expect(page.getByText("Following the managed session.", { exact: true })).toBeVisible()
  await page.getByRole("button", { name: "打开侧边面板", exact: true }).click()
  const workbench = page.locator("#right-workbench")
  await workbench.getByRole("button", { name: /检查器.*查看当前会话/ }).click()
  const target = workbench.getByTestId("supervisor-managed-panel").locator('[data-managed-session="root-a"]')
  await expect(target).toContainText("Target root-a")
  expect(f.historyReads).not.toContain("root-a")
  await target.getByRole("button", { name: "打开", exact: true }).click()
  await expect(page.getByRole("banner")).toContainText("Target root-a")
  const collapse = page.getByRole("button", { name: "收起工作面板", exact: true })
  if (await collapse.isVisible()) await collapse.click()
  await expect(page.getByText("Persisted idle target result with original context", { exact: true })).toBeVisible()
  expect(f.historyReads).toContain("root-a")
  expect(f.writes).toEqual([]); expect(f.sessionMutations).toEqual([])
  expect(f.runtime.pageErrors).toEqual([])
  await page.screenshot({ path: info.outputPath("supervisor-opens-cold-target-history.png"), animations: "disabled" })
})

test("opening a cached Work session shows the reasoning effort from its detail", async ({ page }, info) => {
  const supervisor = { session_id: "bamboo-default-supervisor", incarnation_id: incarnation }
  const id = `ticket-${"a".repeat(32)}`
  const at = "2026-10-27T00:01:00Z"
  const target = { session_id: id, kind: "child", root_session_id: supervisor.session_id, parent_session_id: supervisor.session_id,
    project_id: "p1", created_at: at, metadata_version: 3, authority_sha256: "c".repeat(64), ancestry_sha256: "d".repeat(64) }
  const directory = {
    capabilities: { managed_sessions_http_v1: true, supervisor_current_user_scope_v1: true, current_user_bound_history_v1: true },
    scope: { supervisor, state_revision: 4, allowed_projects: [] },
    owner_authorization: { available: true, required: true, kind: "existing_access", http_registration: false, code: null },
    management_access: { kind: "current_user", requires_session_attachment: false }, next_after: null, legacy_links: {},
    sessions: [{ session_id: id, kind: target.kind, root_session_id: target.root_session_id, parent_session_id: target.parent_session_id,
      link_revision: 0, enabled: true, authorized: true, authorization_error: null, target_created_at: at,
      target_project_id: target.project_id, target_metadata_version: target.metadata_version, current_user_target: target }],
  }
  const root = { id: supervisor.session_id, kind: "root", root_session_id: supervisor.session_id, parent_session_id: null,
    title: "Supervisor", title_version: 0, spawn_depth: 0, model: "fixture-model", created_at: at, updated_at: at,
    last_activity_at: at, message_count: 0, pinned: false, has_attachments: false, is_running: false, subagent_count: 1,
    thinking_mode: "standard", root_orchestration_only: false, root_mode_transition_epoch: 0, root_mode_birth_token: "a".repeat(64) }
  // Stale dispatch metadata must not change the role shown for a project session.
  const ordinary = { ...root, id: "project-chat", root_session_id: "project-chat", title: "Cached Work",
    project_id: target.project_id, subagent_count: 0 }
  const delegated = { ...ordinary, id: "project-delegated", root_session_id: "project-delegated", worker_origin: "project_manager" }
  const projectRows = [ordinary, delegated].map(session => {
    const identity = { session_id: session.id, kind: "root", root_session_id: session.id, parent_session_id: null }
    return { ...directory.sessions[0], ...identity, current_user_target: { ...target, ...identity } }
  })
  const work = { ...root, id, kind: "child", parent_session_id: supervisor.session_id, spawn_depth: 1,
    title: "Cached Work", model: "fixture-work-model", project_id: target.project_id, subagent_count: 0, subagent_type: "worker",
    updated_at: "2026-10-27T00:01:01Z" }
  await page.addInitScript((sessionId) => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_next_last_session", sessionId)
  }, supervisor.session_id)
  const runtime = await installArtifactRuntime(page, standaloneScenario, [], { bootstrapRequestState: "local_bypass" })
  let childListReads = 0, detailReads = 0
  const sessionMutations: string[] = []
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname
    if (request.method() !== "GET" && /^\/api\/v1\/(sessions|chat|execute|bamboo\/config)(?:\/|$)/.test(path)) sessionMutations.push(path)
    if (path === "/api/v1/sessions" && request.method() === "GET") {
      const children = url.searchParams.get("kind") === "child"
      if (children) childListReads += 1
      // The list stays stale even when it is reloaded after the detail read.
      return route.fulfill({ json: { sessions: children ? [work] : [root, ordinary, delegated], total: children ? 1 : 3, limit: 100, offset: 0 } })
    }
    if (path === `/api/v1/sessions/${id}` && request.method() === "GET") {
      detailReads += 1
      return route.fulfill({ json: { session: { ...work, updated_at: at, reasoning_effort: "max" } } })
    }
    if (path === `/api/v1/task/${supervisor.session_id}`) return route.fulfill({ json: { session_id: supervisor.session_id, items: [] } })
    if (path === `/api/v1/sessions/${supervisor.session_id}`) return route.fulfill({ json: { session: root } })
    if (path === `/api/v1/sessions/${ordinary.id}`) return route.fulfill({ json: { session: ordinary } })
    if (path === `/api/v1/sessions/${delegated.id}`) return route.fulfill({ json: { session: delegated } })
    if (path === "/api/v1/supervisor/default/sessions") return route.fulfill({ json: {
      ...directory, sessions: [...directory.sessions, ...projectRows],
    } })
    if (path === `/api/v1/supervisor/default/sessions/${id}/history`) return route.fulfill({ json: {
      session_id: id, supervisor, current_user_target: target, history_snapshot_source: "durable", bound_token_usage: null, messages: [],
    } })
    return route.fallback()
  })

  await page.goto(standaloneScenario.entryUrl)
  await expect(page.getByRole("banner")).toContainText("个人助手")
  await expect.poll(() => childListReads).toBeGreaterThan(0)
  await page.getByRole("button", { name: "打开侧边面板", exact: true }).click()
  const workbench = page.locator("#right-workbench")
  await workbench.getByRole("button", { name: /检查器.*查看当前会话/ }).click()
  const panel = workbench.getByTestId("supervisor-managed-panel")
  await expect(panel.getByRole("heading", { name: "会话", exact: true })).toBeVisible()
  const ordinaryRow = panel.locator(`[data-managed-session="${ordinary.id}"]`)
  await expect(ordinaryRow).toContainText("Cached Work")
  await expect(ordinaryRow).not.toContainText("Worker")
  const delegatedRow = panel.locator(`[data-managed-session="${delegated.id}"]`)
  await expect(delegatedRow).toContainText("Cached Work")
  await expect(delegatedRow).toContainText("Root")
  await expect(delegatedRow).not.toContainText("Worker")
  const row = panel.locator(`[data-managed-session="${id}"]`)
  await expect(row).toContainText("Cached Work")
  await expect(row).not.toContainText("Worker")
  const readsBeforeOpen = detailReads
  await row.getByRole("button", { name: "打开", exact: true }).click()
  await expect(page.getByRole("banner")).toContainText("Cached Work")
  const collapse = page.getByRole("button", { name: "收起工作面板", exact: true })
  if (await collapse.isVisible()) await collapse.click()
  await expect.poll(() => detailReads).toBeGreaterThan(readsBeforeOpen)
  const picker = page.getByTestId("model-effort-picker")
  await expect(picker).toContainText("fixture-work-model")
  await expect(picker).toContainText("最大")
  expect(sessionMutations).toEqual([])
  expect(runtime.pageErrors).toEqual([])
  await page.screenshot({ path: info.outputPath("cached-work-saved-max.png"), animations: "disabled" })
})

test("Inspector keeps its loaded rows, focus and geometry through refresh and reconnect", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-chromium", "Desktop Inspector geometry")
  await page.setViewportSize({ width: 1440, height: 900 })
  const supervisor = { session_id: "bamboo-default-supervisor", incarnation_id: incarnation }
  await page.addInitScript((id) => localStorage.setItem("lotus_next_last_session", id), supervisor.session_id)
  const { runtime, sessionMutations } = await fixture(page, false, true, true)
  const at = "2026-10-25T00:00:00Z"
  const rows = Array.from({ length: 25 }, (_, index) => {
    const id = `directory-root-${String(index + 1).padStart(2, "0")}`
    return { session_id: id, kind: "root" as const, root_session_id: id, parent_session_id: null, link_revision: 0,
      enabled: true, authorized: true, authorization_error: null, target_created_at: at, target_project_id: "p1", target_metadata_version: 0,
      current_user_target: { session_id: id, kind: "root", root_session_id: id, parent_session_id: null,
        created_at: at, project_id: "p1", metadata_version: 0, authority_sha256: "a".repeat(64), ancestry_sha256: "b".repeat(64) } }
  })
  const directory = {
    capabilities: { managed_sessions_http_v1: true, supervisor_current_user_scope_v1: true, current_user_bound_history_v1: true },
    scope: { supervisor, state_revision: 4, allowed_projects: [] },
    owner_authorization: { available: true, required: true, kind: "existing_access", http_registration: false, code: null },
    management_access: { kind: "current_user", requires_session_attachment: false }, legacy_links: {},
  }
  let mode: "ready" | "held" | "unavailable" | "removed" = "ready"
  const reads: (string | null)[] = []
  let releasePage!: () => void
  const heldPage = new Promise<void>((resolve) => { releasePage = resolve })
  await page.route(/\/api\/v1\/supervisor\/default\/sessions(?:\?|$)/, async (route) => {
    const after = new URL(route.request().url()).searchParams.get("after")
    reads.push(after)
    if (mode === "unavailable") return route.fulfill({ status: 503, json: { code: "unavailable" } })
    if (mode === "held" && after) await heldPage
    const available = mode === "removed" ? rows.filter((row) => row !== rows[22]) : rows
    const remaining = available.filter((row) => !after || row.session_id > after)
    const sessions = remaining.slice(0, 20)
    return route.fulfill({ json: { ...directory, sessions, next_after: remaining.length > 20 ? sessions.at(-1)!.session_id : null } })
  })
  await page.route(/\/api\/v1\/sessions\/directory-root-\d+$/, (route) => {
    const id = new URL(route.request().url()).pathname.split("/").at(-1)!
    return route.fulfill({ json: { session: { id, title: `Directory session ${id.slice(-2)}`, kind: "root",
      root_session_id: id, parent_session_id: null, project_id: "p1", created_at: at, model: "fixture-model", is_running: false } } })
  })

  let socket: WebSocketRoute | undefined, welcomes = 0
  await page.routeWebSocket(/.*/, (routed) => {
    socket = routed
    routed.onMessage((message) => {
      const frame = JSON.parse(typeof message === "string" ? message : message.toString())
      if (frame.type === "hello") {
        welcomes += 1
        routed.send(JSON.stringify({ type: "welcome" }))
      } else if (frame.type === "ping") {
        routed.send(JSON.stringify({ type: "pong" }))
      }
    })
  })
  await page.goto(standaloneScenario.entryUrl)
  await expect(page.getByRole("banner")).toContainText("个人助手")
  await expect.poll(() => welcomes).toBe(1)
  await page.getByRole("button", { name: "打开侧边面板", exact: true }).click()
  const workbench = page.locator("#right-workbench")
  await workbench.getByRole("button", { name: /检查器.*查看当前会话/ }).click()
  const panel = workbench.getByTestId("supervisor-managed-panel")
  const list = panel.locator("ul")
  const entries = list.locator("[data-managed-session]")
  await expect(entries).toHaveCount(20)
  await panel.getByRole("button", { name: "加载更多会话", exact: true }).click()
  await expect(entries).toHaveCount(25)
  const row = entries.filter({ hasText: "Directory session 23" })
  const target = row.getByRole("button", { name: "打开", exact: true })
  const refresh = panel.getByRole("button", { name: "刷新受管会话", exact: true })
  await target.focus()
  const geometry = () => panel.evaluate((element) => ({
    height: element.getBoundingClientRect().height,
    nextOffset: element.parentElement!.querySelector('[data-testid="supervisor-auxiliary-agents"]')!.getBoundingClientRect().top
      - element.getBoundingClientRect().top,
    scroll: element.querySelector("ul")!.scrollTop,
  }))
  await expect.poll(async () => (await geometry()).scroll).toBeGreaterThan(0)
  const before = await geometry()
  const readCount = reads.length
  mode = "held"
  await refresh.evaluate((element: HTMLButtonElement) => element.click())
  await expect.poll(() => reads.length).toBeGreaterThan(readCount)
  await expect(panel).toHaveAttribute("aria-busy", "true")
  await expect(entries).toHaveCount(25)
  await expect(target).toBeFocused()
  expect(await geometry()).toEqual(before)
  await expect.poll(() => reads.at(-1)).toBe(rows[19]!.session_id)
  releasePage()
  await expect(panel).toHaveAttribute("aria-busy", "false")
  await expect(entries).toHaveCount(25)
  await expect(target).toBeFocused()
  expect(await geometry()).toEqual(before)

  mode = "unavailable"
  await refresh.evaluate((element: HTMLButtonElement) => element.click())
  await expect(panel.getByRole("status").filter({ hasText: "上次确认" })).toBeVisible()
  await expect(entries).toHaveCount(25)
  await expect(target).toBeDisabled()
  await target.evaluate((element: HTMLButtonElement) => element.click())
  await expect(page.getByRole("banner")).toContainText("个人助手")
  await expect(target).toBeFocused()
  expect(await geometry()).toEqual(before)

  mode = "ready"
  const beforeReconnect = reads.length
  await socket!.close({ code: 1012, reason: "fixture reconnect" })
  await expect.poll(() => welcomes).toBe(2)
  await expect.poll(() => reads.slice(beforeReconnect)).toEqual([null, rows[19]!.session_id])
  await expect(panel).toHaveAttribute("aria-busy", "false")
  await expect(entries).toHaveCount(25)
  await expect(target).toBeFocused()
  expect(await geometry()).toEqual(before)

  mode = "removed"
  await refresh.evaluate((element: HTMLButtonElement) => element.click())
  await expect(entries).toHaveCount(24)
  await expect(row).toHaveCount(0)
  expect(sessionMutations).toEqual([])
  expect(runtime.pageErrors).toEqual([])
})
