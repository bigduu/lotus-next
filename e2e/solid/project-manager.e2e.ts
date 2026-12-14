import { expect, test, type WebSocketRoute } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "../support/artifactRuntime.js"

test("Project Manager opens as the first conversation in its own Project", async ({ page, baseURL, isMobile }, info) => {
  const entryUrl = new URL("/", baseURL).href
  await page.addInitScript(() => {
    localStorage.setItem("lotus.sidebar.grouping-mode.v1", "project")
    localStorage.setItem("bodhi_onboarded_v1", "1")
  })
  const observation = await installArtifactRuntime(page, {
    ...standaloneScenario, origin: new URL(entryUrl).origin, entryUrl,
  }, [], { serveStaticFromLocalServer: true })

  const docs = {
    id: "docs-project", name: "Documentation", status: "active", revision: 3, resource_revision: 1,
    schema_version: 3, project_path: "/fixture/docs", project_path_status: "configured", workspace_count: 1,
    created_at: "2026-11-07T00:00:00Z", updated_at: "2026-11-07T00:00:00Z", workspace_bindings: [],
    sidebar: {
      sections: [{ id: "editing-section", name: "Editing" }],
      session_sections: { "docs-planning": "editing-section", "docs-manager": "editing-section" },
      hidden_legacy: false,
    },
    project_manager_session_id: "docs-manager" as string | null,
  }
  const empty = {
    ...docs, id: "empty-project", name: "Empty project", project_path: "/fixture/empty",
    sidebar: { sections: [], session_sections: {}, hidden_legacy: false },
    project_manager_session_id: null as string | null,
  }
  const external = { ...empty, id: "external-project", name: "External project", project_path: "/fixture/external" }
  const session = (id: string, title: string, projectId: string, createdAt: string) => ({
    id, title, kind: "root", root_session_id: id, project_id: projectId,
    created_at: createdAt, updated_at: createdAt, message_count: 0, is_running: false,
  })
  const ordinary = session("docs-planning", "Pending edits", docs.id, "2026-11-09T00:00:00Z")
  const docsManager = session("docs-manager", "Documentation manager", docs.id, docs.created_at)
  const newManager = session("empty-manager", "Empty project manager", empty.id, "2026-11-10T00:00:00Z")
  const externalManager = session("external-manager", "Manager created elsewhere", external.id, "2026-11-10T00:00:00Z")
  const sessions = new Map([ordinary, docsManager].map((item) => [item.id, item]))
  const opens: string[] = []
  let unavailable = true

  await page.route("**/api/v1/projects", (route) => route.fulfill({ json: { projects: [docs, empty, external] } }))
  await page.route(`**/api/v1/projects/${external.id}`, (route) => route.fulfill({ json: external }))
  for (const project of [docs, empty]) {
    await page.route(`**/api/v1/projects/${project.id}`, (route) => route.fulfill({ json: project }))
    await page.route(`**/api/v1/projects/${project.id}/manager`, (route) => {
      expect(route.request().method()).toBe("POST")
      opens.push(project.id)
      if (project.id === empty.id && unavailable) {
        return route.fulfill({ status: 405, json: { error: "Older Bamboo" } })
      }
      const manager = project.id === docs.id ? docsManager : newManager
      if (!project.project_manager_session_id) {
        project.revision++
        project.project_manager_session_id = manager.id
        sessions.set(manager.id, manager)
      }
      return route.fulfill({ json: { project_id: project.id, session_id: manager.id, created_at: manager.created_at } })
    })
  }
  await page.route("**/api/v1/sessions?*", (route) => {
    const kind = new URL(route.request().url()).searchParams.get("kind")
    const items = kind === "child" ? [] : [...sessions.values()]
    return route.fulfill({ json: { sessions: items, total: items.length, limit: 200, offset: 0 } })
  })
  for (const item of [ordinary, docsManager, newManager]) {
    await page.route(`**/api/v1/sessions/${item.id}`, (route) => route.fulfill({ json: { session: item } }))
    await page.route(`**/api/v1/history/${item.id}**`, (route) => route.fulfill({
      json: { session_id: item.id, messages: [] },
    }))
  }
  let feed: WebSocketRoute | undefined
  await page.routeWebSocket(/.*/, (socket) => {
    socket.onMessage((message) => {
      const frame = JSON.parse(String(message)) as { type: string; ch?: string }
      if (frame.type === "hello") socket.send(JSON.stringify({ type: "welcome" }))
      if (frame.type === "ping") socket.send(JSON.stringify({ type: "pong" }))
      if (frame.type === "subscribe" && frame.ch === "feed") feed = socket
    })
  })

  await page.goto(entryUrl)
  const banner = page.getByRole("banner")
  const openSidebar = async () => {
    if (isMobile) await page.getByRole("button", { name: "菜单", exact: true }).click()
  }
  const entry = (id: string) => page.locator(`[data-sidebar-project-manager="${id}"]`)
  const managerButton = (id: string) => entry(id).getByRole("button", { name: "项目经理", exact: true })

  await expect(banner).toContainText(ordinary.title)
  await openSidebar()
  await expect(managerButton(docs.id)).toHaveAttribute("data-sidebar-session", docsManager.id)
  await page.getByRole("button", { name: "Empty project 0 个会话", exact: true }).click()
  await expect(managerButton(empty.id)).toBeVisible()
  await expect(page.getByRole("button", { name: "Documentation 2 个会话", exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: "Empty project 0 个会话", exact: true })).toBeVisible()
  await expect(page.locator(`[data-sidebar-session="${docsManager.id}"]`)).toHaveCount(1)
  const project = page.locator(`[data-sidebar-project="${docs.id}"]`)
  await expect(project.getByRole("button", { name: /^Editing/ })).toBeVisible()
  expect(await project.evaluate((group) => {
    const manager = group.querySelector("[data-sidebar-project-manager]")!
    const section = group.querySelector("[data-project-section]")!
    return Boolean(manager.compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING)
  })).toBe(true)
  expect(opens).toEqual([])
  const screenshot = info.outputPath("project-manager-sidebar.png")
  await page.screenshot({ path: screenshot, animations: "disabled" })
  await info.attach("Project Manager in the project sidebar", { path: screenshot, contentType: "image/png" })

  if (isMobile) await managerButton(docs.id).click()
  else await managerButton(docs.id).press("Enter")
  await expect(banner).toContainText(docsManager.title)
  await expect(page.locator('[data-composer-editor][contenteditable="true"]')).toBeVisible()
  await openSidebar()
  await expect(managerButton(docs.id)).toHaveAttribute("aria-current", "page")

  await expect.poll(() => Boolean(feed)).toBe(true)
  external.project_manager_session_id = externalManager.id
  external.revision++
  sessions.set(externalManager.id, externalManager)
  feed!.send(JSON.stringify({ ch: "feed", seq: 1, event: { seq: 1, ts: externalManager.created_at,
    event: { type: "project_updated", project_id: external.id, revision: external.revision },
  } }))
  await page.getByRole("button", { name: "External project 1 个会话", exact: true }).click()
  await expect(managerButton(external.id)).toHaveAttribute("data-sidebar-session", externalManager.id)
  await expect(page.getByRole("button", { name: "External project 1 个会话", exact: true })).toBeVisible()
  await expect(page.locator(`[data-sidebar-session="${externalManager.id}"]`)).toHaveCount(1)
  await expect(page.getByRole("button", { name: externalManager.title, exact: true })).toHaveCount(0)
  await expect(banner).toContainText(docsManager.title)
  expect(opens).toEqual([docs.id])

  await managerButton(empty.id).click()
  await expect(entry(empty.id).getByRole("alert")).toHaveText("请更新 Bamboo 后打开项目经理对话。")
  await expect(banner).toContainText(docsManager.title)
  unavailable = false
  await managerButton(empty.id).click()
  await expect(banner).toContainText(newManager.title)
  await openSidebar()
  await expect(managerButton(empty.id)).toHaveAttribute("aria-current", "page")
  await expect(page.getByRole("button", { name: "Empty project 1 个会话", exact: true })).toBeVisible()
  await expect(page.locator(`[data-sidebar-session="${newManager.id}"]`)).toHaveCount(1)

  await page.reload()
  await openSidebar()
  await expect(managerButton(empty.id)).toHaveAttribute("data-sidebar-session", newManager.id)
  await managerButton(empty.id).click()
  await expect(banner).toContainText(newManager.title)
  expect(opens).toEqual([docs.id, empty.id, empty.id, empty.id])
  expect(sessions.size).toBe(4)
  expect(observation.pageErrors).toEqual([])
})
