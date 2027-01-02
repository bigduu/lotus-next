import { expect, test } from "@playwright/test"
import type { HistoryResponse } from "../../src/services/chat/AgentService"
import { artifactFileForSource, installArtifactRuntime, standaloneScenario } from "../support/artifactRuntime.js"
import { expectComposerText } from "../support/composer.js"

const recentId = "operations-log"
const targetId = "older-transcript"
const messageId = "archived-note"
const needle = "Quartz budget review"
const titleQuery = "Operations"
const createdAt = "2026-12-05T14:12:00.000Z"
const searchPath = "/api/v1/sessions/content/search"
const cursorAt = (index: number) => `search/${index}`

function session(id: string, title: string, messageCount: number) {
  return {
    id, title, title_version: 1, kind: "root", root_session_id: id,
    pinned: false, is_running: false, workspace_path: "/fixture",
    model: "fixture-model", model_ref: { provider: "fixture-provider", model: "fixture-model" },
    created_at: createdAt, updated_at: createdAt, message_count: messageCount, subagent_count: 0,
    permission_mode: "default", root_orchestration_only: false, thinking_mode: "standard",
    root_mode_transition_epoch: 0, root_mode_birth_token: (id === recentId ? "a" : "b").repeat(64),
  }
}

test("desktop sidebar search recovers from zero session matches without message search", async ({ page, baseURL }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium", "desktop sidebar keyboard behavior")
  const entryUrl = new URL("/", baseURL).href
  await page.addInitScript((initial) => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", "zh-CN")
    localStorage.setItem("lotus_next_last_session", initial)
    localStorage.setItem("lotus.sidebar.grouping-mode.v1", "recent")
  }, recentId)
  const observed = await installArtifactRuntime(page, {
    ...standaloneScenario, entryUrl, origin: new URL(entryUrl).origin,
  }, [], { sessionId: recentId, serveStaticFromLocalServer: true })
  const projectId = "sidebar-search-project"
  const sessions = [
    [recentId, "运维日志"], ["planning", "项目规划"], ["notes", "会议纪要"], ["release", "发布记录"],
  ].map(([id, title]) => ({ ...session(id, title, 0), project_id: projectId }))
  await page.route("**/api/v1/**", async (route) => {
    const { pathname, searchParams } = new URL(route.request().url())
    if (route.request().method() !== "GET") return route.fallback()
    if (pathname === "/api/v1/projects") return route.fulfill({ json: { projects: [{
      id: projectId, name: "搜索测试项目", status: "active", revision: 1, resource_revision: 1,
      schema_version: 3, workspace_bindings: [], created_at: createdAt, updated_at: createdAt,
      sidebar: { sections: [], session_sections: {}, hidden_legacy: false },
    }] } })
    if (pathname === "/api/v1/sessions") {
      const roots = searchParams.get("kind") === "root" ? sessions : []
      return route.fulfill({ json: { sessions: roots, total: roots.length, limit: 200, offset: 0 } })
    }
    if (pathname === `/api/v1/sessions/${recentId}`) {
      return route.fulfill({ json: { session: sessions[0] }, headers: { ETag: '"1"' } })
    }
    return route.fallback()
  })

  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(entryUrl)
  const sidebar = page.locator("#sidebar-navigation")
  const input = sidebar.getByRole("textbox", { name: "搜索会话", exact: true })
  const rows = sidebar.locator("[data-sidebar-session]")
  const draft = page.locator("#lotus-message-input")
  await expect(rows).toHaveCount(4)
  await draft.fill("保留尚未发送的草稿")

  const query = "找不到这条会话"
  await input.fill(query)
  await expect(rows).toHaveCount(0)
  const empty = sidebar.getByRole("status").filter({ hasText: `未找到与“${query}”匹配的会话。` })
  await expect(empty).toBeVisible()
  await expect(sidebar.getByRole("region", { name: "匹配的消息" })).toHaveCount(0)
  const screenshot = testInfo.outputPath("desktop-sidebar-empty.png")
  await page.screenshot({ path: screenshot, animations: "disabled" })
  await testInfo.attach("desktop-sidebar-empty", { path: screenshot, contentType: "image/png" })

  // Some browsers send Escape as an ordinary key while the IME owns the input.
  await input.dispatchEvent("compositionstart")
  await input.press("Escape")
  await expect(input).toHaveValue(query)
  await input.dispatchEvent("compositionend")
  await page.keyboard.press("Control+k")
  const command = page.getByRole("dialog", { name: "搜索会话或操作…", exact: true })
  await expect(command.getByRole("combobox")).toBeFocused()
  await command.getByRole("combobox").press("Escape")
  await expect(command).toBeHidden()
  await expect(input).toBeFocused()
  await expect(input).toHaveValue(query)

  await input.press("Escape")
  await expect(input).toHaveValue("")
  await expect(input).toBeFocused()
  await expect(rows).toHaveCount(4)

  await sidebar.getByRole("button", { name: "切换为项目视图" }).click()
  const project = sidebar.locator(`[data-sidebar-project="${projectId}"]`)
  await expect(project).toBeVisible()
  await input.fill("运维")
  await expect(project.locator("[data-sidebar-session]")).toHaveCount(1)
  await expect(sidebar.getByRole("button", { name: "清空搜索", exact: true })).toHaveCount(0)
  await sidebar.getByRole("button", { name: "清除", exact: true }).click()
  await expect(input).toBeFocused()
  await input.fill(query)
  await expect(project).toHaveCount(0)
  await expect(empty).toBeVisible()
  await sidebar.getByRole("button", { name: "清空搜索", exact: true }).click()
  await expect(input).toHaveValue("")
  await expect(input).toBeFocused()
  await expect(project.locator("[data-sidebar-session]")).toHaveCount(4)
  await expectComposerText(draft, "保留尚未发送的草稿")
  expect(observed.apiUrls.some((url) => new URL(url).pathname === searchPath)).toBe(false)
  expect(observed.pageErrors).toEqual([])
})

test("sidebar search keeps title filtering immediate and focuses a message in earlier history", async ({ page, baseURL }, testInfo) => {
  const entryUrl = new URL("/", baseURL).href
  await page.addInitScript((initial) => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", "en-US")
    localStorage.setItem("lotus_next_last_session", initial)
  }, recentId)
  const observed = await installArtifactRuntime(page, {
    ...standaloneScenario, entryUrl, origin: new URL(entryUrl).origin,
  }, [], { sessionId: recentId, bootstrapCapabilities: ["sessions.content_search.v1"], serveStaticFromLocalServer: true })

  const recent = session(recentId, "Operations log", 0)
  // The result is absent from the first Session list and two pages before the latest messages.
  const history = Array.from({ length: 204 }, (_, index): HistoryResponse["messages"][number] => ({
    id: `chat-${index}`, role: "user", content: `Other note ${index}`, created_at: createdAt,
  }))
  history.splice(1, 2, {
    id: messageId, role: "assistant", content: needle, created_at: createdAt,
    tool_calls: [{ id: "internal-summary", type: "function", function: { name: "session_history", arguments: "{}" } }],
  }, {
    id: "lookup-output", role: "tool", content: "Internal lookup output", created_at: createdAt,
    tool_call_id: "internal-summary", tool_success: true,
  })
  const target = session(targetId, "Planning transcript", history.length)
  const oldSearch = Promise.withResolvers<void>()
  const oldStarted = Promise.withResolvers<void>()
  const emptySearch = Promise.withResolvers<void>()
  const emptyStarted = Promise.withResolvers<void>()
  const firstHistory = Promise.withResolvers<void>()
  const firstHistoryStarted = Promise.withResolvers<void>()
  const earlierPage = Promise.withResolvers<void>()
  const earlierPageStarted = Promise.withResolvers<void>()
  const pages: string[] = []
  const cancelled: string[] = []
  const requests: string[] = []

  page.on("requestfailed", (request) => {
    if (new URL(request.url()).pathname === searchPath && request.failure()?.errorText === "net::ERR_ABORTED") {
      cancelled.push(request.postDataJSON().query)
    }
  })
  await page.route(`**${searchPath}`, async (route) => {
    const { query } = route.request().postDataJSON()
    expect(route.request().method()).toBe("POST")
    requests.push(query)
    if (query === titleQuery) {
      oldStarted.resolve()
      await oldSearch.promise
      return route.fulfill({ json: { matches: [{ session_id: recentId, message_id: "stale",
        session_title: recent.title, content_preview: "Obsolete reply" }], limit: 20 } }).catch(() => undefined)
    }
    if (query === "denied") return route.fulfill({ status: 403, json: { error: "Fixture denied search" } })
    if (query === "no matches") {
      emptyStarted.resolve()
      await emptySearch.promise
    }
    return route.fulfill({ json: {
      matches: query === needle ? [{ session_id: targetId, message_id: messageId,
        session_title: target.title, content_preview: needle }] : [],
      limit: 20,
    } })
  })
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url())
    if (route.request().method() !== "GET") return route.fallback()
    if (url.pathname === "/api/v1/sessions") {
      const listed = url.searchParams.get("kind") === "root" ? [recent] : []
      return route.fulfill({ json: { sessions: listed, total: listed.length, limit: 200, offset: 0 } })
    }
    if (url.pathname === `/api/v1/sessions/${targetId}`) {
      return route.fulfill({ json: { session: target }, headers: { ETag: '"1"' } })
    }
    if (url.pathname === `/api/v1/task/${targetId}`) {
      return route.fulfill({ json: { session_id: targetId, items: [] } })
    }
    if (url.pathname !== `/api/v1/history/${targetId}`) return route.fallback()
    const before = url.searchParams.get("before_message_id")
    if (before) {
      pages.push(before)
      if (pages.length === 1) {
        earlierPageStarted.resolve()
        await earlierPage.promise
      }
    } else {
      firstHistoryStarted.resolve()
      await firstHistory.promise
    }
    const end = before ? Number(before.split("/")[1]) : history.length
    const start = Math.max(end - 100, 0)
    return route.fulfill({ json: {
      session_id: targetId, messages: history.slice(start, end),
      history_start_index: start, total_message_count: history.length, is_delta: false,
      next_before_message_id: start ? cursorAt(start) : null,
    } })
  })

  const input = page.getByPlaceholder("Search sessions")
  const results = page.getByRole("region", { name: "Message matches" })
  const noSessions = page.getByRole("status").filter({ hasText: /^No conversations match / })
  const targetRow = page.locator(`[data-message-row="${messageId}_text"]`)
  const locating = page.getByRole("status").filter({ hasText: /^Locating message…$/ })
  const phone = (page.viewportSize()?.width ?? 0) < 768
  const openSidebar = async () => {
    if (phone) await page.getByRole("button", { name: "Menu", exact: true }).click()
    await expect(input).toBeVisible()
  }

  try {
    await page.goto(entryUrl)
    await openSidebar()
    await expect(page.locator(`[data-sidebar-session="${recentId}"]`)).toBeVisible()
    await input.fill(titleQuery)
    await oldStarted.promise
    await expect(page.locator(`[data-sidebar-session="${recentId}"]`)).toBeVisible()
    await expect(results.getByRole("status")).toHaveText("Searching messages…")
    await input.fill(needle)
    await expect(results.getByRole("button", { name: `${target.title} ${needle}`, exact: true })).toBeVisible()
    await expect(noSessions).toHaveCount(0)
    await expect.poll(() => cancelled).toEqual([titleQuery])
    oldSearch.resolve()
    await expect(results.getByText("Obsolete reply")).toHaveCount(0)
    await testInfo.attach("sidebar-message-search", { body: await page.screenshot(), contentType: "image/png" })

    await results.getByRole("button", { name: `${target.title} ${needle}`, exact: true }).click()
    await firstHistoryStarted.promise
    expect(pages).toEqual([])
    await expect(targetRow).toHaveCount(0)
    firstHistory.resolve()
    await earlierPageStarted.promise
    await expect(locating).toBeInViewport()
    await expect(page.locator("#lotus-message-input")).not.toBeFocused()
    await expect(targetRow).toHaveCount(0)
    if (!phone) await testInfo.attach("locating-history-message", { body: await page.screenshot(), contentType: "image/png" })
    earlierPage.resolve()
    await expect(targetRow).toBeFocused()
    await expect(targetRow).toBeInViewport()
    await expect(targetRow).toHaveText(needle)
    await expect(locating).toHaveCount(0)
    expect(pages).toEqual([cursorAt(104), cursorAt(4)])

    await openSidebar()
    if (!phone) await page.getByRole("button", { name: "Switch to project view" }).click()
    await input.fill("no matches")
    await expect(noSessions).toHaveCount(0)
    await emptyStarted.promise
    await expect(results.getByRole("status")).toHaveText("Searching messages…")
    await expect(noSessions).toHaveCount(0)
    emptySearch.resolve()
    await expect(results.getByRole("status")).toHaveText("No matching messages.")
    if (!phone) await expect(noSessions).toHaveText("No conversations match “no matches”.")
    await input.fill("denied")
    await expect(results.getByRole("status")).toHaveText("Message search is unavailable.")
    if (phone) {
      await input.fill("")
    } else {
      await expect(noSessions).toHaveText("No conversations match “denied”.")
      await input.press("Escape")
      await expect(input).toBeFocused()
      await expect(input).toHaveValue("")
    }
    await expect(results).toHaveCount(0)
    await expect(noSessions).toHaveCount(0)
    expect(requests.slice(0, 2)).toEqual([titleQuery, needle])
    expect(requests.slice(-2)).toEqual(["no matches", "denied"])
    expect(observed.pageErrors).toEqual([])
  } finally {
    oldSearch.resolve()
    emptySearch.resolve()
    firstHistory.resolve()
    earlierPage.resolve()
  }
})

test("message search retries a failed download without interrupting title search or the draft", async ({ page, baseURL }, info) => {
  const entryUrl = new URL("/", baseURL).href
  const asset = await artifactFileForSource("src/solid/shell/SessionContentSearch.tsx")
  const downloads: string[] = []
  const queries: string[] = []
  const retry = Promise.withResolvers<void>()
  let navigations = 0
  page.on("framenavigated", frame => { if (frame === page.mainFrame()) navigations++ })
  await page.addInitScript((initial) => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", "en-US")
    localStorage.setItem("lotus_next_last_session", initial)
  }, recentId)
  const observed = await installArtifactRuntime(page, {
    ...standaloneScenario, entryUrl, origin: new URL(entryUrl).origin,
  }, [], { sessionId: recentId, bootstrapCapabilities: ["sessions.content_search.v1"], serveStaticFromLocalServer: true })
  await page.route(url => url.pathname === "/" + asset, async route => {
    downloads.push(new URL(route.request().url()).search)
    if (downloads.length === 1) return route.abort("failed")
    await retry.promise
    return route.fallback()
  })
  await page.route(`**${searchPath}`, route => {
    queries.push(route.request().postDataJSON().query)
    return route.fulfill({ json: { matches: [], limit: 20 } })
  })

  await page.goto(entryUrl)
  const draft = page.locator("#lotus-message-input")
  await draft.fill("Keep my draft")
  if ((page.viewportSize()?.width ?? 0) < 768) await page.getByRole("button", { name: "Menu", exact: true }).click()
  const input = page.getByPlaceholder("Search sessions")
  const row = page.locator(`[data-sidebar-session="${recentId}"]`)
  await expect(row).toBeVisible()
  await input.fill("   ")
  expect(downloads).toEqual([])
  try {
    await input.fill("All-surface")
    await expect(page.getByText("Message search is unavailable.", { exact: true })).toBeVisible()
    await expect(row).toBeVisible()
    const button = page.getByRole("button", { name: "Retry", exact: true })
    await info.attach("message-search-retry", { body: await page.screenshot(), contentType: "image/png" })
    await button.click()
    await expect(page.getByText("Searching messages…", { exact: true })).toBeVisible()
    await input.fill("unmatched")
    await expect(row).toBeHidden()
    await input.fill("acceptance")
    await expect(row).toBeVisible()
    expect(queries).toEqual([])
  } finally {
    retry.resolve()
  }
  await expect(page.getByText("No matching messages.", { exact: true })).toBeVisible()
  expect(queries).toEqual(["acceptance"])
  expect(downloads).toEqual(["", "?message-search-retry=1"])
  await expectComposerText(draft, "Keep my draft")
  expect(navigations).toBe(1)
  expect(observed.pageErrors).toEqual([])
})

test("broad title search bounds mounted rows across dates and resets on input", async ({ page, baseURL }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium", "Desktop Recent with 5,000 indexed roots")
  const entryUrl = new URL("/", baseURL).href
  await page.addInitScript((initial) => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", "en-US")
    localStorage.setItem("lotus_next_last_session", initial)
    localStorage.setItem("lotus.sidebar.grouping-mode.v1", "recent")
  }, recentId)
  const observed = await installArtifactRuntime(page, {
    ...standaloneScenario, entryUrl, origin: new URL(entryUrl).origin,
  }, [], { sessionId: recentId, bootstrapCapabilities: ["sessions.content_search.v1"], serveStaticFromLocalServer: true })

  const broad = "Synthetic session"
  const narrow = `${broad} 4997`
  const roots = [session(recentId, "Operations log", 0), session(targetId, "Planning", 0),
    ...Array.from({ length: 4998 }, (_, index) => {
      const date = new Date(Date.parse(createdAt) - (index + 1) * 3_600_000).toISOString()
      return { ...session(`s-${index}`, `${broad} ${index}`, 0), created_at: date, updated_at: date }
    })]
  await page.route("**/api/v1/sessions?*", async route => {
    const params = new URL(route.request().url()).searchParams
    const offset = Number(params.get("offset"))
    const limit = Math.min(1000, Number(params.get("limit") || 1000))
    const list = params.get("kind") === "root" ? roots : []
    return route.fulfill({ json: { sessions: list.slice(offset, offset + limit), offset, limit, total: list.length,
      next_offset: offset + limit < list.length ? offset + limit : null } })
  })
  await page.route(`**${searchPath}`, route => route.fulfill({ json: {
    matches: route.request().postDataJSON().query === "Synthetic" ? [{
      session_id: recentId, message_id: messageId, session_title: "Operations log", content_preview: "Synthetic note",
    }] : [],
    limit: 20,
  } }))
  await page.goto(entryUrl)
  const input = page.getByPlaceholder("Search sessions")
  const rows = page.locator("#sidebar-navigation [data-sidebar-session]")
  await input.fill(narrow)
  await expect(rows.filter({ hasText: narrow })).toBeVisible({ timeout: 30_000 })
  const cdp = await page.context().newCDPSession(page)
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 })
  const samples = await input.evaluate(async (el: HTMLInputElement, queries) => {
    const results = []
    for (const query of queries) {
      el.value = query
      const start = performance.now()
      el.dispatchEvent(new Event("input", { bubbles: true }))
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
      const ms = Math.round(performance.now() - start)
      const mounted = document.querySelectorAll("#sidebar-navigation [data-sidebar-session]")
      results.push({ query, ms, count: mounted.length, first: mounted[0]?.textContent })
    }
    return results
  }, [broad, narrow, broad])
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 })
  await testInfo.attach("Recent title search at 4x CPU slowdown", {
    body: Buffer.from(JSON.stringify(samples)), contentType: "application/json",
  })
  expect(samples.map(sample => sample.count)).toEqual([50, 1, 50])
  for (const sample of samples) expect(sample.first).toContain(sample.query)
  await expect(input).toBeFocused()
  const more = page.getByRole("button", { name: "Show more results" })
  await more.press("Enter")
  await expect(rows).toHaveCount(100)
  await expect(rows.nth(50).locator("button").first()).toBeFocused()
  await input.fill(narrow)
  await expect(rows).toHaveCount(1)
  await expect(more).toHaveCount(0)
  await input.fill(broad)
  await expect(rows).toHaveCount(50)
  await input.fill("Synthetic")
  await expect(page.getByRole("region", { name: "Message matches" })).toContainText("Synthetic note")
  await expect(rows).toHaveCount(50)
  expect(observed.pageErrors).toEqual([])
})
