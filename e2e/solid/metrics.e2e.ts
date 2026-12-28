import { expect, test, type Locator } from "@playwright/test"
import type {
  ForwardEndpointMetrics,
  ForwardRequestMetrics,
  MemoryTimelinePoint,
  MetricsUsageBreakdownResponse,
  ModelMetrics,
  SessionMetrics,
  UnifiedSummary,
  UnifiedTimelinePoint,
} from "../../src/services/metrics/types"
import { installArtifactRuntime, standaloneScenario } from "../support/artifactRuntime.js"

test.use({ timezoneId: "UTC" })

function addDays(date: string, days: number) {
  const result = new Date(date + "T00:00:00Z")
  result.setUTCDate(result.getUTCDate() + days)
  return result.toISOString().slice(0, 10)
}

const date = "2026-11-10"
const at = date + "T10:00:00Z"
const tokens = { prompt_tokens: 150, completion_tokens: 70, total_tokens: 220 }

function responses(range: string) {
  const title = `fixture-${range}`
  return {
    "v2/summary": {
      chat: {
        total_sessions: 3, total_tokens: tokens, total_tool_calls: 7, active_sessions: 1,
        total_tokens_saved: 22, total_compression_events: 2, completed_sessions: 2,
        sync_mismatch_breakdown: { message_count_mismatch: 2, custom_fixture_reason: 1 },
      },
      forward: { total_requests: 6, successful_requests: 5, failed_requests: 1, total_tokens: tokens },
      combined: { total_requests: 9, total_tokens: 440, total_success: 7, total_errors: 2, success_rate: 77.8 },
      memory: { total_memories: 5, stale_candidate_count: 1, project_count: 1, by_scope: {}, by_type: {}, by_status: {} },
    } satisfies UnifiedSummary,
    "v2/timeline": [
      { date, chat_tokens: 100, forward_tokens: 50, chat_sessions: 2, forward_requests: 3, total_tokens: 150 },
      { date: addDays(date, 1), chat_tokens: 120, forward_tokens: 170, chat_sessions: 1, forward_requests: 3, total_tokens: 290 },
    ] satisfies UnifiedTimelinePoint[],
    "by-model": Array.from({ length: 10 }, (_, index): ModelMetrics => ({
      model: `${title}-model-${index}`, tokens: { ...tokens, total_tokens: tokens.total_tokens - index },
      sessions: 1, rounds: 2, tool_calls: 3,
    })),
    "usage-breakdown": {
      total_sessions: 3, total_tool_calls: 7, core_tool_calls: 3, skill_load_calls: 2, mcp_calls: 2,
      unique_skills: 1, unique_mcp_servers: 1, unique_mcp_tools: 1,
      sessions_with_skill_loads: 1, sessions_with_mcp_calls: 1, top_core_tools: [{ name: `${title}-tool`, count: 3 }],
      top_skills: [{ skill_id: "fixture-skill", count: 2 }], top_mcp_servers: [],
      top_mcp_tools: [{ alias: "fixture-mcp-query", server_id: "fixture-server", tool_name: "fixture-query", count: 2 }],
    } satisfies MetricsUsageBreakdownResponse,
    sessions: [{
      session_id: "00000000-session-id", model: "fixture-session-model", status: "awaiting_response",
      started_at: at, total_rounds: 2, total_token_usage: tokens, tool_call_count: 3,
      tool_breakdown: {}, message_count: 2, duration_ms: 62_000,
    }] satisfies SessionMetrics[],
    "forward/by-endpoint": [{
      endpoint: "chat.completions", requests: 6, successful: 5, failed: 1, tokens, avg_duration_ms: 30_000,
    }] satisfies ForwardEndpointMetrics[],
    "forward/requests": [{
      forward_id: "11111111-forward-id", endpoint: "chat.completions", model: "fixture-forward-model", is_stream: true,
      started_at: at, status: "error", status_code: 429, error: "Synthetic request failure", duration_ms: 2400,
    }] satisfies ForwardRequestMetrics[],
    "memory/timeline": [{
      label: date, period_start: date, period_end: date, total_memories: 5, created_memories: 3, updated_memories: 1,
    }] satisfies MemoryTimelinePoint[],
  }
}

function emptyResponses() {
  const zeroTokens = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 }
  return {
    "v2/summary": {
      chat: { total_sessions: 0, total_tokens: zeroTokens, total_tool_calls: 0, active_sessions: 0 },
      forward: { total_requests: 0, successful_requests: 0, failed_requests: 0, total_tokens: zeroTokens },
      combined: { total_requests: 0, total_tokens: 0, total_success: 0, total_errors: 0, success_rate: 0 },
      memory: { total_memories: 0, stale_candidate_count: 0, project_count: 0, by_scope: {}, by_type: {}, by_status: {} },
    } satisfies UnifiedSummary,
    "v2/timeline": [],
    "by-model": [],
    "usage-breakdown": {
      total_sessions: 0, total_tool_calls: 0, core_tool_calls: 0, skill_load_calls: 0, mcp_calls: 0,
      unique_skills: 0, unique_mcp_servers: 0, unique_mcp_tools: 0,
      sessions_with_skill_loads: 0, sessions_with_mcp_calls: 0,
      top_core_tools: [], top_skills: [], top_mcp_servers: [], top_mcp_tools: [],
    } satisfies MetricsUsageBreakdownResponse,
    sessions: [],
    "forward/by-endpoint": [],
    "forward/requests": [],
    "memory/timeline": [],
  }
}

test("Solid Metrics uses the selected dates, keeps recent table bounds and ignores superseded reads", async ({ page, baseURL, isMobile }) => {
  const entryUrl = new URL("/", baseURL).href
  await page.clock.setFixedTime(new Date("2026-11-16T12:00:00Z"))
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", "en-US")
  })
  const observed = await installArtifactRuntime(page, {
    ...standaloneScenario, origin: new URL(entryUrl).origin, entryUrl,
  }, [], { serveStaticFromLocalServer: true })

  const requests: { path: string; params: Record<string, string> }[] = []
  let denyUsage = false
  const stale = Promise.withResolvers<void>()
  await page.route("**/api/v1/metrics/**", async (route) => {
    const url = new URL(route.request().url())
    const path = url.pathname.slice("/api/v1/metrics/".length)
    if (path === "summary") return route.fallback()
    expect(route.request().method()).toBe("GET")
    const params = Object.fromEntries(url.searchParams)
    requests.push({ path, params })
    const { start_date: start, end_date: end } = params
    const range = !start ? "trend" : start === end ? (start === date ? "day" : "stale")
      : start === addDays(end, -29) ? "month" : start === date && end === addDays(date, 4) ? "custom" : "initial"
    if (range === "stale" && path === "v2/summary") await stale.promise
    if (range === "month" && path === "usage-breakdown" && denyUsage) {
      return route.fulfill({ status: 403, json: { message: "Synthetic usage forbidden" } })
    }
    const data = responses(range)
    if (params.model) data.sessions[0].model = params.model
    expect(Object.hasOwn(data, path)).toBe(true)
    return route.fulfill({ json: data[path as keyof typeof data] })
  })

  try {
    await page.goto(entryUrl)
    if (isMobile) await page.getByRole("button", { name: "Menu", exact: true }).click()
    await page.getByRole("button", { name: "System Settings", exact: true }).click()
    const settings = page.locator('[data-slot="settings-page"]')
    if (isMobile) await settings.getByRole("combobox", { name: "System Settings", exact: true }).selectOption("metrics")
    else await settings.getByRole("button", { name: "Metrics", exact: true }).click()

    const metrics = settings.getByRole("region", { name: "Metrics", exact: true })
    const dialog = page.getByRole("dialog")
    const start = dialog.getByLabel("Start date", { exact: true })
    const end = dialog.getByLabel("End date", { exact: true })
    const selectedEnd = "2026-11-16"
    const selectedStart = addDays(selectedEnd, -6)
    const region = (name: string) => metrics.getByRole("region", { name, exact: true })
    const button = (name: string) => metrics.getByRole("button", { name, exact: true })
    await button("Custom dates").click()
    await expect(start).toHaveValue(selectedStart)
    await expect(end).toHaveValue(selectedEnd)
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click()
    await expect(metrics.getByText("fixture-initial-model-0", { exact: false })).toBeVisible()
    const dated = { start_date: selectedStart, end_date: selectedEnd }
    expect(requests).toHaveLength(8)
    expect(requests).toEqual(expect.arrayContaining([
      { path: "v2/summary", params: dated },
      { path: "v2/timeline", params: { days: "7", end_date: selectedEnd } },
      { path: "by-model", params: dated },
      { path: "usage-breakdown", params: dated },
      { path: "sessions", params: { ...dated, limit: "20" } },
      { path: "forward/by-endpoint", params: dated },
      { path: "forward/requests", params: { ...dated, limit: "50" } },
      { path: "memory/timeline", params: { days: "7", end_date: selectedEnd } },
    ]))
    const models = region("Model distribution (by tokens)")
    await expect(models.getByRole("button")).toHaveCount(10)
    await expect(models).toContainText("fixture-initial-model-9")
    const sessions = region("Recent sessions (up to 20)")
    await expect(sessions.getByRole("row").last()).toContainText("Awaiting response")
    await button("Forward").click()
    const forwards = region("Recent Forward requests (up to 50)")
    await forwards.getByRole("button", { name: "Issues only" }).click()
    await forwards.getByRole("button", { name: /View details/ }).click()
    await expect(dialog).toContainText("Synthetic request failure")
    await expect(dialog).toContainText("429")
    await page.keyboard.press("Escape")
    await expect(dialog).toBeHidden()

    const trend = region("Daily usage")
    const firstDay = trend.getByRole("button", { name: date + " · Tokens 150 · Sessions 100 · Forward 50" })
    await firstDay.focus()
    await firstDay.press("ArrowRight")
    await expect(trend.getByRole("tooltip")).toContainText(addDays(date, 1))
    await trend.getByRole("button", { name: "Table", exact: true }).click()
    const cells = trend.getByRole("row").nth(1).getByRole("cell")
    await expect(cells).toHaveText([date, "100", "50", "150"])
    await trend.getByRole("button", { name: "Requests", exact: true }).click()
    await expect(cells).toHaveText([date, "2", "3", "5"])
    await trend.getByRole("button", { name: "Chart", exact: true }).click()

    await region("Overview").getByRole("button", { name: /Success Rate/ }).click()
    await expect(dialog).toContainText("Completed sessions")
    await expect(dialog).toContainText("Recent issues")
    await dialog.getByRole("button", { name: /chat.completions/ }).click()
    await expect(dialog).toContainText("Synthetic request failure")
    await page.keyboard.press("Escape")
    await expect(dialog).toBeHidden()
    await button("Forward requests").click()
    const endpoints = region("Forward endpoint distribution (by requests)")
    await expect(endpoints).toContainText("chat.completions")
    await expect(endpoints).toContainText("83.3%")
    await expect(endpoints).toContainText("220 Tokens")
    await expect(forwards).toContainText("fixture-forward-model")
    await button("Memory & compression").click()
    await expect(region("Memory & compression")).toContainText("Compression events 2")
    await expect(region("Memory & compression")).toContainText("11 tokens saved per compression")
    await expect(region("Sync mismatch distribution (by reason)")).toContainText("Message count")
    await expect(region("Sync mismatch distribution (by reason)")).toContainText("Custom Fixture Reason")
    const memoryTrend = region("Memory trend")
    await expect(memoryTrend.getByRole("img", { name: "Memory trend chart", exact: true })).toBeVisible()
    await memoryTrend.getByRole("button", { name: "Table", exact: true }).click()
    await expect(memoryTrend.getByRole("row").nth(1).getByRole("cell")).toHaveText([date, "5", "3", "1"])
    await button("Overview").click()
    await button("Today").click()
    await expect.poll(() => requests.filter(({ path, params }) =>
      path === "v2/summary" && params.start_date === params.end_date).length).toBe(1)
    denyUsage = true
    await button("30 days").click()
    await expect(metrics.getByText("fixture-month-model-0", { exact: false })).toBeVisible()
    await expect(metrics.getByRole("alert")).toContainText("Synthetic usage forbidden")
    await expect(models).not.toContainText("Showing previously loaded data")
    await button("Tools & skills").click()
    await expect(region("Usage breakdown")).toContainText("fixture-initial-tool")
    await expect(region("Usage breakdown")).toContainText("Showing previously loaded data")
    await button("Overview").click()

    const late = page.waitForResponse((response) => {
      const request = new URL(response.url())
      return request.pathname.endsWith("/v2/summary") && request.searchParams.get("start_date") === selectedEnd
    })
    stale.resolve()
    await (await late).finished()
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    await expect(metrics.getByText("fixture-stale-model-0", { exact: false })).toHaveCount(0)
    await expect(metrics.getByRole("alert")).toContainText("Synthetic usage forbidden")

    denyUsage = false
    await button("Retry").click()
    await expect(metrics.getByRole("alert")).toHaveCount(0)
    await button("Tools & skills").click()
    await expect(region("Usage breakdown")).toContainText("fixture-month-tool")
    await expect(region("Tool calls by model")).toContainText("fixture-month-model-0")
    await expect(region("Tool call breakdown").getByRole("row").nth(1)).toContainText("42.9%")
    await expect(region("Usage breakdown")).not.toContainText("Showing previously loaded data")

    await button("Overview").click()
    await button("Custom dates").click()
    const apply = dialog.getByRole("button", { name: "Apply", exact: true })
    await start.fill(addDays(selectedEnd, 1))
    await expect(apply).toBeDisabled()
    await start.fill(date)
    await end.fill(addDays(date, 4))
    await apply.click()
    await expect(models).toContainText("fixture-custom-model-0")
    await expect.poll(() => requests.some(({ path, params }) =>
      path === "memory/timeline" && params.days === "5" && params.end_date === addDays(date, 4))).toBe(true)

    await trend.getByRole("button", { name: "Table", exact: true }).click()
    await trend.getByRole("button", { name: date, exact: true }).click()
    await expect(models).toContainText("fixture-day-model-0")
    const dayRange = { start_date: date, end_date: date }
    expect(requests).toEqual(expect.arrayContaining([
      { path: "by-model", params: dayRange },
      { path: "sessions", params: { ...dayRange, limit: "20" } },
      { path: "forward/requests", params: { ...dayRange, limit: "50" } },
    ]))
    const model = "fixture-day-model-0"
    await models.getByRole("button", { name: new RegExp(model) }).click()
    await expect(dialog).toContainText(model)
    await dialog.getByRole("button", { name: "View sessions" }).click()
    await expect(sessions.getByRole("row").last()).toContainText(model)
    expect(requests).toContainEqual({ path: "sessions", params: { ...dayRange, limit: "20", model } })
    await sessions.getByRole("button", { name: "Sessions", exact: true }).click()
    await expect(sessions).toContainText(model)
    await button("Clear model filter").click()
    await expect(sessions).toContainText("fixture-session-model")
    await button("Clear date filter").click()
    await expect(models).toContainText("fixture-custom-model-0")
    await button("How metrics are calculated").click()
    await expect(dialog).toContainText("only session tokens")
    await page.keyboard.press("Escape")
    await expect(dialog).toBeHidden()
    expect(observed.pageErrors).toEqual([])
  } finally {
    stale.resolve()
  }
})

const refreshCopy = [
  {
    locale: "en-US", menu: "Menu", settings: "System Settings", metrics: "Metrics", refresh: "Refresh",
    schedule: "Refreshes every 30 seconds while visible", updated: "Updated", tools: "Tools & skills",
    overview: "Overview", usage: "Usage breakdown", models: "Model distribution (by tokens)",
    unavailable: "Data unavailable", stale: "Showing previously loaded data",
    noData: "No data yet", noModels: "No model usage in this range", totalRequests: "Total requests",
  },
  {
    locale: "zh-CN", menu: "菜单", settings: "系统设置", metrics: "指标", refresh: "刷新",
    schedule: "面板可见时每 30 秒自动刷新", updated: "更新于", tools: "工具与技能",
    overview: "总览", usage: "用量构成", models: "模型分布(按 Tokens)",
    unavailable: "数据暂不可用", stale: "显示此前加载的数据",
    noData: "暂无数据", noModels: "此范围内暂无模型用量", totalRequests: "总请求",
  },
] as const

for (const copy of refreshCopy) {
  test(`Solid Metrics distinguishes unavailable, empty and stale data in ${copy.locale}`, async ({ page, baseURL, isMobile }, testInfo) => {
    const entryUrl = new URL("/", baseURL).href
    await page.clock.setFixedTime(new Date("2026-11-16T12:00:00Z"))
    await page.addInitScript((locale) => {
      localStorage.setItem("bodhi_onboarded_v1", "1")
      localStorage.setItem("lotus_ui_locale_v1", locale)
    }, copy.locale)
    const observed = await installArtifactRuntime(page, {
      ...standaloneScenario, origin: new URL(entryUrl).origin, entryUrl,
    }, [], { serveStaticFromLocalServer: true })

    type RefreshPhase = "outage" | "partial" | "empty" | "loaded" | "recovered"
    let phase: RefreshPhase = "outage"
    const requestedSections = new Set<string>()
    await page.route("**/api/v1/metrics/**", (route) => {
      const path = new URL(route.request().url()).pathname.slice("/api/v1/metrics/".length)
      if (path === "summary") return route.fallback()
      expect(route.request().method()).toBe("GET")
      requestedSections.add(path)
      if (phase === "outage" || (phase === "partial" && path === "usage-breakdown")) {
        return route.fulfill({ status: 503, json: { message: "Synthetic metrics outage" } })
      }
      const data = phase === "empty" ? emptyResponses() : responses(phase)
      expect(Object.hasOwn(data, path)).toBe(true)
      return route.fulfill({ json: phase === "partial" && path === "by-model" ? [] : data[path as keyof typeof data] })
    })

    await page.goto(entryUrl)
    if (isMobile) await page.getByRole("button", { name: copy.menu, exact: true }).click()
    await page.getByRole("button", { name: copy.settings, exact: true }).click()
    const settings = page.locator('[data-slot="settings-page"]')
    if (isMobile) await settings.getByRole("combobox", { name: copy.settings, exact: true }).selectOption("metrics")
    else await settings.getByRole("button", { name: copy.metrics, exact: true }).click()
    const metrics = settings.getByRole("region", { name: copy.metrics, exact: true })
    const refresh = metrics.getByRole("button", { name: copy.refresh, exact: true })
    await expect(refresh).toHaveAttribute("title", copy.schedule)
    const toolsTab = metrics.getByRole("button", { name: copy.tools, exact: true })
    const overviewTab = metrics.getByRole("button", { name: copy.overview, exact: true })
    const overview = metrics.getByRole("region", { name: copy.overview, exact: true })
    const usage = metrics.getByRole("region", { name: copy.usage, exact: true })
    const models = metrics.getByRole("region", { name: copy.models, exact: true })
    const alert = metrics.getByRole("alert")

    const capture = async (name: string, panel: Locator) => {
      await panel.scrollIntoViewIfNeeded()
      const path = testInfo.outputPath(`${name}.png`)
      await page.screenshot({ path, animations: "disabled" })
      await testInfo.attach(name, { path, contentType: "image/png" })
    }

    const loadAt = async (next: RefreshPhase, minute: number) => {
      await page.clock.setFixedTime(new Date(`2026-11-16T12:0${minute}:00Z`))
      phase = next
      requestedSections.clear()
      await refresh.click()
      await expect.poll(() => requestedSections.size).toBe(8)
      await expect(refresh).toBeEnabled()
    }

    await expect(alert).toContainText("Synthetic metrics outage")
    await expect(refresh).toBeEnabled()
    expect(requestedSections.size).toBe(8)
    await expect(refresh).not.toContainText(copy.updated)
    await expect(overview).toContainText(copy.unavailable)
    await expect(overview).not.toContainText(copy.noData)
    await capture("metrics-initial-refresh-failure", overview)

    await loadAt("partial", 1)
    await expect(alert).toContainText(copy.usage)
    await toolsTab.click()
    await expect(usage).toContainText(copy.unavailable)
    await overviewTab.click()
    await expect(overview).not.toContainText(copy.unavailable)
    await expect(models).toContainText(copy.noModels)
    await expect(refresh).toContainText(copy.updated)

    await loadAt("empty", 2)
    await expect(alert).toHaveCount(0)
    await expect(metrics.getByText(copy.unavailable, { exact: true })).toHaveCount(0)
    const requestsTile = overview.getByText(copy.totalRequests, { exact: true }).locator("..")
    await expect(requestsTile.getByText("0", { exact: true })).toBeVisible()
    await expect(models).toContainText(copy.noModels)

    await loadAt("loaded", 3)
    await expect(alert).toHaveCount(0)
    await toolsTab.click()
    await expect(usage).toContainText("fixture-loaded-tool")
    const lastSuccess = await refresh.innerText()

    await loadAt("outage", 4)
    await expect(alert).toContainText("Synthetic metrics outage")
    await expect(usage).toContainText(copy.stale)
    await expect(usage).toContainText("fixture-loaded-tool")
    await expect(refresh).toHaveText(lastSuccess)
    await capture("metrics-data-retained-after-refresh-failure", usage)

    await loadAt("recovered", 5)
    await expect(alert).toHaveCount(0)
    await expect(usage).toContainText("fixture-recovered-tool")
    await expect(usage).not.toContainText(copy.stale)
    await expect(refresh).not.toHaveText(lastSuccess)
    expect(observed.pageErrors).toEqual([])
  })
}
