import { expect, test } from "@playwright/test"
import type { HistoryResponse } from "../../src/services/chat/AgentService"
import { installArtifactRuntime, standaloneScenario } from "../support/artifactRuntime.js"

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
    await input.fill("no matches")
    await expect(results.getByRole("status")).toHaveText("No matching messages.")
    await input.fill("denied")
    await expect(results.getByRole("status")).toHaveText("Message search is unavailable.")
    await input.fill("")
    await expect(results).toHaveCount(0)
    expect(requests.slice(0, 2)).toEqual([titleQuery, needle])
    expect(requests.slice(-2)).toEqual(["no matches", "denied"])
    expect(observed.pageErrors).toEqual([])
  } finally {
    oldSearch.resolve()
    firstHistory.resolve()
    earlierPage.resolve()
  }
})
