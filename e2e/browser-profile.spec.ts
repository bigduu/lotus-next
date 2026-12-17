import { expect, test, type Page } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"
import { workbenchPanel } from "./support/workbench.js"
import { openClosedBrowserExplicitlyClean } from "./support/browserProfile.js"

const a = "all-surface-session", b = "profile-chat-b"
type Mode = "shared" | "clean"
type Scope = { mode: Mode; generation: number; tabs: string[]; epoch: number; viewport: { width: number; height: number } }
async function fixture(page: Page, { native = false, legacy = false, cleanOnly = false, writerLocked = false, delayOpen = 0 }: { native?: boolean; legacy?: boolean; cleanOnly?: boolean; writerLocked?: boolean; delayOpen?: number } = {}) {
  await page.addInitScript(() => { localStorage.setItem("bodhi_onboarded_v1", "1"); localStorage.setItem("lotus_next_last_session", "all-surface-session") })
  const observation = await installArtifactRuntime(page, standaloneScenario)
  const scopes = new Map<string, Scope>()
  const requests = { frames: 0, viewportWrites: 0 }
  const writes: { id: string; method: string; body: unknown }[] = []
  let generation = 0, refuseClose: string | null = null, conflictOpen = false, emptyOpens = false
  const create = (id: string, mode: Mode) => { const scope: Scope = { mode, generation: ++generation, tabs: emptyOpens ? [] : [`${id}-${generation}`], epoch: 1, viewport: { width: 640, height: 480 } }; scopes.set(id, scope); return scope }
  const state = (scope: Scope) => ({ ...(native ? { native_view_id: scope.tabs[0] } : {}), ...(legacy ? {} : { profile_mode: scope.mode, storage_shared: scope.mode === "shared" }), page_epoch: scope.epoch, frame_seq: 0,
    active_tab_id: scope.tabs[0] ?? null, tabs: scope.tabs.map((tab_id) => ({ tab_id, url: "about:blank", title: "Profile page", active: true })),
    url: scope.tabs.length ? "about:blank" : "", title: scope.tabs.length ? "Profile page" : "", viewport: scope.viewport, can_go_back: false, can_go_forward: false })
  const sessions = [a, b].map((id) => ({ id, title: id === a ? "Profile A" : "Profile B", kind: "root", root_session_id: id, parent_session_id: null,
    model: "fixture-model", model_ref: { provider: "fixture-provider", model: "fixture-model" }, permission_mode: "default", is_running: false,
    created_at: "2026-10-22T00:00:00Z", updated_at: "2026-10-22T00:00:00Z" }))
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request(), path = new URL(request.url()).pathname, method = request.method()
    const match = /^\/api\/v1\/browser\/sessions\/([^/]+)(\/.*)?$/.exec(path)
    if (match) {
      const id = match[1]!, suffix = match[2] ?? ""
      let scope = scopes.get(id)
      const failure = (status: number, code: string) => route.fulfill({ status, json: { error: { message: code, type: "browser_error", code } } })
      if (!suffix && (method === "PUT" || method === "DELETE")) {
        const body = request.postData() ? request.postDataJSON() : undefined
        writes.push({ id, method, body })
        if (method === "DELETE") {
          if (refuseClose) { const code = refuseClose; refuseClose = null; return failure(503, code) }
          scopes.delete(id); return route.fulfill({ status: 204 })
        }
        expect(Object.keys(body ?? {})).toEqual(body?.profile_mode === undefined ? [] : ["profile_mode"])
        if (delayOpen) await new Promise((resolve) => setTimeout(resolve, delayOpen))
        if (writerLocked && !scope && body?.profile_mode !== "clean") return route.fulfill({ status: 503,
          json: { error: { code: "browser_unavailable", type: "browser_error", message: "browser runtime unavailable: browser writer exit unconfirmed" } } })
        if (cleanOnly && !scope && body?.profile_mode !== "clean") return route.fulfill({ status: 503,
          json: { error: { code: "browser_unavailable", type: "browser_error", message: "browser runtime unavailable: browser_shared_profile_unsupported: request clean explicitly" } } })
        if (conflictOpen) { conflictOpen = false; scope = create(id, "clean"); return failure(409, "browser_profile_mode_conflict") }
        if (!legacy && scope && body?.profile_mode !== undefined && scope.mode !== body.profile_mode) return failure(409, "browser_profile_mode_conflict")
        scope ??= create(id, legacy ? "shared" : body?.profile_mode ?? "shared")
        return route.fulfill({ json: state(scope) })
      }
      if (!scope) return failure(404, "browser_not_open")
      if (!suffix && method === "GET") return route.fulfill({ json: state(scope) })
      if (suffix === "/frame") { requests.frames++; await new Promise((resolve) => setTimeout(resolve, 100)); return route.fulfill({ status: 204 }) }
      if (suffix === "/viewport" && method === "POST") {
        requests.viewportWrites++
        const body = request.postDataJSON(); expect(body.expected_epoch).toBe(scope.epoch); scope.viewport = { width: body.width, height: body.height }; scope.epoch++
        return route.fulfill({ json: state(scope) })
      }
      if (suffix === "/tabs/close" && method === "POST") {
        const body = request.postDataJSON(); expect(body.expected_epoch).toBe(scope.epoch); scope.tabs = scope.tabs.filter((tab) => tab !== body.tab_id); scope.epoch++
        return route.fulfill({ json: state(scope) })
      }
      return failure(404, "unknown_fixture_route")
    }
    if (path === "/api/v1/sessions" && method === "GET") { const listed = new URL(request.url()).searchParams.get("kind") === "child" ? [] : sessions; return route.fulfill({ json: { sessions: listed, total: listed.length, limit: 200, offset: 0 } }) }
    const id = path.split("/").at(-1)
    if ((id === a || id === b) && method === "GET") {
      if (path.startsWith("/api/v1/sessions/")) return route.fulfill({ json: { session: sessions.find((s) => s.id === id) }, headers: { ETag: '"1"' } })
      if (path.startsWith("/api/v1/history/")) return route.fulfill({ json: { session_id: id, messages: [] } })
      if (path.startsWith("/api/v1/task/")) return route.fulfill({ json: { session_id: id, items: [] } })
    }
    if (path === `/api/v1/respond/${b}/pending`) return route.fulfill({ json: { has_pending_question: false } })
    return route.fallback()
  })
  await page.goto(standaloneScenario.entryUrl, { waitUntil: "domcontentloaded" })
  await expect(page.getByRole("button", { name: "Profile A", exact: true })).toHaveAttribute("aria-current", "page")
  await page.getByRole("button", { name: "打开侧边面板" }).click()
  const panel = workbenchPanel(page)
  await panel.getByRole("button", { name: /浏览器.*输入网址后打开/ }).click()
  const browser = panel.getByRole("region", { name: "内置浏览器" })
  return { observation, panel, browser, writes, scopes, requests, refuseClose: (code = "browser_runtime_unavailable") => { refuseClose = code }, conflictOpen: () => { conflictOpen = true }, emptyOpens: () => { emptyOpens = true } }
}

test("writer quarantine followed by a closed read offers explicit clean recovery without replay", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium", "Desktop browser workbench")
  const f = await fixture(page, { writerLocked: true })
  const alert = f.browser.getByRole("alert")
  await expect(alert).toContainText("上一个浏览器进程")
  await expect(alert).toContainText("干净会话")
  await expect(f.browser.getByRole("button", { name: "按当前服务默认设置打开" })).toHaveCount(0)
  await expect(f.browser.getByRole("button", { name: "以干净会话打开" })).toBeEnabled()
  await f.browser.getByRole("button", { name: "重新读取状态" }).click()
  await expect(alert).toContainText("上一个浏览器进程")
  expect(f.writes).toEqual([{ id: a, method: "PUT", body: {} }])
  await openClosedBrowserExplicitlyClean(page, f.browser, a)
  await expect(f.browser.getByText("当前模式：干净会话")).toBeAttached()
  await expect(alert).toHaveCount(0)
  expect(f.writes).toEqual([{ id: a, method: "PUT", body: {} }, { id: a, method: "PUT", body: { profile_mode: "clean" } }])
  expect(f.observation.pageErrors).toEqual([])
})

test("synthetic clean-only host: default refusal remains visible and clean requires an explicit intent", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium", "Desktop clean-only profile flow")
  const f = await fixture(page, { cleanOnly: true })
  await expect(f.browser.getByText("当前聊天浏览器已关闭", { exact: true })).toBeVisible()
  await expect(f.browser.getByRole("combobox")).toHaveCount(0)
  await expect(f.browser.getByText(/当前服务不支持打开共享浏览器/)).toBeVisible()
  await expect(f.browser.getByRole("button", { name: "以干净会话打开", exact: true })).toBeEnabled()
  expect(f.writes).toEqual([{ id: a, method: "PUT", body: {} }])
  expect(f.scopes.has(a)).toBe(false)
  await openClosedBrowserExplicitlyClean(page, f.browser, a)
  await expect(f.browser.getByText("当前模式：干净会话")).toBeAttached()
  expect(f.scopes.get(a)?.mode).toBe("clean")
  expect(f.writes).toEqual([{ id: a, method: "PUT", body: {} }, { id: a, method: "PUT", body: { profile_mode: "clean" } }])
  expect(f.observation.pageErrors).toEqual([])
  await testInfo.attach("synthetic-clean-only-requests", { body: JSON.stringify(f.writes, null, 2), contentType: "application/json" })
})

test("synthetic profiles: explicit choices, chat-owned close, zero-tab scope and fresh clean reopen", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium", "Desktop profile flow; phone has no browser workbench")
  const f = await fixture(page)
  const select = f.browser.getByRole("combobox", { name: "下次打开的模式" })
  await expect(f.browser.getByText("当前模式：共享账户")).toBeAttached()
  expect(f.writes).toEqual([{ id: a, method: "PUT", body: {} }])
  if ((await f.browser.locator("details").getAttribute("open")) === null) await f.browser.locator("summary").click()
  await expect(f.browser.getByText(/不构成安全隔离/)).toBeVisible()
  await select.selectOption("clean")
  expect(f.writes).toHaveLength(1)
  await f.browser.getByRole("button", { name: "关闭当前聊天浏览器" }).click()
  await expect(f.browser.getByText("当前聊天浏览器已关闭", { exact: true })).toBeVisible()
  // The choice survives the close/read transition, but no implicit reopen occurs.
  await expect(select).toHaveValue("clean")
  expect(f.writes).toHaveLength(2)
  await f.browser.getByRole("button", { name: "打开浏览器", exact: true }).click()
  await expect.poll(() => f.scopes.get(a)?.mode).toBe("clean")
  const firstClean = f.scopes.get(a)!.generation

  await page.getByRole("button", { name: "Profile B", exact: true }).click()
  await page.getByRole("button", { name: "打开侧边面板" }).click()
  await f.panel.getByRole("button", { name: /浏览器.*输入网址后打开/ }).click()
  await expect.poll(() => f.scopes.get(b)?.mode).toBe("shared")
  const bBefore = structuredClone(f.scopes.get(b))
  await page.getByRole("button", { name: "Profile A", exact: true }).click()
  await expect(f.browser.getByText("当前模式：干净会话")).toBeAttached()
  // Closing the last page is not closing its scope or changing its profile.
  await f.panel.getByRole("button", { name: "关闭浏览器标签页 1：Profile page" }).click()
  await f.panel.getByRole("button", { name: /浏览器.*输入网址后打开/ }).click()
  await expect(f.browser.getByText("还没有打开网页", { exact: true })).toBeVisible()
  expect(f.scopes.get(a)?.mode).toBe("clean")
  expect(f.writes.filter((w) => w.method === "DELETE")).toHaveLength(1)
  if ((await f.browser.locator("details").getAttribute("open")) === null) await f.browser.locator("summary").click()
  await f.browser.getByRole("button", { name: "关闭当前聊天浏览器" }).click()
  await expect(f.browser.getByRole("button", { name: "打开浏览器", exact: true })).toBeVisible()
  await f.browser.getByRole("button", { name: "重新读取状态" }).click()
  await expect(f.browser.getByRole("button", { name: "打开浏览器", exact: true })).toBeVisible()
  expect(f.scopes.has(a)).toBe(false)
  expect(f.scopes.get(b)).toEqual(bBefore)
  await select.selectOption("clean")
  await f.browser.getByRole("button", { name: "打开浏览器", exact: true }).click()
  await expect.poll(() => f.scopes.get(a)?.generation).toBeGreaterThan(firstClean)
  await expect.poll(() => f.scopes.get(a)?.mode).toBe("clean")
  expect(f.observation.pageErrors).toEqual([])
  await testInfo.attach("synthetic-profile-requests", { body: JSON.stringify(f.writes, null, 2), contentType: "application/json" })
  await page.screenshot({ path: testInfo.outputPath("profiles-cross-chat.png") })
})

test("a reported shared scope can be closed and explicitly reopened clean", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium", "Desktop profile flow")
  const f = await fixture(page)
  await expect(f.browser.getByText("当前模式：共享账户")).toBeAttached()
  await openClosedBrowserExplicitlyClean(page, f.browser, a)
  await expect(f.browser.getByText("当前模式：干净会话")).toBeAttached()
  expect(f.writes).toEqual([
    { id: a, method: "PUT", body: {} },
    { id: a, method: "DELETE", body: undefined },
    { id: a, method: "PUT", body: { profile_mode: "clean" } },
  ])
})

test("synthetic profile refusal: busy, unknown DELETE and mode conflict read canonical state without replay", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium", "Desktop profile flow; phone has no browser workbench")
  const f = await fixture(page)
  await expect(f.browser.getByText("当前模式：共享账户")).toBeAttached()
  if ((await f.browser.locator("details").getAttribute("open")) === null) await f.browser.locator("summary").click()
  f.refuseClose("browser_busy")
  await f.browser.getByRole("button", { name: "关闭当前聊天浏览器" }).click()
  await expect(f.browser.getByText(/本次请求未执行/)).toBeVisible()
  await expect(f.browser.getByText("当前模式：共享账户")).toBeAttached()
  expect(f.writes.filter((w) => w.method === "DELETE")).toHaveLength(1)
  await f.browser.getByRole("button", { name: "重试", exact: true }).click()
  await expect(f.browser.getByText("当前模式：共享账户")).toBeAttached()
  expect(f.writes.filter((w) => w.method === "DELETE")).toHaveLength(1)
  if ((await f.browser.locator("details").getAttribute("open")) === null) await f.browser.locator("summary").click()
  f.refuseClose()
  await f.browser.getByRole("button", { name: "关闭当前聊天浏览器" }).click()
  await expect(f.browser.getByText(/上次浏览器操作的结果未确认/)).toBeVisible()
  expect(f.writes.filter((w) => w.method === "DELETE")).toHaveLength(2)
  await f.browser.getByRole("button", { name: "重试", exact: true }).click()
  await expect(f.browser.getByText("当前模式：共享账户")).toBeAttached()
  expect(f.writes.filter((w) => w.method === "DELETE")).toHaveLength(2)
  if ((await f.browser.locator("details").getAttribute("open")) === null) await f.browser.locator("summary").click()
  await f.browser.getByRole("button", { name: "关闭当前聊天浏览器" }).click()
  await expect(f.browser.getByRole("button", { name: "打开浏览器", exact: true })).toBeVisible()
  f.conflictOpen()
  await f.browser.getByRole("combobox").selectOption("shared")
  await f.browser.getByRole("button", { name: "打开浏览器", exact: true }).click()
  await expect(f.browser.getByText(/当前聊天浏览器已使用另一模式/)).toBeVisible()
  await expect(f.browser.getByText("当前模式：干净会话")).toBeAttached()
  expect(f.writes).toHaveLength(5)
  expect(f.observation.pageErrors).toEqual([])
  await testInfo.attach("synthetic-refusal-requests", { body: JSON.stringify(f.writes, null, 2), contentType: "application/json" })
})


test("synthetic legacy404: entry opens with server defaults without claiming a mode", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium", "Desktop profile flow; phone has no browser workbench")
  const f = await fixture(page, { legacy: true })
  await expect(f.browser.getByText("当前服务尚未报告浏览器账户模式，暂不能选择。", { exact: true })).toBeAttached()
  await expect(f.browser.getByRole("combobox")).toHaveCount(0)
  await expect(f.browser.getByRole("button", { name: "关闭当前聊天浏览器" })).toHaveCount(0)
  await f.panel.getByRole("button", { name: "收起工作面板", exact: true }).click()
  await page.getByRole("button", { name: "打开侧边面板" }).click()
  await expect(f.browser.getByText("当前服务尚未报告浏览器账户模式，暂不能选择。", { exact: true })).toBeAttached()
  expect(f.writes).toEqual([{ id: a, method: "PUT", body: {} }])
  // Simulate the old host closing an idle scope. Its existing typed404 is not a capability.
  f.scopes.delete(a)
  // The raw frame reader does not decode a JSON error body. Confirm closure
  // through a user-requested canonical GET instead of inferring it from JPEG failure.
  await expect(f.browser.getByText("当前 Bamboo 尚未提供内置浏览器。", { exact: true })).toBeVisible()
  await f.browser.getByRole("button", { name: "重试", exact: true }).click()
  await expect(f.browser.getByRole("button", { name: "按当前服务默认设置打开", exact: true })).toBeVisible()
  await f.browser.getByRole("button", { name: "重新读取状态", exact: true }).click()
  await expect(f.browser.getByRole("button", { name: "按当前服务默认设置打开", exact: true })).toBeVisible()
  expect(f.writes).toEqual([{ id: a, method: "PUT", body: {} }])
  await expect(f.browser.getByRole("combobox")).toHaveCount(0)
  expect(f.observation.pageErrors).toEqual([])
  await testInfo.attach("synthetic-legacy-default-requests", { body: JSON.stringify(f.writes, null, 2), contentType: "application/json" })
  await page.screenshot({ path: testInfo.outputPath("legacy-default-only.png") })
})


test("synthetic empty profile reopen keeps the selected browser recovery surface", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium", "Desktop profile recovery")
  const f = await fixture(page)
  await expect(f.browser.getByText("当前模式：共享账户")).toBeAttached()
  if ((await f.browser.locator("details").getAttribute("open")) === null) await f.browser.locator("summary").click()
  f.emptyOpens()
  await f.browser.getByRole("combobox", { name: "下次打开的模式" }).selectOption("clean")
  await f.browser.getByRole("button", { name: "关闭当前聊天浏览器", exact: true }).click()
  await expect(f.browser.getByText("当前聊天浏览器已关闭", { exact: true })).toBeVisible()
  await f.browser.getByRole("button", { name: "打开浏览器", exact: true }).click()
  await expect(f.browser.getByText("还没有打开网页", { exact: true })).toBeVisible()
  await expect(f.browser.getByText("当前模式：干净会话")).toBeAttached()
  expect(f.scopes.get(a)?.tabs).toEqual([])
  expect(f.writes).toEqual([{ id: a, method: "PUT", body: {} }, { id: a, method: "DELETE", body: undefined }, { id: a, method: "PUT", body: { profile_mode: "clean" } }])
  if ((await f.browser.locator("details").getAttribute("open")) === null) await f.browser.locator("summary").click()
  await f.browser.getByRole("combobox", { name: "下次打开的模式" }).selectOption("shared")
  await f.browser.getByRole("button", { name: "关闭当前聊天浏览器", exact: true }).click()
  await f.browser.getByRole("button", { name: "打开浏览器", exact: true }).click()
  await expect(f.browser.getByText("还没有打开网页", { exact: true })).toBeVisible()
  await expect(f.browser.getByText("当前模式：共享账户")).toBeAttached()
  expect(f.writes).toHaveLength(5)
  expect(f.observation.pageErrors).toEqual([])
  await page.screenshot({ path: testInfo.outputPath("empty-profile-reopen.png") })
})

test("Browser entry coalesces repeated clicks and opens shared again after an explicit close", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium", "Desktop browser entry")
  const f = await fixture(page, { delayOpen: 1500 })
  await expect.poll(() => f.writes.length).toBe(1)
  await f.panel.getByRole("button", { name: "打开工作面板标签页" }).click()
  await expect(page.getByRole("menuitem", { name: "浏览器", exact: true })).toBeDisabled()
  await page.keyboard.press("Escape")
  await expect(f.browser.getByText("当前模式：共享账户")).toBeAttached()
  expect(f.writes).toEqual([{ id: a, method: "PUT", body: {} }])
  if ((await f.browser.locator("details").getAttribute("open")) === null) await f.browser.locator("summary").click()
  await f.browser.getByRole("button", { name: "关闭当前聊天浏览器" }).click()
  await expect(f.browser.getByText("当前聊天浏览器已关闭", { exact: true })).toBeVisible()
  await f.panel.getByRole("button", { name: "打开工作面板标签页" }).click()
  await page.getByRole("menuitem", { name: "浏览器", exact: true }).click()
  await expect(f.browser.getByText("当前模式：共享账户")).toBeAttached()
  expect(f.writes).toEqual([
    { id: a, method: "PUT", body: {} },
    { id: a, method: "DELETE", body: undefined },
    { id: a, method: "PUT", body: {} },
  ])
  expect(f.observation.pageErrors).toEqual([])
})

test("Bodhi binds the active shared page to a native slot, suspends for overlays and never forwards selected files", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-chromium", "Desktop native surface")
  type Request = { action: string; id: string; extension?: string; width?: number }
  await page.addInitScript(port => {
    const calls: Request[] = []
    Object.assign(window, {
      isTauri: true, __BAMBOO_BACKEND_PORT__: port, browserCalls: calls,
      __TAURI_INTERNALS__: { invoke: async (command: string, args: { request: Request }) => {
        if (command !== "plugin:bodhi-browser|browser_surface" && command !== "plugin:bodhi-browser|browser_manage") return null
        calls.push(args.request)
        if (command === "plugin:bodhi-browser|browser_surface") return args.request.id !== "unavailable"
        if (args.request.action === "importCookies") throw new Error("PRIVATE_PATH")
        return { message: "OK", extensions: args.request.action === "addExtension" ? [{ id: "abc", name: "Map" }] : [] }
      } },
    })
  }, Number(new URL(standaloneScenario.origin).port))
  const f = await fixture(page, { native: true })
  const calls = () => page.evaluate(() => (window as unknown as { browserCalls: Request[] }).browserCalls)
  const lastView = async () => (await calls()).filter(r => r.action === "show" || r.action === "hide").at(-1)
  await expect(f.browser.locator("[data-browser-native]")).toBeVisible()
  const id = f.scopes.get(a)!.tabs[0]!
  await expect.poll(lastView).toMatchObject({ action: "show", id })
  const slot = await f.browser.locator("[data-browser-viewport]").boundingBox()
  const size = page.viewportSize()!
  await expect.poll(lastView).toMatchObject({ ...slot, windowWidth: size.width, windowHeight: size.height })
  await expect.poll(async () => (await calls()).filter(r => r.action === "show").length).toBeGreaterThanOrEqual(2)
  await f.browser.getByRole("button", { name: "浏览器工具" }).click()
  await expect.poll(lastView).toEqual({ action: "hide", id })
  await f.browser.getByRole("button", { name: "加载已解压的扩展…" }).click()
  await f.browser.getByRole("button", { name: "移除 Map" }).click()
  await page.keyboard.press("Escape")
  await expect.poll(lastView).toMatchObject({ action: "show", id })
  await f.browser.locator("summary").click()
  await expect.poll(lastView).toEqual({ action: "hide", id })
  await f.browser.getByRole("button", { name: "导入 Cookie…" }).click()
  await expect(f.browser.getByRole("alert")).toContainText("操作失败")
  await expect(f.browser).not.toContainText("PRIVATE_PATH")
  expect((await calls()).filter(r => !["show", "hide"].includes(r.action))).toEqual([
    { action: "listExtensions", id }, { action: "addExtension", id },
    { action: "removeExtension", id, extension: "abc" }, { action: "importCookies", id },
  ])
  await page.keyboard.press("Escape")
  await expect.poll(lastView).toMatchObject({ action: "show", id })
  await f.panel.getByRole("button", { name: "打开工作面板标签页" }).click()
  await expect.poll(lastView).toEqual({ action: "hide", id })
  await page.keyboard.press("Escape")
  await expect.poll(lastView).toMatchObject({ action: "show", id })
  await page.setViewportSize({ width: 1200, height: 780 })
  await expect.poll(lastView).toMatchObject({ action: "show", windowWidth: 1200, windowHeight: 780 })
  const scope = f.scopes.get(a)!
  scope.tabs[0] = "unavailable"
  scope.epoch++
  await expect(f.browser.getByRole("alert")).toContainText("无法显示原生浏览器")
  expect((await calls()).slice(-4)).toContainEqual({ action: "hide", id })
  scope.tabs[0] = "agent-popup"
  scope.epoch++
  await expect.poll(lastView).toMatchObject({ action: "show", id: "agent-popup" })
  await expect(f.browser.getByRole("alert")).toHaveCount(0)
  await f.panel.getByRole("button", { name: "收起工作面板" }).click()
  await expect.poll(lastView).toEqual({ action: "hide", id: "agent-popup" })
  expect(f.requests).toEqual({ frames: 0, viewportWrites: 0 })
  expect(f.observation.pageErrors).toEqual([])
})

test("standalone Lotus ignores native bindings supplied by the server", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-chromium", "Desktop browser workbench")
  const f = await fixture(page, { native: true })
  await expect(f.browser.locator("[data-browser-toolbar]")).toBeVisible()
  await expect(f.browser.locator("[data-browser-native]")).toHaveCount(0)
  await expect.poll(() => f.requests.frames).toBeGreaterThan(0)
  await expect.poll(() => f.requests.viewportWrites).toBeGreaterThan(0)
  await f.browser.getByRole("button", { name: "浏览器工具" }).click()
  await expect(f.browser.getByRole("button", { name: "查看 DOM" })).toBeVisible()
  await expect(f.browser.getByText("加载已解压的扩展…")).toHaveCount(0)
  await f.browser.locator("summary").click()
  await expect(f.browser.getByText("导入 Cookie…")).toHaveCount(0)
})
