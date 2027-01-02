import { actorSnapshotFixture } from "../src/test/fixtures/actorSnapshot.js"
import { expect, test, type Locator, type Page } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"

const sessionA = "all-surface-session"
const sessionB = "workbench-session-b"
const supervisorId = "bamboo-default-supervisor"
const storageKey = (id: string) => `lotus-next.workbench.v1:${encodeURIComponent(`${standaloneScenario.origin}/api/v1`)}:${encodeURIComponent(id)}`

async function installSessions(page: Page, includeSupervisor = false) {
  await page.addInitScript((initialSession) => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    if (!localStorage.getItem("lotus_next_last_session")) {
      localStorage.setItem("lotus_next_last_session", initialSession)
    }
  }, includeSupervisor ? supervisorId : sessionA)
  const observation = await installArtifactRuntime(page, standaloneScenario)
  const fixtures = [
    { id: sessionA, title: "Session A" },
    { id: sessionB, title: "Session B" },
  ]
  if (includeSupervisor) fixtures.push({ id: supervisorId, title: "Supervisor" })
  const sessions = fixtures.map(({ id, title }) => ({
    id, title, kind: "root", root_session_id: id, parent_session_id: null,
    model: "fixture-model", model_ref: { provider: "fixture-provider", model: "fixture-model" },
    created_at: "2026-10-17T00:00:00Z", updated_at: "2026-10-17T00:00:00Z",
    permission_mode: "default", thinking_mode: "standard", is_running: false,
    root_orchestration_only: false, root_mode_transition_epoch: 0, root_mode_birth_token: "a".repeat(64),
  }))
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname
    if (includeSupervisor && request.method() === "POST" && path === "/api/v1/supervisor/default") {
      return route.fulfill({ json: {
        session_id: supervisorId, incarnation_id: "550e8400-e29b-41d4-a716-446655440000", created: false,
      } })
    }
    if (request.method() !== "GET") return route.fallback()
    if (path === "/api/v1/sessions") {
      const listed = url.searchParams.get("kind") === "child" ? [] : sessions
      return route.fulfill({ json: { sessions: listed, total: listed.length, limit: 200, offset: 0 } })
    }
    for (const session of sessions) {
      if (path === "/api/v1/actors/" + session.id + "/snapshot") {
        return route.fulfill({ json: actorSnapshotFixture(session.id, 0) })
      }
      if (path === `/api/v1/sessions/${session.id}`) {
        return route.fulfill({ json: { session }, headers: { ETag: '"1"' } })
      }
      if (path === `/api/v1/history/${session.id}`) {
        return route.fulfill({ json: { session_id: session.id, messages: [] } })
      }
      if (path === `/api/v1/task/${session.id}`) {
        return route.fulfill({ json: { session_id: session.id, title: null, items: [] } })
      }
      if (path === `/api/v1/respond/${session.id}/pending`) {
        return route.fulfill({ json: { has_pending_question: false } })
      }
    }
    return route.fallback()
  })
  return observation
}

async function expectCollapsedWorkbench(panel: Locator) {
  // The eager overlay boundary stays mounted; collapsed content must remain
  // hidden and unavailable to accessible interaction until explicitly opened.
  await expect(panel).toHaveCount(1)
  await expect(panel).toHaveAttribute("hidden", "")
  await expect(panel).toBeHidden()
  await expect(panel).toHaveCSS("display", "none")
  await expect(panel.getByRole("button")).toHaveCount(0)
  await expect(panel.getByRole("tablist")).toHaveCount(0)
  await expect.poll(() => panel.evaluate((element) => element.contains(element.ownerDocument.activeElement))).toBe(false)
}

async function openTool(page: Page, label: string) {
  await page.locator("#right-workbench").getByRole("button", { name: "打开工作面板标签页" }).click()
  await page.getByRole("menuitem", { name: label, exact: true }).click()
}

test("workbench restores each session's tools, order, selected tab and collapsed state", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium", "Desktop persistence acceptance")
  const observation = await installSessions(page)
  await page.goto(standaloneScenario.entryUrl, { waitUntil: "domcontentloaded" })
  await page.getByRole("button", { name: "打开侧边面板" }).click()
  const panel = page.locator("#right-workbench")
  const order = () => panel.getByRole("tablist", { name: "工作面板标签页" }).getByRole("tab").allTextContents()
  await openTool(page, "检查器")
  await openTool(page, "审阅")
  await openTool(page, "子代理")
  await panel.getByRole("button", { name: "调整审阅标签页顺序" }).press("Alt+ArrowLeft")
  await panel.getByRole("tab", { name: "检查器", exact: true }).click()
  await expect.poll(order).toEqual(["审阅", "检查器", "子代理"])

  await page.getByRole("button", { name: "Session B", exact: true }).click()
  await expectCollapsedWorkbench(panel)
  await page.getByRole("button", { name: "打开侧边面板" }).click()
  await expect(panel.getByText("还没有打开内容")).toBeVisible()
  await openTool(page, "审阅")
  await panel.getByRole("button", { name: "收起工作面板" }).click()

  await page.getByRole("button", { name: "Session A", exact: true }).click()
  await expect.poll(order).toEqual(["审阅", "检查器", "子代理"])
  await expect(panel.getByRole("tab", { name: "检查器", exact: true })).toHaveAttribute("aria-selected", "true")
  await page.reload({ waitUntil: "domcontentloaded" })
  await expect.poll(order).toEqual(["审阅", "检查器", "子代理"])
  await expect(panel.getByRole("tab", { name: "检查器", exact: true })).toHaveAttribute("aria-selected", "true")
  await panel.getByRole("tab", { name: "子代理", exact: true }).click()
  await expect(panel.getByText("当前会话暂无子代理")).toBeVisible()
  await expect.poll(async () => (await panel.getByRole("tree").boundingBox())?.height ?? 0).toBeGreaterThan(320)
  await expect(panel.getByRole("textbox", { name: "消息", exact: true })).toHaveCount(0)

  await page.getByRole("button", { name: "Session B", exact: true }).click()
  await expectCollapsedWorkbench(panel)
  await page.reload({ waitUntil: "domcontentloaded" })
  await expect(page.getByRole("button", { name: "Session B", exact: true })).toBeVisible()
  await expectCollapsedWorkbench(panel)
  await page.getByRole("button", { name: "打开侧边面板" }).click()
  await expect.poll(order).toEqual(["审阅"])
  await expect(panel.getByRole("tab", { name: "审阅", exact: true })).toHaveAttribute("aria-selected", "true")
  expect(observation.pageErrors).toEqual([])
})

test("selecting Supervisor restores the Review tab and panel visibility without changing either", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium", "Desktop Supervisor navigation acceptance")
  const observation = await installSessions(page, true)
  await page.goto(standaloneScenario.entryUrl, { waitUntil: "domcontentloaded" })
  const supervisor = page.getByRole("button", { name: "个人助手", exact: true })
  const ordinary = page.getByRole("button", { name: "Session A", exact: true })
  const panel = page.locator("#right-workbench")
  const review = panel.getByRole("tab", { name: "审阅", exact: true })
  const inspector = panel.getByRole("tab", { name: "检查器", exact: true })
  const launcher = page.getByRole("button", { name: "打开侧边面板", exact: true })
  const selectSupervisor = async () => {
    await supervisor.click()
    await expect(supervisor).toHaveAttribute("aria-current", "page")
    await expect(supervisor).toBeEnabled()
  }
  const selectOrdinary = async () => {
    await ordinary.click()
    await expect(ordinary).toHaveAttribute("aria-current", "page")
    await expectCollapsedWorkbench(panel)
  }

  await expect(supervisor).toHaveAttribute("aria-current", "page")
  await expectCollapsedWorkbench(panel)
  await launcher.click()
  await openTool(page, "审阅")
  await expect(review).toHaveAttribute("aria-selected", "true")
  await selectOrdinary()
  await selectSupervisor()
  await expect(review).toHaveAttribute("aria-selected", "true")

  await openTool(page, "检查器")
  await panel.getByRole("button", { name: "收起工作面板", exact: true }).click()
  await selectSupervisor()
  await expectCollapsedWorkbench(panel)
  await selectOrdinary()
  await selectSupervisor()
  await expectCollapsedWorkbench(panel)
  await page.reload({ waitUntil: "domcontentloaded" })
  await expect(supervisor).toHaveAttribute("aria-current", "page")
  await expectCollapsedWorkbench(panel)

  await launcher.click()
  await expect(review).toBeVisible()
  await expect(inspector).toHaveAttribute("aria-selected", "true")
  const dismiss = panel.getByRole("button", { name: "关闭审阅标签页", exact: true })
  const handle = panel.getByRole("button", { name: "调整审阅标签页顺序", exact: true })
  await page.mouse.move(0, 0)
  await expect(dismiss).toHaveCSS("opacity", "0")
  await handle.focus()
  await expect(handle).toHaveCSS("opacity", "1")
  await expect(dismiss).toHaveCSS("opacity", "1")
  await inspector.focus()
  await expect(dismiss).toHaveCSS("opacity", "0")
  await review.hover()
  await expect(dismiss).toHaveCSS("opacity", "1")
  await dismiss.click()
  await selectOrdinary()
  await selectSupervisor()
  await expect(inspector).toHaveAttribute("aria-selected", "true")
  await expect(review).toHaveCount(0)
  await testInfo.attach("supervisor-restored-with-review-closed", { body: await page.screenshot(), contentType: "image/png" })
  expect(observation.pageErrors).toEqual([])
})

test("restored browser descriptors reconcile live tabs without recreating missing pages", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium", "Desktop browser restoration acceptance")
  const observation = await installSessions(page)
  let tabs = [
    { tab_id: "tab-a", url: "https://a.test/private-page", title: "Page A" },
    { tab_id: "tab-b", url: "https://b.test/", title: "Page B" },
  ]
  let activeId = "tab-b"
  let epoch = 1
  let viewport = { width: 640, height: 480 }
  const actions: string[] = []
  const state = () => ({
    page_epoch: epoch, frame_seq: epoch, active_tab_id: activeId,
    tabs: tabs.map((tab) => ({ ...tab, active: tab.tab_id === activeId })),
    url: tabs.find((tab) => tab.tab_id === activeId)?.url ?? "",
    title: tabs.find((tab) => tab.tab_id === activeId)?.title ?? "",
    viewport, can_go_back: false, can_go_forward: false,
  })
  const browserPath = `/api/v1/browser/sessions/${sessionA}`
  await page.route(`**${browserPath}**`, async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (path === browserPath && ["GET", "PUT"].includes(request.method())) {
      return route.fulfill({ json: state() })
    }
    if (path === `${browserPath}/frame`) {
      await new Promise((resolve) => setTimeout(resolve, 80))
      return route.fulfill({ status: 204 })
    }
    if (request.method() === "POST") {
      actions.push(path)
      const body = request.postDataJSON() as Record<string, unknown>
      if (path === `${browserPath}/tabs/activate`) {
        expect(tabs.some((tab) => tab.tab_id === body.tab_id)).toBe(true)
        activeId = String(body.tab_id)
      } else if (path === `${browserPath}/viewport`) {
        viewport = { width: Number(body.width), height: Number(body.height) }
      } else {
        return route.fulfill({ status: 409, json: { error: "Restoration must not recreate or navigate pages" } })
      }
      epoch += 1
      return route.fulfill({ json: state() })
    }
    return route.fulfill({ status: 404 })
  })
  await page.goto(standaloneScenario.entryUrl, { waitUntil: "domcontentloaded" })
  await page.getByRole("button", { name: "打开侧边面板" }).click()
  const panel = page.locator("#right-workbench")
  const order = () => panel.getByRole("tablist", { name: "工作面板标签页" }).getByRole("tab").allTextContents()
  await openTool(page, "浏览器")
  await expect(panel.getByRole("tab", { name: /浏览器标签页 \d+：Page A/ })).toBeVisible()
  await openTool(page, "检查器")
  await panel.getByRole("button", { name: "调整检查器标签页顺序" }).press("Alt+ArrowLeft")
  await panel.getByRole("tab", { name: /浏览器标签页 \d+：Page A/ }).click()
  await expect.poll(order).toEqual(["Page A", "检查器", "Page B"])
  await expect.poll(() => activeId).toBe("tab-a")
  await expect.poll(() => page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "null")?.state.browserActiveId, storageKey(sessionA))).toBe("tab-a")

  // The backend may have selected a different surviving tab while the app was closed.
  activeId = "tab-b"
  epoch += 1
  await page.reload({ waitUntil: "domcontentloaded" })
  await expect.poll(order).toEqual(["Page A", "检查器", "Page B"])
  await expect(panel.getByRole("tab", { name: /浏览器标签页 \d+：Page A/ })).toHaveAttribute("aria-selected", "true")
  await expect.poll(() => activeId).toBe("tab-a")
  const saved = await page.evaluate((key) => localStorage.getItem(key), storageKey(sessionA))
  expect(saved).not.toContain("https://")
  expect(saved).not.toContain("private-page")

  // A closed backend page must disappear from restored descriptors without a POST /tabs or /navigate.
  tabs = tabs.filter((tab) => tab.tab_id !== "tab-a")
  activeId = "tab-b"
  epoch += 1
  await page.reload({ waitUntil: "domcontentloaded" })
  await expect.poll(order).toEqual(["检查器", "Page B"])
  await expect(panel.getByRole("tab", { name: /浏览器标签页 \d+：Page B/ })).toHaveAttribute("aria-selected", "true")
  await expect.poll(() => page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "null")?.state.order, storageKey(sessionA)))
    .toEqual(["tool:inspector", "browser:tab-b"])

  tabs = []
  activeId = ""
  epoch += 1
  await page.reload({ waitUntil: "domcontentloaded" })
  await expect.poll(order).toEqual(["检查器"])
  await expect(panel.getByRole("tab", { name: "检查器", exact: true })).toHaveAttribute("aria-selected", "true")
  expect(actions.filter((path) => path !== `${browserPath}/viewport` && path !== `${browserPath}/tabs/activate`)).toEqual([])
  expect(observation.pageErrors).toEqual([])
})

test("the active tab keeps its close action on screen as the strip fills and resizes", async ({ page }) => {
  const observation = await installSessions(page)
  await page.goto(standaloneScenario.entryUrl)
  await page.getByRole("button", { name: "打开侧边面板" }).click()
  const panel = page.locator("#right-workbench")
  for (const label of ["检查器", "审阅", "子代理"]) await openTool(page, label)
  const tab = panel.getByRole("tab", { name: "子代理", exact: true })
  const inside = () => tab.evaluate(element => {
    const item = element.parentElement!.getBoundingClientRect()
    const list = element.closest('[role="tablist"]')!.getBoundingClientRect()
    return item.left >= list.left - 1 && item.right <= list.right + 1
  })
  await expect.poll(inside).toBe(true)
  const marker = () => tab.evaluate(el => getComputedStyle(el, "::after").transitionDuration)
  await expect.poll(marker).toBe("0.14s")
  await page.emulateMedia({ forcedColors: "active" })
  await expect.poll(marker).toBe("0s")
  await page.emulateMedia({ forcedColors: "none" })
  for (const name of ["data-vdi-safe", "data-motion-paused"]) {
    await page.evaluate(attr => document.body.setAttribute(attr, "true"), name)
    await expect.poll(marker).toBe("0s")
    await page.evaluate(attr => document.body.removeAttribute(attr), name)
  }
  await expect.poll(marker).toBe("0.14s")
  await page.setViewportSize({ width: 320, height: 700 })
  await expect.poll(inside).toBe(true)
  await expect(tab).toHaveAttribute("aria-selected", "true")
  if (await page.evaluate(() => matchMedia("(pointer: coarse)").matches)) {
    const close = (name: string) => panel.getByRole("button", { name: "关闭" + name + "标签页", exact: true })
    await expect(close("子代理")).toBeVisible()
    await expect(close("审阅")).toBeHidden()
    await panel.getByRole("tab", { name: "审阅", exact: true }).tap()
    await expect(panel.getByRole("tab", { name: "审阅", exact: true })).toHaveAttribute("aria-selected", "true")
    await expect(close("子代理")).toBeHidden()
    await expect(close("审阅")).toBeInViewport({ ratio: 1 })
    await close("审阅").tap()
    await expect(panel.getByRole("tab", { name: "审阅", exact: true })).toHaveCount(0)
  }
  expect(observation.pageErrors).toEqual([])
})

test("desktop workbench grows past 840px and 46vw while preserving chat space and its preferred width", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium", "Desktop resize acceptance")
  await page.setViewportSize({ width: 2400, height: 1000 })
  const observation = await installSessions(page)
  await page.goto(standaloneScenario.entryUrl, { waitUntil: "domcontentloaded" })
  await page.getByRole("button", { name: "打开侧边面板" }).click()
  const panel = page.locator("#right-workbench")
  const width = () => panel.evaluate((element) => element.getBoundingClientRect().width)
  const savedWidth = (id: string) => page.evaluate((key) =>
    JSON.parse(localStorage.getItem(key) ?? "null")?.state.dockWidth ?? null, storageKey(id))
  const divider = page.getByRole("separator", { name: "调整工作面板宽度" })
  const box = await divider.boundingBox()
  expect(box).not.toBeNull()
  await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2)
  await page.mouse.down()
  await page.mouse.move(1100, box!.y + box!.height / 2, { steps: 8 })
  await page.mouse.up()
  await expect.poll(width).toBeGreaterThan(1200)
  const preferredWidth = await width()
  expect(preferredWidth).toBeGreaterThan(840)
  expect(preferredWidth).toBeGreaterThan(2400 * 0.46)
  await expect.poll(() => savedWidth(sessionA)).toBeCloseTo(preferredWidth, 0)
  await page.reload({ waitUntil: "domcontentloaded" })
  await expect.poll(width).toBeCloseTo(preferredWidth, 0)

  await page.setViewportSize({ width: 1280, height: 900 })
  await expect.poll(width).toBeLessThan(preferredWidth)
  await expect.poll(() => page.locator("[data-chat-layout]").first().evaluate((element) => element.getBoundingClientRect().width)).toBeGreaterThanOrEqual(359)
  expect(await page.locator("html").evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1)
  expect(await savedWidth(sessionA)).toBeCloseTo(preferredWidth, 0)
  await page.setViewportSize({ width: 1024, height: 900 })
  await expect(panel).toHaveAttribute("aria-modal", "true")
  await expect.poll(() => savedWidth(sessionA)).toBeCloseTo(preferredWidth, 0)
  await page.setViewportSize({ width: 2400, height: 1000 })
  await expect.poll(width).toBeCloseTo(preferredWidth, 0)

  await page.getByRole("button", { name: "Session B", exact: true }).click()
  await expectCollapsedWorkbench(panel)
  await page.getByRole("button", { name: "打开侧边面板" }).click()
  const automaticWidth = Math.round((2400 - 288) * 0.45)
  await expect.poll(width).toBeCloseTo(automaticWidth, 0)
  expect(await savedWidth(sessionB)).toBeNull()
  await divider.press("End")
  await expect.poll(() => savedWidth(sessionB)).toBeCloseTo(360, 0)
  await divider.press("Enter")
  await expect.poll(width).toBeCloseTo(automaticWidth, 0)
  await divider.press("End")
  await divider.dblclick()
  await expect.poll(() => savedWidth(sessionB)).toBe("auto")
  await page.reload({ waitUntil: "domcontentloaded" })
  await expect.poll(width).toBeCloseTo(automaticWidth, 0)
  await page.getByRole("button", { name: "Session A", exact: true }).click()
  await expect.poll(width).toBeCloseTo(preferredWidth, 0)
  expect(observation.pageErrors).toEqual([])
  await testInfo.attach("wide-restored-workbench", { body: await page.screenshot(), contentType: "image/png" })
})

test("sidebar drag opens sessions in the main chat while the workbench stays scoped", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium", "Desktop native session drag acceptance")
  await installSessions(page)
  await page.goto(standaloneScenario.entryUrl, { waitUntil: "domcontentloaded" })
  const rowA = page.locator(`[data-sidebar-session="${sessionA}"]`)
  const rowB = page.locator(`[data-sidebar-session="${sessionB}"]`)
  await rowB.dragTo(page.locator('[data-chat-body="true"][data-session-drop-target="main"]'))
  await expect(rowB.getByRole("button", { name: "Session B", exact: true })).toHaveAttribute("aria-current", "page")
  await page.getByRole("button", { name: "打开侧边面板" }).click()
  await openTool(page, "子代理")
  const panel = page.locator("#right-workbench")
  await expect(panel.getByText("当前会话暂无子代理")).toBeVisible()
  await rowA.dragTo(panel.locator("[data-subagents-pane]"), { force: true })
  await expect(panel.getByText("当前会话暂无子代理")).toBeVisible()
  await expect(rowB.getByRole("button", { name: "Session B", exact: true })).toHaveAttribute("aria-current", "page")
  await testInfo.attach("session-drop-main-workbench-scoped", { body: await page.screenshot(), contentType: "image/png" })
})

test("a header tool opens and restores its selected tab without replacing the session", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-chromium", "Desktop header")
  const errors: Error[] = []
  page.on("pageerror", error => errors.push(error))
  await installSessions(page)
  await page.goto(standaloneScenario.entryUrl)
  await page.getByRole("button", { name: "查看子代理树" }).click()
  const panel = page.locator("#right-workbench")
  for (const restore of [false, true]) {
    if (restore) await page.reload()
    await expect(page.getByRole("heading", { name: "Session A" })).toBeVisible()
    await expect(panel.getByRole("tab", { name: "子代理", exact: true })).toHaveAttribute("aria-selected", "true")
    await expect(panel.getByText("当前会话暂无子代理")).toBeVisible()
  }
  expect(errors).toEqual([])
})

test("a throwing restored workbench closes only for the affected session", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-chromium", "Desktop persistence acceptance")
  await installSessions(page)
  await page.addInitScript(([first, second]) => {
    if (localStorage.getItem(first)) return
    const saved = JSON.stringify({ version: 2, state: { open: true, tab: "subagents", tools: ["subagents"] } })
    localStorage.setItem(first, saved)
    localStorage.setItem(second, saved)
    sessionStorage.setItem(first + ":side-chat-draft", "keep this draft")
  }, [storageKey(sessionA), storageKey(sessionB)] as const)
  await page.route("**/RightWorkbench-*.js", route => route.fulfill({
    contentType: "text/javascript",
    body: 'export function RightWorkbench() { throw new Error("restored tab failed") }',
  }), { times: 1 })
  await page.goto(standaloneScenario.entryUrl)
  const notice = page.getByRole("alert").filter({ hasText: "工作面板无法显示，已关闭。可从会话顶部重新打开。" })
  await expect(notice).toBeVisible()
  await info.attach("Workbench recovery", { body: await page.screenshot(), contentType: "image/png" })
  await expectCollapsedWorkbench(page.locator("#right-workbench"))
  const composer = page.getByRole("textbox", { name: "消息", exact: true })
  await composer.fill("still usable")
  await expect(composer).toContainText("still usable")
  expect(await page.evaluate(([first, second]) => [
    JSON.parse(localStorage.getItem(first)!).state.open,
    JSON.parse(localStorage.getItem(second)!).state.open,
    sessionStorage.getItem(first + ":side-chat-draft"),
  ], [storageKey(sessionA), storageKey(sessionB)] as const)).toEqual([false, true, "keep this draft"])
  await page.reload()
  await expect(composer).toBeVisible()
  await expectCollapsedWorkbench(page.locator("#right-workbench"))
  await page.getByRole("button", { name: "查看子代理树" }).click()
  await expect(page.getByText("当前会话暂无子代理")).toBeVisible()
})

test("an open Inspector restores the destination session's actor disclosure and selected child", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-chromium", "Switch between two docked Inspectors")
  const observation = await installSessions(page)
  await page.addInitScript(([first, second]) => {
    const state = { open: true, tab: "inspector", tools: ["inspector"] }
    localStorage.setItem(first, JSON.stringify({ version: 2, state }))
    localStorage.setItem(second, JSON.stringify({ version: 2, state: {
      ...state, subagents: { childId: "actor-0", view: "messages" },
    } }))
  }, [storageKey(sessionA), storageKey(sessionB)] as const)
  await page.route("**/api/v1/actors/" + sessionB + "/snapshot*", route =>
    route.fulfill({ json: actorSnapshotFixture(sessionB, 1) }))
  await page.goto(standaloneScenario.entryUrl)
  const panel = page.locator("[data-actor-snapshot-panel]")
  const disclosure = panel.locator("button[aria-controls].inspector-label")
  const title = page.locator("[data-inspector-session] h2")
  const role = page.locator("[data-organization] h3")
  await expect(title).toHaveText("Session A")
  await expect(role).toBeVisible()
  const header = (await title.boundingBox())!
  const label = (await role.boundingBox())!
  const inspector = (await page.locator("[data-inspector]").boundingBox())!
  expect(header.y + header.height).toBeLessThanOrEqual(label.y + 1)
  expect(label.x + label.width).toBeLessThanOrEqual(inspector.x + inspector.width + 1)
  const child = panel.locator('[data-actor-id="actor-0"]')
  await expect(disclosure).toHaveAttribute("aria-expanded", "false")
  await page.getByRole("button", { name: "Session B", exact: true }).click()
  await expect(disclosure).toHaveAttribute("aria-expanded", "true")
  await expect(child).toHaveAttribute("aria-selected", "true")
  await expect(child).toBeVisible()
  await page.getByRole("button", { name: "Session A", exact: true }).click()
  await expect(disclosure).toHaveAttribute("aria-expanded", "false")
  await expect(child).toHaveCount(0)
  expect(observation.pageErrors).toEqual([])
})
