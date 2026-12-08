import { expect, test } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "../support/artifactRuntime.js"

test("Solid project section edits retain the draft across a canonical revision conflict", async ({ page, baseURL, isMobile }) => {
  const entryUrl = new URL("/", baseURL).href
  await page.addInitScript(() => {
    localStorage.setItem("lotus.sidebar.grouping-mode.v1", "project")
    localStorage.setItem("bodhi_onboarded_v1", "1")
  })
  const observation = await installArtifactRuntime(page, {
    ...standaloneScenario, origin: new URL(entryUrl).origin, entryUrl,
  }, [], { serveStaticFromLocalServer: true })
  const project = {
    id: "solid-sections", name: "Fixture sections", status: "active", revision: 3, resource_revision: 1,
    schema_version: 3, project_path: "/fixture/project", project_path_status: "configured", workspace_count: 1,
    created_at: "2026-11-07T00:00:00Z", updated_at: "2026-11-07T00:00:00Z", workspace_bindings: [],
    sidebar: { sections: [{ id: "section-existing", name: "Existing section" }], session_sections: {}, hidden_legacy: false },
  }
  const writerRevisions: string[] = []
  await page.route("**/api/v1/projects", (route) => route.fulfill({ json: { projects: [project] } }))
  await page.route(`**/api/v1/projects/${project.id}`, async (route) => {
    if (route.request().method() === "GET") return route.fulfill({ json: project })
    expect(route.request().method()).toBe("PATCH")
    writerRevisions.push(route.request().headers()["if-match"])
    if (project.revision === 3) {
      project.revision = 4
      project.sidebar.sections.push({ id: "section-external", name: "Other window section" })
      return route.fulfill({ status: 412, json: { error: "Fixture revision conflict" } })
    }
    project.revision += 1
    project.sidebar = route.request().postDataJSON().sidebar
    return route.fulfill({ json: project })
  })

  await page.goto(entryUrl)
  if (isMobile) await page.getByRole("button", { name: "菜单", exact: true }).click()
  const projectMenu = page.getByRole("button", { name: "Fixture sections 项目操作", exact: true })
  await projectMenu.click()
  await page.getByRole("menuitem", { name: "创建分区", exact: true }).click()
  const creator = page.getByRole("dialog", { name: "创建分区 · Fixture sections", exact: true })
  const name = creator.getByRole("textbox", { name: "分区名称", exact: true })
  await name.fill("My new section")
  await creator.getByRole("button", { name: "创建", exact: true }).click()
  await expect(creator.getByRole("alert")).toBeVisible()
  await expect(name).toHaveValue("My new section")
  await creator.getByRole("button", { name: "创建", exact: true }).click()
  await expect(creator).toBeHidden()
  await expect(page.locator('[data-section-project="solid-sections"]')
    .getByRole("button", { name: /^My new section(?:\s|$)/ })).toBeVisible()
  expect(project.sidebar.sections.map((section) => section.name)).toEqual(["Existing section", "Other window section", "My new section"])
  expect(writerRevisions).toEqual(['"3"', '"4"'])
  expect(observation.pageErrors).toEqual([])
})

test("Solid session menus move filtered matches within their project", async ({ page, baseURL, isMobile }, testInfo) => {
  const entryUrl = new URL("/", baseURL).href
  await page.addInitScript(() => {
    localStorage.setItem("lotus.sidebar.grouping-mode.v1", "project")
    localStorage.setItem("bodhi_onboarded_v1", "1")
  })
  const observation = await installArtifactRuntime(page, {
    ...standaloneScenario, origin: new URL(entryUrl).origin, entryUrl,
  }, [], { serveStaticFromLocalServer: true })
  const project = {
    id: "alpha", name: "Project Alpha", status: "active", revision: 3, resource_revision: 1,
    schema_version: 3, project_path: "/fixture/alpha", project_path_status: "configured", workspace_count: 1,
    created_at: "2026-11-07T00:00:00Z", updated_at: "2026-11-07T00:00:00Z", workspace_bindings: [],
    sidebar: {
      sections: [{ id: "investigations", name: "Investigations" }, { id: "review", name: "Review" }],
      session_sections: {} as Record<string, string | null>, hidden_legacy: false,
    },
  }
  const foreign = {
    ...project, id: "beta", name: "Project Beta", project_path: "/fixture/beta",
    sidebar: { ...project.sidebar, sections: [{ id: "beta-only", name: "Beta only" }] },
  }
  const session = {
    id: "all-surface-session", title: "Alpha movable", project_id: project.id, kind: "root",
    created_at: "2026-11-08T00:00:00Z", message_count: 0, is_running: false,
  }
  const other = { ...session, id: "beta-session", title: "Beta unrelated", project_id: foreign.id }
  const writes: { revision: string; section: string | null }[] = []
  await page.route("**/api/v1/projects", (route) => route.fulfill({ json: { projects: [project, foreign] } }))
  await page.route(`**/api/v1/projects/${project.id}`, async (route) => {
    const request = route.request()
    if (request.method() === "GET") return route.fulfill({ json: project })
    expect(request.method()).toBe("PATCH")
    project.sidebar = request.postDataJSON().sidebar
    writes.push({ revision: request.headers()["if-match"], section: project.sidebar.session_sections[session.id] })
    project.revision += 1
    return route.fulfill({ json: project })
  })
  await page.route("**/api/v1/sessions?*", (route) =>
    route.fulfill({ json: { sessions: [session, other], total: 2, limit: 200, offset: 0 } }),
  )
  await page.route(`**/api/v1/sessions/${session.id}`, (route) => route.fulfill({ json: { session } }))

  await page.goto(entryUrl)
  if (isMobile) await page.getByRole("button", { name: "菜单", exact: true }).click()
  const row = page.locator(`[data-sidebar-session="${session.id}"]`)
  const rowButton = row.getByRole("button", { name: session.title, exact: true })
  const actions = row.getByRole("button", { name: "会话操作", exact: true })
  const openActions = () => isMobile ? actions.tap() : actions.click()
  const search = page.getByPlaceholder("搜索会话", { exact: true })
  const move = page.getByRole("menuitem", { name: "移动到分区…", exact: true })
  const destinations = page.getByRole("menu", { name: "移动到分区…", exact: true })
  const section = (id: string) => page.locator(`[data-section-project="${project.id}"][data-section-id="${id}"]`)
  const matchingSession = (id: string) => section(id).getByRole("button", { name: session.title, exact: true })

  await expect(matchingSession("none")).toBeVisible()
  await openActions()
  await expect(move).toBeVisible()
  await page.keyboard.press("Escape")
  await search.fill(session.title)
  await expect(page.getByRole("button", { name: other.title, exact: true })).toHaveCount(0)
  await expect(row.locator("[data-sidebar-drag-handle]")).toHaveCount(0)

  await openActions()
  await expect(move).toBeVisible()
  if (isMobile) await move.tap()
  else await move.click()
  await expect(destinations).toBeVisible()
  await expect(destinations.getByRole("menuitem", { name: "Beta only", exact: true })).toHaveCount(0)
  await expect(destinations.getByRole("menuitem", { name: "无分区", exact: true })).toBeDisabled()
  const investigations = destinations.getByRole("menuitem", { name: "Investigations", exact: true })
  if (isMobile) await investigations.tap()
  else await investigations.click()
  await expect(matchingSession("investigations")).toBeVisible()
  await expect(search).toHaveValue(session.title)
  expect(writes).toEqual([{ revision: '"3"', section: "investigations" }])

  if (!isMobile) {
    await rowButton.click({ button: "right" })
    await expect(move).toBeVisible()
    await move.press("ArrowRight")
    await expect(destinations.getByRole("menuitem", { name: "Investigations", exact: true })).toBeDisabled()
    await destinations.getByRole("menuitem", { name: "Review", exact: true }).press("Enter")
    await expect(matchingSession("review")).toBeVisible()
    await expect(search).toHaveValue(session.title)
    expect(writes).toEqual([
      { revision: '"3"', section: "investigations" },
      { revision: '"4"', section: "review" },
    ])
  }

  await search.clear()
  await expect(matchingSession(isMobile ? "investigations" : "review")).toBeVisible()
  await expect(matchingSession("none")).toHaveCount(0)
  expect(observation.pageErrors).toEqual([])

  if (!isMobile) {
    await search.fill(session.title)
    await actions.click()
    await expect(move).toBeVisible()
    await testInfo.attach("filtered-session-section-menu", {
      body: await page.screenshot({ animations: "disabled" }), contentType: "image/png",
    })
  }
})

test("Solid main chat accepts the dragged sidebar root from its canonical project", async ({ page, baseURL, isMobile }) => {
  test.skip(isMobile, "HTML drag and drop uses a mouse. The sidebar also has touch and keyboard navigation.")
  const entryUrl = new URL("/", baseURL).href
  await page.addInitScript(() => localStorage.setItem("bodhi_onboarded_v1", "1"))
  const observation = await installArtifactRuntime(page, {
    ...standaloneScenario, origin: new URL(entryUrl).origin, entryUrl,
  }, [], { serveStaticFromLocalServer: true })
  const primary = { id: "all-surface-session", title: "Initial chat", kind: "root", created_at: "2026-11-08T00:00:00Z", message_count: 0, is_running: false }
  const secondary = { ...primary, id: "drop-target-session", title: "Dragged chat", project_id: "fixture-project", created_at: "2026-11-07T00:00:00Z" }
  await page.route("**/api/v1/sessions?*", (route) => route.fulfill({ json: { sessions: [primary, secondary], total: 2, limit: 200, offset: 0 } }))
  await page.route(`**/api/v1/sessions/${primary.id}`, (route) => route.fulfill({ json: { session: primary } }))
  await page.route(`**/api/v1/sessions/${secondary.id}`, (route) => route.fulfill({ json: { session: secondary } }))
  await page.route(`**/api/v1/history/${secondary.id}**`, (route) => route.fulfill({ json: { session_id: secondary.id, messages: [] } }))
  await page.goto(entryUrl)
  const banner = page.getByRole("banner")
  await expect(banner).toContainText(primary.title)
  const target = page.locator('[data-session-drop-target="main"]')
  const payload = await page.evaluateHandle((id) => {
    const transfer = new DataTransfer()
    transfer.setData("application/x-lotus-sidebar-session", JSON.stringify({ sessionId: id, projectId: "unrelated" }))
    return transfer
  }, secondary.id)
  await target.dispatchEvent("drop", { dataTransfer: payload })
  await expect(banner).toContainText(primary.title)
  const drag = page.getByRole("button", { name: secondary.title, exact: true })
  await drag.dragTo(target, { targetPosition: { x: 28, y: 96 } })
  await expect(banner).toContainText(secondary.title)
  expect(observation.pageErrors).toEqual([])
})
