import { expect, test, type Locator, type Page, type WebSocketRoute } from "@playwright/test"
import { closeSettings, selectSettingsCategory, settingsSurface } from "./support/settingsNavigation.ts"
import { actorSnapshotFixture } from "../src/test/fixtures/actorSnapshot.js"
import type { ChatRequest } from "../src/services/chat/AgentService.js"
import type { PatchProjectRequest, ProjectManifest, ProjectSidebar } from "../src/services/project/types.js"
import { artifactFileForSource, installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"
import { clearComposerDraft, expectComposerText, revealComposerSettings } from "./support/composer.js"

const preferenceKey = "lotus.sidebar.project-sections.v1"
const alphaId = "project-alpha"
const betaId = "project-beta"
const alphaEmpty = "section:00000000-0000-4000-8000-000000000001"
const alphaInvestigation = "section:00000000-0000-4000-8000-000000000002"
const betaEmpty = "section:00000000-0000-4000-8000-000000000003"
const at = "2026-10-06T00:00:00.000Z"
type Preferences = {
  version: number
  projects: Record<string, {
    sections: { id: string; name: string }[]
    sessionSections: Record<string, string | null>
    hiddenLegacy: boolean
  }>
}

const initialPreferences: Preferences = {
  version: 1,
  projects: {
    [alphaId]: {
      sections: [{ id: alphaEmpty, name: "Empty target" }, { id: alphaInvestigation, name: "Investigations" }],
      // Preserve an explicit old legacy assignment without giving implicit
      // sessions a default section; Beta has no assignment and stays unsectioned.
      sessionSections: { "all-surface-session": "legacy", "alpha-unsectioned": null, "alpha-search": alphaInvestigation }, hiddenLegacy: false,
    },
    [betaId]: { sections: [{ id: betaEmpty, name: "Empty target" }], sessionSections: {}, hiddenLegacy: false },
  },
}

const projects: ProjectManifest[] = [[alphaId, "Project Alpha"], [betaId, "Project Beta"]].map(([id, name]) => ({
  id, name, section: "lotus", status: "active", revision: 1, resource_revision: 1,
  project_path: `/workspace/${id}`, project_path_status: "configured", workspace_count: 1,
  schema_version: 3, workspace_bindings: [], created_at: at, updated_at: at,
}))

const sessions = [
  ["all-surface-session", "Alpha current", alphaId],
  ["alpha-unsectioned", "Alpha movable", alphaId],
  ["alpha-search", "Alpha searchable investigation", alphaId],
  ["beta-session", "Beta independent", betaId],
].map(([id, title, projectId]) => ({
  id, title, project_id: projectId || undefined, title_version: 1, kind: "root", pinned: false,
  root_session_id: id, parent_session_id: null, spawn_depth: 0,
  model: "fixture-model", model_ref: { provider: "fixture-provider", model: "fixture-model" },
  created_at: at, updated_at: at, last_activity_at: at, message_count: 0,
  has_attachments: false, is_running: false, last_run_status: "completed",
  has_pending_question: false, running_child_count: 0, subagent_count: 0,
  permission_mode: "default", bypass_permissions: false,
  root_orchestration_only: false, thinking_mode: "standard", reasoning_effort: "medium",
  root_mode_transition_epoch: 0, root_mode_birth_token: "a".repeat(64),
}))

const toSidebar = (preference: Preferences["projects"][string]): ProjectSidebar => ({
  sections: structuredClone(preference.sections), session_sections: { ...preference.sessionSections }, hidden_legacy: preference.hiddenLegacy,
})
const emptySidebar = (): ProjectSidebar => ({ sections: [], session_sections: {}, hidden_legacy: false })
type ProjectWrite = { projectId: string; revision: string | undefined; body: PatchProjectRequest; status: number }

function sectionBackend(initialSidebar: "saved" | "empty" | "uninitialized" = "saved") {
  return {
    projects: Object.fromEntries(projects.map((project) => [project.id, {
      ...structuredClone(project), sidebar: initialSidebar === "uninitialized" ? null : initialSidebar === "empty" ? emptySidebar() : toSidebar(initialPreferences.projects[project.id]!),
    }])) as Record<string, ProjectManifest>,
    sessions: sessions.map((item) => ({ ...item, parent_session_id: item.parent_session_id as string | null })),
    writes: [] as ProjectWrite[],
    failNextPatch: null as number | null,
  }
}
type SectionBackend = ReturnType<typeof sectionBackend>

async function installSectionFixture(page: Page, options: {
  bootstrapCapabilities?: string[]; sessionFeatures?: string[]
  fresh?: boolean; backend?: SectionBackend; initialSidebar?: "saved" | "empty" | "uninitialized"; legacyPreferences?: Preferences
} = {}) {
  const backend = options.backend ?? sectionBackend(options.initialSidebar)
  // Interaction fixtures start with both trees disclosed. The fresh-profile
  // coverage below exercises the real defaults without any saved choices.
  if (!options.fresh) await page.addInitScript((projects) => {
    for (const [id, ids] of Object.entries(projects)) {
      for (const node of ["project:" + id, ...ids.map(section => "section:" + JSON.stringify([id, section]))]) {
        const key = "lotus.sidebar.project-disclosure.v1:" + node
        if (localStorage.getItem(key) === null) localStorage.setItem(key, "true")
      }
    }
  }, { [alphaId]: ["legacy", alphaEmpty, alphaInvestigation, null], [betaId]: ["legacy", betaEmpty, null] })
  await page.addInitScript(({ key, preferences }) => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus.sidebar.grouping-mode.v1", "project")
    if (localStorage.getItem("lotus_next_last_session") === null) localStorage.setItem("lotus_next_last_session", "all-surface-session")
    // Seed only the first load: acknowledged migration must stay cleared on reload.
    if (preferences && localStorage.getItem("section-fixture-legacy-seeded") === null) {
      localStorage.setItem(key, JSON.stringify(preferences))
      localStorage.setItem("section-fixture-legacy-seeded", "1")
    }
  }, { key: preferenceKey, preferences: options.legacyPreferences ?? null })
  const observation = await installArtifactRuntime(page, standaloneScenario, [], { bootstrapCapabilities: options.bootstrapCapabilities })
  const projectWrites = backend.writes
  const fixtureSessions = backend.sessions
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname
    if (path === "/api/v1/projects") return route.fulfill({ json: { projects: Object.values(backend.projects) } })
    const project = Object.values(backend.projects).find((item) => path === `/api/v1/projects/${item.id}`)
    if (project) {
      if (request.method() === "PATCH") {
        const body = request.postDataJSON() as PatchProjectRequest
        const revision = request.headers()["if-match"]
        const write: ProjectWrite = { projectId: project.id, revision, body, status: 200 }
        projectWrites.push(write)
        if (backend.failNextPatch !== null) {
          write.status = backend.failNextPatch
          backend.failNextPatch = null
          return route.fulfill({ status: write.status, json: { error: "Fixture save failed" } })
        }
        if (revision !== `"${project.revision}"`) {
          write.status = 412
          return route.fulfill({ status: 412, json: { error: "Project revision changed" } })
        }
        let sidebar = body.sidebar
        if (body.import_sidebar) {
          // A second client's stale import cannot overwrite the initialized snapshot.
          if (project.sidebar !== null) {
            write.status = 409
            return route.fulfill({ status: 409, json: { error: "Sidebar already initialized" } })
          }
          const imported = structuredClone(body.import_sidebar)
          imported.session_sections = Object.fromEntries(Object.entries(imported.session_sections).filter(([id]) =>
            fixtureSessions.some((session) => session.id === id && session.project_id === project.id && session.kind === "root" && session.parent_session_id === null),
          ))
          sidebar = imported
        }
        if (!sidebar) {
          write.status = 400
          return route.fulfill({ status: 400, json: { error: "Missing sidebar snapshot" } })
        }
        const allowed = new Set([...(project.section && !sidebar.hidden_legacy ? ["legacy"] : []), ...sidebar.sections.map((section) => section.id)])
        const valid = Object.entries(sidebar.session_sections).every(([id, sectionId]) =>
          fixtureSessions.some((session) => session.id === id && session.project_id === project.id && session.kind === "root" && session.parent_session_id === null)
          && (sectionId === null || allowed.has(sectionId)),
        )
        if (!valid) {
          write.status = 400
          return route.fulfill({ status: 400, json: { error: "Invalid sidebar assignment" } })
        }
        const saved = { ...project, sidebar: structuredClone(sidebar), revision: project.revision + 1 }
        backend.projects[project.id] = saved
        return route.fulfill({ json: saved, headers: { ETag: `"${saved.revision}"` } })
      }
      return route.fulfill({ json: project, headers: { ETag: `"${project.revision}"` } })
    }
    const resources = Object.values(backend.projects).find((item) => path === `/api/v1/projects/${item.id}/resources`)
    if (resources) return route.fulfill({ json: { project_id: resources.id, resource_revision: 1, resources: [] } })
    if (path === "/api/v1/sessions") {
      const kind = url.searchParams.get("kind")
      const root = url.searchParams.get("root_session_id")
      const selected = fixtureSessions.filter((item) => (!kind || item.kind === kind) && (!root || item.root_session_id === root))
      return route.fulfill({ json: { sessions: selected, total: selected.length, limit: 200, offset: 0, features: options.sessionFeatures } })
    }
    const session = fixtureSessions.find((item) => path === `/api/v1/sessions/${item.id}`)
    if (session) return route.fulfill({ json: { session }, headers: { ETag: '"1"' } })
    const history = fixtureSessions.find((item) => path === `/api/v1/history/${item.id}`)
    if (history) return route.fulfill({ json: { session_id: history.id, messages: [] } })
    const actor = fixtureSessions.find((item) => path === `/api/v1/actors/${item.id}/snapshot`)
    if (actor) return route.fulfill({ json: actorSnapshotFixture(actor.id, 0) })
    if (fixtureSessions.some((item) => path === `/api/v1/task/${item.id}`)) return route.fulfill({ json: { items: [] } })
    if (fixtureSessions.some((item) => path === `/api/v1/respond/${item.id}/pending`)) return route.fulfill({ json: { has_pending_question: false } })
    await route.fallback()
  })
  return { observation, projectWrites, fixtureSessions, backend }
}

const project = (page: Page, id: string) => page.locator(`[data-sidebar-project="${id}"]`)
const section = (scope: Locator, id: string) => scope.locator(`[data-section-id="${id}"]`)
const row = (scope: Locator, id: string) => scope.locator(`[data-sidebar-session="${id}"]`)
const disclosure = (scope: Locator) => scope.locator("button[aria-expanded]:not([aria-haspopup])").first()
const readPreferences = (page: Page) => page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? '{"version":1,"projects":{}}') as Preferences, preferenceKey)
const assignment = (backend: SectionBackend, projectId: string, sessionId: string) => backend.projects[projectId]?.sidebar?.session_sections[sessionId]

async function openSidebar(page: Page, phone: boolean) {
  if (phone) await page.getByRole("button", { name: "菜单", exact: true }).click()
  await expect(project(page, alphaId)).toBeVisible()
}

async function moveByMenu(page: Page, sessionRow: Locator, target: string) {
  await sessionRow.getByRole("button", { name: "会话操作", exact: true }).click()
  await page.getByRole("menuitem", { name: "移动到分区…", exact: true }).click()
  const destinations = page.getByRole("menu", { name: "移动到分区…", exact: true })
  await expect(destinations).toBeVisible()
  await destinations.getByRole("menuitem", { name: target, exact: true }).click()
}

const createdChatTitle = "Created destination chat"

async function recordNewChatRequests(page: Page, fixtureSessions: SectionBackend["sessions"]) {
  const requests: ChatRequest[] = []
  await page.route("**/api/v1/chat", (route) => {
    const request = route.request().postDataJSON() as ChatRequest
    requests.push(request)
    const id = "created-destination-chat"
    const created = {
      ...fixtureSessions[0]!, id, root_session_id: id, title: createdChatTitle, title_version: 2,
      project_id: request.project_id, workspace_path: request.workspace_path,
    }
    fixtureSessions.push(created)
    return route.fulfill({ json: { session_id: id, status: "started" } })
  })
  return requests
}

for (const grouping of ["Project", "Recent"]) {
  for (const entry of ["sidebar", "command palette"]) {
    test(`global New Chat from the ${entry} starts unassigned and accepts an explicit Project in ${grouping}`, async ({ page }, info) => {
      const { backend, fixtureSessions, projectWrites, observation } = await installSectionFixture(page)
      Object.assign(fixtureSessions[0]!, { workspace_path: "/worktrees/alpha-source" })
      const requests = await recordNewChatRequests(page, fixtureSessions)
      await page.goto(standaloneScenario.entryUrl)
      const title = page.getByRole("banner").getByRole("heading", { name: "Alpha current", exact: true })
      await expect(title).toBeVisible()
      const phone = info.project.name === "phone-chromium"
      if (phone && (entry === "sidebar" || grouping === "Recent")) {
        await page.getByRole("button", { name: "菜单", exact: true }).click()
      }
      if (grouping === "Recent") {
        await page.getByRole("button", { name: "切换为最近视图", exact: true }).click()
        await expect(page.getByRole("button", { name: "切换为项目视图", exact: true })).toBeVisible()
        if (phone && entry === "command palette") await page.keyboard.press("Escape")
      }
      await expect(title).toBeVisible()
      if (entry === "sidebar") {
        await page.getByRole("button", { name: "新建会话", exact: true }).click()
      } else {
        await page.keyboard.press("Control+k")
        await page.getByRole("option", { name: "新建对话", exact: true }).click()
      }
      await expect(page.getByRole("heading", { name: "今天想做什么？", exact: true })).toBeVisible()
      const destination = page.locator("[data-new-chat-destination]")
      await expect(destination).toHaveText("项目 · 不指定项目")
      await destination.click()
      const picker = page.getByRole("button", { name: /^选择项目(?: · .+)?$/ })
      await expect(picker).toHaveText("不指定项目")
      await picker.click()
      await page.getByRole("option").filter({ hasText: "/workspace/project-alpha" }).click()
      await expect(picker).toHaveText("Project Alpha")
      await expect(destination).toHaveText("项目 · Project Alpha")
      await expect(page.getByText("项目目录 · /workspace/project-alpha", { exact: true })).toBeVisible()
      if (info.project.name !== "tablet-chromium") {
        await info.attach("New Chat destination", {
          body: await page.screenshot({ animations: "disabled" }),
          contentType: "image/png",
        })
      }
      if (await page.getByRole("dialog", { name: "更多", exact: true }).isVisible()) await page.keyboard.press("Escape")
      if (grouping === "Project" && entry === "sidebar") {
        if (phone) await page.getByRole("button", { name: "菜单", exact: true }).click()
        await page.getByRole("button", { name: "切换为最近视图", exact: true }).click()
        if (phone) await page.keyboard.press("Escape")
        await revealComposerSettings(page)
        await expect(page.getByRole("button", { name: /^选择项目(?: · .+)?$/ })).toHaveText("Project Alpha")
        if (await page.getByRole("dialog", { name: "更多", exact: true }).isVisible()) await page.keyboard.press("Escape")
      }
      expect(requests).toEqual([])
      const message = "Start a fresh Project task"
      await page.getByRole("textbox", { name: "消息", exact: true }).fill(message)
      await page.getByRole("button", { name: "发送消息", exact: true }).click()
      await expect.poll(() => requests).toEqual([expect.objectContaining({
        message, project_id: alphaId, workspace_path: backend.projects[alphaId].project_path,
      })])
      await expect(page.getByRole("banner")).toContainText(createdChatTitle)
      expect(requests[0]).not.toHaveProperty("session_id")
      expect(projectWrites).toEqual([])
      expect(observation.pageErrors).toEqual([])
    })
  }
}

for (const destination of ["archived", "missing", "unconfigured", "explicitly unassigned"] as const) {
  test(`global New Chat sends without a Project when the destination is ${destination}`, async ({ page }, info) => {
    const { backend, fixtureSessions, projectWrites, observation } = await installSectionFixture(page)
    Object.assign(fixtureSessions[0]!, { workspace_path: "/worktrees/alpha-source" })
    if (destination === "archived") backend.projects[alphaId].status = "archived"
    if (destination === "missing") delete backend.projects[alphaId]
    if (destination === "unconfigured") {
      backend.projects[alphaId].project_path = null
      backend.projects[alphaId].project_path_status = "needs_configuration"
    }
    const requests = await recordNewChatRequests(page, fixtureSessions)
    const projectsLoaded = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/v1/projects")
    await page.goto(standaloneScenario.entryUrl)
    await projectsLoaded
    await expect(page.getByRole("banner").getByRole("heading", { name: "Alpha current", exact: true })).toBeVisible()
    if (info.project.name === "phone-chromium") await page.getByRole("button", { name: "菜单", exact: true }).click()
    await page.getByRole("button", { name: "新建会话", exact: true }).click()
    await expect(page.getByRole("heading", { name: "今天想做什么？", exact: true })).toBeVisible()
    await revealComposerSettings(page)
    const picker = page.getByRole("button", { name: /^选择项目(?: · .+)?$/ })
    if (destination === "explicitly unassigned") {
      await picker.click()
      await page.getByRole("option").filter({ hasText: "/workspace/project-alpha" }).click()
      await expect(picker).toHaveText("Project Alpha")
      await picker.click()
      await page.getByRole("option", { name: "不指定项目", exact: true }).click()
    }
    await expect(picker).toHaveText("不指定项目")
    await expect(page.getByText(/^项目目录 · /)).toHaveCount(0)
    if (await page.getByRole("dialog", { name: "更多", exact: true }).isVisible()) await page.keyboard.press("Escape")
    expect(requests).toEqual([])
    const message = "Start an unassigned task"
    await page.getByRole("textbox", { name: "消息", exact: true }).fill(message)
    await page.getByRole("button", { name: "发送消息", exact: true }).click()
    await expect.poll(() => requests).toEqual([expect.objectContaining({ message })])
    await expect(page.getByRole("banner")).toContainText(createdChatTitle)
    expect(requests[0]).not.toHaveProperty("project_id")
    expect(requests[0]).not.toHaveProperty("workspace_path")
    expect(requests[0]).not.toHaveProperty("session_id")
    expect(projectWrites).toEqual([])
    expect(observation.pageErrors).toEqual([])
  })
}

test("creating a section leaves existing and newly arrived sessions unsectioned until explicitly moved", async ({ page }, testInfo) => {
  const { observation, projectWrites, fixtureSessions, backend } = await installSectionFixture(page, { initialSidebar: "empty" })
  let socket: WebSocketRoute | undefined
  let feedSubscriptions = 0
  await page.routeWebSocket(/.*/, (webSocket) => {
    socket = webSocket
    webSocket.onMessage((raw) => {
      const frame = JSON.parse(String(raw)) as { type?: string; ch?: string }
      if (frame.type === "hello") webSocket.send(JSON.stringify({ type: "welcome" }))
      if (frame.type === "ping") webSocket.send(JSON.stringify({ type: "pong" }))
      if (frame.type === "subscribe" && frame.ch === "feed") feedSubscriptions += 1
    })
  })
  await page.goto(standaloneScenario.entryUrl)
  await expect(page.getByRole("textbox", { name: "消息", exact: true })).toBeVisible()
  const phone = testInfo.project.name === "phone-chromium"
  await openSidebar(page, phone)
  const alpha = project(page, alphaId)
  const beta = project(page, betaId)
  expect(await page.evaluate((key) => localStorage.getItem(key), preferenceKey)).toBe(null)
  for (const id of ["all-surface-session", "alpha-unsectioned", "alpha-search"]) {
    await expect(row(section(alpha, "none"), id)).toBeVisible()
  }
  await expect(row(section(beta, "none"), "beta-session")).toBeVisible()
  await expect(section(alpha, "legacy").locator("[data-sidebar-session]")).toHaveCount(0)
  await expect(section(beta, "legacy").locator("[data-sidebar-session]")).toHaveCount(0)

  await alpha.getByRole("button", { name: "Project Alpha 项目操作", exact: true }).click()
  await page.getByRole("menuitem", { name: "创建分区", exact: true }).click()
  const create = page.getByRole("dialog", { name: "创建分区 · Project Alpha", exact: true })
  await create.getByRole("textbox", { name: "分区名称", exact: true }).fill("Fresh section")
  await create.getByRole("button", { name: "创建", exact: true }).click()
  const fresh = alpha.locator('[data-project-section="Fresh section"]')
  await expect(fresh).toContainText("0 个会话")
  await expect(fresh.locator("[data-sidebar-session]")).toHaveCount(0)
  const freshId = await fresh.getAttribute("data-section-id")
  for (const id of ["all-surface-session", "alpha-unsectioned", "alpha-search"]) {
    await expect(row(section(alpha, "none"), id)).toBeVisible()
  }
  expect(backend.projects[alphaId].sidebar!.session_sections).toEqual({})

  // A canonical backend creation notification refreshes the actual sidebar;
  // a new session must not inherit either the legacy or newest custom section.
  const newId = "alpha-newly-created"
  const newAt = "2026-10-06T00:01:00.000Z"
  fixtureSessions.push({ ...fixtureSessions[0]!, id: newId, root_session_id: newId, title: "Alpha new unsectioned", created_at: newAt, updated_at: newAt, last_activity_at: newAt })
  await expect.poll(() => feedSubscriptions).toBe(1)
  socket!.send(JSON.stringify({
    ch: "feed", seq: 1,
    event: { seq: 1, ts: newAt, session_id: newId, event: { type: "session_created", session_id: newId } },
  }))
  await expect(row(section(alpha, "none"), newId)).toBeVisible()
  await expect(fresh).toContainText("0 个会话")
  await expect(fresh.locator("[data-sidebar-session]")).toHaveCount(0)
  await expect(section(alpha, "legacy").locator("[data-sidebar-session]")).toHaveCount(0)
  expect(assignment(backend, alphaId, newId)).toBeUndefined()
  const emptyScreenshot = testInfo.outputPath("new-section-empty-default-none.png")
  await page.screenshot({ path: emptyScreenshot, animations: "disabled" })
  await testInfo.attach("New section stays empty while existing and new sessions remain unsectioned", { path: emptyScreenshot, contentType: "image/png" })

  await moveByMenu(page, row(alpha, "alpha-unsectioned"), "Fresh section")
  await expect(row(fresh, "alpha-unsectioned")).toBeVisible()
  await expect.poll(() => assignment(backend, alphaId, "alpha-unsectioned")).toBe(freshId)
  await moveByMenu(page, row(alpha, newId), "lotus")
  await expect(row(section(alpha, "legacy"), newId)).toBeVisible()
  await expect.poll(() => assignment(backend, alphaId, newId)).toBe("legacy")
  await page.reload()
  await expect(page.getByRole("textbox", { name: "消息", exact: true })).toBeVisible()
  await openSidebar(page, phone)
  await expect(row(fresh, "alpha-unsectioned")).toBeVisible()
  await expect(row(section(alpha, "legacy"), newId)).toBeVisible()
  await expect(row(section(alpha, "none"), "all-surface-session")).toBeVisible()
  await expect(row(section(alpha, "none"), "alpha-search")).toBeVisible()
  await expect(row(section(beta, "none"), "beta-session")).toBeVisible()
  expect(projectWrites.map(({ projectId, revision, status }) => ({ projectId, revision, status }))).toEqual([
    { projectId: alphaId, revision: '"1"', status: 200 },
    { projectId: alphaId, revision: '"2"', status: 200 },
    { projectId: alphaId, revision: '"3"', status: 200 },
  ])
  expect(await readPreferences(page)).toEqual({ version: 1, projects: {} })
  expect(observation.pageErrors).toEqual([])
  expect(observation.consoleErrors).toEqual([])
})

test("named sections stay inside their project and menu moves persist in the backend", async ({ page }, testInfo) => {
  const { observation, projectWrites, backend } = await installSectionFixture(page)
  const initialBeta = structuredClone(backend.projects[betaId])
  await page.goto(standaloneScenario.entryUrl)
  await expect(page.getByRole("textbox", { name: "消息", exact: true })).toBeVisible()
  const phone = testInfo.project.name === "phone-chromium"
  await openSidebar(page, phone)
  const alpha = project(page, alphaId)
  const beta = project(page, betaId)
  await expect(section(alpha, "legacy")).toHaveAttribute("data-project-section", "lotus")
  await expect(section(beta, "legacy")).toHaveAttribute("data-project-section", "lotus")
  await expect(row(section(alpha, "legacy"), "all-surface-session")).toBeVisible()
  await expect(row(section(beta, "none"), "beta-session")).toBeVisible()
  await expect(section(beta, "legacy").locator("[data-sidebar-session]")).toHaveCount(0)
  expect(assignment(backend, betaId, "beta-session")).toBeUndefined()
  await expect(row(section(alpha, "none"), "alpha-unsectioned")).toBeVisible()
  expect(await alpha.evaluate((element) => element.closest("[data-project-section]") === null)).toBe(true)
  expect(await beta.evaluate((element) => element.closest("[data-project-section]") === null)).toBe(true)

  await alpha.getByRole("button", { name: "Project Alpha 项目操作", exact: true }).click()
  await page.getByRole("menuitem", { name: "创建分区", exact: true }).click()
  const create = page.getByRole("dialog", { name: "创建分区 · Project Alpha", exact: true })
  await expect(create).toContainText("分区和会话归属会保存到服务端")
  await create.getByRole("textbox", { name: "分区名称", exact: true }).fill("Research")
  await create.getByRole("button", { name: "创建", exact: true }).click()
  await expect(create).toBeHidden()
  const research = alpha.locator('[data-project-section="Research"]')
  await disclosure(research).click()
  await expect(research).toContainText("拖动会话到这里")
  await expect(beta.locator('[data-project-section="Research"]')).toHaveCount(0)
  const researchId = await research.getAttribute("data-section-id")
  expect(researchId).toMatch(/^section:/)
  await moveByMenu(page, row(alpha, "alpha-unsectioned"), "Research")
  await expect(row(research, "alpha-unsectioned")).toBeVisible()
  await expect.poll(() => assignment(backend, alphaId, "alpha-unsectioned")).toBe(researchId)
  await expect(row(section(beta, "none"), "beta-session")).toBeVisible()
  expect(backend.projects[betaId]).toEqual(initialBeta)
  const groupedScreenshot = testInfo.outputPath("project-session-sections.png")
  await page.screenshot({ path: groupedScreenshot, animations: "disabled" })
  await testInfo.attach("Projects containing server-persisted sections", { path: groupedScreenshot, contentType: "image/png" })

  await page.reload()
  await expect(page.getByRole("textbox", { name: "消息", exact: true })).toBeVisible()
  await openSidebar(page, phone)
  await expect(row(research, "alpha-unsectioned")).toBeVisible()
  await expect(row(alpha, "alpha-unsectioned")).toHaveAttribute("data-session-project", alphaId)
  await moveByMenu(page, row(alpha, "alpha-unsectioned"), "无分区")
  await expect(row(section(alpha, "none"), "alpha-unsectioned")).toBeVisible()
  await expect.poll(() => assignment(backend, alphaId, "alpha-unsectioned")).toBe(null)
  // Removing an occupied section keeps the conversation in its canonical
  // project and records an explicit cleared assignment.
  await moveByMenu(page, row(alpha, "alpha-unsectioned"), "Research")
  await alpha.getByRole("button", { name: "Project Alpha 项目操作", exact: true }).click()
  await page.getByRole("menuitem", { name: "管理分区", exact: true }).click()
  const manage = page.getByRole("dialog", { name: "管理分区 · Project Alpha", exact: true })
  await manage.getByRole("button", { name: "移除分区 Research", exact: true }).click()
  await expect.poll(() => assignment(backend, alphaId, "alpha-unsectioned")).toBe(null)
  await manage.getByRole("button", { name: "取消", exact: true }).click()
  await expect(research).toHaveCount(0)
  await expect(row(section(alpha, "none"), "alpha-unsectioned")).toBeVisible()
  await expect(row(section(beta, "none"), "beta-session")).toBeVisible()
  await alpha.getByRole("button", { name: "Project Alpha 项目操作", exact: true }).click()
  await page.getByRole("menuitem", { name: "管理分区", exact: true }).click()
  await manage.getByRole("button", { name: "移除分区 lotus", exact: true }).click()
  await manage.getByRole("button", { name: "取消", exact: true }).click()
  await expect(section(alpha, "legacy")).toHaveCount(0)
  await expect(row(section(alpha, "none"), "all-surface-session")).toBeVisible()
  await expect(row(section(beta, "none"), "beta-session")).toBeVisible()
  await expect(section(beta, "legacy")).toBeVisible()
  expect(backend.projects[alphaId].sidebar!.hidden_legacy).toBe(true)
  expect(backend.projects[betaId]).toEqual(initialBeta)
  await page.reload()
  await expect(page.getByRole("textbox", { name: "消息", exact: true })).toBeVisible()
  await openSidebar(page, phone)
  await expect(section(alpha, "legacy")).toHaveCount(0)
  await expect(row(section(alpha, "none"), "all-surface-session")).toBeVisible()
  await expect(row(section(beta, "none"), "beta-session")).toBeVisible()
  await expect(section(beta, "legacy").locator("[data-sidebar-session]")).toHaveCount(0)
  expect(projectWrites.map((write) => write.revision)).toEqual(['"1"', '"2"', '"3"', '"4"', '"5"', '"6"'])
  expect(projectWrites.every((write) => write.projectId === alphaId && write.status === 200 && Object.keys(write.body).join() === "sidebar")).toBe(true)
  expect(await readPreferences(page)).toEqual({ version: 1, projects: {} })
  expect(observation.pageErrors).toEqual([])
  expect(observation.consoleErrors).toEqual([])
  const removedScreenshot = testInfo.outputPath("project-session-sections-after-removal.png")
  await page.screenshot({ path: removedScreenshot, animations: "disabled" })
  await testInfo.attach("Sessions retained after section removal", { path: removedScreenshot, contentType: "image/png" })
})

const handle = (scope: Locator, kind: "session" | "section", id: string) => scope.locator(`[data-sidebar-drag-handle="${kind}:${id}"]:not([inert])`)
const targetHeader = (target: Locator) => target.locator("[data-sidebar-section-header]").first()
async function pointerDrop(page: Page, source: Locator, target: Locator, reject = false) {
  await source.scrollIntoViewIfNeeded()
  // Dragging near the viewport edge can scroll the list. Measure the target
  // within its scrollable content so feedback cannot push the rows around.
  const contentTop = () => target.evaluate(node => {
    const list = node.closest(".overflow-y-auto")!
    return node.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop
  })
  const before = reject ? await contentTop() : 0
  const start = (await source.boundingBox())!
  const end = (await target.boundingBox())!
  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2)
  await page.mouse.down()
  await page.mouse.move(start.x + start.width / 2 + 8, start.y + start.height / 2 + 8)
  await expect(source).toHaveAttribute("data-sidebar-dragging", "true")
  await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2, { steps: 12 })
  const bucket = target.locator("xpath=ancestor-or-self::*[@data-sidebar-drop-target][1]")
  const explanation = page.locator("aside").getByRole("status").filter({ hasText: "暂不支持跨项目移动" })
  if (reject) {
    await expect(explanation).toBeInViewport()
    await expect(bucket).not.toHaveAttribute("data-drop-active", "true")
    expect(await contentTop()).toBeCloseTo(before, 0)
  } else {
    await expect(bucket).toHaveAttribute("data-drop-active", "true")
  }
  await page.mouse.up()
  if (reject) {
    await expect(source).not.toHaveAttribute("data-sidebar-dragging", "true")
    await expect(explanation).toBeInViewport()
    await expect(explanation).toBeHidden()
  }
}

async function keyboardPickup(page: Page, source: Locator) {
  await expect(source).toBeVisible()
  await expect(source).toBeEnabled()
  await expect(source).not.toHaveAttribute("data-dnd-dragging", "true")
  await source.focus()
  await page.keyboard.press("Space")
  await expect(source).toHaveAttribute("data-sidebar-dragging", "true")
}
async function keyboardDrop(page: Page, source: Locator, target: Locator, before = false) {
  await expect(source).toBeVisible()
  await expect(source).toBeEnabled()
  const start = (await source.boundingBox())!
  const end = (await target.boundingBox())!
  await keyboardPickup(page, source)
  const destinationY = end.y + end.height * (before ? 0.25 : 0.5)
  const steps = Math.round((destinationY - start.y - start.height / 2) / 10)
  for (let index = 0; index < Math.abs(steps); index += 1) await page.keyboard.press(steps < 0 ? "ArrowUp" : "ArrowDown")
  await expect(target.locator("xpath=ancestor-or-self::*[@data-sidebar-drop-target][1]")).toHaveAttribute("data-drop-active", "true")
  await page.keyboard.press("Space")
}

async function sidebarGeometryFrames(scope: Locator, sessionId: string, count: number) {
  return scope.evaluate(async (projectElement, { sessionId, count }) => {
    const browser = projectElement.ownerDocument.defaultView!
    const sidebar = projectElement.closest("aside")!
    const list = projectElement.closest(".overflow-y-auto")!
    const measure = (element: { getBoundingClientRect(): { x: number; y: number; width: number; height: number } }) => {
      const { x, y, width, height } = element.getBoundingClientRect()
      return { x, y, width, height }
    }
    const samples = []
    for (let frame = 0; frame < count; frame += 1) {
      await new Promise<void>((resolve) => browser.requestAnimationFrame(() => resolve()))
      const source = projectElement.querySelector(`[data-sidebar-session="${sessionId}"]`)!
      samples.push({
        rects: {
          source: measure(source),
          label: measure(source.querySelector("button")!),
          peer: measure(projectElement.querySelector('[data-sidebar-session="alpha-search"]')!),
          header: measure(projectElement.firstElementChild!),
        },
        scrollTop: list.scrollTop,
        feedbackElements: sidebar.querySelectorAll("[data-dnd-dragging], [data-dnd-placeholder]").length,
      })
    }
    return samples
  }, { sessionId, count })
}

type SidebarGeometry = Awaited<ReturnType<typeof sidebarGeometryFrames>>[number]
function expectStableSidebarGeometry(samples: SidebarGeometry[], baseline: SidebarGeometry) {
  for (const sample of samples) {
    for (const key of ["source", "label", "peer", "header"] as const) {
      for (const dimension of ["x", "y", "width", "height"] as const) {
        expect(Math.abs(sample.rects[key][dimension] - baseline.rects[key][dimension]), `${key}.${dimension}`).toBeLessThanOrEqual(0.5)
      }
    }
    expect(Math.abs(sample.scrollTop - baseline.scrollTop)).toBeLessThanOrEqual(0.5)
    expect(sample.feedbackElements).toBe(0)
  }
}

for (const theme of ["light", "dark"] as const) {
  for (const gesture of ["pointer", "keyboard"] as const) {
    test(`sidebar release stays still during a pending ${gesture} move in ${theme}`, async ({ page }, testInfo) => {
      test.skip(testInfo.project.name !== "desktop-chromium", "paired-theme desktop release geometry")
      await page.emulateMedia({ colorScheme: theme, reducedMotion: gesture === "keyboard" ? "reduce" : "no-preference" })
      await page.addInitScript((mode) => localStorage.setItem("copilot_ui_theme_v1", mode), theme)
      const { observation, projectWrites, backend } = await installSectionFixture(page)
      let release!: () => void
      const pending = new Promise<void>((resolve) => { release = resolve })
      let pendingRequests = 0
      await page.route(`**/api/v1/projects/${alphaId}`, async (route) => {
        if (route.request().method() === "PATCH") { pendingRequests += 1; await pending }
        await route.fallback()
      })
      try {
        await page.goto(standaloneScenario.entryUrl)
        await openSidebar(page, false)
        expect(await page.locator("html").evaluate((element) => element.classList.contains("dark"))).toBe(theme === "dark")
        await expect(page.locator("aside").getByText("Bodhi", { exact: true })).toHaveCSS("font-weight", theme === "dark" ? "500" : "600")
        const alpha = project(page, alphaId)
        const source = handle(alpha, "session", "alpha-unsectioned")
        await expect(source).toBeVisible()
        await source.scrollIntoViewIfNeeded()
        const sourceElement = await source.elementHandle()
        const [before] = await sidebarGeometryFrames(alpha, "alpha-unsectioned", 1)
        const destination = targetHeader(section(alpha, alphaEmpty))
        if (gesture === "pointer") await pointerDrop(page, source, destination)
        else await keyboardDrop(page, source, destination)
        await expect.poll(() => pendingRequests).toBe(1)
        await expect(alpha).toHaveAttribute("aria-busy", "true")
        await expect(source).toHaveCount(1)
        await expect(source).toBeDisabled()
        expect(await sourceElement!.evaluate((element) => element.isConnected)).toBe(true)
        await expect(handle(alpha, "session", "alpha-search")).toBeDisabled()
        await expect(handle(project(page, betaId), "session", "beta-session")).toBeEnabled()
        expect(assignment(backend, alphaId, "alpha-unsectioned")).toBe(null)
        const pendingFrames = await sidebarGeometryFrames(alpha, "alpha-unsectioned", 12)
        expectStableSidebarGeometry(pendingFrames, before)
        const saving = page.locator("aside").getByRole("status").filter({ hasText: "正在保存分区" })
        await expect(saving).toBeVisible()
        expect(await saving.evaluate((element) => !!element.closest(".overflow-y-auto"))).toBe(false)
        await testInfo.attach(`sidebar-pending-${gesture}-${theme}`, { body: await page.screenshot(), contentType: "image/png" })
        release()
        await expect(row(section(alpha, alphaEmpty), "alpha-unsectioned")).toBeVisible()
        await expect(alpha).toHaveAttribute("aria-busy", "false")
        await expect(source).toBeEnabled()
        if (gesture === "keyboard") await expect(source).toBeFocused()
        const committedFrames = await sidebarGeometryFrames(alpha, "alpha-unsectioned", 12)
        expectStableSidebarGeometry(committedFrames, committedFrames[0])
        expect(projectWrites).toHaveLength(1)
        expect(projectWrites[0]).toMatchObject({ projectId: alphaId, revision: '"1"', status: 200 })
        await expect(saving).toHaveCount(0)
        await testInfo.attach(`sidebar-release-geometry-${gesture}-${theme}`, {
          body: JSON.stringify({ before, pendingFrames, committedFrames }), contentType: "application/json",
        })
        expect(observation.pageErrors).toEqual([])
        expect(observation.consoleErrors).toEqual([])
      } finally {
        release()
      }
    })
  }
}

test("internal pointer drag accepts empty sections and rejects cross-project and forged native identities", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium", "pointer acceptance; touch and keyboard have independent cases")
  const { observation, projectWrites, backend } = await installSectionFixture(page)
  await page.goto(standaloneScenario.entryUrl)
  await openSidebar(page, false)
  const alpha = project(page, alphaId)
  const beta = project(page, betaId)
  const empty = section(alpha, alphaEmpty)
  await expect(empty).toContainText("拖动会话到这里")
  const movable = row(alpha, "alpha-unsectioned")
  await expect(movable).toHaveAttribute("draggable", "false")
  await pointerDrop(page, handle(alpha, "session", "alpha-unsectioned"), targetHeader(empty))
  await expect(row(empty, "alpha-unsectioned")).toBeVisible()
  await expect.poll(() => assignment(backend, alphaId, "alpha-unsectioned")).toBe(alphaEmpty)
  const beforeCrossProject = structuredClone(backend.projects)
  const grip = handle(beta, "session", "beta-session")
  await expect(grip).toHaveAttribute("title", /同一项目/)
  await expect(grip).toHaveAccessibleName(/同一项目.*Beta independent/)
  await pointerDrop(page, grip, targetHeader(empty), true)
  await expect(row(section(beta, "none"), "beta-session")).toBeVisible()
  expect(backend.projects).toEqual(beforeCrossProject)
  await empty.evaluate((element, payload) => {
    const browser = element.ownerDocument.defaultView!
    const transfer = new browser.DataTransfer()
    transfer.setData("application/x-lotus-sidebar-session", JSON.stringify(payload))
    element.dispatchEvent(new browser.DragEvent("drop", { bubbles: true, dataTransfer: transfer }))
  }, { projectId: alphaId, sessionId: "beta-session" })
  expect(backend.projects).toEqual(beforeCrossProject)
  await expect(row(empty, "beta-session")).toHaveCount(0)
  await page.reload()
  await expect(row(section(project(page, alphaId), alphaEmpty), "alpha-unsectioned")).toBeVisible()
  expect(projectWrites).toHaveLength(1)
  expect(projectWrites[0]).toMatchObject({ projectId: alphaId, revision: '"1"', status: 200 })
  const external = row(section(project(page, alphaId), alphaEmpty), "alpha-unsectioned")
  await external.getByRole("button", { name: "Alpha movable", exact: true }).dragTo(page.locator('[data-chat-body="true"][data-session-drop-target="main"]'))
  await expect(external.getByRole("button", { name: "Alpha movable", exact: true })).toHaveAttribute("aria-current", "page")
  await expect(external).toHaveAttribute("data-session-project", alphaId)
  expect(projectWrites).toHaveLength(1)
  expect(observation.pageErrors).toEqual([])
  expect(observation.consoleErrors).toEqual([])
})

test("loading the project drag chunk keeps navigation and folding usable without enabling mutations", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium", "delayed desktop code loading")
  const { observation, projectWrites } = await installSectionFixture(page)
  await page.addInitScript(() => localStorage.setItem("lotus.sidebar.grouping-mode.v1", "date"))
  let release!: () => void
  const pending = new Promise<void>((resolve) => { release = resolve })
  let requested = false
  await page.route("**/assets/SidebarProjectDrag-*.js", async (route) => {
    requested = true
    await pending
    await route.fallback()
  })
  await page.goto(standaloneScenario.entryUrl)
  const switcher = page.getByRole("button", { name: "切换为项目视图", exact: true })
  await switcher.click()
  await expect.poll(() => requested).toBe(true)
  const alpha = project(page, alphaId)
  const movable = row(alpha, "alpha-unsectioned")
  const open = movable.getByRole("button", { name: "Alpha movable", exact: true })
  const fold = disclosure(alpha)
  const beta = disclosure(project(page, betaId))
  const menu = movable.locator('button[aria-haspopup="menu"]')
  try {
    await page.getByRole("button", { name: "切换为最近视图", exact: true }).click()
    await expect(alpha).toHaveCount(0)
    await switcher.click()
    await expect(movable).toContainText("Alpha movable")
    await expect(open).toBeVisible()
    await open.click()
    await expect(open).toHaveAttribute("aria-current", "page")
    await fold.click()
    await expect(fold).toHaveAttribute("aria-expanded", "false")
    await expect(movable).toHaveCount(0)
    await fold.press("Enter")
    await expect(open).toBeVisible()
    await beta.click()
    await expect(beta).toHaveAttribute("aria-expanded", "false")
    await expect(alpha.locator("[data-sidebar-drag-handle], [data-sidebar-drop-target], [data-project-drop], [data-section-project]")).toHaveCount(0)
    await expect(movable).toHaveAttribute("draggable", "false")
    await expect(menu).toBeDisabled()
    await expect(alpha.locator('button[aria-haspopup="menu"]:enabled')).toHaveCount(0)
    await open.press("Shift+F10")
    await expect(page.getByRole("menu")).toHaveCount(0)
    await open.focus()
    const original = await open.elementHandle()
    const [before] = await sidebarGeometryFrames(alpha, "alpha-unsectioned", 1)
    release()
    await expect(handle(alpha, "session", "alpha-unsectioned")).toBeEnabled()
    await expect(open).toBeFocused()
    expect(await open.evaluate((current, prior) => current === prior, original)).toBe(true)
    await expect(beta).toHaveAttribute("aria-expanded", "false")
    expectStableSidebarGeometry(await sidebarGeometryFrames(alpha, "alpha-unsectioned", 3), before)
  } finally {
    release()
  }
  await movable.getByRole("button", { name: "会话操作", exact: true }).click()
  await page.getByRole("menuitem", { name: "重命名", exact: true }).click()
  const draft = project(page, alphaId).locator('input:not([placeholder])')
  await draft.fill("Retained rename draft")
  await expect(draft).toHaveValue("Retained rename draft")
  await expect(draft).toBeFocused()
  await draft.press("Escape")
  expect(projectWrites).toHaveLength(0)
  expect(observation.pageErrors).toEqual([])
  expect(observation.consoleErrors).toEqual([])
})

test("a missing project drag chunk leaves navigation and menu actions available", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium", "failed desktop code loading")
  const { observation, projectWrites } = await installSectionFixture(page)
  await page.route("**/assets/SidebarProjectDrag-*.js", (route) => route.abort())
  await page.goto(standaloneScenario.entryUrl)
  const alpha = project(page, alphaId)
  const movable = row(alpha, "alpha-unsectioned")
  const open = movable.getByRole("button", { name: "Alpha movable", exact: true })
  await open.click()
  await expect(open).toHaveAttribute("aria-current", "page")
  await movable.getByRole("button", { name: "会话操作", exact: true }).click()
  await expect(page.getByRole("menuitem", { name: "重命名", exact: true })).toBeVisible()
  await expect(alpha.locator("[data-sidebar-drag-handle], [data-sidebar-drop-target]")).toHaveCount(0)
  expect(projectWrites).toHaveLength(0)
  expect(observation.pageErrors).toEqual([])
})

test("keyboard internal moves restore connected focus and section order survives reload", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium", "desktop keyboard fixture")
  const { observation, backend, projectWrites } = await installSectionFixture(page)
  await page.goto(standaloneScenario.entryUrl)
  await openSidebar(page, false)
  const alpha = project(page, alphaId)
  await keyboardDrop(page, handle(alpha, "session", "alpha-unsectioned"), targetHeader(section(alpha, alphaEmpty)))
  await expect(row(section(alpha, alphaEmpty), "alpha-unsectioned")).toBeVisible()
  await expect(handle(alpha, "session", "alpha-unsectioned")).toBeFocused()
  await keyboardDrop(page, handle(alpha, "section", alphaInvestigation), targetHeader(section(alpha, alphaEmpty)), true)
  await expect.poll(() => backend.projects[alphaId].sidebar!.sections.map((item) => item.id)).toEqual([alphaInvestigation, alphaEmpty])
  expect(projectWrites).toHaveLength(2)
  await page.reload()
  await expect(project(page, alphaId).locator("[data-section-id]").nth(1)).toHaveAttribute("data-section-id", alphaInvestigation)
  await page.screenshot({ path: testInfo.outputPath("internal-keyboard-order.png"), animations: "disabled" })
  expect(observation.pageErrors).toEqual([])
  expect(observation.consoleErrors).toEqual([])
})

test("internal drag cancels during initialization, navigation, search and global dialogs without stale listeners", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium", "desktop interruption fixture")
  const { observation, projectWrites } = await installSectionFixture(page)
  await page.goto(standaloneScenario.entryUrl)
  await openSidebar(page, false)
  const alpha = project(page, alphaId)
  const source = handle(alpha, "session", "alpha-unsectioned")
  await source.focus()
  await page.keyboard.press("Space")
  await page.keyboard.press("Escape")
  await expect(source).not.toHaveAttribute("data-sidebar-dragging", "true")
  await keyboardPickup(page, source)
  await page.keyboard.press("Shift+F10")
  await expect(page.getByRole("menu")).toBeVisible()
  await expect(source).not.toHaveAttribute("data-sidebar-dragging", "true")
  await page.keyboard.press("Escape")
  await expect(page.getByRole("menu")).toHaveCount(0)
  await keyboardPickup(page, source)
  await page.keyboard.press("Meta+k")
  await expect(page.getByRole("dialog")).toBeVisible()
  await expect(source).not.toHaveAttribute("data-sidebar-dragging", "true")
  await page.keyboard.press("Escape")
  await keyboardPickup(page, source)
  await row(alpha, "alpha-search").locator("button").first().click()
  await expect(source).not.toHaveAttribute("data-sidebar-dragging", "true")
  await keyboardPickup(page, source)
  const search = page.getByPlaceholder("搜索会话")
  await search.click()
  await expect(source).not.toHaveAttribute("data-sidebar-dragging", "true")
  await search.fill("Alpha")
  await expect(search).toHaveValue("Alpha")
  await expect(source).toHaveCount(0)
  await search.fill("")
  await expect(source).toBeVisible()
  expect(projectWrites).toHaveLength(0)
  await keyboardDrop(page, source, targetHeader(section(alpha, alphaEmpty)))
  await expect(projectWrites).toHaveLength(1)
  expect(observation.pageErrors).toEqual([])
  expect(observation.consoleErrors).toEqual([])
})

test("a confirmed internal move does not reclaim focus after the user navigates during its pending save", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium", "pending-save focus ownership")
  const { observation, projectWrites } = await installSectionFixture(page)
  let release!: () => void
  const pending = new Promise<void>((resolve) => { release = resolve })
  let waiting = false
  await page.route(`**/api/v1/projects/${alphaId}`, async (route) => {
    if (route.request().method() === "PATCH") { waiting = true; await pending }
    await route.fallback()
  })
  await page.goto(standaloneScenario.entryUrl)
  await openSidebar(page, false)
  const alpha = project(page, alphaId)
  await keyboardDrop(page, handle(alpha, "session", "alpha-unsectioned"), targetHeader(section(alpha, alphaEmpty)))
  await expect.poll(() => waiting).toBe(true)
  await row(project(page, betaId), "beta-session").getByRole("button", { name: "Beta independent", exact: true }).click()
  const composer = page.getByRole("textbox", { name: "消息", exact: true })
  await composer.fill("New session draft")
  release()
  await expect(row(section(alpha, alphaEmpty), "alpha-unsectioned")).toBeVisible()
  await expect(composer).toBeFocused()
  await expect(composer).toHaveText("New session draft")
  await expect(row(project(page, betaId), "beta-session").locator('[aria-current="page"]')).toBeVisible()
  expect(projectWrites).toHaveLength(1)
  expect(observation.pageErrors).toEqual([])
  expect(observation.consoleErrors).toEqual([])
})

test("viewport resize and Settings page opening cancel held internal moves without committing", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium", "desktop resize and hidden-chat-shell fixture")
  const { observation, projectWrites } = await installSectionFixture(page)
  await page.route("**/api/v1/mcp/servers", (route) => route.fulfill({ json: { servers: [] } }))
  await page.goto(standaloneScenario.entryUrl)
  await openSidebar(page, false)
  const alpha = project(page, alphaId)
  const source = handle(alpha, "session", "alpha-unsectioned")
  const destination = targetHeader(section(alpha, alphaEmpty))
  const position = async () => {
    const start = (await source.boundingBox())!
    const end = (await destination.boundingBox())!
    await keyboardPickup(page, source)
    const steps = Math.round((end.y + end.height / 2 - start.y - start.height / 2) / 10)
    for (let index = 0; index < Math.abs(steps); index += 1) await page.keyboard.press(steps < 0 ? "ArrowUp" : "ArrowDown")
    await expect(section(alpha, alphaEmpty)).toHaveAttribute("data-drop-active", "true")
  }
  await position()
  await page.setViewportSize({ width: 1360, height: 900 })
  await expect(source).not.toHaveAttribute("data-sidebar-dragging", "true")
  expect(projectWrites).toHaveLength(0)
  await position()
  await page.getByRole("button", { name: "系统设置", exact: true }).click()
  const settings = settingsSurface(page)
  await expect(settings).toBeVisible()
  await expect(page.getByRole("dialog")).toHaveCount(0)
  await expect(page.locator('[data-slot="chat-shell"]')).toHaveAttribute("inert", "")
  await selectSettingsCategory(settings, "providers", "提供方")
  await settings.getByRole("button", { name: "新增", exact: true }).click()
  await settings.locator('[data-provider-preset="custom"]').click()
  const input = settings.getByRole("textbox", { name: "名称", exact: true })
  await input.fill("Settings draft")
  await input.press("Space")
  await input.press("x")
  await expect(input).toHaveValue("Settings draft x")
  expect(projectWrites).toHaveLength(0)
  await settings.getByRole("button", { name: "上一步", exact: true }).click()
  await page.getByRole("dialog").getByRole("button", { name: "放弃更改", exact: true }).click()
  await closeSettings(settings)
  await expect(source).toBeVisible()
  await keyboardDrop(page, source, destination)
  await expect(row(section(alpha, alphaEmpty), "alpha-unsectioned")).toBeVisible()
  expect(projectWrites).toHaveLength(1)
  expect(observation.pageErrors).toEqual([])
  expect(observation.consoleErrors).toEqual([])
})

test("internal moves keep failures and revision conflicts uncommitted until explicit retry", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium", "desktop persistence fixture")
  const { observation, backend, projectWrites } = await installSectionFixture(page)
  await page.goto(standaloneScenario.entryUrl)
  await openSidebar(page, false)
  const alpha = project(page, alphaId)
  const source = handle(alpha, "session", "alpha-unsectioned")
  const destination = targetHeader(section(alpha, alphaEmpty))
  backend.failNextPatch = 503
  await keyboardDrop(page, source, destination)
  await expect(alpha.getByRole("alert")).toHaveCount(0)
  await expect(page.getByRole("alert")).toContainText("分区未保存")
  expect(assignment(backend, alphaId, "alpha-unsectioned")).toBe(null)
  await keyboardDrop(page, source, destination)
  await expect.poll(() => assignment(backend, alphaId, "alpha-unsectioned")).toBe(alphaEmpty)
  backend.projects[alphaId].revision += 1
  const otherSource = handle(alpha, "session", "alpha-search")
  await keyboardDrop(page, otherSource, destination)
  await expect(page.getByRole("alert")).toContainText("已在其他客户端更新")
  expect(assignment(backend, alphaId, "alpha-search")).toBe(alphaInvestigation)
  await keyboardDrop(page, otherSource, destination)
  await expect.poll(() => assignment(backend, alphaId, "alpha-search")).toBe(alphaEmpty)
  expect(projectWrites.map((write) => write.status)).toEqual([503, 200, 412, 200])
  expect(observation.pageErrors).toEqual([])
})

test("touch internal handles move a session without selecting it or changing its Project", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === "desktop-chromium", "touch-enabled tablet and phone fixture")
  const { observation, backend, projectWrites } = await installSectionFixture(page, {
    bootstrapCapabilities: ["sessions.manual_categories.v1", "sessions.project_category_list.v1"],
  })
  Object.assign(backend.sessions[1]!, { category: null })
  await page.goto(standaloneScenario.entryUrl)
  await openSidebar(page, testInfo.project.name === "phone-chromium")
  const alpha = project(page, alphaId)
  const source = handle(alpha, "session", "alpha-unsectioned")
  await source.scrollIntoViewIfNeeded()
  const start = (await source.boundingBox())!
  const end = (await targetHeader(section(alpha, alphaEmpty)).boundingBox())!
  const session = await page.context().newCDPSession(page)
  const point = (x: number, y: number) => [{ x, y, radiusX: 1, radiusY: 1, force: 1, id: 1 }]
  await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: point(start.x + start.width / 2, start.y + start.height / 2) })
  // dnd-kit 0.5 uses a 250ms stationary hold before activating touch drags.
  await expect(source).toHaveAttribute("data-sidebar-dragging", "true")
  await expect(page.locator("[data-category-destinations]")).toHaveCount(0)
  for (let step = 1; step <= 10; step += 1) await session.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: point(start.x + start.width / 2 + (end.x + end.width / 2 - start.x - start.width / 2) * step / 10, start.y + start.height / 2 + (end.y + end.height / 2 - start.y - start.height / 2) * step / 10) })
  await expect(section(alpha, alphaEmpty)).toHaveAttribute("data-drop-active", "true")
  await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
  await expect(row(section(alpha, alphaEmpty), "alpha-unsectioned")).toBeVisible()
  expect(assignment(backend, alphaId, "alpha-unsectioned")).toBe(alphaEmpty)
  expect(projectWrites).toHaveLength(1)
  await expect(row(alpha, "all-surface-session").locator('[aria-current="page"]')).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath("internal-touch-move.png"), animations: "disabled" })
  expect(observation.pageErrors).toEqual([])
  expect(observation.consoleErrors).toEqual([])
})

test("legacy device sections import once and discard missing, foreign and child assignments", async ({ page }, testInfo) => {
  const backend = sectionBackend("uninitialized")
  backend.sessions.push({ ...backend.sessions[0]!, id: "alpha-child", title: "Hidden child", kind: "child", parent_session_id: "all-surface-session", spawn_depth: 1 })
  const legacyPreferences = structuredClone(initialPreferences)
  Object.assign(legacyPreferences.projects[alphaId].sessionSections, {
    "missing-session": alphaEmpty, "beta-session": alphaEmpty, "alpha-child": alphaEmpty,
  })
  const { observation, projectWrites } = await installSectionFixture(page, { backend, legacyPreferences })
  await page.goto(standaloneScenario.entryUrl)
  await expect(page.getByRole("textbox", { name: "消息", exact: true })).toBeVisible()
  const phone = testInfo.project.name === "phone-chromium"
  await openSidebar(page, phone)
  await expect.poll(() => backend.projects[alphaId].sidebar).toEqual(toSidebar(initialPreferences.projects[alphaId]))
  await expect.poll(() => backend.projects[betaId].sidebar).toEqual(toSidebar(initialPreferences.projects[betaId]))
  await expect.poll(() => readPreferences(page)).toEqual({ version: 1, projects: {} })
  await expect(row(section(project(page, alphaId), "legacy"), "all-surface-session")).toBeVisible()
  await expect(row(section(project(page, alphaId), alphaInvestigation), "alpha-search")).toBeVisible()
  await expect(row(section(project(page, betaId), "none"), "beta-session")).toBeVisible()
  expect(projectWrites).toHaveLength(2)
  expect(projectWrites.every((write) => write.revision === '"1"' && write.status === 200 && Object.keys(write.body).join() === "import_sidebar")).toBe(true)
  expect(projectWrites.find((write) => write.projectId === alphaId)!.body.import_sidebar!.session_sections).toMatchObject({
    "missing-session": alphaEmpty, "beta-session": alphaEmpty, "alpha-child": alphaEmpty,
  })
  await page.reload()
  await expect(page.getByRole("textbox", { name: "消息", exact: true })).toBeVisible()
  await openSidebar(page, phone)
  await expect(row(section(project(page, alphaId), "legacy"), "all-surface-session")).toBeVisible()
  expect(projectWrites).toHaveLength(2)
  expect(observation.pageErrors).toEqual([])
  expect(observation.consoleErrors).toEqual([])
})

test("server sections survive cleared storage and a clean browser, and stale local data cannot restore a deleted section", async ({ page, browser }, testInfo) => {
  const { observation, projectWrites, backend } = await installSectionFixture(page)
  await page.goto(standaloneScenario.entryUrl)
  await expect(page.getByRole("textbox", { name: "消息", exact: true })).toBeVisible()
  const phone = testInfo.project.name === "phone-chromium"
  await openSidebar(page, phone)
  const alpha = project(page, alphaId)
  await alpha.getByRole("button", { name: "Project Alpha 项目操作", exact: true }).click()
  await page.getByRole("menuitem", { name: "管理分区", exact: true }).click()
  const manage = page.getByRole("dialog", { name: "管理分区 · Project Alpha", exact: true })
  await manage.getByRole("button", { name: "移除分区 Empty target", exact: true }).click()
  await expect(manage.getByRole("button", { name: "移除分区 Empty target", exact: true })).toHaveCount(0)
  await manage.getByRole("button", { name: "取消", exact: true }).click()
  await moveByMenu(page, row(alpha, "alpha-unsectioned"), "Investigations")
  await expect(row(section(alpha, alphaInvestigation), "alpha-unsectioned")).toBeVisible()
  expect(projectWrites).toHaveLength(2)

  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await expect(page.getByRole("textbox", { name: "消息", exact: true })).toBeVisible()
  await openSidebar(page, phone)
  await expect(section(alpha, alphaEmpty)).toHaveCount(0)
  await expect(row(section(alpha, alphaInvestigation), "alpha-unsectioned")).toBeVisible()
  expect(await readPreferences(page)).toEqual({ version: 1, projects: {} })

  const cleanContext = await browser.newContext({
    viewport: page.viewportSize() ?? undefined,
    isMobile: phone, hasTouch: phone || testInfo.project.name === "tablet-chromium",
    colorScheme: "dark", locale: "zh-CN",
  })
  try {
    const cleanPage = await cleanContext.newPage()
    const clean = await installSectionFixture(cleanPage, { backend })
    await cleanPage.goto(standaloneScenario.entryUrl)
    await expect(cleanPage.getByRole("textbox", { name: "消息", exact: true })).toBeVisible()
    await openSidebar(cleanPage, phone)
    const cleanAlpha = project(cleanPage, alphaId)
    await expect(section(cleanAlpha, alphaEmpty)).toHaveCount(0)
    await expect(row(section(cleanAlpha, alphaInvestigation), "alpha-unsectioned")).toBeVisible()
    expect(await readPreferences(cleanPage)).toEqual({ version: 1, projects: {} })
    expect(projectWrites).toHaveLength(2)
    expect(clean.observation.pageErrors).toEqual([])
    expect(clean.observation.consoleErrors).toEqual([])
    const screenshot = testInfo.outputPath("server-sections-clean-browser.png")
    await cleanPage.screenshot({ path: screenshot, animations: "disabled" })
    await testInfo.attach("Server sections restored in a browser without local preferences", { path: screenshot, contentType: "image/png" })
  } finally {
    await cleanContext.close()
  }

  await page.evaluate(({ key, preferences }) => localStorage.setItem(key, JSON.stringify(preferences)), { key: preferenceKey, preferences: initialPreferences })
  await page.reload()
  await expect(page.getByRole("textbox", { name: "消息", exact: true })).toBeVisible()
  await openSidebar(page, phone)
  await expect(section(alpha, alphaEmpty)).toHaveCount(0)
  await expect(row(section(alpha, alphaInvestigation), "alpha-unsectioned")).toBeVisible()
  expect(await readPreferences(page)).toEqual(initialPreferences)
  expect(projectWrites).toHaveLength(2)
  expect(backend.projects[alphaId].sidebar!.sections.map((item) => item.id)).toEqual([alphaInvestigation])
  expect(observation.pageErrors).toEqual([])
  expect(observation.consoleErrors).toEqual([])
})

test("failed and conflicting section creation retains the draft until the server confirms a retry", async ({ page }, testInfo) => {
  const { observation, projectWrites, backend } = await installSectionFixture(page, { initialSidebar: "empty" })
  await page.goto(standaloneScenario.entryUrl)
  await expect(page.getByRole("textbox", { name: "消息", exact: true })).toBeVisible()
  const phone = testInfo.project.name === "phone-chromium"
  await openSidebar(page, phone)
  const alpha = project(page, alphaId)
  await alpha.getByRole("button", { name: "Project Alpha 项目操作", exact: true }).click()
  await page.getByRole("menuitem", { name: "创建分区", exact: true }).click()
  const create = page.getByRole("dialog", { name: "创建分区 · Project Alpha", exact: true })
  const name = create.getByRole("textbox", { name: "分区名称", exact: true })
  await name.fill("Research")
  backend.failNextPatch = 503
  await create.getByRole("button", { name: "创建", exact: true }).click()
  await expect(create.getByRole("alert")).toContainText("分区未保存")
  await expect(name).toHaveValue("Research")
  await expect(alpha.locator('[data-project-section="Research"]')).toHaveCount(0)
  expect(backend.projects[alphaId].revision).toBe(1)
  expect(backend.projects[alphaId].sidebar).toEqual(emptySidebar())

  // A different browser wins the same Project revision while this draft is open.
  const winnerId = "section:00000000-0000-4000-8000-000000000004"
  backend.projects[alphaId] = { ...backend.projects[alphaId], revision: 2, sidebar: {
    sections: [{ id: winnerId, name: "Other browser" }], session_sections: {}, hidden_legacy: false,
  } }
  await create.getByRole("button", { name: "创建", exact: true }).click()
  await expect(create.getByRole("alert")).toContainText("已在其他客户端更新")
  await expect(name).toHaveValue("Research")
  await expect(alpha.locator('[data-project-section="Research"]')).toHaveCount(0)
  await expect(section(alpha, winnerId)).toContainText("Other browser")
  expect(backend.projects[alphaId].sidebar!.sections).toEqual([{ id: winnerId, name: "Other browser" }])
  const screenshot = testInfo.outputPath("section-save-conflict-retains-draft.png")
  await page.screenshot({ path: screenshot, animations: "disabled" })
  await testInfo.attach("Conflicting save keeps the draft for an explicit retry", { path: screenshot, contentType: "image/png" })

  await create.getByRole("button", { name: "创建", exact: true }).click()
  await expect(create).toBeHidden()
  await expect(alpha.locator('[data-project-section="Research"]')).toContainText("0 个会话")
  expect(backend.projects[alphaId].sidebar!.sections.map((item) => item.name)).toEqual(["Other browser", "Research"])
  expect(projectWrites.map(({ revision, status }) => ({ revision, status }))).toEqual([
    { revision: '"1"', status: 503 }, { revision: '"1"', status: 412 }, { revision: '"2"', status: 200 },
  ])
  expect(await readPreferences(page)).toEqual({ version: 1, projects: {} })
  expect(observation.pageErrors).toEqual([])
  expect(observation.consoleErrors.every((message) => /status of (503|412)/.test(message))).toBe(true)
  expect(observation.errorResponses.map((response) => response.split(" ")[0])).toEqual(["503", "412"])
})

test("fresh Project view opens only the selected path and search leaves saved folds alone", async ({ page }, info) => {
  const backend = sectionBackend()
  backend.projects[betaId].sidebar!.session_sections["beta-session"] = betaEmpty
  const { observation, projectWrites } = await installSectionFixture(page, { backend, fresh: true })
  await page.goto(standaloneScenario.entryUrl)
  await openSidebar(page, info.project.name === "phone-chromium")
  const alpha = project(page, alphaId)
  const beta = project(page, betaId)
  await expect(row(section(alpha, "legacy"), "all-surface-session")).toBeVisible()
  await expect(disclosure(beta)).toHaveAttribute("aria-expanded", "false")
  for (const id of [alphaEmpty, alphaInvestigation, "none"]) {
    await expect(disclosure(section(alpha, id))).toHaveAttribute("aria-expanded", "false")
  }
  const folds = () => page.evaluate(() => Object.fromEntries(
    Object.entries(localStorage).filter(([key]) => key.startsWith("lotus.sidebar.project-disclosure.v1:")),
  ))
  expect(await folds()).toEqual({})
  await disclosure(beta).click()
  await expect(section(beta, "none")).toHaveCount(0)
  await expect(beta.locator("[data-project-drop]")).toBeVisible()
  const destination = section(beta, betaEmpty)
  await disclosure(destination).click()
  await expect(row(destination, "beta-session")).toBeVisible()
  await disclosure(destination).click()
  const saved = await folds()
  const search = page.getByPlaceholder("搜索会话", { exact: true })
  await search.fill("Beta independent")
  const hint = page.getByText("搜索期间临时展开匹配项", { exact: true })
  await expect(hint).toBeVisible()
  await expect(row(destination, "beta-session")).toBeVisible()
  await search.clear()
  await expect(hint).toHaveCount(0)
  await expect(disclosure(destination)).toHaveAttribute("aria-expanded", "false")
  expect(await folds()).toEqual(saved)
  await page.reload()
  await openSidebar(page, info.project.name === "phone-chromium")
  await expect(disclosure(beta)).toHaveAttribute("aria-expanded", "true")
  await expect(disclosure(destination)).toHaveAttribute("aria-expanded", "false")
  expect(projectWrites).toEqual([])
  expect(observation.pageErrors).toEqual([])
})

test("reload restores Project and Section folds around the active session", async ({ page }, testInfo) => {
  const { observation, projectWrites } = await installSectionFixture(page)
  await page.goto(standaloneScenario.entryUrl)
  const phone = testInfo.project.name === "phone-chromium"
  await openSidebar(page, phone)
  const alpha = project(page, alphaId)
  const alphaLegacy = section(alpha, "legacy")
  const beta = project(page, betaId)
  const activeRow = row(alphaLegacy, "all-surface-session")
  await expect(activeRow.locator('[aria-current="page"]')).toBeVisible()
  await disclosure(alphaLegacy).click()
  await disclosure(alpha).click()

  await page.reload()
  await openSidebar(page, phone)
  await expect(page.locator("header").getByText("Alpha current", { exact: true })).toBeVisible()
  await expect(disclosure(alpha)).toHaveAttribute("aria-expanded", "false")
  await expect(disclosure(beta)).toHaveAttribute("aria-expanded", "true")
  await expect(disclosure(section(beta, "legacy"))).toHaveAttribute("aria-expanded", "true")
  await expect(activeRow).toHaveCount(0)
  const screenshot = testInfo.outputPath("project-fold-restored.png")
  await page.screenshot({ path: screenshot, animations: "disabled" })
  await testInfo.attach("Project fold after reload", { path: screenshot, contentType: "image/png" })

  await disclosure(alpha).click()
  await expect(disclosure(alphaLegacy)).toHaveAttribute("aria-expanded", "false")
  await disclosure(alphaLegacy).click()
  await expect(activeRow.locator('[aria-current="page"]')).toBeVisible()
  await page.reload()
  await openSidebar(page, phone)
  await expect(disclosure(alpha)).toHaveAttribute("aria-expanded", "true")
  await expect(disclosure(alphaLegacy)).toHaveAttribute("aria-expanded", "true")
  await expect(activeRow.locator('[aria-current="page"]')).toBeVisible()
  expect(projectWrites).toEqual([])
  expect(observation.pageErrors).toEqual([])
  expect(observation.consoleErrors).toEqual([])
})

test("search by title or session ID reveals folded project sections", async ({ page }, testInfo) => {
  const { observation } = await installSectionFixture(page)
  await page.goto(standaloneScenario.entryUrl)
  await expect(page.getByRole("textbox", { name: "消息", exact: true })).toBeVisible()
  const phone = testInfo.project.name === "phone-chromium"
  await openSidebar(page, phone)
  const alpha = project(page, alphaId)
  const investigation = section(alpha, alphaInvestigation)
  const target = row(alpha, "alpha-search")
  await expect(target).toBeVisible()
  await disclosure(investigation).focus()
  await disclosure(investigation).press("Space")
  await expect(disclosure(investigation)).toHaveAttribute("aria-expanded", "false")
  await expect(target).toHaveCount(0)
  await disclosure(alpha).click()
  await expect(disclosure(alpha)).toHaveAttribute("aria-expanded", "false")
  const search = page.locator("aside").filter({ has: page.getByPlaceholder("搜索会话", { exact: true }) }).getByPlaceholder("搜索会话")
  await search.fill("Alpha searchable")
  await expect(target).toBeVisible()
  await search.fill("")
  await expect(disclosure(alpha)).toHaveAttribute("aria-expanded", "false")
  await expect(target).toHaveCount(0)
  await search.fill("  ALPHA-SEARCH  ")
  await expect(target).toBeVisible()
  await testInfo.attach("Session ID search result", {
    body: await page.screenshot({ animations: "disabled" }),
    contentType: "image/png",
  })
  await target.getByRole("button", { name: "Alpha searchable investigation", exact: true }).click()
  await expect(page.locator("header").getByText("Alpha searchable investigation", { exact: true })).toBeVisible()
  if (phone) await openSidebar(page, true)
  await search.fill("")
  await expect(disclosure(alpha)).toHaveAttribute("aria-expanded", "true")
  await expect(disclosure(investigation)).toHaveAttribute("aria-expanded", "true")
  await expect(target).toBeVisible()
  await expect(target).toHaveAttribute("data-session-project", alphaId)
  expect(observation.pageErrors).toEqual([])
  expect(observation.consoleErrors).toEqual([])
})

test("mark all as read clears collapsed completions across reloads and keeps running work", async ({ page }, info) => {
  const { fixtureSessions: [current, first, second, live] } = await installSectionFixture(page)
  const phone = info.project.name === "phone-chromium"
  const sidebar = page.locator('[data-slot="sidebar"]')
  const priority = sidebar.getByRole("region", { name: phone ? "优先" : "当前", exact: true })
  const shortcuts = priority.locator("[data-sidebar-session-shortcut]")
  const markAll = priority.getByRole("button", { name: "全部标为已读", exact: true })
  const dots = project(page, alphaId).locator("[data-sidebar-unread-dot]")
  for (const session of [first, second, live]) Object.assign(session, { is_running: true, last_run_status: "running" })
  await page.goto(standaloneScenario.entryUrl)
  await openSidebar(page, phone)
  await expect(shortcuts).toHaveCount(3)
  await expect(markAll).toHaveCount(0)

  // Two runs finish while the app is closed.
  for (const session of [first, second]) Object.assign(session, { is_running: false, last_run_status: "completed", message_count: 1 })
  await page.reload()
  await openSidebar(page, phone)
  await expect(dots).toHaveCount(2)
  await expect(priority.locator("details")).not.toHaveAttribute("open")
  await markAll.click()
  await expect(priority.locator("details")).not.toHaveAttribute("open")
  const expectRead = async () => {
    await expect(shortcuts).toHaveCount(1)
    await expect(shortcuts).toHaveAttribute("data-sidebar-session-shortcut", live.id)
    await expect(markAll).toHaveCount(0)
    await expect(dots).toHaveCount(0)
    await expect(row(sidebar, current.id).locator("[data-sidebar-session-open]")).toHaveAttribute("aria-current", "page")
  }
  await expectRead()
  await page.reload()
  await openSidebar(page, phone)
  await expectRead()
})

test("running and unread completion shortcuts keep their original section rows", async ({ page }, testInfo) => {
  const { observation, fixtureSessions, projectWrites } = await installSectionFixture(page)
  const target = fixtureSessions.find(({ id }) => id === "alpha-search")!
  const pinned = fixtureSessions.find(({ id }) => id === "beta-session")!
  pinned.pinned = true
  fixtureSessions.find(({ id }) => id === "alpha-unsectioned")!.message_count = 1
  const answer = { id: "background-answer", role: "assistant", content: "The background investigation finished." }
  const historyPath = `/api/v1/history/${target.id}`
  let answerSaved = false
  let holdHistory: Promise<void> | undefined
  await page.route((url) => url.pathname === historyPath, async (route) => {
    await holdHistory
    await route.fulfill({ json: { session_id: target.id, messages: answerSaved ? [{ ...answer, created_at: target.last_activity_at }] : [] } })
  })
  let socket: WebSocketRoute | undefined
  let subscribed = false
  await page.routeWebSocket(/.*/, (webSocket) => {
    socket = webSocket
    webSocket.onMessage((raw) => {
      const frame = JSON.parse(String(raw)) as { type?: string; ch?: string }
      if (frame.type === "hello") webSocket.send(JSON.stringify({ type: "welcome" }))
      if (frame.type === "ping") webSocket.send(JSON.stringify({ type: "pong" }))
      if (frame.type === "subscribe" && frame.ch === "feed") subscribed = true
    })
  })
  const publishRun = (session: typeof target, running: boolean, seq: number) => {
    const ts = new Date(Date.parse(at) + seq * 1000).toISOString()
    session.is_running = running
    session.last_run_status = running ? "running" : "completed"
    session.updated_at = ts
    session.last_activity_at = ts
    socket!.send(JSON.stringify({
      ch: "feed", seq,
      event: { seq, ts, session_id: session.id, event: {
        type: running ? "execution_started" : "complete", session_id: session.id,
      } },
    }))
  }

  const phone = testInfo.project.name === "phone-chromium"
  await page.emulateMedia({ colorScheme: phone ? "light" : "dark", reducedMotion: "reduce" })
  await page.goto(standaloneScenario.entryUrl)
  await openSidebar(page, phone)
  await expect.poll(() => subscribed).toBe(true)
  const sidebar = page.locator('[data-slot="sidebar"]')
  const alpha = project(page, alphaId)
  const investigation = section(alpha, alphaInvestigation)
  const priority = sidebar.getByRole("region", { name: phone ? "优先" : "当前", exact: true })
  const activity = priority.locator("summary")
  const revealActivity = async () => {
    await expect(activity).toBeVisible()
    if (!await priority.locator("details[open]").count()) await activity.click()
  }
  const shortcut = priority.locator(`button[data-sidebar-session-shortcut="${target.id}"]`)
  const sessionRow = row(investigation, target.id)
  const sessionButton = sessionRow.getByRole("button", { name: target.title, exact: true })
  const pinnedButton = row(sidebar, pinned.id).getByRole("button", { name: pinned.title, exact: true })
  const runningIcon = (button: Locator) => button.locator("[data-session-running]")
  const expectLeadingSpinner = async (button: Locator) => {
    const spinner = runningIcon(button)
    const title = button.getByText(target.title, { exact: true })
    await expect(spinner).toBeVisible()
    await expect(spinner).toBeEmpty()
    await expect(title).toBeVisible()
    const iconBounds = (await spinner.boundingBox())!
    const titleBounds = (await title.boundingBox())!
    expect(iconBounds.x + iconBounds.width).toBeLessThanOrEqual(titleBounds.x)
  }

  await expect(sessionRow).toBeVisible()
  await expect(pinnedButton).toBeVisible()
  await disclosure(investigation).click()
  await disclosure(alpha).click()
  await expect(priority).toHaveCount(0)

  publishRun(target, true, 1)
  await expect(activity).toContainText("运行中")
  await expect(shortcut).toBeHidden()
  await activity.focus()
  await activity.press("Enter")
  await expect(shortcut).toHaveAccessibleName(target.title)
  await expect(shortcut).toHaveAccessibleDescription(phone ? "运行中" : "Project Alpha 运行中")
  await expectLeadingSpinner(shortcut)
  await expect(disclosure(alpha)).toHaveAttribute("aria-expanded", "false")
  await expect(sessionRow).toHaveCount(0)

  await shortcut.click()
  await expect(page.locator("header").getByText(target.title, { exact: true })).toBeVisible()
  if (phone) await openSidebar(page, true)
  await expect(disclosure(alpha)).toHaveAttribute("aria-expanded", "true")
  await expect(disclosure(investigation)).toHaveAttribute("aria-expanded", "true")
  await expect(sessionButton).toHaveAttribute("aria-current", "page")
  await expect(sessionButton).toHaveAccessibleDescription("运行中")
  await expectLeadingSpinner(sessionButton)
  await expect(row(sidebar, target.id)).toHaveCount(1)
  await revealActivity()
  await expect(shortcut).toBeVisible()
  await expect(shortcut).not.toHaveAttribute("aria-current", "page")

  const screenshot = testInfo.outputPath("sidebar-priority.png")
  await sidebar.screenshot({ path: screenshot, animations: "disabled" })
  await testInfo.attach("Priority shortcut and session in its original section", { path: screenshot, contentType: "image/png" })

  await pinnedButton.click()
  await expect(page.locator("header").getByText(pinned.title, { exact: true })).toBeVisible()
  if (phone) await openSidebar(page, true)
  await sessionButton.click()
  await expect(page.locator("header").getByText(target.title, { exact: true })).toBeVisible()
  if (phone) await openSidebar(page, true)

  publishRun(target, false, 2)
  await expect(priority).toHaveCount(0)
  await expect(sessionButton).toBeVisible()
  await expect(sessionButton).toHaveAttribute("aria-current", "page")
  await expect(runningIcon(sessionButton)).toHaveCount(0)

  await pinnedButton.click()
  await expect(page.locator("header").getByText(pinned.title, { exact: true })).toBeVisible()
  if (phone) await openSidebar(page, true)
  publishRun(pinned, true, 3)
  publishRun(target, true, 4)
  const shortcuts = priority.locator("[data-sidebar-session-shortcut]")
  const shortcutOrder = () => shortcuts.evaluateAll((buttons) => buttons.map((button) => button.getAttribute("data-sidebar-session-shortcut")))
  await revealActivity()
  await expect(shortcuts).toHaveCount(2)
  await expect(shortcut).toHaveAccessibleDescription(phone ? "运行中" : "Project Alpha 运行中")
  const runningOrder = await shortcutOrder()

  // History has the answer before the list summary reports the new count.
  answerSaved = true
  publishRun(target, false, 5)
  await expect(shortcut).toHaveAccessibleName(target.title)
  await expect(shortcut).toHaveAccessibleDescription(phone ? "未读消息" : "Project Alpha 未读消息")
  await expect(runningIcon(shortcut)).toHaveCount(0)
  await expect.poll(shortcutOrder).toEqual(phone ? runningOrder : [pinned.id, target.id])

  const heldHistory = Promise.withResolvers<void>()
  holdHistory = heldHistory.promise
  try {
    const historyRead = page.waitForRequest((request) => new URL(request.url()).pathname === historyPath)
    await shortcut.click()
    await historyRead
    await expect(page.locator("header").getByText(target.title, { exact: true })).toBeVisible()
    await expect(page.locator("[data-message-list-content]").first()).not.toContainText(answer.content)
    if (phone) await openSidebar(page, true)
    await expect(shortcut).toHaveAccessibleDescription(phone ? "未读消息" : "Project Alpha 未读消息")
    // Reload only after the new selection has read its pending question. WebKit
    // otherwise reports a cancelled fetch while the other history is still held.
    const pending = page.waitForResponse(response =>
      new URL(response.url()).pathname === "/api/v1/respond/" + pinned.id + "/pending")
    await pinnedButton.click()
    await expect(page.locator("header").getByText(pinned.title, { exact: true })).toBeVisible()
    await (await pending).finished()
  } finally {
    holdHistory = undefined
    heldHistory.resolve()
  }
  target.message_count = 1

  await page.reload()
  await openSidebar(page, phone)
  await expect(page.locator("header").getByText(pinned.title, { exact: true })).toBeVisible()
  await expect(activity).toContainText("未读消息")
  await revealActivity()
  await expect(shortcut).toHaveAccessibleDescription(phone ? "未读消息" : "Project Alpha 未读消息")
  await expect.poll(shortcutOrder).toEqual(phone ? runningOrder : [pinned.id, target.id])
  const unreadScreenshot = testInfo.outputPath("sidebar-priority-unread.png")
  await sidebar.screenshot({ path: unreadScreenshot, animations: "disabled" })
  await testInfo.attach("Unread completion stays in Priority", { path: unreadScreenshot, contentType: "image/png" })

  await shortcut.click()
  await expect(page.locator("[data-message-list-content]").first()).toContainText(answer.content)
  if (phone) await openSidebar(page, true)
  await expect(shortcut).toHaveCount(0)
  await expect(shortcuts).toHaveCount(1)
  await expect(sessionRow).toHaveCount(1)
  await expect(sessionButton).toHaveAttribute("aria-current", "page")
  await expect(sessionButton).toHaveAccessibleDescription("")
  expect(projectWrites).toEqual([])
  expect(observation.pageErrors).toEqual([])
  expect(observation.consoleErrors).toEqual([])
})

async function openCategories(page: Page, phone: boolean) {
  await page.goto(standaloneScenario.entryUrl)
  await expect(page.getByRole("textbox", { name: "消息", exact: true })).toBeVisible()
  await openSidebar(page, phone)
  await project(page, alphaId).getByRole("button", { name: "Project Alpha 项目操作", exact: true }).click()
  await page.getByRole("menuitem", { name: "按分类浏览会话", exact: true }).click()
  return page.getByRole("dialog", { name: "按分类浏览会话 · Project Alpha", exact: true })
}

test("Project category browsing requires both Host capabilities before any scoped request", async ({ page }, info) => {
  await installSectionFixture(page, { bootstrapCapabilities: ["sessions.manual_categories.v1"] })
  const reads: string[] = []
  page.on("request", (request) => {
    const url = new URL(request.url())
    if (url.pathname.endsWith("/session-categories") || (url.pathname.endsWith("/sessions") && url.searchParams.has("project_id"))) reads.push(url.pathname)
  })
  const dialog = await openCategories(page, info.project.name === "phone-chromium")
  await expect(dialog.getByRole("status")).toHaveText("当前 Bamboo 版本不支持按分类浏览会话。")
  expect(reads).toEqual([])
  await dialog.getByRole("button", { name: "关闭", exact: true }).click()
  await row(project(page, alphaId), "all-surface-session").getByRole("button", { name: "会话操作", exact: true }).click()
  await expect(page.getByRole("menuitem", { name: "移动到分区…" })).toBeVisible()
  await expect(page.getByRole("menuitem", { name: "移动到分类…" })).toHaveCount(0)
})

test("Project category browsing keeps exact names and older roots across Host pages", async ({ page }, info) => {
  const { observation, fixtureSessions, projectWrites } = await installSectionFixture(page, {
    bootstrapCapabilities: ["sessions.manual_categories.v1", "sessions.project_category_list.v1"],
  })
  const roots = fixtureSessions.filter((row) => row.project_id === alphaId)
    .map((row) => ({ ...row, category: row.id === "alpha-unsectioned" ? null : "*" }))
  const reads: string[] = []
  let releaseSlow!: () => void
  const slow = new Promise<void>((resolve) => { releaseSlow = resolve })
  let fail = true
  await page.route("**/api/v1/projects/project-alpha/session-categories", (route) => route.fulfill({
    json: { categories: [{ name: "*", session_count: 2 }, { name: "__new__", session_count: 1 }, { name: "Slow", session_count: 1 }] },
  }))
  await page.route("**/api/v1/sessions?*", async (route) => {
    const params = new URL(route.request().url()).searchParams
    if (!params.has("project_id")) {
      if (params.get("kind") !== "root") return route.fallback()
      // A second client created this root after the global index was loaded.
      const initial = fixtureSessions.filter((row) => row.id !== "alpha-search")
      return route.fulfill({ json: { sessions: initial, total: initial.length, offset: 0, limit: 200 } })
    }
    reads.push(params.toString())
    if (params.get("category") === "Slow") await slow
    if (fail) {
      fail = false
      return route.fulfill({ status: 400, json: { error: "unavailable" } })
    }
    const offset = Number(params.get("offset"))
    const selected = roots.filter((row) => params.get("uncategorized") === "true" ? row.category === null
      : !params.has("category") || row.category === params.get("category"))
    return route.fulfill({ json: {
      sessions: selected.slice(offset, offset + 1), total: selected.length, limit: 1, offset,
      next_offset: offset + 1 < selected.length ? offset + 1 : undefined,
    } })
  })
  const dialog = await openCategories(page, info.project.name === "phone-chromium")
  await expect(dialog.getByRole("alert")).toBeVisible()
  await dialog.getByRole("button", { name: "重试" }).click()
  await expect(dialog.getByRole("status")).toHaveText("匹配 3 个会话")
  await expect(dialog.getByText("Beta independent")).toHaveCount(0)
  const filter = async (label: string) => {
    await dialog.getByRole("button", { name: "会话分类", exact: true }).click()
    const list = page.getByRole("listbox", { name: "会话分类" })
    await expect(list.getByText("该分类共 2 个会话")).toBeVisible()
    await list.getByText(label, { exact: true }).click()
  }
  await filter("__new__")
  await expect(dialog.getByRole("status")).toHaveText("当前分类下没有会话。")
  await filter("Slow")
  await expect.poll(() => reads.at(-1)).toContain("category=Slow")
  await expect(dialog.getByRole("status")).toHaveText("正在加载会话…")
  await filter("未分类")
  await expect(dialog.getByRole("status")).toHaveText("匹配 1 个会话")
  releaseSlow()
  await expect(dialog.getByText("Alpha movable")).toBeVisible()
  await filter("*")
  await expect(dialog.getByRole("status")).toHaveText("匹配 2 个会话")
  await expect(dialog.getByText("Alpha movable")).toHaveCount(0)
  expect(reads.every((read) => read.includes("kind=root&project_id=project-alpha"))).toBe(true)
  expect(reads.some((read) => read.includes("offset=1&kind=root&project_id=project-alpha&category=*"))).toBe(true)
  await page.screenshot({ path: info.outputPath("category-browser.png"), animations: "disabled" })
  const restored = page.waitForRequest("**/api/v1/sessions/alpha-search", { timeout: 5000 })
  await dialog.getByRole("button", { name: "Alpha searchable investigation" }).click()
  await restored
  await expect(page.locator("header").getByText("Alpha searchable investigation", { exact: true })).toBeVisible()
  expect(projectWrites).toEqual([])
  expect(observation.pageErrors).toEqual([])
})

test("Project category browsing preserves the current chat if a new result vanished", async ({ page }, info) => {
  const { fixtureSessions } = await installSectionFixture(page, {
    bootstrapCapabilities: ["sessions.manual_categories.v1", "sessions.project_category_list.v1"],
  })
  await page.route("**/api/v1/projects/project-alpha/session-categories", (route) => route.fulfill({ json: { categories: [] } }))
  await page.route("**/api/v1/sessions?*project_id=project-alpha*", (route) => route.fulfill({ json: {
    sessions: [{ ...fixtureSessions[0], id: "vanished", root_session_id: "vanished", title: "Gone", category: null }],
    total: 1, limit: 1000, offset: 0,
  } }))
  await page.route("**/api/v1/sessions/vanished", (route) => route.fulfill({ status: 404, json: { error: "missing" } }))
  const dialog = await openCategories(page, info.project.name === "phone-chromium")
  await dialog.getByRole("button", { name: "Gone", exact: true }).click()
  await expect(page.getByText("此项目中已无法访问该会话。请重新打开分类列表以刷新。")).toBeVisible()
  await expect(page.locator("header").getByText("Alpha current", { exact: true })).toBeVisible()
  expect(await page.evaluate(() => localStorage.getItem("lotus_next_last_session"))).toBe("all-surface-session")
})

test("Root category editing keeps the draft and uses the exact receipt for Undo", async ({ page }, info) => {
  const { fixtureSessions, projectWrites, observation } = await installSectionFixture(page, {
    bootstrapCapabilities: ["sessions.manual_categories.v1", "sessions.project_category_list.v1"],
  })
  const root = Object.assign(fixtureSessions[0]!, { category: null as string | null, subagent_count: 1 })
  fixtureSessions.push({ ...root, id: "child", title: "Child", kind: "child", parent_session_id: root.id, spawn_depth: 1 })
  const writes: unknown[] = []
  let revision = 1
  let release!: () => void
  const pending = new Promise<void>((resolve) => { release = resolve })
  let inventoryState: "ready" | "fail" | "retry" = "ready"
  let releaseInventory!: () => void
  const slowInventory = new Promise<void>((resolve) => { releaseInventory = resolve })
  let retryStarted = false
  await page.route("**/api/v1/projects/project-alpha/session-categories", async (route) => {
    if (inventoryState === "fail") {
      inventoryState = "retry"
      return route.fulfill({ status: 400, json: { error: "inventory unavailable" } })
    }
    if (inventoryState === "retry") {
      retryStarted = true
      await slowInventory
      inventoryState = "ready"
    }
    return route.fulfill({ json: { categories: ["*", "__new__"].map((name) => ({ name, session_count: 1 })) } })
  })
  await page.route("**/api/v1/sessions/all-surface-session", async (route) => {
    const request = route.request()
    if (request.method() === "PATCH") {
      const tag = request.headers()["if-match"]
      const body = request.postDataJSON()
      writes.push([tag, body])
      if (writes.length === 1) return route.fulfill({ status: 503, json: { error: "unavailable" } })
      if (tag !== `"${revision}"`) return route.fulfill({ status: 412, json: { error: "stale" } })
      await pending
      revision++
      root.category = body.category
    }
    return route.fulfill({ json: { session: root }, headers: { ETag: `"${revision}"` } })
  })
  await page.goto(standaloneScenario.entryUrl)
  const composer = page.getByRole("textbox", { name: "消息", exact: true })
  await composer.fill("Keep this draft")
  const phone = info.project.name === "phone-chromium"
  await openSidebar(page, phone)
  const trigger = row(project(page, alphaId), root.id).getByRole("button", { name: "会话操作", exact: true })
  const dialog = page.getByRole("dialog", { name: "移动到分类…" })
  const save = dialog.getByRole("button", { name: "保存", exact: true })
  const open = async () => {
    await trigger.click()
    await page.getByRole("menuitem", { name: "移动到分类…", exact: true }).press("Enter")
    await expect(dialog.getByText("Project Alpha / 未分类")).toBeVisible()
    await expect(save).toBeDisabled()
  }
  const pick = async (name: string) => {
    await dialog.getByRole("button", { name: "会话分类", exact: true }).click()
    await page.getByRole("listbox", { name: "会话分类" }).getByText(name, { exact: true }).click()
  }
  const input = dialog.getByLabel("分类名称")
  await open()
  await pick("新建分类…")
  await input.fill("x".repeat(81))
  await expect(save).toBeDisabled()
  await input.press("Escape")
  await expect(trigger).toBeFocused()
  await open()
  await pick("新建分类…")
  await input.fill("  __new__  ")
  await page.screenshot({ path: info.outputPath("category-editor.png"), animations: "disabled" })
  await input.press("Enter")
  await expect(dialog.getByText(/无法确认本次更改/)).toBeVisible()
  await expect(dialog.getByRole("button", { name: "撤销" })).toHaveCount(0)
  await pick("新建分类…")
  await input.fill("  ")
  await expect(save).toBeDisabled()
  await pick("*")
  inventoryState = "fail"
  await save.click()
  await expect(save).toBeDisabled()
  await page.keyboard.press("Enter")
  await expect.poll(() => writes.length).toBe(2)
  release()
  await expect(dialog.getByText("已移至*")).toBeVisible()
  await dialog.getByRole("button", { name: "重试" }).click()
  await expect.poll(() => retryStarted).toBe(true)
  const undo = dialog.getByRole("button", { name: "撤销" })
  try {
    await expect(undo).toBeDisabled()
  } finally {
    releaseInventory()
  }
  await expect(undo).toBeEnabled()
  root.category = "__new__"
  revision++
  await dialog.getByRole("button", { name: "撤销" }).click()
  await expect(dialog.getByText(/会话已更改/)).toBeVisible()
  await expect(dialog.getByText("Project Alpha / __new__")).toBeVisible()
  await pick("未分类")
  await save.click()
  await expect(dialog.getByText("已移至未分类")).toBeVisible()
  await dialog.getByRole("button", { name: "撤销" }).click()
  await expect(dialog.getByText("已撤销移动。")).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(trigger).toBeFocused()
  await expect(row(project(page, alphaId), root.id).locator('[aria-current="page"]')).toBeVisible()
  if (phone) await page.keyboard.press("Escape")
  await expect(composer).toHaveText("Keep this draft")
  await expect(page.locator("header")).toContainText("Project Alpha / __new__")
  expect(writes).toEqual([
    ['"1"', { category: "__new__" }], ['"1"', { category: "*" }], ['"2"', { category: null }],
    ['"3"', { category: null }], ['"4"', { category: "__new__" }],
  ])
  expect(projectWrites).toEqual([])
  expect(observation.pageErrors).toEqual([])
})

test("Category drag uses the picked root and conditional menu Undo without a section or file drop", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-chromium", "touch uses the category menu")
  const { fixtureSessions, projectWrites, observation } = await installSectionFixture(page, {
    bootstrapCapabilities: ["sessions.manual_categories.v1", "sessions.project_category_list.v1"],
  })
  const root = Object.assign(fixtureSessions[0]!, { category: null as string | null, subagent_count: 1, is_running: true })
  const other = Object.assign(fixtureSessions[1]!, { category: "Support" as string | null })
  const otherWrites: unknown[] = []
  await page.route("**/api/v1/sessions/alpha-unsectioned", (route) => {
    const request = route.request()
    if (request.method() === "PATCH") {
      otherWrites.push([request.headers()["if-match"], request.postDataJSON()])
      other.category = request.postDataJSON().category
    }
    return route.fulfill({ json: { session: other }, headers: { ETag: `"${otherWrites.length + 1}"` } })
  })
  const writes: unknown[] = []
  let version = 1
  let release!: () => void
  const pending = new Promise<void>((resolve) => { release = resolve })
  const longNames = ["A", "B"].map((suffix) => "Support".repeat(11) + suffix)
  await page.route("**/api/v1/projects/project-alpha/session-categories", (route) => route.fulfill({
    json: { categories: [{ name: "Support", session_count: 205 }, { name: "__new__", session_count: 2 },
      ...longNames.map((name) => ({ name, session_count: 1 }))] },
  }))
  await page.route("**/api/v1/sessions/all-surface-session", async (route) => {
    const request = route.request()
    if (request.method() === "PATCH") {
      const tag = request.headers()["if-match"]
      const body = request.postDataJSON()
      writes.push([tag, body])
      if (tag !== `"${version}"`) return route.fulfill({ status: 412, json: { error: "stale" } })
      await pending
      version++
      root.category = body.category
    }
    return route.fulfill({ json: { session: root }, headers: { ETag: `"${version}"` } })
  })
  await page.goto(standaloneScenario.entryUrl)
  const composer = page.getByRole("textbox", { name: "消息", exact: true })
  await composer.fill("A retained draft")
  await composer.evaluate((editor) => {
    const text = editor.querySelector("p")!.firstChild!
    editor.ownerDocument.getSelection()!.setBaseAndExtent(text, 4, text, 4)
    editor.ownerDocument.dispatchEvent(new Event("selectionchange"))
  })
  await openSidebar(page, false)
  const alpha = project(page, alphaId)
  const panel = page.locator("[data-category-destinations]")
  const target = panel.getByText("Support", { exact: true })
  const start = async (id = root.id) => {
    const source = handle(alpha, "session", id)
    await source.scrollIntoViewIfNeeded()
    const rect = (await source.boundingBox())!
    await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2)
    await page.mouse.down()
    // Send real motion across the threshold even when Chromium coalesces the first event on editor blur.
    await page.mouse.move(rect.x + rect.width + 12, rect.y + rect.height / 2, { steps: 4 })
    await expect(source).toHaveAttribute("data-sidebar-dragging", "true")
    await expect(target).toBeVisible()
    await expect(panel).toContainText("该分类共 205 个会话")
  }
  const hover = async (element: Locator) => {
    const rect = (await element.boundingBox())!
    await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2, { steps: 8 })
  }
  await page.screenshot({ path: info.outputPath("category-before.png"), animations: "disabled" })
  await start()
  for (const name of longNames) {
    const label = panel.getByText(name, { exact: true })
    await expect(label).toBeVisible()
    expect(await label.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
  }
  await hover(target)
  await expect(panel.getByRole("status")).toContainText("Project Alpha / Support")
  await page.keyboard.press("Escape")
  await page.mouse.up()
  await expect(panel).toHaveCount(0)
  await start()
  await hover(panel.getByText("未分类", { exact: true }))
  await page.mouse.up()
  await expect(panel).toHaveCount(0)
  await start()
  await hover(panel.getByRole("status"))
  await page.mouse.up()
  await expect(panel).toHaveCount(0)
  await start()
  await hover(targetHeader(section(project(page, betaId), betaEmpty)))
  await page.mouse.up()
  await expect(panel).toHaveCount(0)
  expect(writes).toEqual([])
  await start()
  await hover(target)
  await expect(panel.locator('[data-drop-active="true"]')).toContainText("Support")
  await expect(page.getByText(/松开以添加图片|松开以在此处打开会话/)).toHaveCount(0)
  await page.screenshot({ path: info.outputPath("category-drop.png"), animations: "disabled" })
  await page.mouse.up()
  const dialog = page.getByRole("dialog", { name: "移动到分类…" })
  await expect(dialog.getByText("保存中…")).toBeVisible()
  await expect(dialog.getByText("已移至Support")).toHaveCount(0)
  await page.keyboard.press("Enter")
  await expect.poll(() => writes).toEqual([['"1"', { category: "Support" }]])
  release()
  await expect(dialog.getByText("已移至Support")).toBeVisible()
  await page.screenshot({ path: info.outputPath("category-success.png"), animations: "disabled" })
  await dialog.getByRole("button", { name: "撤销" }).click()
  await expect(dialog.getByText("已撤销移动。")).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(row(alpha, root.id).locator('[aria-current="page"]')).toBeVisible()
  await expect(composer).toHaveText("A retained draft")
  await composer.focus()
  await expect.poll(() => composer.evaluate((editor) => editor.ownerDocument.getSelection()?.anchorOffset)).toBe(4)
  await start()
  await hover(target)
  version++
  root.category = "__new__"
  await page.mouse.up()
  await expect(dialog.getByText(/会话已更改/)).toBeVisible()
  await expect(dialog.getByText("Project Alpha / __new__")).toBeVisible()
  await page.keyboard.press("Escape")
  await start(other.id)
  await hover(panel.getByText("未分类", { exact: true }))
  await page.mouse.up()
  await expect(dialog.getByText("已移至未分类")).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(row(alpha, root.id).locator('[aria-current="page"]')).toBeVisible()
  expect(otherWrites).toEqual([['"1"', { category: null }]])
  expect(writes).toEqual([['"1"', { category: "Support" }], ['"2"', { category: null }], ['"3"', { category: "Support" }]])
  expect(projectWrites).toEqual([])
  expect(observation.pageErrors).toEqual([])
})

test("Category drag leaves a narrow sidebar swipe available for normal scrolling", async ({ page }, info) => {
  test.skip(info.project.name !== "phone-chromium", "phone scroll")
  const { fixtureSessions, projectWrites } = await installSectionFixture(page, {
    bootstrapCapabilities: ["sessions.manual_categories.v1", "sessions.project_category_list.v1"],
  })
  for (let index = 0; index < 35; index++) {
    const id = "scroll-" + index
    fixtureSessions.push({ ...fixtureSessions[1]!, id, title: id, root_session_id: id })
  }
  await page.goto(standaloneScenario.entryUrl)
  await openSidebar(page, true)
  const alpha = project(page, alphaId)
  const source = row(alpha, "all-surface-session")
  await expect(handle(alpha, "session", "all-surface-session")).toBeEnabled()
  // The handle can be enabled while the drawer is still sliding in. CDP uses viewport coordinates.
  await expect(source).toBeInViewport({ ratio: 0.99 })
  const scroll = () => source.evaluate((node) => node.closest(".overflow-y-auto")!.scrollTop)
  const top = await scroll()
  const rect = (await source.boundingBox())!
  const session = await page.context().newCDPSession(page)
  const touch = (offset: number) => [{ x: rect.x + 65, y: rect.y + rect.height / 2 - offset }]
  await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: touch(0) })
  for (const offset of [20, 45, 65, 95]) {
    await session.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: touch(offset) })
  }
  await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
  await expect.poll(scroll).toBeGreaterThan(top)
  await expect(page.locator("[data-category-destinations]")).toHaveCount(0)
  expect(projectWrites).toEqual([])
})

const taskCapabilities = ["sessions.manual_categories.v1", "sessions.project_category_list.v1",
  "sessions.create_category.v1", "projects.session_category_suggestion.v1"]

test("an ordinary draft accepts an explicit Project even with Quick enabled", async ({ page }) => {
  const { fixtureSessions } = await installSectionFixture(page, { bootstrapCapabilities: taskCapabilities })
  const requests = await recordNewChatRequests(page, fixtureSessions)
  await page.goto(standaloneScenario.entryUrl)
  await expect(page.locator("header h1")).toContainText("Alpha current")
  const menu = page.getByRole("button", { name: "菜单", exact: true })
  if (await menu.isVisible()) await menu.click()
  await page.getByRole("button", { name: "新建会话", exact: true }).click()
  const destination = page.locator("[data-new-chat-destination]")
  await expect(destination).toContainText("不指定项目")
  const editor = page.getByRole("textbox", { name: "消息", exact: true })
  await editor.fill("Move this draft to Beta")
  if (await menu.isVisible()) await menu.click()
  await page.getByRole("button", { name: "在 Project Beta 中新建会话", exact: true }).click()
  await expect(destination).toContainText("Project Beta", { timeout: 4000 })
  await expect(editor).toContainText("Move this draft to Beta")
  expect(requests).toEqual([])
})

async function pendingTask(page: Page, host: "desktop" | "other window" | "web" = "desktop") {
  if (host === "other window") await page.addInitScript(() => {
    void navigator.locks.request("lotus-next.desktop-drafts", () => new Promise<void>(() => {}))
  })
  if (host !== "web") await page.addInitScript(port => {
    Object.assign(window, { __TAURI_INTERNALS__: { invoke: async () => null }, __BAMBOO_BACKEND_PORT__: port })
  }, Number(new URL(standaloneScenario.origin).port))
  const { fixtureSessions, observation } = await installSectionFixture(page, { bootstrapCapabilities: taskCapabilities })
  const posts: Array<{ key?: string; message: string; image?: string; id?: string; project?: string }> = []
  const task = "Check before creating another task"
  const id = "quick-retry"
  const session = { ...fixtureSessions[0]!, id, root_session_id: id, category: "Support" }
  const writes: string[] = []
  await page.route("**/api/v1/projects/project-alpha/session-categories", route =>
    route.fulfill({ json: { categories: [{ name: "Support", session_count: 1 }] } }))
  await page.route("**/api/v1/projects/project-alpha/session-category-suggestion", route => {
    writes.push("suggest")
    return route.fulfill({ json: { project_id: alphaId, category: "Support", outcome: "selected" } })
  })
  await page.route("**/api/v1/sessions", route => {
    if (route.request().method() !== "POST") return route.fallback()
    writes.push("create")
    fixtureSessions.push(session)
    return route.fulfill({ status: 201, json: { session } })
  })
  await page.route("**/api/v1/session-create-operations/*", route =>
    route.fulfill({ json: { status: "succeeded", session } }))
  await page.route("**/api/v1/chat", route => {
    const { message, images, session_id, project_id } = route.request().postDataJSON() as ChatRequest
    posts.push({ key: route.request().headers()["idempotency-key"], message, image: images?.[0]?.name, id: session_id, project: project_id })
    if (posts.length === 1) return route.abort("failed")
    if (!session_id) fixtureSessions.push(session)
    return route.fulfill({ json: { status: "started", session_id: session_id ?? id } })
  })
  await page.route("**/api/v1/chat/recover", route => route.fulfill({ json: { status: "not_admitted" } }))
  const open = async () => {
    await page.getByRole("button", { name: "在 Project Alpha 中新建会话", exact: true }).click()
    await expect(page.locator("[data-new-chat-destination]")).toContainText("Project Alpha")
  }
  await page.goto(standaloneScenario.entryUrl)
  await expect(page.locator("header h1")).toContainText("Alpha current")
  await open()
  const editor = page.getByRole("textbox", { name: "消息", exact: true })
  await editor.fill(task)
  const toggle = page.locator(".sidebar-quick > summary")
  const entry = page.locator("[data-quick-task]")
  const field = entry.getByRole("textbox", { name: "快速任务" })
  const start = entry.getByRole("button", { name: "创建并开始" })
  return { task, editor, entry, toggle, field, start, open, posts, id, writes, observation }
}

async function editAndRestoreTask(editor: Locator, field: Locator, start: Locator, original: string) {
  // Exercise a real edit and its reversal. Replacing a rich editor's entire
  // selection with fill() can instead insert at its restored caret.
  await editor.press("End")
  await editor.press("x")
  await expect(field).toHaveValue(original + "x")
  await expect(start).toBeEnabled()
  await editor.press("Backspace")
  await expect(field).toHaveValue(original)
  await expect(field).toBeDisabled()
  await expect(start).toBeDisabled()
}

for (const from of ["web", "other window"] as const) {
  test(`New Session retry survives another visit (${from})`, async ({ page }, info) => {
    test.skip(info.project.name !== "desktop-chromium", "desktop parallel sidebar and composer")
    const { task, editor, toggle, field, start, posts, writes, open, observation } = await pendingTask(page, from)
    if (from === "other window") await addTaskImage(page)
    const failure = page.getByText("发送状态未确认，内容已保留")
    await editor.press("Enter")
    await expect(failure).toBeVisible()
    await row(project(page, alphaId), "all-surface-session").getByText("Alpha current", { exact: true }).click()
    await expect(page.locator("header h1")).toContainText("Alpha current")
    if (from === "other window") {
      await editor.fill("Separate existing conversation")
      await editor.press("Enter")
      await expect.poll(() => posts.length).toBe(2)
      expect(posts[1].id).toBe("all-surface-session")
    }
    await open()
    await expect(editor).toHaveText(task)
    await expect(failure).toBeVisible()
    await toggle.click()
    await expect(field).toHaveValue(task)
    const count = from === "web" ? 1 : 2
    expect(posts).toHaveLength(count)
    // An intervening send must not displace the first request, even after
    // changing and restoring the shared draft in the sidebar.
    await editAndRestoreTask(editor, field, start, task)
    await field.dispatchEvent("keydown", { key: "Enter" })
    await editor.press("Enter")
    await expect.poll(() => posts.length).toBe(count + 1)
    expect(writes).toEqual([])
    expect(posts[0].key).toBeTruthy()
    expect(posts.at(-1)).toEqual(posts[0])
    expect(observation.pageErrors).toEqual([])
  })
}

for (const change of ["project", "file name", "saved copy", "saved project"] as const) {
  test(`New Session keeps the original delivery until explicitly started fresh (${change})`, async ({ page }, info) => {
    test.skip(info.project.name !== "desktop-chromium", "shared desktop input")
    const saved = change === "saved copy" || change === "saved project"
    const { task, editor, toggle, field, posts, writes, observation } = await pendingTask(page, saved ? "desktop" : "web")
    if (change === "file name") await addTaskImage(page)
    if (saved) {
      await page.getByRole("button", { name: "在本机保存此草稿 24 小时" }).click()
      await expect(page.getByText("已在本机保存 24 小时。")).toBeVisible()
    }
    await editor.press("Enter")
    const failure = page.getByText("发送状态未确认，内容已保留")
    await expect(failure).toBeVisible()
    if (change === "saved copy") {
      await page.getByRole("button", { name: "删除本机副本" }).click()
    } else {
      if (change === "file name") {
        await page.getByRole("button", { name: "移除图片" }).click()
        await addTaskImage(page, "renamed.png")
      } else {
        await page.getByRole("button", { name: "在 Project Beta 中新建会话", exact: true }).click()
        await expect(page.locator("[data-new-chat-destination]")).toContainText("Project Beta")
      }
      await editor.press("Enter")
    }
    const decide = page.getByRole("button", { name: "作为新草稿继续编辑" })
    await expect(decide).toBeEnabled()
    await toggle.click()
    await expect(field).toBeDisabled()
    await decide.click()
    await expect(failure).not.toBeVisible()
    await expect(field).toBeEnabled()
    await expect(editor).toHaveText(task)
    expect(posts).toHaveLength(1)
    expect(posts[0].key).toBeTruthy()
    await editor.press("Enter")
    await expect.poll(() => posts.length).toBe(2)
    expect(posts[1]).toEqual({ ...posts[0], key: expect.any(String),
      project: change === "project" || change === "saved project" ? betaId : alphaId,
      image: change === "file name" ? "renamed.png" : undefined })
    expect(posts[1].key).not.toBe(posts[0].key)
    expect(writes).toEqual([])
    expect(observation.pageErrors).toEqual([])
  })
}

async function addTaskImage(page: Page, name = "held.png", white = false) {
  // Black and white PNGs with the same file size and dimensions.
  const pixel = white
    ? "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII="
    : "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
  await page.locator('[data-composer-surface] input[type="file"]').setInputFiles({
    name, mimeType: "image/png", buffer: Buffer.from(pixel, "base64"),
  })
  await expect(page.getByAltText(name)).toBeVisible()
}

for (const host of ["other window", "web", "no caption"] as const) {
  test(`Quick task guards an unconfirmed image without storage ownership (${host})`, async ({ page }, info) => {
    test.skip(info.project.name !== "desktop-chromium", "shared desktop input")
    const { task, editor, toggle, field, start, posts, writes, observation } =
      await pendingTask(page, host === "no caption" ? "web" : host)
    const message = host === "no caption" ? "" : task
    if (host === "no caption") await clearComposerDraft(editor, task)
    await addTaskImage(page)
    await expectComposerText(editor, message)
    await expect(page.getByRole("button", { name: "在本机保存此草稿 24 小时" })).toHaveCount(0)
    await editor.press("Enter")
    await expect(page.getByText("发送状态未确认，内容已保留")).toBeVisible()
    await expect(page.getByRole("button", { name: "核对发送结果" })).toHaveCount(0)
    expect(posts).toHaveLength(1)
    expect(posts[0]).toMatchObject({ project: alphaId, image: "held.png", id: undefined, message })
    await expectComposerText(editor, message)
    await toggle.click()
    await expect(field).toHaveValue(message)
    await expect(field).toBeDisabled()
    await expect(start).toBeDisabled()
    await field.dispatchEvent("keydown", { key: "Enter" })
    if (host === "web") {
      const remove = page.getByRole("button", { name: "移除图片" })
      await remove.click()
      await expect(start).toBeEnabled()
      await addTaskImage(page, "held.png", true)
      await expect(start).toBeEnabled()
      await remove.click()
      await addTaskImage(page, "renamed.png")
      await expect(start).toBeDisabled()
      await remove.click()
      await addTaskImage(page)
    } else {
      await editAndRestoreTask(editor, field, start, message)
    }
    await expect(field).toBeDisabled()
    expect(posts).toHaveLength(1)
    await editor.press("Enter")
    await expect.poll(() => posts.length).toBe(2)
    expect(posts[0].key).toBeTruthy()
    expect(posts[1]).toEqual(posts[0])
    expect(writes).toEqual([])
    expect(observation.pageErrors).toEqual([])
  })
}

for (const source of ["New Session", "Quick", "Quick image"]) {
  test(`Quick task retry stays with the original submission (${source})`, async ({ page }, info) => {
    test.skip(info.project.name !== "desktop-chromium", "shared desktop input")
    const { task, editor, toggle, field, start, posts, writes, observation } =
      await pendingTask(page, source === "Quick image" ? "web" : "desktop")
    if (source === "Quick image") await addTaskImage(page)
    if (source === "Quick") {
      // A saved draft without any attempted delivery can start a Quick task.
      await saveQuickSource(page)
    }
    await toggle.click()
    const first = source === "New Session" ? editor : field
    await first.press("Enter")
    const failure = page.getByText("发送状态未确认，内容已保留")
    await expect(failure).toBeVisible()
    if (source === "New Session") {
      await expect(start).toBeDisabled()
      await expect(field).toBeDisabled()
      await field.dispatchEvent("keydown", { key: "Enter" })
      await editAndRestoreTask(editor, field, start, task)
      expect(writes).toEqual([])
    } else {
      await expect(start).toBeEnabled()
    }
    expect(posts).toHaveLength(1)
    expect(posts[0].key).toBeTruthy()
    await first.press("Enter")
    await expect.poll(() => posts.length).toBe(2)
    expect(posts[1]).toEqual(posts[0])
    expect(writes).toEqual(source === "New Session" ? [] : ["suggest", "create"])
    await expect(failure).not.toBeVisible()
    await expect(field).toBeEnabled()
    expect(observation.pageErrors).toEqual([])
  })
}

test("Quick task accepts a different message after an unconfirmed first send", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-chromium", "shared desktop input")
  const { editor, toggle, field, start, posts, id, writes, observation } = await pendingTask(page)
  await editor.press("Enter")
  await expect(page.getByText("发送状态未确认，内容已保留")).toBeVisible()
  await toggle.click()
  await expect(start).toBeDisabled()
  const next = "A different task"
  await editor.fill(next)
  await expect(start).toBeEnabled()
  await field.press("Enter")
  await expect.poll(() => posts.length).toBe(2)
  expect(posts[1]).toMatchObject({ id, message: next })
  expect(posts[1].key).not.toBe(posts[0].key)
  expect(writes).toEqual(["suggest", "create"])
  expect(observation.pageErrors).toEqual([])
})

async function saveQuickSource(page: Page) {
  await page.getByRole("button", { name: "在本机保存此草稿 24 小时" }).click()
  await expect(page.getByText("已在本机保存 24 小时。")).toBeVisible()
}

test("Quick task saves the delivery marker before creating a task", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-chromium", "shared local desktop draft")
  const { editor, task, toggle, field, open, posts, writes, observation } = await pendingTask(page)
  await saveQuickSource(page)
  await toggle.click()
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === "drafts") {
        IDBObjectStore.prototype.put = put
        throw new DOMException("Full", "QuotaExceededError")
      }
      return put.apply(this, args)
    }
  })
  await field.press("Enter")
  await expect(page.getByText("本机保存失败，最新编辑仅保留在当前窗口。")).toBeVisible()
  await expect(field).toHaveValue(task)
  expect(posts).toEqual([])
  expect(writes).toEqual([])
  await page.reload()
  await open()
  await page.getByRole("button", { name: "恢复已保存的草稿" }).click()
  await expect(editor).toContainText(task)
  await expect(page.getByRole("button", { name: "发送消息", exact: true })).toBeEnabled()
  expect(observation.pageErrors).toEqual([])
})

for (const outcome of ["reload", "retry", "different text", "original text", "renamed image", "different image"]) {
  test(`Quick task keeps the saved source tied to its own delivery (${outcome})`, async ({ page }, info) => {
    test.skip(info.project.name !== "desktop-chromium", "shared local desktop draft")
    const { task, editor, toggle, field, start, open, posts, writes, observation } = await pendingTask(page)
    const changeImage = outcome.endsWith("image")
    const pending = outcome === "reload" || outcome === "original text" || outcome === "renamed image"
    if (outcome === "reload" || changeImage) await addTaskImage(page)
    await saveQuickSource(page)
    await toggle.click()
    if (outcome === "different text") await field.fill("Keep the original separate")
    if (changeImage || outcome === "original text") {
      await field.fill("Temporary edit")
      await expect(editor).toContainText("Temporary edit")
      if (changeImage) {
        await page.getByRole("button", { name: "移除图片" }).click()
        await addTaskImage(page, "renamed.png", outcome === "different image")
      }
      await field.fill(task)
      await expect(editor).toContainText(task)
    }
    await field.press("Enter")
    const failure = page.getByText("发送状态未确认，内容已保留")
    await expect(failure).toBeVisible()
    await expect(start).toBeEnabled()
    expect(posts).toHaveLength(1)
    expect(posts[0].key).toBeTruthy()
    if (outcome === "reload") expect(posts[0].image).toBe("held.png")
    if (changeImage) expect(posts[0].image).toBe("renamed.png")
    if (!pending) {
      await field.press("Enter")
      await expect.poll(() => posts.length).toBe(2)
      expect(posts[1]).toEqual(posts[0])
      await expect(failure).toHaveCount(0)
      await expect(field).toHaveValue("")
    }
    await page.reload()
    await open()
    const restore = page.getByRole("button", { name: "恢复已保存的草稿" })
    const decision = page.getByRole("button", { name: "作为新草稿继续编辑" })
    if (outcome === "retry") {
      await editor.fill("Independent draft")
      await expect(page.getByRole("button", { name: "在本机保存此草稿 24 小时" })).toBeVisible()
      await expect(restore).toHaveCount(0)
    } else {
      await restore.click()
      await expect(editor).toContainText(task)
      if (changeImage) await expect(page.getByAltText("held.png")).toBeVisible()
      if (pending) {
        await expect(decision).toBeVisible()
        await editor.press("Enter")
        await expect(page.getByRole("button", { name: "发送消息", exact: true })).toBeDisabled()
        await toggle.click()
        await expect(start).toBeDisabled()
      } else {
        await expect(decision).toHaveCount(0)
        await expect(page.getByRole("button", { name: "发送消息", exact: true })).toBeEnabled()
      }
    }
    expect(posts).toHaveLength(pending ? 1 : 2)
    expect(writes).toEqual(["suggest", "create"])
    expect(observation.pageErrors).toEqual([])
  })
}

for (const phase of ["frame", "storage", "storage then reattach"]) {
  test(`Quick task cancels a changed photo before dispatch (${phase})`, async ({ page }, info) => {
    test.skip(info.project.name !== "desktop-chromium", "shared local desktop draft")
    const { editor, task, field, toggle, start, posts, open, writes, observation } = await pendingTask(page)
    await addTaskImage(page)
    await saveQuickSource(page)
    await toggle.click()
    await expect(start).toBeEnabled()
    await field.evaluate((input, when) => {
      const remove = () => {
        const control = document.querySelector<HTMLButtonElement>('button[aria-label="移除图片"]')
        if (!control) throw new Error("missing photo control")
        control.click()
      }
      if (when !== "frame") {
        const put = IDBObjectStore.prototype.put
        IDBObjectStore.prototype.put = function (...args) {
          const request = put.apply(this, args)
          if (this.name === "drafts") {
            IDBObjectStore.prototype.put = put
            remove()
          }
          return request
        }
      }
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }))
      if (when === "frame") remove()
    }, phase)
    await expect(page.getByAltText("held.png")).toHaveCount(0)
    await expect(start).toBeEnabled()
    await expect(field).toHaveValue(task)
    expect(posts).toEqual([])
    expect(writes).toEqual([])
    const retry = phase === "storage then reattach"
    if (retry) {
      await addTaskImage(page)
      await field.press("Enter")
      await expect(page.getByText("发送状态未确认，内容已保留")).toBeVisible()
    }
    await page.reload()
    await open()
    await page.getByRole("button", { name: "恢复已保存的草稿" }).click()
    await expect(editor).toContainText(task)
    await expect(page.getByAltText("held.png")).toBeVisible()
    const send = page.getByRole("button", { name: "发送消息", exact: true })
    if (retry) {
      await expect(page.getByRole("button", { name: "作为新草稿继续编辑" })).toBeVisible()
      await expect(send).toBeDisabled()
      expect(posts).toHaveLength(1)
      expect(writes).toEqual(["suggest", "create"])
    } else {
      await expect(send).toBeEnabled()
      expect(posts).toEqual([])
      expect(writes).toEqual([])
    }
    expect(observation.pageErrors).toEqual([])
  })
}

test("Quick task typing cannot release an existing chat's pending delivery", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-chromium", "two separate desktop editors")
  const { editor, toggle, field, posts, writes, observation } = await pendingTask(page)
  await row(project(page, alphaId), "all-surface-session").getByRole("button", { name: "Alpha current", exact: true }).click()
  await expect(page.locator("header h1")).toContainText("Alpha current")
  await editor.fill("Only for this Root")
  await addTaskImage(page)
  await saveQuickSource(page)
  await editor.press("Enter")
  await expect(page.getByText("尚未确认是否送达，请先核对。", { exact: true })).toBeVisible()
  await page.reload()
  await page.getByRole("button", { name: "恢复已保存的草稿" }).click()
  const fresh = page.getByRole("button", { name: "作为新草稿继续编辑" })
  await expect(fresh).toBeVisible()
  await toggle.click()
  await field.fill("Independent task")
  await expect(field).toHaveValue("Independent task")
  await expect(fresh).toBeVisible()
  await editor.press("Enter")
  await expect(editor).toContainText("Only for this Root")
  await expect(page.getByRole("button", { name: "发送消息", exact: true })).toBeDisabled()
  expect(posts).toHaveLength(1)
  expect(posts[0].id).toBe("all-surface-session")
  expect(writes).toEqual([])
  expect(observation.pageErrors).toEqual([])
})

for (const pending of ["first image", "restored text", "deleted text"]) {
  test(`Quick task respects pending delivery in New Session (${pending})`, async ({ page }, info) => {
    test.skip(info.project.name !== "desktop-chromium", "local desktop owner with a shared New Session input")
    const { task, editor, entry, toggle, field, start, open, posts, id, writes, observation } = await pendingTask(page)
    if (pending === "first image") await addTaskImage(page)
    await saveQuickSource(page)
    await editor.press("Enter")
    const warning = "尚未确认是否送达，请先核对。"
    await expect(page.locator("[data-composer-region]").getByText(warning)).toBeVisible()
    if (pending === "deleted text") {
      await toggle.click()
      await expect(start).toBeDisabled()
      await toggle.click()
      await page.getByRole("button", { name: "删除本机副本" }).click()
    }
    if (pending === "restored text") {
      await page.reload()
      await open()
      const restore = page.getByRole("button", { name: "恢复已保存的草稿" })
      await expect(restore).toBeEnabled()
      // A separate saved copy does not claim the empty input until restored.
      await toggle.click()
      await expect(field).toBeEnabled()
      await expect(field).toHaveValue("")
      await toggle.click()
      await restore.click()
    }
    const decision = page.getByRole("button", { name: pending === "first image" ? "核对发送结果" : "作为新草稿继续编辑" })
    await expect(decision).toBeVisible()
    await expect(page.getByRole("button", { name: "发送消息", exact: true })).toBeDisabled()
    await toggle.click()
    await expect(field).toHaveValue(task)
    await expect(entry.getByRole("status")).toContainText(warning)
    await expect(field).toBeDisabled()
    await expect(field).toHaveAccessibleDescription("新会话 · " + warning)
    await expect(start).toBeDisabled()
    await expect(start).toHaveAccessibleDescription("新会话 · " + warning)
    await expect(entry.getByRole("button", { name: "任务项目" })).toBeDisabled()
    await field.dispatchEvent("keydown", { key: "Enter" })
    // Use the actual editor commands. Clearing the input does not resolve
    // the previous delivery, with or without a retained local copy.
    await editor.press("ControlOrMeta+a")
    await editor.press("Backspace")
    await expect(editor).toHaveText("")
    if (pending === "first image") {
      await expect(field).toHaveValue("")
      await page.getByRole("button", { name: "移除图片" }).click()
    }
    await expect(field).toHaveValue("")
    await expect(field).toBeDisabled()
    if (pending === "deleted text") {
      // Editing a different Quick task can bring back the original text.
      // The main editor must then offer the review decision again.
      await editor.fill("An unrelated task")
      await expect(start).toBeEnabled()
      await field.fill(task)
    } else {
      await editor.fill(task)
    }
    await expect(field).toHaveValue(task)
    await expect(start).toBeDisabled()
    await expect(decision).toBeVisible()
    await decision.click()
    await expect(start).toBeEnabled()
    if (pending === "deleted text") await expect(page.getByText("发送状态未确认，内容已保留")).not.toBeVisible()
    await expect(entry).not.toContainText(warning)
    expect(writes).toEqual([])
    expect(posts).toHaveLength(1)
    // An explicit decision unlocks Quick for a new, text-only request.
    if (pending === "first image") await page.getByRole("button", { name: "删除本机副本" }).click()
    await field.press("Enter")
    await expect.poll(() => posts.length).toBe(2)
    expect(writes).toEqual(["suggest", "create"])
    expect(posts[1]).toMatchObject({ message: task, id, image: undefined })
    expect(posts[1].key).not.toBe(posts[0].key)
    expect(observation.pageErrors).toEqual([])
  })
}

test("Quick task loads on demand and can retry without leaving the conversation", async ({ page }, info) => {
  const original = await artifactFileForSource("src/solid/chat/QuickTaskEntry.tsx")
  let navigations = 0
  page.on("framenavigated", frame => { if (frame === page.mainFrame()) navigations++ })
  const scripts: string[] = []
  page.on("request", request => {
    const url = new URL(request.url())
    if (url.pathname.slice(1) === original) scripts.push(original + url.search)
  })
  await installSectionFixture(page, { bootstrapCapabilities: taskCapabilities })
  await page.route("**/" + original, route => route.abort("failed"))
  await page.goto(standaloneScenario.entryUrl)
  await expect(page.locator("header h1")).toContainText("Alpha current")
  await openSidebar(page, info.project.name === "phone-chromium")
  const toggle = page.locator(".sidebar-quick > summary")
  await expect(toggle).toBeVisible()
  await expect(page.locator("[data-quick-task]")).toHaveCount(0)
  expect(scripts).toEqual([])

  await toggle.click()
  const panel = page.locator(".sidebar-quick")
  await expect(panel.getByRole("alert")).toHaveText("无法加载快速任务。")
  await info.attach("quick-task-retry", { body: await panel.screenshot(), contentType: "image/png" })
  expect(scripts).toEqual([original])
  await panel.getByRole("button", { name: "重试", exact: true }).click()
  const field = panel.getByRole("textbox", { name: "快速任务", exact: true })
  await field.fill("Retain this draft")
  await toggle.click()
  await expect(field).toBeHidden()
  await toggle.click()
  await expect(field).toHaveValue("Retain this draft")
  await expect(page.locator("header h1")).toContainText("Alpha current")
  expect(scripts).toEqual([original, original + "?quick-task-retry=1"])
  expect(navigations).toBe(1)
})

for (const outcome of ["selected", "timeout", "fixed", "recovered"]) {
  test(`Quick task starts with one submission and a bound Project root (${outcome})`, async ({ page }, info) => {
    test.skip(info.project.name === "tablet-chromium", "desktop and phone")
    const { fixtureSessions, observation } = await installSectionFixture(page, { bootstrapCapabilities: taskCapabilities })
    const suggestions: unknown[] = []
    const creations: { key?: string; body: Record<string, unknown> }[] = []
    const sends: ChatRequest[] = []
    const lookups: string[] = []
    const task = "Investigate the build\nKeep this suffix"
    const category = outcome === "fixed" ? "__new__" : outcome === "timeout" ? null : "Support"
    const id = "new-quick-root"
    const session = { ...fixtureSessions[0]!, id, category, title: "Build task", root_session_id: id }
    await page.route("**/api/v1/projects/project-alpha/session-categories", (route) => route.fulfill({
      json: { categories: [{ name: "Support", session_count: 3 }, { name: "__new__", session_count: 1 }] },
    }))
    await page.route("**/api/v1/projects/project-alpha/session-category-suggestion", async (route) => {
      suggestions.push(route.request().postDataJSON())
      if (outcome === "timeout") await new Promise((resolve) => setTimeout(resolve, 3500))
      await route.fulfill({ json: { project_id: alphaId, category: "Support", outcome: "selected" } })
    })
    await page.route("**/api/v1/sessions", (route) => {
      if (route.request().method() !== "POST") return route.fallback()
      creations.push({ key: route.request().headers()["idempotency-key"], body: route.request().postDataJSON() })
      fixtureSessions.push(session)
      return outcome === "recovered" ? route.fulfill({ status: 502, json: {} }) : route.fulfill({ status: 201, json: { session } })
    })
    await page.route("**/api/v1/session-create-operations/*", (route) => {
      lookups.push(route.request().url().split("/").at(-1)!)
      return route.fulfill({ json: { status: "succeeded", session } })
    })
    await page.route("**/api/v1/chat", (route) => {
      sends.push(route.request().postDataJSON())
      return route.fulfill({ json: { session_id: id, status: "started" } })
    })
    await page.goto(standaloneScenario.entryUrl)
    await expect(page.locator("header h1")).toContainText("Alpha current")
    await openSidebar(page, info.project.name === "phone-chromium")
    const toggle = page.locator(".sidebar-quick > summary")
    await expect(page.locator("[data-quick-task]")).toBeHidden()
    await toggle.click()
    const field = page.getByRole("textbox", { name: "快速任务", exact: true })
    await expect(field).toBeVisible()
    const entry = page.locator("[data-quick-task]")
    await expect(entry).toContainText("Project Alpha")
    if (outcome === "fixed") {
      await entry.getByRole("button", { name: "任务分类" }).click()
      await page.getByRole("listbox", { name: "任务分类" }).getByText("__new__", { exact: true }).click()
    }
    await field.fill("Investigate the build")
    await field.press("Shift+Enter")
    await field.pressSequentially("Keep this suffix")
    await expect(field).toHaveValue(task)
    await field.dispatchEvent("keydown", { key: "Enter", isComposing: true })
    await page.screenshot({ path: info.outputPath("quick-entry.png"), animations: "disabled" })
    expect(creations).toEqual([])
    expect(suggestions).toEqual([])
    await field.press("Enter")
    await expect.poll(() => sends.length).toBe(1)
    expect(suggestions).toEqual(outcome === "fixed" ? [] : [{ task_text: task }])
    expect(creations).toHaveLength(1)
    expect(creations[0].key).toBeTruthy()
    expect(creations[0].body).toMatchObject({ project_id: alphaId, category, title_generated: false })
    expect(lookups).toEqual(outcome === "recovered" ? [creations[0].key] : [])
    expect(sends[0]).toMatchObject({ session_id: id, message: task })
    expect(sends[0].thinking_mode).toBeUndefined()
    expect(sends[0].root_orchestration_only).toBeUndefined()
    await expect(page.locator("header")).toContainText("Project Alpha / " + (category ?? "未分类"))
    if (outcome !== "fixed") await expect(page.locator("[data-composer-region]")).toContainText(
      category ? "AI 已选择「Support」" : "未获得分类建议",
    )
    expect(observation.pageErrors).toEqual([])
  })
}

test("Quick task keeps draft text, owner and images independent of browsing and resumes a scoped entry", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-chromium", "desktop parallel sidebar and composer")
  const { observation } = await installSectionFixture(page, { bootstrapCapabilities: taskCapabilities })
  await page.route("**/api/v1/projects/*/session-categories", (route) =>
    route.fulfill({ json: { categories: [{ name: "*", session_count: 1 }] } }))
  const pixel = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
  const attach = (name: string) => page.locator('[data-composer-surface] input[type="file"]')
    .setInputFiles({ name, mimeType: "image/png", buffer: Buffer.from(pixel, "base64") })
  await page.goto(standaloneScenario.entryUrl)
  await expect(page.locator("header h1")).toContainText("Alpha current")
  await attach("private.png")
  await expect(page.getByAltText("private.png")).toBeVisible()
  await page.locator(".sidebar-quick > summary").click()
  const entry = page.locator("[data-quick-task]")
  const field = entry.getByRole("textbox", { name: "快速任务" })
  await field.fill("Retain this")
  const toggle = page.locator(".sidebar-quick > summary")
  await toggle.press("Enter")
  await expect(field).toBeHidden()
  await toggle.press("Enter")
  await expect(field).toHaveValue("Retain this")
  const pick = async (container: Locator, name: string, value: string) => {
    await container.getByRole("button", { name, exact: true }).click()
    await page.getByRole("listbox", { name }).getByText(value, { exact: true }).click()
  }
  await project(page, alphaId).getByRole("button", { name: "Project Alpha 项目操作", exact: true }).click()
  await page.getByRole("menuitem", { name: "按分类浏览会话" }).click()
  const dialog = page.getByRole("dialog", { name: "按分类浏览会话 · Project Alpha" })
  await pick(dialog, "会话分类", "*")
  await expect(entry).toContainText("自动分类")
  await dialog.getByRole("button", { name: /在此分类创建任务/ }).click()
  const editor = page.getByRole("textbox", { name: "消息", exact: true })
  const path = page.locator("[data-quick-path]")
  await expect(editor).toHaveText("Retain this")
  await expect(path).toContainText("*")
  await expect(page.getByAltText("private.png")).toHaveCount(0)
  await attach("task.png")
  await expect(page.getByAltText("task.png")).toBeVisible()
  await pick(path, "任务分类", "新建分类…")
  const category = path.getByLabel("分类名称")
  await category.fill("x".repeat(81))
  await expect(entry.getByRole("button", { name: "创建并开始" })).toBeDisabled()
  await pick(path, "任务分类", "*")
  await pick(path, "任务分类", "新建分类…")
  await category.press("Escape")
  await expect(path).toContainText("自动分类")
  await pick(path, "任务分类", "未分类")
  await row(project(page, betaId), "beta-session").getByRole("button", { name: "Beta independent", exact: true }).click()
  await expect(page.locator("header h1")).toContainText("Beta independent")
  await expect(entry).toContainText("Project Alpha")
  await expect(entry).toContainText("未分类")
  await expect(field).toHaveValue("Retain this")
  await expect(page.getByAltText("task.png")).toHaveCount(0)
  await page.getByRole("button", { name: "新建会话", exact: true }).click()
  await expect(path).toContainText("Project Alpha")
  await expect(path).toContainText("未分类")
  await pick(path, "任务项目", "Project Beta")
  await expect(entry).toContainText("Project Beta")
  await expect(path).toContainText("自动分类")
  await expect(editor).toHaveText("Retain this")
  await expect(page.getByAltText("task.png")).toBeVisible()
  expect(observation.pageErrors).toEqual([])
})

test("Quick task shows missing capabilities and never attempts a fallback create", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-chromium", "capability contract")
  await installSectionFixture(page, { bootstrapCapabilities: taskCapabilities.slice(0, 3) })
  await page.route("**/api/v1/projects/*/session-categories", (route) => route.fulfill({ json: { categories: [] } }))
  const dialog = await openCategories(page, false)
  await dialog.getByRole("button", { name: "会话分类", exact: true }).click()
  await page.getByRole("listbox", { name: "会话分类" }).getByText("未分类", { exact: true }).click()
  await expect(dialog).toContainText("当前服务或账号不支持快速任务")
  await expect(page.locator("[data-quick-task]")).toHaveCount(0)
})

test("Quick task preserves a rejected draft, bypasses classification for null and never hijacks later navigation", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-chromium", "parallel sidebar and composer")
  const { fixtureSessions, observation } = await installSectionFixture(page, { bootstrapCapabilities: taskCapabilities })
  const created = { ...fixtureSessions[0]!, id: "late", root_session_id: "late", category: null, title: "Later" }
  const creations: string[] = []
  const sends: ChatRequest[] = []
  let suggestions = 0
  let release!: () => void
  const pending = new Promise<void>((resolve) => { release = resolve })
  await page.route("**/api/v1/projects/*/session-categories", (route) => route.fulfill({ json: { categories: [] } }))
  await page.route("**/api/v1/projects/*/session-category-suggestion", (route) => {
    suggestions++
    return route.fulfill({ status: 403, json: {} })
  })
  await page.route("**/api/v1/sessions", async (route) => {
    if (route.request().method() !== "POST") return route.fallback()
    expect(route.request().postDataJSON().category).toBeNull()
    creations.push(route.request().headers()["idempotency-key"])
    if (creations.length === 1) return route.fulfill({ status: 422, json: { error: "Invalid project" } })
    await pending
    fixtureSessions.push(created)
    return route.fulfill({ status: 201, json: { session: created } })
  })
  await page.route("**/api/v1/chat", (route) => {
    sends.push(route.request().postDataJSON())
    return route.fulfill({ json: { session_id: created.id, status: "started" } })
  })
  await page.goto(standaloneScenario.entryUrl)
  await expect(page.locator("header h1")).toContainText("Alpha current")
  await page.locator(".sidebar-quick > summary").click()
  const entry = page.locator("[data-quick-task]")
  await entry.getByRole("button", { name: "任务分类" }).click()
  await page.getByRole("listbox", { name: "任务分类" }).getByText("未分类", { exact: true }).click()
  const field = entry.getByRole("textbox", { name: "快速任务" })
  await field.fill("submitted")
  const send = entry.getByRole("button", { name: "创建并开始" })
  await send.click()
  await expect(page.locator("[data-composer-region] [role=alert]").first()).toBeVisible()
  await expect(field).toHaveValue("submitted")
  await expect(entry).toContainText("未分类")
  await send.click()
  await expect.poll(() => creations.length).toBe(2)
  await expect(field).toBeDisabled()
  await page.getByRole("textbox", { name: "消息", exact: true }).fill("later edit")
  await row(project(page, betaId), "beta-session").getByRole("button", { name: "Beta independent", exact: true }).click()
  await expect(page.locator("header h1")).toContainText("Beta independent")
  release()
  await expect.poll(() => sends.length).toBe(1)
  await expect(field).toBeEnabled()
  await expect(field).toHaveValue("later edit")
  await expect(entry).toContainText("Project Alpha")
  await expect(page.locator("header h1")).toContainText("Beta independent")
  expect(sends[0]).toMatchObject({ message: "submitted", session_id: created.id })
  expect(suggestions).toBe(0)
  expect(observation.pageErrors).toEqual([])
})

test("Quick task clears an acknowledged worktree draft without taking back the current chat", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-chromium", "simultaneous sidebar and composer")
  const { backend, fixtureSessions } = await installSectionFixture(page, { bootstrapCapabilities: taskCapabilities })
  const owner = backend.projects[alphaId]
  owner.new_chat_worktree = true
  const path = "/prepared/worktree"
  const created = { ...fixtureSessions[0]!, id: "prepared", root_session_id: "prepared", category: null, workspace_path: path }
  let release!: () => void
  const pending = new Promise<void>((resolve) => { release = resolve })
  await page.route("**/api/v1/projects/*/session-categories", (route) => route.fulfill({ json: { categories: [] } }))
  await page.route("**/api/v1/projects/project-alpha/worktrees*", (route) => route.fulfill({
    json: route.request().method() === "POST" ? { path, project_owned_at_revision: owner.revision }
      : { project_id: alphaId, default_root: "/prepared", repositories: [{ path: owner.project_path, error: null, worktrees: [] }] },
  }))
  await page.route("**/api/v1/sessions", (route) => {
    if (route.request().method() !== "POST") return route.fallback()
    expect(route.request().postDataJSON()).toMatchObject({ workspace_path: path, project_id: alphaId, category: null })
    fixtureSessions.push(created)
    return route.fulfill({ status: 201, json: { session: created } })
  })
  const sends: ChatRequest[] = []
  await page.route("**/api/v1/chat", async (route) => {
    sends.push(route.request().postDataJSON())
    await pending
    await route.fulfill({ json: { session_id: created.id, status: "started" } })
  })
  await page.goto(standaloneScenario.entryUrl)
  await expect(page.locator("header h1")).toContainText("Alpha current")
  await page.locator(".sidebar-quick > summary").click()
  const entry = page.locator("[data-quick-task]")
  await entry.getByRole("button", { name: "任务分类" }).click()
  await page.getByRole("listbox", { name: "任务分类" }).getByText("未分类", { exact: true }).click()
  const field = entry.getByRole("textbox", { name: "快速任务" })
  await field.fill("prepared task")
  await field.press("Enter")
  await expect.poll(() => sends.length).toBe(1)
  await row(project(page, betaId), "beta-session").getByRole("button", { name: "Beta independent", exact: true }).click()
  await expect(page.locator("header h1")).toContainText("Beta independent")
  release()
  await expect(field).toBeEnabled()
  await expect(field).toHaveValue("")
  await expect(entry).toContainText("Project Beta")
  await expect(page.locator("header h1")).toContainText("Beta independent")
  expect(sends[0]).toMatchObject({ message: "prepared task", session_id: created.id })
})

test("Quick task follows the selected Project until a draft pins its destination", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-chromium", "narrow desktop project switch")
  await page.setViewportSize({ width: 1024, height: 800 })
  await installSectionFixture(page, { bootstrapCapabilities: taskCapabilities })
  await page.route("**/api/v1/projects/*/session-categories", (route) => route.fulfill({ json: { categories: [] } }))
  await page.goto(standaloneScenario.entryUrl)
  await expect(page.locator("header h1")).toContainText("Alpha current")
  await page.locator(".sidebar-quick > summary").click()
  const entry = page.locator("[data-quick-task]")
  await expect(entry).toContainText("Project Alpha")
  await row(project(page, betaId), "beta-session").getByRole("button", { name: "Beta independent", exact: true }).click()
  await expect(page.locator("header h1")).toContainText("Beta independent")
  await expect(entry).toContainText("Project Beta")
  await entry.getByRole("textbox", { name: "快速任务" }).fill("Keep Beta")
  await row(project(page, alphaId), "all-surface-session").getByRole("button", { name: "Alpha current", exact: true }).click()
  await expect(page.locator("header h1")).toContainText("Alpha current")
  await expect(entry).toContainText("Project Beta")
})

test("checkout badges distinguish main and base tip without hover or focus", async ({ page }, info) => {
  const { fixtureSessions } = await installSectionFixture(page, { sessionFeatures: ["worktree_merge_state"] })
  const worktrees = [
    { path: "/tree", state: "primary", reason: "base_tip" },
    { path: "/repo", state: "primary", reason: "main_checkout" },
    { path: "/other", state: "unknown", reason: "base_unreadable" },
  ]
  worktrees.forEach(({ path }, index) => Object.assign(fixtureSessions[index]!, { workspace_path: path }))
  const reads: string[] = []
  await page.route("**/api/v1/projects/*/worktrees/merge-state", (route) => {
    const id = new URL(route.request().url()).pathname.split("/")[4]!
    reads.push(id)
    return route.fulfill({ json: { repositories: id === alphaId ? [{ base_ref: "origin/dev", worktrees }] : [] } })
  })
  await page.goto(standaloneScenario.entryUrl)
  await expect(page.getByRole("banner").getByRole("heading", { name: "Alpha current" })).toBeVisible()
  await openSidebar(page, info.project.name === "phone-chromium")
  const alpha = project(page, alphaId)
  const badges = alpha.locator("[data-worktree-state]")
  await expect(badges).toHaveCount(3)
  await expect.poll(() => badges.evaluateAll((nodes) =>
    nodes.filter((node) => node.checkVisibility({ checkOpacity: true })).length)).toBe(3)
  const active = row(alpha, "all-surface-session")
  await expect(active.getByText("工作树提交与 origin/dev 相同", { exact: true })).toBeVisible()
  await expect(active.getByRole("button", { name: "Alpha current", exact: true })).toHaveAccessibleDescription(/工作树提交与 origin\/dev 相同/)
  await expect(row(alpha, "alpha-unsectioned").getByRole("img", { name: "主检出目录" })).toBeVisible()
  await expect(row(alpha, "alpha-search").getByRole("img", { name: "无法判断合并状态" })).toBeVisible()
  expect(reads.filter((id) => id === alphaId)).toHaveLength(1)
})

for (const locale of ["en-US", "zh-CN"]) for (const theme of ["light", "dark"] as const) {
  test(`desktop Now and Project destinations at 220px in ${locale} ${theme}`, async ({ page }, info) => {
    test.skip(info.project.name !== "desktop-chromium")
    const zh = locale === "zh-CN"
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" })
    const supervisor = "bamboo-default-supervisor"
    await page.addInitScript(({ locale, theme, supervisor }) => {
      localStorage.setItem("lotus_ui_locale_v1", locale)
      localStorage.setItem("copilot_ui_theme_v1", theme)
      localStorage.setItem("lotus_next_last_session", supervisor)
    }, { locale, theme, supervisor })
    const { backend, fixtureSessions: roots, projectWrites, observation } = await installSectionFixture(page, { fresh: true })
    const [current, movable, owner, live] = roots
    Object.assign(owner, { title: "Review", supervisor_managed: true, has_pending_question: true, last_run_status: "suspended" })
    Object.assign(live, { title: "Review", pinned: true, is_running: true, last_run_status: "running" })
    current.message_count = 40
    for (let i = 0; i < 16; i++) {
      const id = "ordinary-" + i
      const project_id = i < 7 ? alphaId : betaId
      roots.push({ ...movable, id, root_session_id: id, title: "Notes " + i, project_id, has_pending_question: i === 2 })
      backend.projects[project_id].sidebar!.session_sections[id] = i === 0 ? null : i < 7 ? alphaInvestigation : betaEmpty
    }
    expect(roots).toHaveLength(20)
    roots.push({ ...movable, id: supervisor, title: "Bodhi", project_id: undefined, root_session_id: supervisor })
    const pending = {
      has_pending_question: true, interaction_kind: "permission", question: "Approve the operation?",
      options: [], allow_custom: false, tool_call_id: "request", tool_arguments: { cmd: "git status", workdir: "/workspace" },
      permission_request: {
        session_id: owner.id, request_id: "request", request_generation: "generation-1", policy_revision: 7,
        tool_name: "exec_command", permission_type: "execute_command", resource: "git status",
        operation_summary: "Inspect workspace changes", allowed_decisions: ["allow_once", "deny_once"],
        suggested_matchers: [{ id: "exact_resource", kind: "exact_resource" }],
      },
    }
    await page.route("**/api/v1/supervisor/default", route => route.fulfill({ json: {
      session_id: supervisor, incarnation_id: "550e8400-e29b-41d4-a716-446655440000", created: false,
    } }))
    await page.route("**/api/v1/supervisor/default/approvals", route => route.fulfill({ json: { approvals: [{
      session_id: owner.id, created_at: at, title: owner.title, supervisor_handoff_at: null, pending,
    }] } }))
    await page.route("**/api/v1/respond/" + owner.id + "/pending", route => route.fulfill({ json: pending }))
    await page.route("**/api/v1/history/" + current.id, route => route.fulfill({ json: {
      session_id: current.id, messages: Array.from({ length: 40 }, (_, i) => ({
        id: "msg-" + i, role: i % 2 ? "assistant" : "user", content: "History entry " + i, created_at: at,
      })),
    } }))
    await page.goto(standaloneScenario.entryUrl)
    const sidebar = page.locator("#sidebar-panel")
    const now = sidebar.getByRole("region", { name: zh ? "当前" : "Now", exact: true })
    const links = now.locator("[data-sidebar-session-shortcut]")
    await expect(links).toHaveCount(2)
    // The initial HTML is dark until the application applies the saved theme.
    expect(await page.locator("html").evaluate(node => node.classList.contains("dark"))).toBe(theme === "dark")
    // Restore a completed, unseen shortcut from this Host's running-session namespace.
    await page.evaluate(({ id, birth }) => {
      const key = Object.keys(localStorage).find(k => k.startsWith("lotus.sidebar.priority.v1.") && k.endsWith(":beta-session"))!
      const finished = key.slice(0, key.lastIndexOf(":") + 1) + id
      localStorage.setItem(finished, birth)
      window.dispatchEvent(new StorageEvent("storage", { key: finished, newValue: birth, storageArea: localStorage }))
    }, { id: "ordinary-1", birth: at })
    await expect(links).toHaveCount(3)
    await expect(links.nth(0)).toBeVisible()
    await expect(links.nth(0)).toHaveAccessibleName("Review")
    await expect(links.nth(1)).toHaveAccessibleName("Review")
    await expect(links.nth(0)).toHaveAccessibleDescription(zh ? "Project Alpha 等待审批" : "Project Alpha Waiting for approval")
    await expect(links.nth(1)).toHaveAccessibleDescription(zh ? "Project Beta 运行中" : "Project Beta Running")
    await expect(links.nth(2).locator("[data-sidebar-unread-dot]")).toBeVisible()
    await expect.poll(() => sidebar.evaluate(node => node.clientWidth)).toBe(288)
    await page.getByRole("separator", { name: zh ? "调整侧栏宽度" : "Resize sidebar", exact: true }).press("Home")
    await expect.poll(() => sidebar.evaluate(node => node.clientWidth)).toBe(220)
    const capture = async (name: string) => {
      const path = info.outputPath(name + ".png")
      await page.screenshot({ path })
      await info.attach(name, { path, contentType: "image/png" })
    }
    const alpha = project(page, alphaId)
    const beta = project(page, betaId)
    for (const label of [disclosure(alpha), disclosure(beta), links.first(), links.nth(1)]) {
      const projectName = label.getByText(/^Project (Alpha|Beta)$/, { exact: true })
      await expect(projectName).toBeVisible()
      expect(await projectName.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
    }
    await capture("Now at rest")
    await disclosure(beta).click()
    await disclosure(section(beta, "none")).click()
    await expect(row(beta, live.id).locator("[data-session-running]")).toHaveCount(1)
    await expect(sidebar.locator('[data-sidebar-pinned-session="beta-session"]')).toHaveCount(1)
    await expect(links).toHaveCount(3)
    await links.first().click()
    await expect(row(alpha, owner.id).locator('[aria-current="page"]')).toHaveCount(1)
    await expect(page.locator("[data-approval-presentation]").filter({ hasText: "git status" })).toBeVisible()
    await expect(row(sidebar, owner.id)).toHaveCount(1)
    expect(projectWrites).toHaveLength(0)

    await disclosure(section(alpha, "legacy")).click()
    await row(alpha, current.id).locator("[data-sidebar-session-open]").press("Enter")
    await expect(row(alpha, current.id).locator('[aria-current="page"]')).toBeVisible()
    await disclosure(section(alpha, alphaInvestigation)).click()
    await disclosure(section(alpha, "none")).click()
    await disclosure(beta).click()
    const composer = page.locator("[data-composer-editor][contenteditable=true]").first()
    await composer.fill("Draft stays here")
    const summary = now.locator("summary")
    await expect(summary).toContainText(zh ? "运行中" : "Running")
    await expect(summary).toContainText(zh ? "未读" : "Unread")
    expect(await summary.evaluate(node => [...node.querySelectorAll("span")].every(label =>
      label.scrollWidth <= label.clientWidth && label.clientHeight <= parseFloat(getComputedStyle(node).lineHeight)))).toBe(true)
    const viewport = page.locator("[data-chat-body] [data-history-viewport]").first()
    await expect(viewport).toContainText("History entry 39")
    await viewport.hover()
    const bottom = await viewport.evaluate(node => node.scrollTop)
    await page.mouse.wheel(0, -650)
    await expect.poll(() => viewport.evaluate(node => node.scrollTop)).toBeLessThan(bottom - 600)
    const reading = await viewport.evaluate(node => node.scrollTop)
    const source = row(alpha, movable.id)
    const grip = handle(alpha, "session", movable.id)
    const destination = section(alpha, alphaEmpty)
    const hint = sidebar.getByRole("status").filter({ hasText: /Empty target/ })
    await expect(disclosure(destination)).toHaveAttribute("aria-expanded", "false")
    await expect(source.locator("[data-sidebar-session-open]")).toHaveAccessibleDescription("")
    const begin = async (target: Locator, blank = false) => {
      await source.scrollIntoViewIfNeeded()
      const title = source.locator("[data-session-title]")
      const start = (await (blank ? source.locator("[data-sidebar-session-open]") : title).boundingBox())!
      const end = (await target.boundingBox())!
      const x = start.x + (blank ? 3 : start.width / 2)
      const y = start.y + start.height / 2
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x + 8, y)
      await expect(grip).toHaveAttribute("data-sidebar-dragging", "true")
      await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2, { steps: 12 })
    }
    // Holding a title still must not start a drag. Move off the button only
    // after checking the old long-press interval, then cancel the gesture.
    await source.locator("[data-session-title]").hover()
    await page.mouse.down()
    await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 300)))
    await expect(grip).not.toHaveAttribute("data-sidebar-dragging", "true")
    await page.mouse.move(10, 10, { steps: 6 })
    await page.keyboard.press("Escape")
    await page.mouse.up()
    await begin(row(alpha, "ordinary-0"), true)
    await expect(sidebar.locator("[data-sidebar-insertion]")).toBeVisible()
    await expect(sidebar.getByRole("status").filter({ hasText: "Notes 0" })).toBeVisible()
    await page.keyboard.press("Escape")
    await page.mouse.up()
    await expect(sidebar.getByText(zh ? /已取消移动/ : /Move cancelled/)).toBeVisible()
    await begin(beta.locator("[data-project-drop]"))
    const rejected = sidebar.getByText(zh ? /暂不支持跨项目移动/ : /Cross-project moves/)
    await expect(rejected).toBeInViewport()
    await page.mouse.up()
    await expect(rejected).toBeInViewport()
    await capture("Cross-project rejection")
    expect(projectWrites).toHaveLength(0)
    await begin(targetHeader(destination))
    await expect(hint).toBeInViewport()
    await expect(sidebar.locator("[data-sidebar-insertion]")).toHaveCount(0)
    await expect(destination).toHaveAttribute("data-drop-active", "true")
    await expect(disclosure(destination)).toHaveAttribute("aria-expanded", "false")
    await capture("Named section before release")
    await page.mouse.up()
    await expect(row(destination, movable.id)).toBeVisible()
    expect(projectWrites).toHaveLength(1)
    expect(assignment(backend, alphaId, movable.id)).toBe(alphaEmpty)
    await disclosure(destination).click()
    const second = row(alpha, "ordinary-0")
    await second.locator("[data-sidebar-session-open]").press("Shift+F10")
    await page.getByRole("menuitem", { name: zh ? "移动到分区…" : "Move to section…" }).press("ArrowRight")
    await page.getByRole("menuitem", { name: "Empty target", exact: true }).press("Enter")
    await expect(row(destination, "ordinary-0").locator('[data-slot="dropdown-menu-trigger"]')).toBeFocused()
    expect(projectWrites).toHaveLength(2)
    expect(assignment(backend, alphaId, "ordinary-0")).toBe(alphaEmpty)
    await expect(row(alpha, current.id).locator('[aria-current="page"]')).toBeVisible()
    await expect(composer).toContainText("Draft stays here")
    await expect.poll(() => viewport.evaluate(node => node.scrollTop)).toBe(reading)
    await expect(now.locator('[data-sidebar-session-shortcut="beta-session"] [data-session-running]')).toHaveCount(1)
    await sidebar.getByRole("button", { name: zh ? "选择会话" : "Select sessions", exact: true }).click()
    await expect(source.getByRole("checkbox")).toBeVisible()
    await expect(grip).toHaveCount(0)
    await expect(source).toHaveAttribute("draggable", "false")
    await sidebar.getByRole("button", { name: zh ? "取消选择" : "Cancel selection", exact: true }).click()
    await expect(grip).toBeEnabled()
    expect(projectWrites).toHaveLength(2)
    expect(observation.pageErrors).toEqual([])
    expect(observation.consoleErrors).toEqual([])
  })
}
