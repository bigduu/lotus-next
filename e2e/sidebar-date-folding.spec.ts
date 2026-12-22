import { expect, test, type FrameLocator, type Page } from "@playwright/test"
import {
  embeddedScenario,
  installArtifactRuntime,
  secureRemoteScenario,
  standaloneScenario,
} from "./support/artifactRuntime.js"

const sessions = [
  ["all-surface-session", "最近任务 1", "2026-09-05"],
  ["recent-2", "最近任务 2", "2026-09-04"],
  ["recent-3", "最近任务 3", "2026-09-03"],
  ["recent-4", "最近任务 4", "2026-09-02"],
  ["recent-5", "最近任务 5", "2026-09-01"],
  ["older-support", "Support 旧调查", "2026-08-30"],
  ["older-development", "更早的开发", "2026-08-20"],
  ["pinned-session", "长期置顶", "2020-01-01"],
  ["child-session", "不应出现在侧栏的子任务", "2026-09-05"],
].map(([id, title, day]) => ({
  id,
  title,
  title_version: 1,
  kind: id === "child-session" ? "child" : "root",
  pinned: id === "pinned-session",
  parent_session_id: id === "child-session" ? "all-surface-session" : null,
  root_session_id: id === "child-session" ? "all-surface-session" : id,
  spawn_depth: id === "child-session" ? 1 : 0,
  model: "fixture-model",
  model_ref: { provider: "fixture-provider", model: "fixture-model" },
  created_at: `${day}T02:00:00.000Z`,
  updated_at: `${day}T02:00:00.000Z`,
  last_activity_at: `${day}T02:00:00.000Z`,
  message_count: 0,
  has_attachments: false,
  is_running: false,
  last_run_status: "completed",
  has_pending_question: false,
  running_child_count: 0,
  subagent_count: id === "all-surface-session" ? 1 : 0,
  placement: { kind: "local", host: "fixture" },
  permission_mode: "default",
  bypass_permissions: false,
}))

type Surface = Page | FrameLocator

async function openSidebar(surface: Surface, phone: boolean) {
  if (phone) await surface.getByRole("button", { name: "菜单", exact: true }).click()
  return surface.locator("aside").filter({ has: surface.getByPlaceholder("搜索会话", { exact: true }) })
}

test.use({ timezoneId: "Asia/Shanghai" })

test("a 200-session date group keeps its first rows and later session actions usable", async ({ page }, info) => {
  const rows = Array.from({ length: 200 }, (_, index) => {
    const id = index === 0 ? "all-surface-session" : `dense-${index}`
    return { ...sessions[0], id, root_session_id: id, title: `密集会话 ${index}` }
  })
  const observation = await installArtifactRuntime(page, standaloneScenario)
  await page.addInitScript(() => localStorage.setItem("bodhi_onboarded_v1", "1"))
  await page.route("**/api/v1/sessions?**", async (route) => {
    const params = new URL(route.request().url()).searchParams
    const matching = rows.filter((row) => (!params.get("kind") || params.get("kind") === row.kind)
      && (!params.get("root_session_id") || params.get("root_session_id") === row.root_session_id))
    const offset = Number(params.get("offset") ?? 0)
    const limit = Number(params.get("limit") ?? 200)
    await route.fulfill({ json: { sessions: matching.slice(offset, offset + limit), total: matching.length,
      offset, limit, next_offset: offset + limit < matching.length ? offset + limit : null } })
  })
  await page.goto(standaloneScenario.entryUrl)
  const sidebar = page.locator('[data-slot="sidebar"]')
  if (info.project.name === "phone-chromium") await page.getByRole("button", { name: "菜单", exact: true }).click()
  await expect(sidebar.getByRole("button", { name: "密集会话 0", exact: true })).toBeVisible()
  await page.keyboard.press("Control+k")
  const search = page.locator("[data-command-palette]").getByRole("combobox")
  await expect(search).toBeFocused()
  await search.fill("密集会话 199")
  await expect(page.getByRole("option", { name: "密集会话 199", exact: true })).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(search).toHaveCount(0)
  await expect(sidebar.locator("[data-sidebar-session]")).toHaveCount(rows.length)
  const row = (index: number) => sidebar.locator(`[data-sidebar-session="dense-${index}"]`)
  const trigger = (index: number) => row(index).getByRole("button", { name: "会话操作", exact: true })
  const menu = page.getByRole("menu")
  if (info.project.name === "phone-chromium") {
    await trigger(199).tap()
    await menu.getByRole("menuitem", { name: "重命名", exact: true }).tap()
    const editor = sidebar.getByRole("textbox", { name: "重命名", exact: true })
    await expect(editor).toBeFocused()
    await expect(editor).toHaveValue("密集会话 199")
    await editor.press("Escape")
  } else {
    await row(199).getByRole("button", { name: "密集会话 199", exact: true }).focus()
    await page.keyboard.press("Tab")
    await expect(trigger(199)).toBeFocused()
    await page.keyboard.press("ArrowUp")
    await expect(menu.getByRole("menuitem").last()).toBeFocused()
    await page.keyboard.press("Escape")
    await expect(trigger(199)).toBeFocused()

    const title = row(198).getByRole("button", { name: "密集会话 198", exact: true })
    await title.click({ button: "right" })
    await expect(menu.getByRole("menuitem", { name: "重命名", exact: true })).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(title).toBeFocused()

    await trigger(197).click()
    await expect(menu.getByRole("menuitem", { name: "重命名", exact: true })).toBeInViewport()
    await page.keyboard.press("Escape")
    await expect(trigger(197)).toBeFocused()
    await title.press("Shift+F10")
    await expect(menu).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(title).toBeFocused()
  }
  await trigger(196).scrollIntoViewIfNeeded()
  await trigger(196).evaluate((element: HTMLButtonElement) => element.click())
  await expect(menu.getByRole("menuitem", { name: "重命名", exact: true })).toBeVisible()
  await info.attach("Session actions in a dense date group", {
    body: await page.screenshot({ animations: "disabled" }), contentType: "image/png",
  })
  await page.keyboard.press("Escape")
  expect(observation.pageErrors).toEqual([])
})

for (const scenario of [standaloneScenario, embeddedScenario, secureRemoteScenario]) {
  test(`${scenario.name}: five dates, older disclosure, keyboard folding and old search results`, async ({ page }, testInfo) => {
    await page.clock.setFixedTime(new Date("2026-09-05T04:00:00Z"))
    await page.addInitScript(() => {
      localStorage.setItem("bodhi_onboarded_v1", "1")
    })
    const observation = await installArtifactRuntime(page, scenario)
    // Keep this slice's extra sessions local to its spec: the shared migration
    // fixture and its single-session acceptance behavior stay independent.
    await page.route("**/api/v1/**", async (route) => {
      const request = route.request()
      const url = new URL(request.url())
      const pathname = url.pathname
      if (request.method() === "GET" && pathname === "/api/v1/sessions") {
        const kind = url.searchParams.get("kind")
        const rootSessionId = url.searchParams.get("root_session_id")
        const filtered = sessions.filter((session) =>
          (!kind || session.kind === kind) &&
          (!rootSessionId || session.root_session_id === rootSessionId),
        )
        const offset = Number(url.searchParams.get("offset") ?? 0)
        const limit = Number(url.searchParams.get("limit") ?? 200)
        const page = filtered.slice(offset, offset + limit)
        const nextOffset = offset + page.length
        await route.fulfill({
          json: {
            sessions: page,
            total: filtered.length,
            limit,
            offset,
            ...(nextOffset < filtered.length ? { next_offset: nextOffset } : {}),
          },
        })
      } else if (request.method() === "GET" && /^\/api\/v1\/sessions\/[^/]+$/.test(pathname)) {
        const session = sessions.find(({ id }) => id === pathname.split("/").pop())
        if (session) await route.fulfill({ json: { session }, headers: { ETag: '"1"' } })
        else await route.fallback()
      } else if (request.method() === "GET" && pathname.startsWith("/api/v1/history/")) {
        await route.fulfill({ json: { session_id: pathname.split("/").pop(), messages: [] } })
      } else if (request.method() === "GET" && /^\/api\/v1\/respond\/[^/]+\/pending$/.test(pathname)) {
        await route.fulfill({ json: { has_pending_question: false } })
      } else if (request.method() === "PATCH" && pathname === "/api/v1/sessions/older-support") {
        // Opening another session performs the existing model synchronization.
        await route.fulfill({ json: {} })
      } else {
        await route.fallback()
      }
    })

    await page.goto(scenario.entryUrl, { waitUntil: "domcontentloaded" })
    const surface = scenario.embedded
      ? page.frameLocator('iframe[title="Lotus Next embedded surface"]')
      : page
    await expect(surface.getByRole("textbox", { name: "消息", exact: true })).toBeVisible()
    const phone = testInfo.project.name === "phone-chromium"
    const sidebar = await openSidebar(surface, phone)
    await expect(sidebar).toHaveCSS("-webkit-font-smoothing", "antialiased")
    await expect(sidebar.getByText("最近", { exact: true })).toHaveCSS("font-size", "12px")
    await expect(sidebar.getByRole("button", { name: "最近任务 1", exact: true })).toHaveCSS("font-size", "14px")
    const older = sidebar.getByRole("button", { name: /^更早\s*\d+\s*天/ })
    await expect(older).toHaveAttribute("aria-expanded", "false")
    await expect(sidebar.getByRole("button", { name: "长期置顶", exact: true })).toBeVisible()
    for (let day = 1; day <= 5; day += 1) {
      await expect(sidebar.getByRole("button", { name: `最近任务 ${day}`, exact: true })).toBeVisible()
    }
    await expect(sidebar.getByRole("button", { name: "Support 旧调查", exact: true })).toHaveCount(0)
    await expect(sidebar.getByRole("button", { name: "不应出现在侧栏的子任务", exact: true })).toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath("sidebar-five-dates.png") })
    await testInfo.attach("Five populated dates and collapsed older dates", {
      path: testInfo.outputPath("sidebar-five-dates.png"), contentType: "image/png",
    })

    await older.focus()
    await older.press("Enter")
    await expect(older).toHaveAttribute("aria-expanded", "true")
    const oldTask = sidebar.getByRole("button", { name: "Support 旧调查", exact: true })
    await expect(oldTask).toBeVisible()
    const oldDay = sidebar.getByRole("button", { name: /8月30日/ })
    await oldDay.focus()
    await oldDay.press("Space")
    await expect(oldDay).toHaveAttribute("aria-expanded", "false")
    await expect(oldTask).toHaveCount(0)
    await oldDay.press("Enter")
    await expect(oldTask).toBeVisible()
    await older.click()
    await expect(oldTask).toHaveCount(0)

    const search = sidebar.getByPlaceholder("搜索会话")
    await search.fill("Support")
    await expect(oldTask).toBeVisible()
    await search.fill("")
    await expect(older).toHaveAttribute("aria-expanded", "false")
    await expect(oldTask).toHaveCount(0)

    await search.fill("Support")
    await oldTask.click()
    if (phone) await openSidebar(surface, true)
    await search.fill("")
    await expect(oldTask).toBeVisible()
    await expect(surface.locator("header").getByText("Support 旧调查", { exact: true })).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath("sidebar-active-older-task.png") })
    await testInfo.attach("Older task remains discoverable after selection", {
      path: testInfo.outputPath("sidebar-active-older-task.png"), contentType: "image/png",
    })

    await page.waitForLoadState("networkidle")
    expect(observation.pageErrors).toEqual([])
    expect(observation.consoleErrors).toEqual([])
    expect(observation.errorResponses).toEqual([])
    expect(observation.protocolErrors).toEqual([])
  })
}

test("scheduled runs share one row and expand to show each local time beside truncated names", async ({ page }, info) => {
  if (info.project.name === "desktop-chromium") await page.setViewportSize({ width: 1000, height: 720 })
  const name = "Lotus dev auto-merge 补 update-branch（strict 守卫）"
  const rows = Array.from({ length: 15 }, (_, index) => {
    const id = `scheduled-${index}`
    const at = new Date(Date.UTC(2026, 11, 12, 7, 29 - 10 * index, 59)).toISOString().replace(".000Z", ".316602+00:00")
    return { ...sessions[0], id, root_session_id: id, title: `${name} (${at})`, created_by_schedule_id: "merge",
      created_at: at, updated_at: at, last_activity_at: at }
  })
  await installArtifactRuntime(page, standaloneScenario)
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_next_last_session", "all-surface-session")
  })
  await page.route("**/api/v1/sessions?**", async (route) => {
    const params = new URL(route.request().url()).searchParams
    const matching = [...rows, sessions[0]!].filter((row) => (!params.get("kind") || params.get("kind") === row.kind)
      && (!params.get("root_session_id") || params.get("root_session_id") === row.root_session_id))
    await route.fulfill({ json: { sessions: matching, total: matching.length, offset: 0, limit: 200 } })
  })
  await page.goto(standaloneScenario.entryUrl)
  if (info.project.name === "phone-chromium") await page.getByRole("button", { name: "菜单", exact: true }).click()
  const sidebar = page.locator('[data-slot="sidebar"]')
  const first = sidebar.locator('[data-sidebar-session="scheduled-0"]')
  await expect(first).toBeVisible()
  await expect(first).not.toContainText("T07:29:59")
  const times = sidebar.locator('[data-sidebar-session^="scheduled-"] time')
  await expect(times).toHaveCount(1)
  await first.locator("[data-schedule-history]").click()
  await expect(times).toHaveCount(15)
  expect(new Set(await times.allTextContents()).size).toBe(15)
  await expect(first.locator("time")).toHaveText("15:29:59")
  expect(await times.evaluateAll((nodes) => nodes.every((node) => node.clientWidth > 0 && node.scrollWidth <= node.clientWidth))).toBe(true)
  await first.getByRole("button", { name: "会话操作", exact: true }).click()
  await page.getByRole("menuitem", { name: "重命名", exact: true }).click()
  await expect(sidebar.getByRole("textbox", { name: "重命名", exact: true })).toHaveValue(rows[0]!.title)
})
