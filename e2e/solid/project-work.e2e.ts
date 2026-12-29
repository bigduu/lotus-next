import { expect, test } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "../support/artifactRuntime.js"

const delayedNavigationCases = [
  { interaction: "switch Work", name: "a delayed Work Session restore leaves the newly selected Work open" },
  { interaction: "load another page", name: "a delayed Work Session restore finishes after paging the same snapshot" },
] as const

for (const { interaction, name } of delayedNavigationCases) test(name, async ({ page, baseURL, isMobile }, info) => {
  const switchWork = interaction === "switch Work"
  const entryUrl = new URL("/", baseURL).href
  const at = "2026-11-07T00:00:00Z"
  const project = {
    id: "work-session-history", name: "Execution history", status: "active", revision: 1, resource_revision: 1,
    schema_version: 3, project_path: "/fixture/history", project_path_status: "configured", workspace_count: 0,
    created_at: at, updated_at: at, workspace_bindings: [],
    sidebar: { sections: [], session_sections: {}, hidden_legacy: false },
  }
  const work = (id: string, title: string) => ({
    id, scope_id: "history-scope", kind: "work", state: "ready", generation: 1, record_revision: 2, contract_revision: 1, updated_seq: 10,
    archived: false, contract: { title, objective: title, constraints: [], acceptance: [] },
    active_assignment: null, current_submission: null, accepted_submission: null, depends_on: [],
  })
  const earlier = work("earlier-work", "Previous execution")
  const current = work("current-work", "Current selection")
  const later = work("later-work", "Work on the next page")
  const recorded = {
    id: "recorded-work-session", kind: "root", root_session_id: "recorded-work-session", parent_session_id: null,
    title: "Recorded Work Session", project_id: project.id, model: "fixture-model", message_count: 1,
    subagent_count: 0, is_running: false, created_at: at, updated_at: at, last_activity_at: at,
  }
  const snapshot = { commit: "history-snapshot", seq: 10, authority_epoch: 1 }
  const envelope = { snapshot, index_seq: 10, coverage: "authoritative_scope", truncated: false, omitted_count: 0, next_cursor: null }

  await page.addInitScript(() => {
    localStorage.setItem("lotus.sidebar.grouping-mode.v1", "project")
    localStorage.setItem("bodhi_onboarded_v1", "1")
  })
  const observation = await installArtifactRuntime(page, {
    ...standaloneScenario, origin: new URL(entryUrl).origin, entryUrl,
  }, [], { serveStaticFromLocalServer: true })
  await page.route("**/api/v1/projects", (route) => route.fulfill({ json: { projects: [project] } }))
  await page.route(`**/api/v1/projects/${project.id}`, (route) => route.fulfill({ json: project }))
  await page.route(`**/api/v1/projects/${project.id}/scan`, (route) => route.fulfill({ status: 404, json: {} }))
  await page.route("**/api/v1/tickets/sprints/list", (route) => route.fulfill({ status: 404, json: {} }))
  const pageStarted = Promise.withResolvers<void>()
  const releasePage = Promise.withResolvers<void>()
  await page.route("**/api/v1/tickets/project-board", async (route) => {
    const { cursor } = route.request().postDataJSON()
    if (cursor) {
      pageStarted.resolve()
      await releasePage.promise
    }
    const total = switchWork ? 2 : 3
    await route.fulfill({ json: {
      ...envelope, next_cursor: !switchWork && !cursor ? { commit: snapshot.commit, query_hash: "history", offset: 2 } : null,
      data: { project_id: project.id, counts: { todo: total, doing: 0, testing: 0, done: 0, blocked: 0, cancelled: 0, total },
        rows: (cursor ? [later] : [earlier, current]).map((ticket) => ({ ticket, stage: "todo", context: null, adopted_context: null })) },
    } })
  })
  await page.route("**/api/v1/tickets/inspect", (route) => {
    const { ids, fixed_commit } = route.request().postDataJSON()
    expect(fixed_commit).toBe(snapshot.commit)
    const ticket = ids[0] === earlier.id ? earlier : current
    return route.fulfill({ json: { ...envelope, data: [{
      ticket, requests: [], submissions: [], assignments: ticket === earlier ? [{
        id: "earlier-assignment", work_id: earlier.id, generation: 1, authority_epoch: 1, contract_revision: 1,
        state: "cancelled", process_stopped: true, runtime: { session_id: recorded.id, run_id: "recorded-run" }, workspace: null,
      }] : [],
    }] } })
  })

  const restoring = Promise.withResolvers<void>()
  const releaseRestore = Promise.withResolvers<void>()
  let sessionReads = 0
  await page.route(`**/api/v1/sessions/${recorded.id}`, async (route) => {
    sessionReads++
    if (sessionReads === 3) {
      restoring.resolve()
      await releaseRestore.promise
    }
    await route.fulfill({ json: { session: recorded } })
  })
  await page.route(`**/api/v1/history/${recorded.id}**`, (route) => route.fulfill({ json: {
    session_id: recorded.id, messages: [{ id: "recorded-message", role: "user", content: "Original Work conversation", created_at: at }],
  } }))
  await page.goto(entryUrl)
  if (isMobile) await page.getByRole("button", { name: "菜单", exact: true }).click()
  await page.getByRole("button", { name: "Execution history 工单看板", exact: true }).click()
  const board = page.getByTestId("project-work-board")
  const details = board.getByTestId("project-work-details")
  const openHistory = async () => {
    await board.getByTestId(`project-work-${earlier.id}`).click()
    await details.getByTestId("assignment-history").locator("summary").click()
    await details.getByRole("button", { name: "在 Bamboo 打开已核验会话", exact: true }).click()
  }
  try {
    if (!switchWork) {
      await board.getByRole("button", { name: "加载更多", exact: true }).click()
      await pageStarted.promise
    }
    await openHistory()
    await restoring.promise
    const currentWork = details.getByRole("heading", { name: "Current selection", exact: true })
    if (switchWork) {
      await details.getByRole("button", { name: "关闭详情", exact: true }).click()
      await board.getByTestId(`project-work-${current.id}`).click()
      await expect(currentWork).toBeVisible()
    } else {
      releasePage.resolve()
      await expect(board.getByText("正在加载工单…", { exact: true })).toHaveCount(0)
    }

    const released = page.waitForResponse((response) => new URL(response.url()).pathname === `/api/v1/sessions/${recorded.id}`)
    releaseRestore.resolve()
    await (await released).finished()
    if (switchWork) {
      await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
      await expect(currentWork).toBeVisible()
      await info.attach("retained-work-selection", { body: await page.screenshot({ animations: "disabled" }), contentType: "image/png" })
      await details.getByRole("button", { name: "关闭详情", exact: true }).click()
      await openHistory()
    }
  } finally {
    releasePage.resolve()
    releaseRestore.resolve()
  }

  await expect(board).toBeHidden()
  await expect(page.getByRole("banner")).toContainText(recorded.title)
  await expect(page.getByText("Original Work conversation", { exact: true })).toBeVisible()
  expect(observation.pageErrors).toEqual([])
})

test("Project Work opens from both sidebar groupings and follows submission on the scoped board", async ({ page, baseURL, isMobile }, info) => {
  const entryUrl = new URL("/", baseURL).href
  await page.addInitScript(() => {
    localStorage.setItem("lotus.sidebar.grouping-mode.v1", "project")
    localStorage.setItem("bodhi_onboarded_v1", "1")
  })
  const observation = await installArtifactRuntime(page, {
    ...standaloneScenario, origin: new URL(entryUrl).origin, entryUrl,
  }, [], { serveStaticFromLocalServer: true })
  const project = {
    id: "solid-board", name: "Fixture project", status: "active", revision: 3, resource_revision: 1,
    schema_version: 3, project_path: "/fixture/project", project_path_status: "configured", workspace_count: 1,
    created_at: "2026-11-07T00:00:00Z", updated_at: "2026-11-07T00:00:00Z", workspace_bindings: [],
    sidebar: { sections: [], session_sections: {}, hidden_legacy: false },
  }
  const snapshot = { commit: "fixture-board-cursor", seq: 10, authority_epoch: 1 }
  const envelope = { snapshot, index_seq: 10, coverage: "authoritative_scope", truncated: false, omitted_count: 0, next_cursor: null }
  const rows = [
    { id: "fixture-testing", state: "submitted", title: "Verify this work", stage: "testing" },
    { id: "fixture-cancelled", state: "cancelled", title: "Stopped experiment", stage: null },
  ].map(({ id, state, title, stage }) => ({
    ticket: {
      id, scope_id: "fixture-work-scope", kind: "work", state, generation: 1, record_revision: 1, contract_revision: 1,
      updated_seq: 9, archived: false, contract: { title, objective: "Board scope fixture", constraints: [], acceptance: [] },
      active_assignment: null, current_submission: null, accepted_submission: null, depends_on: [],
    },
    stage, context: null, adopted_context: null,
  }))
  let phase: "initial" | "executing" | "submitted" = "initial"
  const submittedSnapshot = { ...snapshot, commit: "fixture-submitted-cursor", seq: 11 }
  const currentEnvelope = () => phase === "submitted"
    ? { ...envelope, snapshot: submittedSnapshot, index_seq: submittedSnapshot.seq } : envelope
  const boardQueries: unknown[] = []
  await page.route("**/api/v1/projects", (route) => route.fulfill({ json: { projects: [project] } }))
  await page.route(`**/api/v1/projects/${project.id}`, (route) => route.fulfill({ json: project }))
  await page.route(`**/api/v1/projects/${project.id}/scan`, (route) => route.fulfill({ status: 404, json: { error: "Legacy fixture" } }))
  await page.route("**/api/v1/tickets/sprints/list", (route) => route.fulfill({ status: 404, json: { error: "Legacy fixture" } }))
  await page.route("**/api/v1/tickets/project-board", (route) => {
    const body = route.request().postDataJSON()
    boardQueries.push(body)
    const doing = phase === "executing"
    const item = {
      ...rows[0], stage: doing ? "doing" : "testing",
      ticket: { ...rows[0].ticket, state: doing ? "active" : "submitted",
        current_submission: phase === "submitted" ? "verified-submission" : null },
    }
    return route.fulfill({ json: { ...currentEnvelope(), data: {
      project_id: project.id, counts: { todo: 0, doing: doing ? 1 : 0, testing: doing ? 0 : 1, done: 0, blocked: 0, cancelled: 1, total: 2 },
      rows: body.include_cancelled ? [item, rows[1]] : [item],
    } } })
  })
  await page.route("**/api/v1/tickets/changes", (route) => {
    expect(route.request().postDataJSON()).toMatchObject({ since_seq: snapshot.seq })
    return route.fulfill({ json: {
      ...currentEnvelope(), data: phase === "submitted" ? [{ seq: submittedSnapshot.seq, entity: "work", id: rows[0].ticket.id }] : [],
    } })
  })
  await page.route("**/api/v1/tickets/inspect", (route) => {
    expect(route.request().postDataJSON()).toMatchObject({ ids: ["fixture-testing"], fixed_commit: snapshot.commit })
    return route.fulfill({ json: { ...envelope, data: [{ ticket: rows[0].ticket, requests: [], submissions: [], assignments: [] }] } })
  })

  await page.goto(entryUrl)
  const menu = page.getByRole("button", { name: "菜单", exact: true })
  const composer = page.locator("[data-composer-editor][contenteditable=true]")
  await composer.fill("Keep this conversation draft")
  if (isMobile) await menu.click()
  const projectRow = page.locator(`[data-sidebar-project="${project.id}"]`)
  const disclosure = projectRow.locator("button[aria-controls]").first()
  const shortcut = projectRow.getByRole("button", { name: "Fixture project 工单看板", exact: true })
  await expect(shortcut).toBeVisible()
  await expect(disclosure).toHaveAttribute("aria-expanded", "false")
  await disclosure.click()
  await expect(disclosure).toHaveAttribute("aria-expanded", "true")
  await disclosure.click()
  await expect(disclosure).toHaveAttribute("aria-expanded", "false")
  await expect(shortcut).toHaveText("看板")
  await expect(shortcut).toBeVisible()
  await info.attach("project-board-sidebar-entry", { body: await page.screenshot(), contentType: "image/png" })
  expect(boardQueries).toEqual([])
  await shortcut.click()
  const board = page.getByRole("region", { name: "工单看板 · Fixture project" })
  await expect(page.getByRole("dialog")).toHaveCount(0)
  if (isMobile) await expect(composer).toBeHidden()
  else await expect(composer).toHaveText("Keep this conversation draft")
  await expect(board.getByRole("button", { name: "看板", exact: true })).toHaveAttribute("aria-pressed", "true")
  await expect(board.getByText("当前后端不支持 Sprint 规划，仍可查看全部工单。", { exact: true })).toBeVisible()
  await expect(board.getByText("无法读取 Sprint 规划", { exact: false })).toHaveCount(0)
  const card = board.getByRole("region", { name: "待验收", exact: true }).getByRole("button", { name: /Verify this work/ })
  await expect(card).toBeVisible()
  await expect(board.getByRole("region", { name: "后台扫描", exact: true })).toHaveCount(0)
  await card.click()
  const detail = board.getByTestId("project-work-details")
  await expect(detail.getByText("Board scope fixture", { exact: true })).toBeInViewport()
  await expect(card).toBeHidden()
  await expect(board.locator("[data-project-work-task-detail]")).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(detail).toBeHidden()
  await expect(card).toBeFocused()
  await board.getByRole("checkbox", { name: "显示已取消" }).check()
  await expect(board.getByText("Stopped experiment", { exact: true })).toBeVisible()
  expect(boardQueries).toEqual([false, true].map((include_cancelled) => expect.objectContaining({
    project_id: project.id, include_cancelled, include_archived: false,
  })))
  await page.keyboard.press("Escape")
  await expect(board).toBeHidden()
  await expect(isMobile ? menu : shortcut).toBeFocused()
  await expect(composer).toHaveText("Keep this conversation draft")
  if (isMobile) await menu.click()
  await page.getByRole("button", { name: "切换为最近视图" }).click()
  const chooser = page.getByRole("button", { name: "项目工单看板", exact: true })
  await expect(chooser).toBeVisible()
  expect(boardQueries).toHaveLength(2)
  await chooser.click()
  phase = "executing"
  await page.getByRole("menuitem", { name: project.name, exact: true }).click()
  await expect(board.getByRole("region", { name: "进行中", exact: true }).getByRole("button", { name: /Verify this work/ })).toBeVisible()
  phase = "submitted"
  await expect(card).toContainText("存在提交", { timeout: 12_000 })
  expect(boardQueries.at(-1)).toMatchObject({ project_id: project.id, include_cancelled: false })
  await info.attach("project-board-completed-work", { body: await page.screenshot({ animations: "disabled" }), contentType: "image/png" })
  await page.keyboard.press("Escape")
  await expect(board).toBeHidden()
  await expect(isMobile ? menu : chooser).toBeFocused()
  expect(observation.pageErrors).toEqual([])
})

test("Project scan controls live in System Settings and the board shows scoped activity", async ({ page, baseURL, isMobile }, info) => {
  const entryUrl = new URL("/", baseURL).href
  await page.addInitScript(() => {
    localStorage.setItem("lotus.sidebar.grouping-mode.v1", "project")
    localStorage.setItem("bodhi_onboarded_v1", "1")
  })
  const observation = await installArtifactRuntime(page, {
    ...standaloneScenario, origin: new URL(entryUrl).origin, entryUrl,
  }, [], { serveStaticFromLocalServer: true })
  const project = {
    id: "scan-project", name: "Documentation project", status: "active", revision: 3, resource_revision: 1,
    schema_version: 3, project_path: "/fixture/docs", project_path_status: "configured", workspace_count: 1,
    created_at: "2026-11-07T00:00:00Z", updated_at: "2026-11-07T00:00:00Z", workspace_bindings: [],
    sidebar: { sections: [], session_sections: {}, hidden_legacy: false },
  }
  const other = { ...project, id: "other-project", name: "Other project", project_path: "/fixture/other" }
  const snapshot = { commit: "fixture-scan-cursor", seq: 10, authority_epoch: 1 }
  const envelope = { snapshot, index_seq: 10, coverage: "authoritative_scope", truncated: false, omitted_count: 0, next_cursor: null }
  const work = { id: "fixture-ready", title: "Check installation notes" }
  const requiredFile = `docs/${"worktree-input-".repeat(12)}.md`
  const modes = { enable: "enabled", pause: "paused", resume: "enabled", disable: "off" } as const
  const scanStates = new Map([project, other].map(({ id }) => [id, {
    mode: "off", requests: 0, result: "blocked", worker: null as string | null,
  }]))
  const scanCommands: { projectId: string; action: string }[] = []
  let activityPaused = false
  await page.route("**/api/v1/bamboo/config", (route) => route.fulfill({ json: {
    proxy_auth_mode: "auto", features: { ticket_mutation: true, ticket_dispatch: true },
  } }))
  await page.route("**/api/v1/projects", (route) => route.fulfill({ json: { projects: [project, other] } }))
  await page.route(`**/api/v1/projects/${project.id}`, (route) => route.fulfill({ json: project }))
  await page.route("**/api/v1/projects/*/scan", (route) => {
    const projectId = new URL(route.request().url()).pathname.split("/").at(-2)!
    const state = scanStates.get(projectId)!
    if (route.request().method() === "POST") {
      const { action } = route.request().postDataJSON() as { action: keyof typeof modes }
      scanCommands.push({ projectId, action })
      state.mode = modes[action]
      if (action === "enable") state.requests++
    }
    return route.fulfill({ json: {
      project_id: projectId, mode: state.mode, model: null, available: true,
      ...(activityPaused ? { activity_paused: true } : {}),
      ...(projectId === project.id ? { model_required: false } : {}),
      in_flight: false, last_result: state.mode === "enabled" ? state.result : "idle",
      last_check: state.mode === "enabled" ? {
        work_id: work.id, title: work.title, summary: null,
        blocker: state.result === "blocked" ? { kind: "required_file_unavailable", path: requiredFile } : null,
      } : null,
      last_dispatch: state.worker ? { work_id: work.id, assignment_id: "fixture-assignment", worker_session_id: state.worker } : null,
      usage: { model_requests: state.requests, unknown_requests: 0,
        tokens: { prompt_tokens: 101 * state.requests, completion_tokens: 23 * state.requests, total_tokens: 124 * state.requests } },
    } })
  })
  await page.route("**/api/v1/tickets/sprints/list", (route) => route.fulfill({ status: 404, json: { error: "Legacy fixture" } }))
  await page.route("**/api/v1/tickets/project-board", (route) => {
    expect(route.request().postDataJSON()).toMatchObject({ project_id: project.id })
    return route.fulfill({ json: { ...envelope, data: {
      project_id: project.id, counts: { todo: 1, doing: 0, testing: 0, done: 0, blocked: 0, cancelled: 0, total: 1 },
      rows: [{
        ticket: {
          id: work.id, scope_id: "fixture-work-scope", kind: "work", state: "ready", generation: 0,
          record_revision: 1, contract_revision: 1, updated_seq: 9, archived: false,
          contract: { title: work.title, objective: "Check the documented installer prerequisites.", constraints: [], acceptance: [] },
          active_assignment: null, current_submission: null, accepted_submission: null, depends_on: [],
        },
        stage: "todo", context: null, adopted_context: null,
      }],
    } } })
  })
  await page.route("**/api/v1/tickets/changes", (route) => route.fulfill({ json: { ...envelope, data: [] } }))

  await page.goto(entryUrl)
  const menu = page.getByRole("button", { name: "菜单", exact: true })
  const settingsEntry = page.getByRole("button", { name: "系统设置", exact: true })
  const settings = page.locator('[data-slot="settings-page"]')
  const controls = settings.getByRole("region", { name: "后台扫描", exact: true })
  const openScanSettings = async () => {
    if (isMobile) await menu.click()
    await settingsEntry.click()
    if (isMobile) await settings.getByRole("combobox", { name: "系统设置" }).selectOption("system")
    else await settings.getByRole("button", { name: "系统", exact: true }).click()
    await expect(controls).toBeVisible()
  }
  const chooseProject = async (name: string) => {
    const select = controls.getByRole("combobox", { name: "项目", exact: true })
    await select.click()
    await page.getByRole("option", { name, exact: true }).click()
    await expect(select).toHaveText(name)
  }
  const board = page.getByRole("region", { name: `工单看板 · ${project.name}` })
  const scan = board.getByRole("region", { name: "后台扫描", exact: true })
  const openBoardFromSettings = async () => {
    await settings.getByRole("button", { name: "返回聊天", exact: true }).click()
    if (isMobile) await menu.click()
    await page.getByRole("button", { name: `${project.name} 工单看板`, exact: true }).click()
    await expect(scan).toBeVisible()
  }

  await openScanSettings()
  await chooseProject(project.name)
  await expect(controls.getByText(/选择快速模型/)).toHaveCount(0)
  await controls.getByRole("button", { name: "开启扫描" }).click()
  await expect(controls.getByRole("status")).toHaveText("已开启")
  await controls.getByRole("button", { name: "暂停扫描" }).click()
  await expect(controls.getByRole("status")).toHaveText("已暂停")
  await chooseProject(other.name)
  await expect(controls.getByRole("status")).toHaveText("已关闭")
  await expect(controls.getByRole("button", { name: "开启扫描" })).toBeDisabled()
  await expect(controls.getByText(/选择快速模型/)).toBeVisible()
  activityPaused = true
  await chooseProject(project.name)
  await expect(controls.getByRole("status")).toHaveText("已暂停")
  await expect(controls.getByRole("button", { name: "恢复扫描" })).toBeDisabled()
  await expect(controls.getByText(/项目经理 → 项目目标/)).toBeVisible()
  activityPaused = false
  await info.attach("system-project-scan-settings", { body: await page.screenshot(), contentType: "image/png" })

  await openBoardFromSettings()
  await expect(scan.getByRole("status")).toHaveText("已暂停")
  await expect(scan.getByText(/1 次摘要请求 · 输入 101 \/ 输出 23 token/)).toBeVisible()
  await expect(scan.getByRole("button")).toHaveCount(0)
  await board.getByRole("button", { name: isMobile ? "返回聊天" : "关闭工单看板", exact: true }).click()
  await expect(board).toBeHidden()

  await openScanSettings()
  await chooseProject(project.name)
  await controls.getByRole("button", { name: "恢复扫描" }).click()
  await expect(controls.getByRole("status")).toHaveText("已开启")
  await openBoardFromSettings()
  await expect(scan.getByRole("status")).toHaveText("已开启")
  await expect(scan.getByText("派发受阻", { exact: true })).toBeVisible()
  await expect(scan.getByText(`所需文件 ${requiredFile} 不可用`)).toBeVisible()
  await expect(scan.getByTitle(work.id)).toHaveText(work.title)
  await expect(board.getByRole("button", { name: new RegExp(work.title) })).toBeVisible()
  await expect(scan.getByText("等待就绪卡片")).toHaveCount(0)
  scanStates.get(project.id)!.requests = 2
  await board.getByRole("button", { name: "刷新", exact: true }).click()
  await expect(scan.getByText(/2 次摘要请求 · 输入 202 \/ 输出 46 token/)).toBeVisible()
  expect(await scan.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true)
  await info.attach("project-board-scan-blocker", { body: await page.screenshot({ animations: "disabled" }), contentType: "image/png" })

  const live = scanStates.get(project.id)!
  const refresh = board.getByRole("button", { name: "刷新", exact: true })
  live.result = "notified"
  await refresh.click()
  await expect(scan.getByText("已通知项目经理", { exact: true })).toBeVisible()
  await expect(scan.getByText(/最近启动的 Worker/)).toHaveCount(0)
  live.result = "starting"
  await refresh.click()
  await expect(scan.getByText("等待所选工单启动", { exact: true })).toBeVisible()
  await expect(scan.getByText(/最近启动的 Worker/)).toHaveCount(0)
  live.result = "dispatched"
  live.worker = "fixture-worker-confirmed"
  await refresh.click()
  await expect(scan.getByText("已派发", { exact: true })).toBeVisible()
  await expect(scan.getByText("最近启动的 Worker · fixture-worker-confirmed", { exact: true })).toBeVisible()
  await expect(scan.getByText(/2 次摘要请求/)).toBeVisible()

  await page.keyboard.press("Escape")
  await expect(board).toBeHidden()

  await openScanSettings()
  await chooseProject(project.name)
  const turnOff = controls.getByRole("button", { name: "关闭扫描" })
  await turnOff.focus()
  await turnOff.press("Enter")
  await expect(controls.getByRole("status")).toHaveText("已关闭")
  await expect(controls.getByRole("button", { name: "开启扫描" })).toBeFocused()
  expect(scanCommands).toEqual(["enable", "pause", "resume", "disable"].map((action) => ({ projectId: project.id, action })))
  expect(observation.pageErrors).toEqual([])
})

test("an existing Project conversation can be bound to Work and reopened from its assignment", async ({ page, baseURL }, info) => {
  const entryUrl = new URL("/", baseURL).href
  const at = "2026-11-09T00:00:00.012345Z"
  const session = {
    id: "existing-conversation", title: "Existing planning session", title_version: 1, kind: "root",
    root_session_id: "existing-conversation", project_id: "binding-project", workspace_path: "/fixture/worktree",
    created_at: at, updated_at: at, model: "fixture-model", last_run_status: "completed", message_count: 1, is_running: false,
  }
  const project = {
    id: session.project_id, name: "Binding project", status: "active", revision: 3, resource_revision: 1,
    schema_version: 3, project_path: "/fixture/project", project_path_status: "configured", workspace_count: 1,
    created_at: at, updated_at: at, workspace_bindings: [{ path: session.workspace_path }],
    sidebar: { sections: [], session_sections: {}, hidden_legacy: false },
  }
  await page.addInitScript((id) => {
    localStorage.setItem("lotus_next_last_session", id)
    localStorage.setItem("bodhi_onboarded_v1", "1")
  }, session.id)
  const observation = await installArtifactRuntime(page, {
    ...standaloneScenario, origin: new URL(entryUrl).origin, entryUrl,
  }, [], { serveStaticFromLocalServer: true })
  await page.route("**/api/v1/projects", (route) => route.fulfill({ json: { projects: [project] } }))
  await page.route("**/api/v1/projects/" + project.id, (route) => route.fulfill({ json: project }))
  await page.route("**/api/v1/projects/" + project.id + "/scan", (route) => route.fulfill({ status: 404, json: { error: "No scan fixture" } }))
  await page.route("**/api/v1/tickets/sprints/list", (route) => route.fulfill({ status: 404, json: { error: "No sprint fixture" } }))
  await page.route((url) => url.pathname === "/api/v1/sessions", (route) => {
    const sessions = new URL(route.request().url()).searchParams.get("kind") === "child" ? [] : [session]
    return route.fulfill({ json: { sessions, total: sessions.length, limit: 200, offset: 0, features: ["work_session_binding"] } })
  })
  await page.route("**/api/v1/sessions/" + session.id, (route) => route.fulfill({ json: { session } }))
  await page.route("**/api/v1/history/" + session.id + "**", (route) => route.fulfill({ json: {
    session_id: session.id, messages: [{ id: "old-message", role: "user", content: "Keep the original planning history", created_at: at }],
  } }))

  const workId = "existing-work"
  let committed = false
  let admitted = false
  let recordRevision = 7
  const requests: Record<string, unknown>[] = []
  const dispatchStarted = Promise.withResolvers<void>()
  const dispatchReply = Promise.withResolvers<void>()
  const pageStarted = Promise.withResolvers<void>()
  const pageReply = Promise.withResolvers<void>()
  const snapshot = (revision = recordRevision) => ({ commit: "board-" + revision, seq: revision, authority_epoch: 1 })
  const envelope = (revision = recordRevision) => ({ snapshot: snapshot(revision), index_seq: revision, coverage: "authoritative_scope", truncated: false, omitted_count: 0, next_cursor: null })
  const ticket = (revision = recordRevision) => ({
    id: workId, scope_id: "fixture-work-scope", kind: "work", state: revision >= 9 ? "active" : "ready",
    generation: revision >= 9 ? 1 : 0, record_revision: revision, contract_revision: 1, archived: false, depends_on: [],
    contract: { title: "Review the existing solution", objective: "Verify the Project worktree", constraints: [], acceptance: [] },
    active_assignment: revision >= 9 ? "assignment" : null, current_submission: null, accepted_submission: null,
  })
  await page.route("**/api/v1/tickets/project-board", async (route) => {
    const query = route.request().postDataJSON()
    expect(query).toMatchObject({ project_id: project.id })
    const offset = query.cursor?.offset ?? 0
    const cursor = (value: number) => ({ commit: snapshot().commit, offset: value, query_hash: "binding-board" })
    if (query.cursor) expect(query.cursor).toEqual(cursor(offset))
    const selected = offset === 100
    const other = { ...ticket(), id: `other-work-${offset}`, state: "ready", active_assignment: null,
      contract: { ...ticket().contract, title: offset ? "Last Work" : "Another Work" } }
    const response = {
      ...envelope(), bind_execution_session_available: true, next_cursor: offset < 200 ? cursor(offset + 100) : null,
      data: { project_id: project.id, counts: {
        todo: committed ? 2 : 3, doing: committed ? 1 : 0, testing: 0, done: 0, cancelled: 0, blocked: 0, total: 3,
      }, rows: [{ ticket: selected ? ticket() : other, stage: selected && committed ? "doing" : "todo",
        context: null, adopted_context: null }] },
    }
    if (offset === 200 && requests.length === 3 && !committed) {
      pageStarted.resolve()
      await pageReply.promise
    }
    return route.fulfill({ json: response })
  })
  await page.route("**/api/v1/tickets/inspect", (route) => {
    const query = route.request().postDataJSON()
    const revision = Number(query.fixed_commit.slice("board-".length))
    const original = query.ids[0] === workId
    const visible = original ? ticket(revision) : {
      ...ticket(revision), id: query.ids[0], state: "ready", generation: 0, active_assignment: null,
      contract: { ...ticket(revision).contract, title: "Another Work" },
    }
    return route.fulfill({ json: {
      ...envelope(revision), data: [{ ticket: visible, requests: [], submissions: [], assignments: original && revision >= 9 ? [{
        id: "assignment", work_id: workId, state: revision >= 10 ? "running" : "outcome_unknown", generation: 1, authority_epoch: 1, contract_revision: 1,
        process_stopped: false, runtime: revision >= 10 ? { session_id: session.id, run_id: "next-run" } : null, workspace: null,
      }] : [] }],
    } })
  })
  await page.route("**/api/v1/tickets/changes", (route) => route.fulfill({ json: { ...envelope(), data: [] } }))
  await page.route("**/api/v1/tickets/bind-work-session", async (route) => {
    const request = route.request().postDataJSON()
    requests.push(request)
    if (requests.length === 1) return route.fulfill({ status: 423, json: { error: "Wait for the original Session to finish" } })
    if (requests.length === 2) {
      recordRevision++
      return route.fulfill({ status: 409, json: { error: { message: "revision_conflict", type: "api_error" } } })
    }
    if (requests.length === 3) {
      dispatchStarted.resolve()
      await dispatchReply.promise
      committed = true
      recordRevision++
      return route.abort("failed")
    }
    admitted = requests.length === 5
    if (admitted) recordRevision++
    return route.fulfill({ json: {
      status: "accepted_for_dispatch", receipt: { operation_id: "bind-work-session/" + request.operation_id, ids: { assignment: "assignment" } },
      errors: [], runtime: [{ observation: admitted
        ? { status: "pending", session_id: session.id }
        : { status: "outcome_unknown", reason: "Work was bound but could not confirm the activation" } }],
    } })
  })

  await page.goto(entryUrl)
  const header = page.getByRole("banner")
  const more = header.getByRole("button", { name: "更多", exact: true })
  await expect(header).toContainText(session.title)
  await expect(page.getByText("Keep the original planning history", { exact: true })).toBeVisible()
  await more.click()
  await page.getByRole("menuitem", { name: "绑定为工单执行会话" }).click()
  const board = page.getByRole("region", { name: "工单看板 · Binding project" })
  await expect(board.getByText("选择交给「Existing planning session」执行的工单。")).toBeVisible()
  await board.getByRole("button", { name: "加载更多", exact: true }).click()
  await board.getByRole("button", { name: /Review the existing solution/ }).click()
  await board.getByRole("button", { name: "在 Bamboo 绑定并启动", exact: true }).click()
  await expect(board.getByRole("alert")).toContainText("Wait for the original Session to finish")
  await board.getByRole("button", { name: "重试", exact: true }).click()
  await expect(board.getByRole("alert")).toContainText("工单已更新")
  await board.getByRole("button", { name: "在 Bamboo 绑定并启动", exact: true }).click()
  try {
    await dispatchStarted.promise
    await board.getByRole("button", { name: "关闭详情", exact: true }).click()
    await board.getByRole("button", { name: "加载更多", exact: true }).click()
    await pageStarted.promise
    await board.getByRole("button", { name: /Review the existing solution/ }).click()
    dispatchReply.resolve()
    await expect(board.getByRole("alert")).toContainText("A network error prevented the request")
  } finally {
    dispatchReply.resolve()
    pageReply.resolve()
  }
  await expect(board.getByTestId("assignment-current").getByText("assignment", { exact: true })).toBeVisible()
  await expect(board.getByRole("button", { name: "在 Bamboo 打开已核验会话" })).toHaveCount(0)
  await board.getByRole("button", { name: "关闭详情", exact: true }).click()
  await board.getByRole("button", { name: /Another Work/ }).click()
  await expect(board.getByText("请先重试「Review the existing solution」的绑定，再选择其他工单。")).toBeVisible()
  await expect(board.getByRole("button", { name: "在 Bamboo 绑定并启动", exact: true })).toHaveCount(0)
  await expect(board.getByRole("button", { name: "重试绑定", exact: true })).toBeVisible()
  await board.getByRole("button", { name: /^(关闭工单看板|返回聊天)$/ }).click()
  await expect(board).toBeHidden()
  await page.reload()
  await expect(header).toContainText(session.title)
  await more.click()
  await page.getByRole("menuitem", { name: "绑定为工单执行会话" }).click()
  await expect(board.getByRole("button", { name: /Review the existing solution/ })).toHaveCount(0)
  await board.getByRole("button", { name: "重试绑定", exact: true }).click()
  await expect(board.getByRole("alert")).toContainText("Work was bound but could not confirm the activation")
  await board.getByRole("button", { name: "加载更多", exact: true }).click()
  await board.getByRole("button", { name: /Review the existing solution/ }).click()
  await board.getByRole("button", { name: "重试绑定", exact: true }).click()
  await expect(board.getByText("工单已派发到原会话。")).toBeVisible()
  expect(requests).toHaveLength(5)
  expect(requests[0]).toMatchObject({
    project_id: project.id, work_id: workId, expected_record_revision: 7,
    session_id: session.id, session_created_at: session.created_at, operation_id: expect.any(String),
  })
  expect(requests[1]).toEqual(requests[0])
  expect(requests[2]).toMatchObject({ ...requests[0], expected_record_revision: 8, operation_id: expect.any(String) })
  expect(requests[2].operation_id).not.toBe(requests[0].operation_id)
  expect(requests[3]).toEqual(requests[2])
  expect(requests[4]).toEqual(requests[2])
  const openSession = board.getByRole("button", { name: "在 Bamboo 打开已核验会话" })
  await expect(openSession).toBeVisible()
  await info.attach("original-execution-session-work", { body: await page.screenshot({ animations: "disabled" }), contentType: "image/png" })
  await openSession.click()
  await expect(board).toBeHidden()
  await expect(header).toContainText(session.title)
  await expect(page.getByText("Keep the original planning history", { exact: true })).toBeVisible()
  expect(observation.pageErrors).toEqual([])
})
