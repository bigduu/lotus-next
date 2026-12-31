import { expect, test, type Page } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "../support/artifactRuntime.js"
import { workbenchPanel } from "../support/workbench.js"

const created = "2026-11-07T00:00:00Z"
const supervisorId = "bamboo-default-supervisor"
const docsId = "docs-project"
const emptyId = "empty-project"
const managerId = "docs-manager"
const newManagerId = "first-time-manager"
const ordinaryId = "ordinary-root"
const managerTitle = "Documentation manager"
const newManagerTitle = "Empty project manager"
const projectTicket = work("project-work-scope", "docs-work", "Publish the documentation")
const supervisorTicket = work("supervisor-scope", "supervisor-work", "Review all projects")

function work(scopeId: string, id: string, title: string) {
  return {
    id, scope_id: scopeId, kind: "work", state: "ready", generation: 1, record_revision: 1, contract_revision: 1,
    updated_seq: 10, archived: false, contract: { title, objective: title, constraints: [], acceptance: [] },
    active_assignment: null, current_submission: null, accepted_submission: null, depends_on: [],
  }
}

function session(id: string, title: string, projectId: string | null) {
  return {
    id, title, project_id: projectId, kind: "root", root_session_id: id, parent_session_id: null,
    created_at: created, updated_at: created, message_count: 1, is_running: false,
    model: "fixture-model", model_ref: { provider: "fixture-provider", model: "fixture-model" }, permission_mode: "default",
    root_orchestration_only: false, thinking_mode: "standard", root_tool_authority_revision: 1,
    root_mode_transition_epoch: 1, root_mode_birth_token: "a".repeat(64),
  }
}

function scope(commit: string) {
  return {
    snapshot: { seq: 10, authority_epoch: 1, commit },
    index_seq: 10, coverage: "authoritative_scope", truncated: false, omitted_count: 0, next_cursor: null,
  }
}

async function installProjectManagerWork(page: Page, entryUrl: string, owner = true) {
  const docs = {
    id: docsId, name: "Documentation", status: "active", revision: 1, resource_revision: 1, schema_version: 3,
    project_path: "/fixture/docs", project_path_status: "configured", workspace_count: 1, workspace_bindings: [],
    created_at: created, updated_at: created, sidebar: { sections: [], session_sections: {}, hidden_legacy: false },
    project_manager_session_id: managerId,
  }
  const empty = { ...docs, id: emptyId, name: "Empty project", project_path: "/fixture/empty",
    project_manager_session_id: null as string | null }
  const supervisor = { ...session(supervisorId, "Supervisor", null), root_orchestration_only: true, thinking_mode: "ultra" }
  const primary = session(managerId, managerTitle, docsId)
  const secondary = session(newManagerId, newManagerTitle, emptyId)
  const ordinary = session(ordinaryId, managerTitle, docsId)
  const sessions = new Map([ordinary, primary, supervisor].map((row) => [row.id, row]))
  const managerOpens: string[] = []
  const boardReads: string[] = []
  const supervisorReads: string[] = []
  const detailReads: { id: string; commit: string }[] = []
  const projectScope = scope("project-board-snapshot")
  const supervisorScope = scope("supervisor-snapshot")

  await page.addInitScript((id) => {
    localStorage.setItem("lotus.sidebar.grouping-mode.v1", "project")
    localStorage.setItem("lotus.sidebar.project-disclosure.v1:project:empty-project", "true")
    localStorage.setItem("lotus.sidebar.project-disclosure.v1:project:docs-project", "true")
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_next_last_session", id)
  }, owner ? ordinaryId : managerId)
  const observation = await installArtifactRuntime(page, {
    ...standaloneScenario, origin: new URL(entryUrl).origin, entryUrl,
  }, [], {
    serveStaticFromLocalServer: true, bootstrapRequestState: owner ? "local_bypass" : "unauthenticated",
    bootstrapCapabilities: ["tickets.default_supervisor_ingress.v1"],
  })

  await page.route("**/api/v1/projects", (route) => route.fulfill({ json: { projects: [docs, empty] } }))
  for (const project of [docs, empty]) {
    await page.route(`**/api/v1/projects/${project.id}`, (route) => route.fulfill({ json: project }))
    await page.route(`**/api/v1/projects/${project.id}/scan`, (route) => route.fulfill({ status: 404, json: {} }))
    await page.route(`**/api/v1/projects/${project.id}/manager`, (route) => {
      expect(route.request().method()).toBe("POST")
      managerOpens.push(project.id)
      const manager = project.id === docsId ? primary : secondary
      if (!project.project_manager_session_id) {
        project.revision++
        project.project_manager_session_id = manager.id
        sessions.set(manager.id, manager)
      }
      return route.fulfill({ json: { project_id: project.id, session_id: manager.id, created_at: created } })
    })
  }
  await page.route("**/api/v1/sessions?*", (route) => {
    const kind = new URL(route.request().url()).searchParams.get("kind")
    const items = kind === "child" ? [] : [...sessions.values()]
    return route.fulfill({ json: { sessions: items, total: items.length, limit: 200, offset: 0 } })
  })
  for (const item of [ordinary, primary, secondary, supervisor]) {
    await page.route(`**/api/v1/sessions/${item.id}`, (route) => route.fulfill({
      headers: { etag: '"1"' }, json: { session: item },
    }))
    await page.route(`**/api/v1/respond/${item.id}/pending`, (route) => route.fulfill({ json: { has_pending_question: false } }))
    await page.route(`**/api/v1/history/${item.id}**`, (route) => route.fulfill({ json: {
      session_id: item.id, messages: [{ id: `${item.id}-original`, role: "user", content: `History for ${item.id}`, created_at: created }],
    } }))
  }
  await page.route("**/api/v1/supervisor/default", (route) => route.fulfill({
    json: { session_id: supervisorId, incarnation_id: "fixture-supervisor-incarnation" },
  }))
  await page.route("**/api/v1/tickets/project-board", (route) => {
    expect(route.request().method()).toBe("POST")
    const { project_id: projectId } = route.request().postDataJSON()
    expect([docsId, emptyId]).toContain(projectId)
    boardReads.push(projectId)
    const rows = projectId === docsId ? [{ ticket: projectTicket, stage: "todo", context: null, adopted_context: null }] : []
    return route.fulfill({ json: { ...projectScope, data: {
      project_id: projectId, rows, counts: { todo: rows.length, doing: 0, testing: 0, done: 0, blocked: 0, cancelled: 0, total: rows.length },
    } } })
  })
  await page.route("**/api/v1/tickets/sprints/list", (route) => route.fulfill({ status: 404, json: {} }))
  await page.route("**/api/v1/tickets/scope", (route) => route.fulfill({ json: {
    available: true, mutation_enabled: false, dispatch_enabled: false, health: "writable",
    binding: { scope_id: supervisorTicket.scope_id, supervisor_session_id: supervisorId, binding_revision: 1 },
    overview: { ...supervisorScope, data: {
      ticket_count: 1, work_count: 1, states: { ready: 1 }, open_questions: 0, open_approvals: 0, needs_acceptance: 0,
    } },
    capabilities: { ticket_scope_v1: true, multi_pending_v1: true, precise_request_response_v1: true },
  } }))
  await page.route("**/api/v1/tickets/search", (route) => {
    const { fixed_commit: commit } = route.request().postDataJSON()
    supervisorReads.push(commit)
    expect(commit).toBe(supervisorScope.snapshot.commit)
    return route.fulfill({ json: { ...supervisorScope, data: [{ id: supervisorTicket.id, kind: "work" }] } })
  })
  await page.route("**/api/v1/tickets/inspect", (route) => {
    const { ids: [id], fixed_commit: commit } = route.request().postDataJSON()
    detailReads.push({ id, commit })
    const ticket = id === projectTicket.id ? projectTicket : supervisorTicket
    const envelope = ticket === projectTicket ? projectScope : supervisorScope
    expect(id).toBe(ticket.id)
    expect(commit).toBe(envelope.snapshot.commit)
    return route.fulfill({ json: { ...envelope, data: [{ ticket, requests: [], submissions: [], assignments: [] }] } })
  })
  await page.route("**/api/v1/tickets/changes", (route) => route.fulfill({ json: { ...supervisorScope, data: [] } }))
  await page.goto(entryUrl)
  return { managerOpens, boardReads, detailReads, supervisorReads, observation }
}

function managerButton(page: Page, projectId: string) {
  return page.locator(`[data-sidebar-project-manager="${projectId}"]`).getByRole("button", { name: "项目经理", exact: true })
}

async function openSidebar(page: Page, isMobile: boolean) {
  if (isMobile) await page.getByRole("button", { name: "菜单", exact: true }).click()
}

async function openWorkbenchMenu(page: Page) {
  await page.getByRole("banner").getByRole("button", { name: "打开侧边面板", exact: true }).click()
  await workbenchPanel(page).getByRole("button", { name: "打开工作面板标签页", exact: true }).click()
  return page.getByRole("menuitem", { name: "工单", exact: true })
}

async function holdManagerRequest(page: Page, stage: "binding" | "session") {
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const path = stage === "binding" ? `projects/${emptyId}/manager` : `sessions/${newManagerId}`
  await page.route(`**/api/v1/${path}`, async (route) => {
    started.resolve()
    await release.promise
    await route.fallback()
  }, { times: 1 })
  return { started: started.promise, release: release.resolve }
}

for (const { layout, width } of [{ layout: "full-pane", width: 900 }, { layout: "docked", width: 1440 }]) {
  test(`a delayed Project Manager open preserves the newer ${layout} Work board`, async ({ page, baseURL, isMobile }) => {
    test.skip(isMobile, "Desktop Work pane layouts")
    await page.setViewportSize({ width, height: 850 })
    const fixture = await installProjectManagerWork(page, new URL("/", baseURL).href)
    const held = await holdManagerRequest(page, "binding")
    const composer = page.locator("[data-composer-editor][contenteditable=true]")
    const draft = "Keep the ordinary chat draft."
    const ordinaryHistory = page.getByText(`History for ${ordinaryId}`, { exact: true })
    const managerHistory = page.getByText(`History for ${newManagerId}`, { exact: true })
    const manager = managerButton(page, emptyId)
    const pane = page.locator("#project-work-pane")
    const details = pane.getByTestId("project-work-details")
    const focusedDetails = pane.locator("[data-project-work-task-detail]")
    const selectedWork = details.getByRole("heading", { name: projectTicket.contract.title, exact: true })

    await expect(ordinaryHistory).toBeVisible()
    await composer.fill(draft)
    try {
      await manager.click()
      await held.started
      await expect(manager).toHaveAttribute("aria-busy", "true")
      await page.getByRole("button", { name: "Documentation 工单看板", exact: true }).click()
      await pane.getByTestId(`project-work-${projectTicket.id}`).click()
      await expect(selectedWork).toBeVisible()
      await expect(focusedDetails).toBeFocused()
      if (layout === "full-pane") await expect(ordinaryHistory).toBeHidden()
      else await expect(ordinaryHistory).toBeVisible()
    } finally {
      held.release()
    }

    await expect(manager).not.toHaveAttribute("aria-busy", "true")
    expect(fixture.managerOpens).toEqual([emptyId])
    await expect(manager).toHaveAttribute("data-sidebar-session", newManagerId)
    await expect(managerHistory).toHaveCount(0)
    expect(fixture.boardReads).toEqual([docsId])
    await expect(selectedWork).toBeVisible()
    await expect(focusedDetails).toBeFocused()
    if (layout === "docked") await expect(composer).toHaveText(draft)
    await pane.getByRole("button", { name: layout === "full-pane" ? "返回聊天" : "关闭工单看板", exact: true }).click()
    await expect(ordinaryHistory).toBeVisible()
    await expect(composer).toHaveText(draft)

    await manager.click()
    await expect(managerHistory).toBeVisible()
    expect(fixture.managerOpens).toEqual([emptyId, emptyId])
    await expect(page.locator(`[data-sidebar-session="${newManagerId}"]`)).toHaveCount(1)
    expect(fixture.observation.pageErrors).toEqual([])
  })

  for (const [stage, via] of [["binding", "sidebar"], ["session", "sidebar"], ["binding", "pane"]] as const) {
    test(`closing the ${layout} Work board via the ${via} supersedes a pending Manager ${stage}`, async ({ page, baseURL, isMobile }) => {
      test.skip(isMobile, "Desktop Work pane layouts")
      await page.setViewportSize({ width, height: 850 })
      const fixture = await installProjectManagerWork(page, new URL("/", baseURL).href)
      const composer = page.locator("[data-composer-editor][contenteditable=true]")
      const draft = "Return to this chat after closing the board."
      const history = page.getByText(`History for ${ordinaryId}`, { exact: true })
      const manager = managerButton(page, emptyId)
      const board = page.getByRole("button", { name: "Documentation 工单看板", exact: true })
      const pane = page.locator("#project-work-pane")
      await expect(history).toBeVisible()
      await composer.fill(draft)
      await board.click()
      await expect(pane.getByTestId(`project-work-${projectTicket.id}`)).toBeVisible()
      const held = await holdManagerRequest(page, stage)
      try {
        await manager.click()
        await held.started
        if (via === "sidebar") await board.click()
        else await pane.getByRole("button", { name: layout === "full-pane" ? "返回聊天" : "关闭工单看板", exact: true }).click()
        await expect(pane).toBeHidden()
        await expect(history).toBeVisible()
        await expect(board).toBeFocused()
      } finally {
        held.release()
      }
      await expect(manager).not.toHaveAttribute("aria-busy", "true")
      await expect(manager).toHaveAttribute("data-sidebar-session", newManagerId)
      await expect(history).toBeVisible()
      await expect(composer).toHaveText(draft)
      await expect(board).toBeFocused()
      await expect(pane).toBeHidden()
      expect(fixture.managerOpens).toEqual([emptyId])
      expect(fixture.observation.pageErrors).toEqual([])
    })
  }
}

test("the docked Work board resizes by dragging and remembers its width without losing the chat draft", async ({ page, baseURL, isMobile }) => {
  test.skip(isMobile, "Desktop split view")
  await page.setViewportSize({ width: 1920, height: 900 })
  const fixture = await installProjectManagerWork(page, new URL("/", baseURL).href)
  const composer = page.locator("[data-composer-editor][contenteditable=true]")
  const open = page.getByRole("button", { name: "Documentation 工单看板", exact: true })
  const pane = page.locator("#project-work-pane")
  const handle = page.locator('[role="separator"][aria-controls="project-work-pane"]')
  const paneWidth = () => pane.evaluate(element => element.getBoundingClientRect().width)
  const chatWidth = () => page.locator("#chat-panel > main").evaluate(element => element.getBoundingClientRect().width)
  const drag = async (delta: number) => {
    const { x, y, height } = (await handle.boundingBox())!
    // The draggable hit area extends beyond the visible one-pixel rule.
    await page.mouse.move(x + 3, y + height / 2)
    await page.mouse.down()
    await page.mouse.move(x + 3 + delta, y + height / 2, { steps: 5 })
    await page.mouse.up()
  }

  await expect(page.getByText(`History for ${ordinaryId}`, { exact: true })).toBeVisible()
  const draft = "Keep editing while reviewing Work."
  await composer.fill(draft)
  await open.click()
  const card = pane.getByTestId(`project-work-${projectTicket.id}`)
  await expect(card).toBeVisible()
  await expect(handle).toHaveAttribute("aria-valuemin", "360")
  const columns = () => pane.locator(".project-work-stages").evaluate(element => getComputedStyle(element).gridTemplateColumns.split(" ").length)
  const initial = await paneWidth()
  expect(await columns()).toBe(4)
  const chat = await chatWidth()
  expect(initial).toBe(720)
  expect(initial).toBeLessThanOrEqual(chat)
  await drag(120)
  await expect.poll(paneWidth).toBeCloseTo(initial - 120, 0)
  await expect.poll(chatWidth).toBeCloseTo(chat + 120, 0)
  expect(await columns()).toBe(2)

  await pane.getByRole("button", { name: "关闭工单看板", exact: true }).click()
  await expect(pane).toHaveCount(0)
  await open.click()
  await expect.poll(paneWidth).toBeCloseTo(initial - 120, 0)
  await drag(360)
  await expect.poll(paneWidth).toBeCloseTo(360, 0)
  expect(await columns()).toBe(1)
  await expect(card).toBeInViewport()
  expect(await pane.getByTestId("project-work-board").evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1)
  await expect(composer).toBeEditable()
  await expect(composer).toHaveText(draft)

  await handle.press("Home")
  await expect.poll(chatWidth).toBeCloseTo(416, 0)
  await expect(composer).toBeInViewport()
  await handle.dblclick()
  await expect.poll(paneWidth).toBe(initial)
  await page.setViewportSize({ width: 900, height: 900 })
  await expect(handle).toHaveCount(0)
  await expect(card).toBeVisible()
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(handle).toBeVisible()
  await expect.poll(paneWidth).toBeCloseTo(await chatWidth(), 0)
  await expect(composer).toHaveText(draft)
  expect(fixture.observation.pageErrors).toEqual([])
})

test("the filtered Project Manager header opens Work for its current project", async ({ page, baseURL, isMobile }, info) => {
  const scopes: string[] = []
  page.on("request", request => {
    if (new URL(request.url()).pathname === "/api/v1/tickets/scope") scopes.push(request.url())
  })
  const fixture = await installProjectManagerWork(page, new URL("/", baseURL).href)
  const banner = page.getByRole("banner")
  const workButton = banner.getByRole("button", { name: "工单", exact: true })
  const pane = page.locator("#project-work-pane")
  const board = pane.getByTestId("project-work-board")
  await expect(page.getByText(`History for ${ordinaryId}`, { exact: true })).toBeVisible()
  await expect(workButton).toHaveCount(0)
  await expect(await openWorkbenchMenu(page)).toHaveCount(0)
  await page.keyboard.press("Escape")
  await workbenchPanel(page).getByRole("button", { name: "收起工作面板", exact: true }).click()
  await openSidebar(page, isMobile)
  await page.getByPlaceholder("搜索会话", { exact: true }).fill(managerTitle)
  await managerButton(page, docsId).click()
  await expect(page.getByText(`History for ${managerId}`, { exact: true })).toBeVisible()

  await expect(workButton).toBeVisible()
  expect(scopes).toEqual([])
  await workButton.click()
  await expect(pane.getByRole("heading", { name: /工单看板.*Documentation/ })).toBeVisible()
  await expect(board.getByTestId(`project-work-${projectTicket.id}`)).toBeVisible()
  const screenshot = info.outputPath("project-manager-board.png")
  await page.screenshot({ path: screenshot, animations: "disabled" })
  await info.attach("Project Manager Work board", { path: screenshot, contentType: "image/png" })
  await board.getByTestId(`project-work-${projectTicket.id}`).click()
  await expect(board.getByTestId("project-work-details").getByRole("heading", { name: projectTicket.contract.title })).toBeVisible()
  await expect.poll(() => fixture.detailReads).toContainEqual({ id: projectTicket.id, commit: "project-board-snapshot" })
  await pane.getByRole("button", { name: isMobile ? "返回聊天" : "关闭工单看板", exact: true }).click()
  await expect(pane).toHaveCount(0)
  await expect(page.getByText(`History for ${managerId}`, { exact: true })).toBeVisible()
  await expect(workButton).toBeFocused()
  expect(new Set(fixture.boardReads)).toEqual(new Set([docsId]))
  expect(fixture.supervisorReads).toEqual([])

  await openSidebar(page, isMobile)
  await page.getByPlaceholder("搜索会话", { exact: true }).clear()
  await page.getByRole("button", { name: "个人助手", exact: true }).click()
  await expect(page.getByText(`History for ${supervisorId}`, { exact: true })).toBeVisible()
  await banner.getByTestId("ticket-work-status").click()
  await page.getByTestId("supervisor-overview").getByRole("button", { name: "查看全部工单", exact: true }).click()
  await expect(workbenchPanel(page).getByTestId("ticket-work-overview")).toContainText(supervisorTicket.contract.title)
  await expect(pane).toHaveCount(0)
  expect(fixture.supervisorReads).toContain("supervisor-snapshot")
  expect(scopes.length).toBeGreaterThan(0)
  expect(new Set(fixture.boardReads)).toEqual(new Set([docsId]))
  expect(fixture.observation.pageErrors).toEqual([])
})

test("the workbench opens the first-time manager's empty board with its own project ID", async ({ page, baseURL, isMobile }, info) => {
  const fixture = await installProjectManagerWork(page, new URL("/", baseURL).href)
  const banner = page.getByRole("banner")
  const pane = page.locator("#project-work-pane")
  await openSidebar(page, isMobile)
  await managerButton(page, docsId).click()
  await expect(page.getByText(`History for ${managerId}`, { exact: true })).toBeVisible()
  await openSidebar(page, isMobile)
  await expect(managerButton(page, emptyId)).toBeVisible()
  await managerButton(page, emptyId).click()
  await expect(banner).toContainText(newManagerTitle)
  await expect(page.getByText(`History for ${newManagerId}`, { exact: true })).toBeVisible()

  const workItem = await openWorkbenchMenu(page)
  await expect(workItem).toBeVisible()
  await workItem.click()
  await expect(pane.getByRole("heading", { name: /工单看板.*Empty project/ })).toBeVisible()
  await expect(pane.getByText("此视图没有显式关联的工单。", { exact: true })).toBeVisible()
  await expect(pane.getByText(projectTicket.contract.title, { exact: true })).toHaveCount(0)
  const screenshot = info.outputPath("project-manager-empty-board.png")
  await page.screenshot({ path: screenshot, animations: "disabled" })
  await info.attach("First-time Project Manager empty Work board", { path: screenshot, contentType: "image/png" })
  await pane.getByRole("button", { name: isMobile ? "返回聊天" : "关闭工单看板", exact: true }).click()
  await expect(page.getByText(`History for ${newManagerId}`, { exact: true })).toBeVisible()
  await expect(banner.getByRole("button", { name: "打开侧边面板", exact: true })).toBeFocused()
  expect(new Set(fixture.boardReads)).toEqual(new Set([emptyId]))

  await banner.getByRole("button", { name: "工单", exact: true }).click()
  await expect(pane.getByText("此视图没有显式关联的工单。", { exact: true })).toBeVisible()
  if (isMobile) await pane.getByRole("button", { name: "返回聊天", exact: true }).click()
  await openSidebar(page, isMobile)
  await managerButton(page, docsId).click()
  await expect(page.getByText(`History for ${managerId}`, { exact: true })).toBeVisible()
  await expect(pane).toHaveCount(0)
  await banner.getByRole("button", { name: "工单", exact: true }).click()
  await expect(pane.getByTestId(`project-work-${projectTicket.id}`)).toBeVisible()
  await expect(pane.getByText("此视图没有显式关联的工单。", { exact: true })).toHaveCount(0)
  expect([...new Set(fixture.boardReads)]).toEqual([emptyId, docsId])
  expect(fixture.managerOpens).toEqual([docsId, emptyId, docsId])
  expect(fixture.supervisorReads).toEqual([])
  expect(fixture.observation.pageErrors).toEqual([])
})

test("a viewer in the canonical manager conversation cannot open manager Work", async ({ page, baseURL }) => {
  const fixture = await installProjectManagerWork(page, new URL("/", baseURL).href, false)
  await expect(page.getByText(`History for ${managerId}`, { exact: true })).toBeVisible()
  await expect(page.getByRole("banner").getByRole("button", { name: "工单", exact: true })).toHaveCount(0)
  await expect(await openWorkbenchMenu(page)).toHaveCount(0)
  expect(fixture.boardReads).toEqual([])
  expect(fixture.managerOpens).toEqual([])
  expect(fixture.observation.pageErrors).toEqual([])
})
