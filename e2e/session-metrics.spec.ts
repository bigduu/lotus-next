import { expect, test, type Page } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"

const sessionId = "all-surface-session"
const otherId = "unused-session"
const createdAt = "2026-11-01T00:00:00Z"

async function openSessionMetrics(page: Page) {
  const launcher = page.getByRole("button", { name: "打开侧边面板", exact: true })
  const workbench = page.locator("#right-workbench")
  await expect(launcher.or(workbench).filter({ visible: true }).first()).toBeVisible()
  if (!await workbench.isVisible()) await launcher.click()
  await expect(workbench).toBeVisible()
  const inspectorTab = workbench.getByRole("tab", { name: "检查器", exact: true })
  const entry = workbench.getByRole("button", { name: /检查器.*查看当前会话/ })
  await expect(inspectorTab.or(entry).first()).toBeVisible()
  if (await inspectorTab.isVisible()) await inspectorTab.click()
  else await entry.click()
  const usage = workbench.locator("[data-session-metrics]")
  await usage.getByText("会话累计用量", { exact: true }).click()
  return usage
}

test("Inspector reads cumulative usage for the selected session across reloads", async ({ page }, testInfo) => {
  await page.addInitScript((id) => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_next_last_session", id)
    localStorage.setItem("lotus_ui_locale_v1", "zh-CN")
  }, sessionId)
  const observation = await installArtifactRuntime(page, standaloneScenario)
  const session = {
    id: sessionId, title: "All-surface acceptance", root_session_id: sessionId, kind: "root",
    model: "fixture-model", model_ref: { provider: "fixture-provider", model: "fixture-model" },
    created_at: createdAt, updated_at: createdAt, last_activity_at: createdAt, message_count: 0,
    is_running: false, last_run_status: "completed", permission_mode: "default",
    token_usage: { system_tokens: 3, summary_tokens: 2, window_tokens: 14, total_tokens: 19, max_context_tokens: 100,
      budget_limit: 100, truncation_occurred: false, segments_removed: 0 },
  }
  const other = { ...session, id: otherId, root_session_id: otherId, title: "A session without usage" }
  await page.route("**/api/v1/sessions?*", (route) => route.fulfill({
    json: { sessions: [session, other], total: 2, limit: 200, offset: 0 },
  }))
  for (const entry of [session, other]) {
    await page.route(`**/api/v1/sessions/${entry.id}`, (route) => route.fulfill({ json: { session: entry } }))
    await page.route(`**/api/v1/history/${entry.id}`, (route) => route.fulfill({ json: { session_id: entry.id, messages: [] } }))
    await page.route(`**/api/v1/task/${entry.id}`, (route) => route.fulfill({ json: { session_id: entry.id, items: [] } }))
    await page.route(`**/api/v1/respond/${entry.id}/pending`, (route) => route.fulfill({ json: { has_pending_question: false } }))
  }
  const requested: string[] = []
  await page.route("**/api/v1/metrics/sessions/*", (route) => {
    const id = new URL(route.request().url()).pathname.split("/").at(-1)!
    requested.push(id)
    if (id === otherId) return route.fulfill({ status: 404, json: { error: "Metrics not found" } })
    return route.fulfill({ json: {
      session: {
        session_id: id, model: "fixture-model", started_at: createdAt, completed_at: "2026-11-01T01:00:10Z",
        status: "completed", message_count: 6, total_rounds: 3, duration_ms: 3_610_000,
        total_token_usage: { prompt_tokens: 840, completion_tokens: 394, total_tokens: 1234 },
        tool_call_count: 2, tool_breakdown: { Read: 2 },
      },
      prefix_cache_usage: { input_tokens: 1000, cache_read_input_tokens: 100, measured_calls: 2 },
      rounds: [
        { started_at: createdAt, completed_at: "2026-11-01T00:00:30Z" },
        { started_at: "2026-11-01T00:00:05Z", completed_at: "2026-11-01T00:00:15Z" },
        { started_at: "2026-11-01T01:00:00Z", completed_at: "2026-11-01T01:00:10Z" },
      ],
    } })
  })

  await page.goto(standaloneScenario.entryUrl)
  await expect(page.getByRole("heading", { name: session.title, exact: true })).toBeVisible()
  expect(requested).toEqual([])
  const usage = await openSessionMetrics(page)
  await expect(usage.locator(".usage-summary").getByText("1,234", { exact: true })).toBeVisible()
  await expect(usage.locator(".usage-summary").getByText("840", { exact: true })).toBeVisible()
  await expect(usage.locator(".usage-summary").getByText("394", { exact: true })).toBeVisible()
  await expect(usage.locator(".usage-split")).toBeVisible()
  await expect(usage.getByText("10%", { exact: true })).toBeHidden()
  await usage.getByText("精确用量与执行明细").click()
  await expect(usage.locator(".usage-exact").getByText("1,234", { exact: true })).toBeVisible()
  await expect(usage.getByText("10%", { exact: true })).toBeVisible()
  await expect(usage.getByText("40s", { exact: true })).toBeVisible()
  await expect(usage.getByText("3", { exact: true })).toBeVisible()
  await expect(usage.getByText("2", { exact: true })).toBeVisible()
  await expect(usage.getByText("19", { exact: true })).toHaveCount(0)
  await testInfo.attach("Cumulative session usage", { body: await usage.screenshot({ animations: "disabled" }), contentType: "image/png" })

  await page.reload()
  const reopened = await openSessionMetrics(page)
  await expect(reopened.locator(".usage-summary").getByText("1,234", { exact: true })).toBeVisible()
  await reopened.getByText("精确用量与执行明细").click()
  await expect(reopened.getByText("10%", { exact: true })).toBeVisible()
  expect(requested).toEqual([sessionId, sessionId])

  if (testInfo.project.name === "desktop-chromium") {
    await page.getByRole("button", { name: other.title, exact: true }).click()
    await expect(page.getByRole("heading", { name: other.title, exact: true })).toBeVisible()
    const empty = await openSessionMetrics(page)
    await expect(empty.getByText("这个会话还没有用量记录。")).toBeVisible()
    await expect(empty.getByText("1,234", { exact: true })).toHaveCount(0)
    expect(requested).toEqual([sessionId, sessionId, otherId])
  }
  expect(observation.pageErrors).toEqual([])
})
