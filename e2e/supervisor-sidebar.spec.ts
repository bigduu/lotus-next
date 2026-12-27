import { expect, test } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"
import { clearComposerDraft } from "./support/composer.js"

test("Supervisor explains its role and supports persistent renaming with retry and cancellation", async ({ page }, testInfo) => {
  await page.addInitScript(() => localStorage.setItem("bodhi_onboarded_v1", "1"))
  const observation = await installArtifactRuntime(page, standaloneScenario, [], {
    bootstrapCapabilities: ["supervisor.personal_ledger.v1"], bootstrapRequestState: "local_bypass",
  })
  const ids = ["bamboo-default-supervisor", "all-surface-session"]
  const sessions = ids.map((id) => ({
    id, title: id === ids[0] ? "Supervisor" : "普通工作", title_version: id === ids[0] ? 0 : 1,
    kind: "root", root_session_id: id, parent_session_id: null, spawn_depth: 0,
    pinned: true, model: "fixture-model", model_ref: { provider: "fixture-provider", model: "fixture-model" },
    created_at: "2026-10-05T00:00:00Z", updated_at: "2026-10-05T00:00:00Z",
    last_activity_at: "2026-10-05T00:00:00Z", message_count: 0, is_running: false,
    last_run_status: "completed", has_pending_question: false, subagent_count: 0,
  }))
  let failRename = true
  const renamed = "我的任务管家"
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (request.method() === "GET" && path === "/api/v1/sessions") {
      await route.fulfill({ json: { sessions, total: 2, limit: 200, offset: 0 } })
    } else if (request.method() === "POST" && path === "/api/v1/supervisor/default") {
      await route.fulfill({ json: { session_id: ids[0], incarnation_id: "550e8400-e29b-41d4-a716-446655440000", created: false } })
    } else if (request.method() === "GET" && path === `/api/v1/sessions/${ids[0]}`) {
      await route.fulfill({ json: { session: sessions[0] }, headers: { ETag: '"1"' } })
    } else if (path === `/api/v1/history/${ids[0]}`) {
      await route.fulfill({ json: { session_id: ids[0], messages: [] } })
    } else if (path === `/api/v1/respond/${ids[0]}/pending`) {
      await route.fulfill({ json: { has_pending_question: false } })
    } else if (request.method() === "PATCH" && path === `/api/v1/sessions/${ids[0]}`) {
      const body = request.postDataJSON()
      if (body.title) {
        expect(body.title).toBe(renamed)
        if (failRename) {
          failRename = false
          await route.fulfill({ status: 500, json: { error: "Save failed" } })
          return
        }
        sessions[0]!.title = body.title
        sessions[0]!.title_version++
      }
      await route.fulfill({ json: {} })
    } else await route.fallback()
  })
  // Force the workbench's lazy module to resolve beneath an already-open
  // rename dialog. This reproduces the old late-layer registration race.
  let workbenchRequested = false
  let releaseWorkbench!: () => void
  const workbenchGate = new Promise<void>((resolve) => { releaseWorkbench = resolve })
  if (testInfo.project.name === "desktop-chromium") {
    await page.route("**/RightWorkbench-*.js", async (route) => {
      workbenchRequested = true
      await workbenchGate
      // The artifact runtime serves JS from dist via an earlier route. Continue
      // would bypass it and request a nonexistent network preview server.
      await route.fallback()
    })
  }
  await page.goto(standaloneScenario.entryUrl)
  await expect(page.getByRole("textbox", { name: "消息", exact: true })).toBeVisible()
  const phone = testInfo.project.name === "phone-chromium"
  if (phone) await page.getByRole("button", { name: "菜单", exact: true }).click()
  const sidebar = page.locator("aside").first()
  const supervisor = sidebar.getByRole("button", { name: "个人助手", exact: true })
  await expect(supervisor).toHaveCount(1)
  await expect(supervisor).toBeVisible()
  expect((await supervisor.boundingBox())!.y).toBeGreaterThan((await sidebar.getByPlaceholder("搜索会话").boundingBox())!.y)
  await expect(sidebar.getByText("置顶", { exact: true })).toHaveCount(1)
  await sidebar.getByPlaceholder("搜索会话").fill("找不到")
  await expect(supervisor).toBeVisible()
  await expect(sidebar.getByRole("button", { name: "普通工作", exact: true })).toHaveCount(0)
  await supervisor.focus()
  await supervisor.press("Enter")
  await expect(supervisor).toHaveAttribute("aria-current", "page")
  await expect(supervisor).toBeEnabled()
  if (phone) {
    await page.getByRole("button", { name: "菜单", exact: true }).click()
    await expect(supervisor).toBeInViewport({ ratio: 1 })
  }
  if (testInfo.project.name === "desktop-chromium") {
    await page.getByRole("button", { name: "打开侧边面板", exact: true }).click()
  }
  await expect(sidebar.getByText("安排日常、设置提醒，也能跟进项目。", { exact: true })).toBeVisible()
  await sidebar.getByRole("button", { name: "重命名个人助手", exact: true }).click()
  const dialog = page.getByRole("dialog", { name: "重命名个人助手" })
  const name = dialog.getByRole("textbox", { name: "助手名称" })
  await expect(name).toHaveValue("个人助手")
  await dialog.screenshot({ path: testInfo.outputPath("supervisor-rename-dialog.png"), animations: "disabled" })
  await name.fill("   ")
  await expect(dialog.getByRole("button", { name: "保存", exact: true })).toBeDisabled()
  await name.fill("取消的名字")
  if (testInfo.project.name === "desktop-chromium") {
    const addTab = page.locator("#right-workbench").getByRole("button", {
      name: "打开工作面板标签页", exact: true, includeHidden: true,
    })
    await expect.poll(() => workbenchRequested).toBe(true)
    await expect(addTab).toHaveCount(0)
    releaseWorkbench()
    await expect(addTab).toBeVisible()
    expect(observation.failedRequests).toEqual([])
    expect(observation.pageErrors).toEqual([])
    await expect(name).toBeFocused()
  }
  await name.press("Escape")
  await expect(dialog).toHaveCount(0)
  await expect(sidebar.getByRole("button", { name: "重命名个人助手", exact: true })).toBeFocused()
  await expect(supervisor).toBeVisible()
  await sidebar.getByRole("button", { name: "重命名个人助手", exact: true }).click()
  await expect(name).toHaveValue("个人助手")
  await name.fill(`  ${renamed}  `)
  await name.press("Enter")
  await expect(dialog.getByRole("alert")).toHaveText("保存失败，请重试")
  await expect(sidebar.getByRole("button", { name: "个人助手", exact: true, includeHidden: true })).toHaveCount(1)
  await expect(name).toHaveValue(`  ${renamed}  `)
  await dialog.getByRole("button", { name: "保存", exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await expect(sidebar.getByRole("button", { name: "重命名个人助手", exact: true })).toBeFocused()
  await expect(sidebar.getByRole("button", { name: renamed, exact: true })).toHaveAttribute("aria-current", "page")
  await page.reload()
  await expect(page.getByRole("textbox", { name: "消息", exact: true })).toBeVisible()
  if (phone) await page.getByRole("button", { name: "菜单", exact: true }).click()
  await expect(sidebar.getByRole("button", { name: renamed, exact: true })).toBeVisible()
  await expect(sidebar.locator('[data-sidebar-session="bamboo-default-supervisor"]')).toHaveCount(0)
  await sidebar.screenshot({ path: testInfo.outputPath("supervisor-renamed-entry.png"), animations: "disabled" })
  if (testInfo.project.name === "desktop-chromium") {
    await page.getByRole("button", { name: "收起侧栏", exact: true }).click()
    const compact = page.locator("[data-compact-navigation]").getByRole("button", { name: renamed, exact: true })
    await compact.click()
    await expect(compact).toHaveAttribute("aria-current", "page")
    await expect(page.getByRole("heading", { name: renamed, exact: true })).toBeVisible()
  }
})

for (const initialState of ["absent", "empty", "history"] as const) {
  test(`Supervisor opens from ${initialState} state and reuses its identity after reload`, async ({ page }, testInfo) => {
    await page.addInitScript(() => localStorage.setItem("bodhi_onboarded_v1", "1"))
    const ledger = initialState === "empty"
    const observation = await installArtifactRuntime(page, standaloneScenario, [], {
      bootstrapCapabilities: ["supervisor.personal_ledger.v1", ...(ledger ? ["ledger.todos.v1"] : [])],
      bootstrapRequestState: "local_bypass",
    })
    const ledgerReads: string[] = []
    const id = "bamboo-default-supervisor"
    const messages = initialState === "history" ? [{ id: "supervisor-history", role: "user", content: "保留的 Supervisor 历史", created_at: "2026-10-05T00:00:00Z" }] : []
    const summary = {
      id, title: initialState === "absent" ? "Personal Bot" : "Supervisor", title_version: 0, kind: "root", root_session_id: id,
      permission_mode: "default", supervisor_dispatch_inherits_permission_mode: true,
      root_orchestration_only: true, thinking_mode: "ultra", root_tool_authority_revision: 1,
      root_mode_transition_epoch: 1, root_mode_birth_token: "a".repeat(64),
      parent_session_id: null, spawn_depth: 0, model: "fixture-model",
      model_ref: { provider: "fixture-provider", model: "fixture-model" },
      created_at: "2026-10-05T00:00:00Z", updated_at: "2026-10-05T00:00:00Z",
      last_activity_at: "2026-10-05T00:00:00Z", message_count: messages.length,
      is_running: false, has_pending_question: false, subagent_count: 0,
    }
    let exists = initialState !== "absent"
    let creations = 0
    let opens = 0
    let chatPosts = 0
    await page.route("**/api/v1/**", async (route) => {
      const request = route.request()
      const path = new URL(request.url()).pathname
      if (path.startsWith("/api/v1/ledger/")) {
        expect(request.method()).toBe("GET")
        if (!new URL(request.url()).searchParams.has("summary")) ledgerReads.push(path)
        await route.fulfill({ json: { items: [], alerts: [], pending: 0 } })
      } else if (request.method() === "POST" && path === "/api/v1/supervisor/default") {
        const created = !exists
        exists = true; creations += Number(created); opens += 1
        await route.fulfill({ json: { session_id: id, incarnation_id: "550e8400-e29b-41d4-a716-446655440000", created } })
      } else if (path === "/api/v1/sessions" && request.method() === "GET") {
        const sessions = exists ? [summary] : []
        await route.fulfill({ json: { sessions, total: sessions.length, limit: 200, offset: 0 } })
      } else if (path === `/api/v1/sessions/${id}` && request.method() === "GET") {
        await route.fulfill({ json: { session: summary }, headers: { ETag: '"1"' } })
      } else if (path === `/api/v1/history/${id}`) {
        await route.fulfill({ json: { session_id: id, messages } })
      } else if (path === `/api/v1/respond/${id}/pending`) {
        await route.fulfill({ json: { has_pending_question: false } })
      } else if (path === `/api/v1/sessions/${id}` && request.method() === "PATCH") {
        await route.fulfill({ json: {} })
      } else {
        if (request.method() === "POST" && ["/api/v1/chat", "/api/v1/sessions"].includes(path)) chatPosts += 1
        await route.fallback()
      }
    })
    await page.goto(standaloneScenario.entryUrl)
    await expect(page.getByRole("textbox", { name: "消息", exact: true })).toBeVisible()
    const phone = testInfo.project.name === "phone-chromium"
    const entry = page.locator("aside").first().getByRole("button", { name: "个人助手", exact: true })
    await expect(entry).toBeEnabled()
    // Bootstrap keeps the first ordinary conversation as a draft.
    expect(chatPosts).toBe(0)
    const home = page.locator("[data-personal-bot-home]")
    await expect(home).toHaveCount(0)
    const open = async () => {
      if (phone) await page.getByRole("button", { name: "菜单", exact: true }).click()
      await expect(entry).toBeEnabled()
      await entry.click()
      await expect.poll(() => opens).toBeGreaterThan(0)
      await expect(entry).toHaveAttribute("aria-current", "page")
      await expect(entry).toBeEnabled()
    }
    await open()
    const editor = page.getByRole("textbox", { name: "消息", exact: true })
    await expect(page.getByRole("heading", { name: "个人助手", exact: true })).toBeVisible()
    if (messages.length) {
      await expect(page.getByText("保留的 Supervisor 历史", { exact: true })).toBeVisible()
      await expect(home).toHaveCount(0)
      // Clearing a recalled message leaves the original draft recoverable.
      await editor.fill("我写到一半的原草稿")
      await page.getByRole("button", { name: "已发送文本历史", exact: true }).click()
      await page.getByRole("menuitem", { name: "保留的 Supervisor 历史", exact: true }).click()
      await expect(editor).toHaveText("保留的 Supervisor 历史")
      await clearComposerDraft(editor, "保留的 Supervisor 历史")
      await page.getByRole("button", { name: "个人助手快捷操作" }).click()
    } else {
      await expect(home).toBeVisible()
    }
    const today = page.getByRole("button", { name: "今日安排", exact: true })
    const follow = page.getByRole("button", { name: "跟进回复", exact: true })
    const reminder = page.getByRole("button", { name: "设个提醒", exact: true })
    await expect(today).toBeEnabled()
    await expect(page.getByRole("button", { name: "项目进展", exact: true })).toBeVisible()
    await expect(follow).toBeInViewport()
    expect(ledgerReads).toEqual([])
    await page.screenshot({ path: testInfo.outputPath(`personal-bot-${initialState}.png`), animations: "disabled" })
    if (messages.length) {
      await follow.press("Enter")
      await expect(editor).toContainText("我在等对方回复")
      await expect(follow).toBeHidden()
      await expect(editor).toBeFocused()
      await page.getByRole("button", { name: "已发送文本历史", exact: true }).click()
      await page.getByRole("menuitem", { name: "恢复原草稿", exact: true }).click()
      await expect(editor).toHaveText("我写到一半的原草稿")
      await expect(editor).toBeFocused()
    } else {
      await today.click()
      await expect(editor).toContainText("今天到期和已逾期的事项")
      await expect(reminder).toBeDisabled()
      await editor.fill("保留我的草稿")
      await expect(today).toBeDisabled()
      const openLedger = home.getByRole("button", { name: "查看我的待办" })
      if (ledger) {
        await openLedger.click()
        await expect(page.getByRole("button", { name: "新建待办" })).toBeVisible()
        await expect.poll(() => ledgerReads.length).toBeGreaterThan(0)
        await page.locator(".ledger").getByRole("button", { name: "关闭", exact: true }).click()
      } else await expect(openLedger).toHaveCount(0)
      await expect(editor).toHaveText("保留我的草稿")
      await clearComposerDraft(editor, "保留我的草稿")
      await expect(reminder).toBeEnabled()
      await reminder.click()
      await expect(editor).toContainText("什么事、什么时候提醒")
    }
    expect(observation.pageErrors).toEqual([])
    expect(chatPosts).toBe(0)
    await open()
    await page.reload()
    await expect(page.getByRole("textbox", { name: "消息", exact: true })).toBeVisible()
    await open()
    expect(creations).toBe(initialState === "absent" ? 1 : 0)
    expect(chatPosts).toBe(0)
    if (messages.length) await expect(page.getByText("保留的 Supervisor 历史", { exact: true })).toBeVisible()
    if (phone) {
      await page.getByRole("button", { name: "菜单", exact: true }).click()
      await expect(entry).toBeInViewport({ ratio: 1 })
    }
    await page.screenshot({ path: testInfo.outputPath(`supervisor-${initialState}.png`) })
  })
}

for (const scenario of ["guest", "legacy Bamboo", "missing personal shortcuts chunk"] as const) {
  test(`the default conversation remains available without personal shortcuts: ${scenario}`, async ({ page }) => {
    const id = "bamboo-default-supervisor"
    await page.addInitScript(sessionId => {
      localStorage.setItem("bodhi_onboarded_v1", "1")
      localStorage.setItem("lotus_next_last_session", sessionId)
    }, id)
    const runtime = await installArtifactRuntime(page, standaloneScenario, [], {
      sessionId: id,
      bootstrapCapabilities: scenario === "legacy Bamboo" ? ["ledger.todos.v1"] : ["ledger.todos.v1", "supervisor.personal_ledger.v1"],
      bootstrapRequestState: scenario === "guest" ? "unauthenticated" : "local_bypass",
    })
    const session = { id, title: "Supervisor", kind: "root", title_version: 0, root_session_id: id,
      model: "fixture-model", model_ref: { provider: "fixture-provider", model: "fixture-model" },
      permission_mode: "default", thinking_mode: "ultra", root_orchestration_only: true,
      root_mode_transition_epoch: 1, root_mode_birth_token: "a".repeat(64),
      created_at: "2026-10-05T00:00:00Z", updated_at: "2026-10-05T00:00:00Z", message_count: 0 }
    await page.route("**/api/v1/sessions?*", route => route.fulfill({ json: { sessions: [session], total: 1, limit: 200, offset: 0 } }))
    await page.route(`**/api/v1/sessions/${id}`, route => route.fulfill({ json: { session }, headers: { ETag: '"1"' } }))
    let chunkRequested = false
    await page.route("**/PersonalBot-*.js", route => {
      chunkRequested = true
      return route.abort("failed")
    })
    await page.goto(standaloneScenario.entryUrl)
    if (scenario === "missing personal shortcuts chunk") await expect.poll(() => chunkRequested).toBe(true)
    await expect(page.getByRole("heading", { name: "个人助手", exact: true })).toBeVisible()
    const editor = page.getByRole("textbox", { name: "消息", exact: true })
    await expect(editor).toBeVisible()
    await expect(page.locator("[data-personal-bot-home]")).toHaveCount(0)
    await expect(page.getByRole("button", { name: "个人助手快捷操作" })).toHaveCount(0)
    if (scenario === "missing personal shortcuts chunk") {
      await editor.fill("继续讨论项目")
      await expect(editor).toHaveText("继续讨论项目")
      expect(runtime.pageErrors).toEqual([])
    } else {
      await expect(page.getByText("安排日常、设置提醒，也能跟进项目。")).toHaveCount(0)
      if (scenario === "guest") expect(runtime.httpRequests.filter(({ url }) => new URL(url).pathname.includes("/ledger/"))).toEqual([])
      else await expect(page.getByText("开始一段新对话", { exact: true })).toBeVisible()
      expect(chunkRequested).toBe(false)
    }
  })
}

for (const navigation of ["return-to-session", "new-conversation"] as const) {
  test(`pending Supervisor opening respects newer palette navigation: ${navigation}`, async ({ page }, testInfo) => {
    await page.addInitScript(() => localStorage.setItem("bodhi_onboarded_v1", "1"))
    await installArtifactRuntime(page, standaloneScenario)
    const supervisorId = "bamboo-default-supervisor"
    const sessions = ["navigation-a", "navigation-b", supervisorId].map((id) => ({
      id, title: id === supervisorId ? "Supervisor" : id, title_version: id === supervisorId ? 0 : 1, kind: "root", root_session_id: id,
      parent_session_id: null, spawn_depth: 0, model: "fixture-model",
      model_ref: { provider: "fixture-provider", model: "fixture-model" },
      created_at: "2026-10-05T00:00:00Z", updated_at: "2026-10-05T00:00:00Z",
      last_activity_at: "2026-10-05T00:00:00Z", message_count: id === supervisorId ? 0 : 1,
      is_running: false, has_pending_question: false, subagent_count: 0,
    }))
    let releaseOpen!: () => void
    const pendingOpen = new Promise<void>((resolve) => { releaseOpen = resolve })
    let opens = 0
    await page.route("**/api/v1/**", async (route) => {
      const request = route.request()
      const path = new URL(request.url()).pathname
      if (request.method() === "POST" && path === "/api/v1/supervisor/default") {
        opens += 1
        await pendingOpen
        await route.fulfill({ json: { session_id: supervisorId, incarnation_id: "550e8400-e29b-41d4-a716-446655440000", created: false } })
      } else if (request.method() === "GET" && path === "/api/v1/sessions") {
        await route.fulfill({ json: { sessions, total: sessions.length, limit: 200, offset: 0 } })
      } else {
        const session = sessions.find(({ id }) => path === `/api/v1/sessions/${id}`)
        const history = sessions.find(({ id }) => path === `/api/v1/history/${id}`)
        if (session && request.method() === "GET") {
          await route.fulfill({ json: { session }, headers: { ETag: '"1"' } })
        } else if (history) {
          const messages = history.id === supervisorId ? [] : [{ id: `${history.id}-message`, role: "user", content: `Transcript ${history.id}`, created_at: "2026-10-05T00:00:00Z" }]
          await route.fulfill({ json: { session_id: history.id, messages } })
        } else if (sessions.some(({ id }) => path === `/api/v1/respond/${id}/pending`)) {
          await route.fulfill({ json: { has_pending_question: false } })
        } else if (session && request.method() === "PATCH") {
          await route.fulfill({ json: {} })
        } else await route.fallback()
      }
    })
    const chooseInPalette = async (title: string) => {
      await page.keyboard.press("Control+k")
      const search = page.getByPlaceholder("搜索会话或操作…")
      await search.fill(title)
      await search.press("Enter")
      await expect(search).toBeHidden()
    }
    await page.goto(standaloneScenario.entryUrl)
    const entry = page.locator("aside").first().getByRole("button", { name: "个人助手", exact: true })
    const transcriptA = page.getByText("Transcript navigation-a", { exact: true })
    await expect(entry).toBeEnabled()
    await chooseInPalette(navigation === "new-conversation" ? "新建对话" : "navigation-a")
    if (navigation === "return-to-session") await expect(transcriptA).toBeVisible()
    else await expect(transcriptA).toBeHidden()
    if (testInfo.project.name === "phone-chromium") await page.getByRole("button", { name: "菜单", exact: true }).click()
    await entry.click()
    await expect.poll(() => opens).toBe(1)
    if (navigation === "return-to-session") {
      await chooseInPalette("navigation-b")
      await expect(page.getByText("Transcript navigation-b", { exact: true })).toBeVisible()
      await chooseInPalette("navigation-a")
      await expect(transcriptA).toBeVisible()
    } else {
      await chooseInPalette("新建对话")
      await expect(transcriptA).toBeHidden()
    }
    releaseOpen()
    await expect(entry).toBeEnabled()
    await expect(entry).not.toHaveAttribute("aria-current", "page")
    if (navigation === "return-to-session") await expect(transcriptA).toBeVisible()
    else await expect(page.getByRole("textbox", { name: "消息", exact: true })).toBeVisible()
  })
}
