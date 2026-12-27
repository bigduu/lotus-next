import { expect, test, type Page } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"

const sessionId = "all-surface-session"
const otherId = "unused-session"
const createdAt = "2026-11-01T00:00:00Z"

async function openInspector(page: Page) {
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
  const inspector = workbench.locator("[data-inspector]")
  await expect(inspector).toBeVisible()
  return inspector
}

async function openSessionMetrics(page: Page) {
  const workbench = await openInspector(page)
  const usage = workbench.locator("[data-session-metrics]")
  await expect(workbench.locator(".inspector-identity")).toHaveCSS("border-bottom-width", "1px")
  await expect(usage).toHaveCSS("border-top-width", "1px")
  await expect(workbench.locator(".inspector-directory")).toHaveCSS("border-top-width", "0px")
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
      command_poll_usage: { polls: 6, empty_running_polls: 5, empty_poll_ratio: 5 / 6 },
      prefix_cache_usage: { input_tokens: 1000, cache_read_input_tokens: 100, measured_calls: 2 },
      rounds: [
        { started_at: createdAt, completed_at: "2026-11-01T00:00:30Z" },
        { started_at: "2026-11-01T00:00:05Z", completed_at: "2026-11-01T00:00:15Z" },
        { started_at: "2026-11-01T01:00:00Z", completed_at: "2026-11-01T01:00:10Z" },
      ],
    } })
  })

  const diagnostics: string[] = []
  await page.route("**/api/v1/sessions/*/cache-diagnostics", async route => {
    const id = new URL(route.request().url()).pathname.split("/").at(-2)!
    diagnostics.push(id)
    const base = { status: "success", input: 10000, creation: null, write: null, read_drop: null,
      reset: null, policy_changed: false, effort_changed: false, first_changed_section: null }
    await route.fulfill({ json: { schema_version: 1, session_id: id, enabled: true, partial: true, calls: diagnostics.length > 1
      ? Array.from({ length: 40 }, (_, i) => ({
        ...base, ended_at: new Date(Date.UTC(2026, 10, 1, 0, i)).toISOString(), transition: "unchanged",
        read: [0, 2400, 6400, 8100, 9300, 9100, null, 8600, 8800, 9400][i % 10],
      })) : [
      { ...base, ended_at: "2026-11-01T00:00:00Z", transition: "first_observation", read: 0, write: 10000 },
      { ...base, ended_at: "2026-11-01T00:00:30Z", transition: "unchanged", read: 9000, creation: 1000 },
      { ...base, ended_at: "2026-11-01T00:01:00Z", transition: "prefix_changed", read: 400, creation: 9500,
        first_changed_section: "tools", read_drop: 8600 },
    ] } })
  })
  await page.goto(standaloneScenario.entryUrl)
  await expect(page.getByRole("heading", { name: session.title, exact: true })).toBeVisible()
  expect(requested).toEqual([])
  const usage = await openSessionMetrics(page)
  await expect(usage.locator(".usage-summary").getByText("1,234", { exact: true })).toBeVisible()
  await expect(usage.locator(".usage-summary").getByText("840", { exact: true })).toBeVisible()
  await expect(usage.locator(".usage-summary").getByText("394", { exact: true })).toBeVisible()
  await expect(usage.locator(".usage-split")).toBeVisible()
  // Nested rows keep the title's text edge without falling back under its icon.
  const starts = await usage.evaluate(panel => {
    const title = panel.querySelector("summary")!
    const range = document.createRange()
    range.selectNodeContents(Array.from(title.childNodes).find(node => node.nodeType === Node.TEXT_NODE && node.textContent?.trim())!)
    return [
      range.getBoundingClientRect().left,
      panel.querySelector(".usage-summary")!.getBoundingClientRect().left,
      panel.querySelector(".usage-exact summary")!.getBoundingClientRect().left,
    ]
  })
  expect(Math.max(...starts) - Math.min(...starts)).toBeLessThanOrEqual(1)
  await expect(usage.getByText("10%", { exact: true })).toBeHidden()
  await usage.getByText("精确用量与执行明细").click()
  await expect(usage.locator(".usage-exact").getByText("1,234", { exact: true })).toBeVisible()
  await expect(usage.getByText("10%", { exact: true })).toBeVisible()
  await expect(usage.getByText("命令空轮询占比", { exact: true })).toBeVisible()
  await expect(usage.getByText("83.3% (5 / 6)", { exact: true })).toBeVisible()
  await expect(usage.getByText("40s", { exact: true })).toBeVisible()
  await expect(usage.getByText("3", { exact: true })).toBeVisible()
  await expect(usage.getByText("2", { exact: true })).toBeVisible()
  await expect(usage.getByText("19", { exact: true })).toHaveCount(0)
  await testInfo.attach("Cumulative session usage", { body: await usage.screenshot({ animations: "disabled" }), contentType: "image/png" })

  const panel = page.locator("#right-workbench [data-cache-diagnostics]")
  expect(diagnostics).toEqual([])
  await panel.getByText("缓存诊断", { exact: true }).click()
  await expect(panel.getByText("工具定义", { exact: true })).toBeVisible()
  await expect(panel.getByText("8,600", { exact: true })).toBeVisible()
  await expect(panel.getByText("4%", { exact: true })).toBeVisible()
  await expect(panel.getByText(/部分调用未显示/)).toBeVisible()
  await testInfo.attach("Cache diagnostics", { body: await panel.screenshot({ animations: "disabled" }), contentType: "image/png" })
  const strip = panel.getByRole("group", { name: "输入中从缓存读取的比例" })
  const segments = strip.getByRole("button")
  await expect(segments).toHaveCount(3)
  expect(await segments.evaluateAll(items => new Set(items.map(item => item.getBoundingClientRect().top)).size)).toBe(1)
  expect(await segments.evaluateAll(items => new Set(items.map(item => getComputedStyle(item, "::before").backgroundColor)).size)).toBe(3)
  await segments.last().press("ArrowLeft")
  await expect(strip.getByRole("button", { name: /前缀稳定/ })).toBeFocused()
  await expect(panel.getByText("90%", { exact: true })).toBeVisible()
  await expect(panel.getByText("9,000", { exact: true })).toBeVisible()
  await expect(panel.getByText("工具定义", { exact: true })).toHaveCount(0)
  await panel.getByRole("button", { name: /首次观测/ }).click()
  await expect(panel.locator(".cache-details").getByText("0%", { exact: true })).toBeVisible()
  await panel.getByRole("button", { name: "下一次调用" }).click()
  await expect(panel.getByText("90%", { exact: true })).toBeVisible()
  expect(diagnostics).toEqual([sessionId])
  await panel.getByRole("button", { name: "刷新" }).click()
  await expect(segments).toHaveCount(40)
  expect(await strip.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  await expect(segments.last()).toHaveAttribute("aria-pressed", "true")
  await testInfo.attach("Full cache strip", { body: await panel.screenshot({ animations: "disabled" }), contentType: "image/png" })
  await segments.last().press("Home")
  await expect(segments.first()).toHaveAttribute("aria-pressed", "true")
  await page.reload()
  const reopened = await openSessionMetrics(page)
  await expect(reopened.locator(".usage-summary").getByText("1,234", { exact: true })).toBeVisible()
  await reopened.getByText("精确用量与执行明细").click()
  await expect(reopened.getByText("10%", { exact: true })).toBeVisible()
  await expect(reopened.getByText("83.3% (5 / 6)", { exact: true })).toBeVisible()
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

test("The live inspector shows runtime, tasks and reviewable files without an extra read per tick", async ({ page }, info) => {
  const theme = info.project.name === "phone-chromium" ? "dark" : "light"
  await page.emulateMedia({ colorScheme: theme })
  await page.addInitScript(({ id, theme }) => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", "zh-CN")
    localStorage.setItem("lotus_next_last_session", id)
    localStorage.setItem("copilot_ui_theme_v1", theme)
  }, { id: sessionId, theme })
  const stamp = (seconds: number) => new Date(Date.parse(createdAt) + seconds * 1000).toISOString()
  await page.clock.setFixedTime(new Date(stamp(504)))
  const session = {
    id: sessionId, title: "首屏加载优化", kind: "root", root_session_id: sessionId,
    created_at: createdAt, updated_at: stamp(446), last_activity_at: stamp(446),
    workspace_path: "/workspace/lotus-next", model: "GPT-5.4", model_ref: { provider: "fixture-provider", model: "GPT-5.4" },
    is_running: true, last_run_status: "running", activity: "running", permission_mode: "default", message_count: 5,
    bypass_permissions: false, root_orchestration_only: false, thinking_mode: "standard",
    root_mode_transition_epoch: 0, root_mode_birth_token: "a".repeat(64),
    token_usage: { system_tokens: 4000, summary_tokens: 6000, window_tokens: 62000, total_tokens: 72000,
      max_context_tokens: 200000, budget_limit: 200000, truncation_occurred: false, segments_removed: 0 },
  }
  const edit = (file: string, added: number, removed: number) => ({
    id: file, role: "tool", tool_call_id: file, tool_success: true, created_at: stamp(400),
    content: JSON.stringify({ operation: "Edit", file_path: `${session.workspace_path}/src/${file}`,
      diff: { unified: "--- a/file\n+++ b/file\n@@ -1 +1 @@\n-fetchSessions()\n+loadSessions()", added_lines: added, removed_lines: removed } }),
  })
  const observation = await installArtifactRuntime(page, standaloneScenario, [
    { id: "opening", role: "user", content: "请合并重复请求，保留手动刷新，再验证切换项目。", created_at: createdAt },
    edit("sessionStore.ts", 18, 6), edit("Sidebar.tsx", 6, 12), edit("sessionStore.test.ts", 24, 0),
    { id: "update", role: "assistant", content: "已合并重复请求。正在验证手动刷新和项目切换。", created_at: stamp(446) },
  ])
  await page.route("**/api/v1/sessions?*", route => {
    const sessions = new URL(route.request().url()).searchParams.get("kind") === "child" ? [] : [session]
    return route.fulfill({ json: { sessions, total: sessions.length, limit: 200, offset: 0 } })
  })
  await page.route(`**/api/v1/sessions/${sessionId}`, route => route.fulfill({ json: { session }, headers: { ETag: '"1"' } }))
  const tasks = ["复现首屏加载延迟", "定位重复请求的来源", "合并会话列表请求", "验证刷新与项目切换", "整理优化前后的数据"]
  await page.route(`**/api/v1/task/${sessionId}`, route => route.fulfill({ json: {
    session_id: sessionId, items: tasks.map((description, i) => ({
      id: String(i), description, status: i < 3 ? "completed" : i === 3 ? "in_progress" : "pending", depends_on: [],
    })),
  } }))
  let reads = 0
  await page.route(`**/api/v1/metrics/sessions/${sessionId}`, route => {
    reads++
    return route.fulfill({ json: {
      session: {
        session_id: sessionId, started_at: createdAt, completed_at: null, status: "running",
        total_rounds: 6, tool_call_count: 18, total_token_usage: { prompt_tokens: 493000, completion_tokens: 18600, total_tokens: 511600 },
      },
      rounds: [[0, 18, 3], [250, 306, 4], [306, 342, 5], [342, 408, 3], [408, 446, 1], [446, 0, 2]]
        .map(([start, stop, calls], i) => ({
          round_id: String(i), session_id: sessionId, started_at: stamp(start), completed_at: stop ? stamp(stop) : null,
          status: stop ? "success" : "running", tool_calls: Array.from({ length: calls }, (_, j) => ({ tool_call_id: `${i}-${j}` })),
        })),
    } })
  })
  await page.goto(standaloneScenario.entryUrl)
  await expect(page.getByRole("heading", { name: session.title, exact: true })).toBeVisible()
  expect(reads).toBe(0)
  const inspector = await openInspector(page)
  await expect(inspector.getByText(tasks[3], { exact: true })).toBeVisible()
  await expect(inspector.getByRole("button", { name: /Sidebar\.tsx/ })).toBeVisible()
  const summary = inspector.getByRole("button", { name: /运行统计/ })
  await expect(summary).toContainText("8分24秒")
  await expect(summary).toContainText("4分32秒")
  await expect(summary.getByText("6", { exact: true })).toBeVisible()
  await expect(summary.getByText("18", { exact: true })).toBeVisible()
  expect(await inspector.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  await page.screenshot({ path: info.outputPath("inspector.png"), animations: "disabled" })
  await summary.press("Enter")
  await expect(inspector.getByText("3分52秒", { exact: true })).toBeVisible()
  await expect(inspector.getByRole("rowheader")).toHaveCount(6)
  await page.screenshot({ path: info.outputPath("runtime.png"), animations: "disabled" })
  await page.clock.setFixedTime(new Date(stamp(506)))
  await expect(inspector.getByText("8分26秒", { exact: true })).toBeVisible()
  await expect(inspector.getByText("4分34秒", { exact: true })).toBeVisible()
  expect(reads).toBe(1)
  await inspector.getByRole("button", { name: /返回/ }).click()
  await expect(summary).toBeFocused()
  await expect(inspector.getByText(tasks[3], { exact: true })).toBeVisible()
  expect(observation.pageErrors).toEqual([])
})
