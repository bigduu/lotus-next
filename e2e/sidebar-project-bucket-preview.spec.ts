import { expect, test } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"
import { expectComposerText } from "./support/composer.js"

const projectId = "project-alpha"
const at = "2026-10-06T00:00:00.000Z"
const project = {
  id: projectId, name: "Alpha", section: "lotus", status: "active", revision: 1, resource_revision: 1,
  project_path: `/workspace/${projectId}`, project_path_status: "configured", workspace_count: 1,
  schema_version: 3, workspace_bindings: [], created_at: at, updated_at: at,
  sidebar: { sections: [], session_sections: {}, hidden_legacy: false },
}

// 120 sessions in one Project: seven preview rows, then bounded steps of 50.
const sessions = Array.from({ length: 120 }, (_, index) => {
  const id = index === 0 ? "all-surface-session" : `bucket-${index}`
  const created = new Date(Date.parse(at) - index * 60_000).toISOString()
  return {
    id, title: `项目会话 ${index}`, project_id: projectId, title_version: 1, kind: "root", pinned: false,
    root_session_id: id, parent_session_id: null, spawn_depth: 0,
    model: "fixture-model", model_ref: { provider: "fixture-provider", model: "fixture-model" },
    created_at: created, updated_at: created, last_activity_at: created, message_count: 0,
    has_attachments: false, is_running: false, last_run_status: "completed",
    has_pending_question: false, running_child_count: 0, subagent_count: 0,
    permission_mode: "default", bypass_permissions: false,
  }
})

test("a long Project list scrolls independently of the chat shell", async ({ page, isMobile }) => {
  test.skip(isMobile, "Desktop sidebar and composer share the chat shell")
  const projects = Array.from({ length: 24 }, (_, index) => ({
    ...project, id: `project-${index}`, name: `Project ${index}`, project_path: `/workspace/project-${index}`,
  }))
  const observation = await installArtifactRuntime(page, standaloneScenario)
  await page.addInitScript(ids => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus.sidebar.grouping-mode.v1", "project")
    localStorage.setItem("lotus_next_last_session", "all-surface-session")
    for (const id of ids) localStorage.setItem("lotus.sidebar.project-disclosure.v1:project:" + id, "true")
  }, projects.map(item => item.id))
  await page.route("**/api/v1/projects", route => route.fulfill({ json: { projects } }))
  const sessionId = "all-surface-session"
  await page.route("**/api/v1/chat", route => route.fulfill({
    json: { session_id: sessionId, message_id: "ack-1", run_id: "run-1", status: "started" },
  }))
  await page.route(`**/api/v1/execute/${sessionId}`, route => route.fulfill({
    json: { session_id: sessionId, status: "started", events_url: "/v2/stream" },
  }))
  await page.goto(standaloneScenario.entryUrl)
  const sidebar = page.locator('[data-slot="sidebar"]')
  const projectButtons = sidebar.locator("[data-sidebar-project]")
  const composer = page.locator("[data-composer-editor]")
  await expect(projectButtons).toHaveCount(projects.length)
  await expect(page.getByRole("banner")).toContainText("All-surface acceptance")
  await expect(composer).toBeVisible()
  const shell = page.locator('[data-slot="chat-shell"]')
  const expectPinned = async () => {
    expect(await shell.evaluate(node => ({
      range: node.scrollHeight - node.clientHeight, offset: node.scrollTop,
    }))).toEqual({ range: 0, offset: 0 })
  }
  // Clearing a multiline draft can make ProseMirror restore ancestor scroll positions.
  await composer.fill("好")
  await composer.press("Shift+Enter")
  await page.keyboard.insertText("的")
  await expectComposerText(composer, "好\n的")
  const expandedHeight = await composer.evaluate(node => node.clientHeight)
  await composer.press("Enter")
  await expectComposerText(composer, "")
  expect(await composer.evaluate(node => node.clientHeight)).toBeLessThan(expandedHeight)
  await expectPinned()
  await projectButtons.last().locator(".sidebar-disclosure").first().focus()
  await expect(projectButtons.last().locator(".sidebar-disclosure").first()).toBeInViewport()
  // Exercise programmatic scrolling even on engines with native scroll anchoring.
  await composer.evaluate(editor => editor.scrollIntoView({ block: "center" }))
  await expectPinned()
  await sidebar.getByRole("button", { name: "收起侧栏", exact: true }).click()
  await expect(sidebar).toBeHidden()
  await expectPinned()
  await page.getByRole("banner").getByRole("button", { name: "菜单", exact: true }).click()
  await expect(sidebar).toBeVisible()
  await expectPinned()
  expect(observation.pageErrors).toEqual([])
})

test("a dense Project bucket reveals one bounded step at a time", async ({ page }, info) => {
  const observation = await installArtifactRuntime(page, standaloneScenario)
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus.sidebar.grouping-mode.v1", "project")
  })
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname
    if (request.method() === "GET" && path === "/api/v1/projects") {
      return route.fulfill({ json: { projects: [project] } })
    }
    if (request.method() === "GET" && path === "/api/v1/sessions") {
      const offset = Number(url.searchParams.get("offset") ?? 0)
      const limit = Number(url.searchParams.get("limit") ?? 200)
      const sliced = sessions.slice(offset, offset + limit)
      const next = offset + sliced.length
      return route.fulfill({
        json: {
          sessions: sliced, total: sessions.length, limit, offset,
          ...(next < sessions.length ? { next_offset: next } : {}),
        },
      })
    }
    if (request.method() === "GET" && /^\/api\/v1\/sessions\/[^/]+$/.test(path)) {
      const session = sessions.find(({ id }) => id === path.split("/").pop())
      return session ? route.fulfill({ json: { session }, headers: { ETag: '"1"' } }) : route.fallback()
    }
    if (request.method() === "GET" && path.startsWith("/api/v1/history/")) {
      return route.fulfill({ json: { session_id: path.split("/").pop(), messages: [] } })
    }
    if (request.method() === "GET" && /^\/api\/v1\/respond\/[^/]+\/pending$/.test(path)) {
      return route.fulfill({ json: { has_pending_question: false } })
    }
    return route.fallback()
  })

  await page.goto(standaloneScenario.entryUrl)
  if (info.project.name === "phone-chromium") await page.getByRole("button", { name: "菜单", exact: true }).click()
  const sidebar = page.locator('[data-slot="sidebar"]')
  const bucketRows = sidebar.locator("[data-sidebar-session]")

  // The fold still opens at the seven-row preview.
  await expect(bucketRows).toHaveCount(7)
  const firstStep = sidebar.getByRole("button", { name: "展开 50 个 · 还剩 113 个", exact: true })
  await expect(firstStep).toBeVisible()
  await firstStep.click()
  await expect(bucketRows).toHaveCount(57)
  const secondStep = sidebar.getByRole("button", { name: "展开 50 个 · 还剩 63 个", exact: true })
  await expect(secondStep).toBeVisible()
  // The row that lands beyond the first step stays operable.
  await expect(sidebar.locator('[data-sidebar-session="bucket-56"]')).toBeVisible()

  await secondStep.click()
  await expect(bucketRows).toHaveCount(107)
  await expect(sidebar.getByRole("button", { name: "展开 13 个", exact: true })).toBeVisible()
  await sidebar.getByRole("button", { name: "展开 13 个", exact: true }).click()
  await expect(bucketRows).toHaveCount(120)
  await expect(sidebar.getByRole("button", { name: "收起", exact: true })).toBeFocused()
  await expect(sidebar.getByRole("button", { name: "展开 50 个 · 还剩 63 个", exact: true })).toHaveCount(0)

  // Collapsing forgets the revealed window instead of restoring 120 rows.
  await sidebar.getByRole("button", { name: "收起", exact: true }).click()
  await expect(bucketRows).toHaveCount(7)
  const collapsedStep = sidebar.getByRole("button", { name: "展开 50 个 · 还剩 113 个", exact: true })
  await expect(collapsedStep).toBeVisible()
  await collapsedStep.scrollIntoViewIfNeeded()
  const screenshot = info.outputPath("dense-project-bucket.png")
  await page.screenshot({ path: screenshot, animations: "disabled" })
  await info.attach("A dense Project bucket keeps its preview and one bounded step", { path: screenshot, contentType: "image/png" })
  expect(observation.pageErrors).toEqual([])
})

test("small touch screens keep project names readable alongside session actions", async ({ page, hasTouch, isMobile }) => {
  test.skip(!hasTouch, "Touch sidebar")
  if (isMobile) await page.setViewportSize({ width: 320, height: 740 })
  await installArtifactRuntime(page, standaloneScenario)
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", "en-US")
    localStorage.setItem("lotus_next_sidebar_w", "266")
    localStorage.setItem("lotus.sidebar.grouping-mode.v1", "project")
  })
  await page.route("**/api/v1/projects", route => route.fulfill({ json: {
    projects: ["Lotus Next", "Lotus Docs"].map((name, i) => ({ ...project, id: "lotus-" + i, name })),
  } }))
  await page.goto(standaloneScenario.entryUrl)
  if (isMobile) await page.getByRole("button", { name: "Menu", exact: true }).tap()
  const sidebar = page.locator('[data-slot="sidebar"]')
  for (const name of ["Lotus Next", "Lotus Docs"]) {
    const label = sidebar.getByText(name, { exact: true })
    await expect(label).toBeVisible()
    await expect(sidebar.getByRole("button", { name: name + " 0 sessions", exact: true })).toBeVisible()
    expect(await label.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
  }
})
