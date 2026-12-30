import { expect, test, type Locator, type Page } from "@playwright/test"
import { expectComposerText } from "./support/composer.js"
import { actorSnapshotFixture } from "../src/test/fixtures/actorSnapshot.js"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"

const mainId = "all-surface-session"
const sessionId = "context-menu-session"
const supervisorId = "bamboo-default-supervisor"
const projectId = "context-menu-project"
const sectionId = "section:00000000-0000-4000-8000-000000000001"
const at = "2026-10-11T00:00:00.000Z"
const projectName = "Context project"
const sectionName = "Research"
const titles = ["Current session", "Context session", "Supervisor"]
const sessions = [mainId, sessionId, supervisorId].map((id, index) => ({
  id, kind: "root", title: titles[index], title_version: id === supervisorId ? 0 : 1, pinned: false,
  root_session_id: id, parent_session_id: null, spawn_depth: 0,
  project_id: id === supervisorId ? null : projectId,
  model: "fixture-model", model_ref: { provider: "fixture-provider", model: "fixture-model" },
  created_at: at, updated_at: at, last_activity_at: at, message_count: 0, has_attachments: false,
  is_running: false, has_pending_question: false, last_run_status: "completed",
  permission_mode: "default", bypass_permissions: false, root_orchestration_only: false,
  thinking_mode: "standard", root_mode_transition_epoch: 0, root_mode_birth_token: "a".repeat(64),
}))
const project = {
  id: projectId, name: projectName, status: "active", revision: 1, resource_revision: 1, schema_version: 3,
  created_at: at, updated_at: at, project_path: "/workspace/context-menus", project_path_status: "configured",
  workspace_count: 1, workspace_bindings: [],
  sidebar: { sections: [{ id: sectionId, name: sectionName }], session_sections: { [sessionId]: sectionId }, hidden_legacy: false },
}

const labels = {
  newSectionSession: `在 ${sectionName} 中新建会话`,
  manageSections: "管理分区",
  renameSession: "重命名",
  renameSupervisor: "重命名个人助手",
}

function sidebarItems(page: Page) {
  const sidebar = page.locator("aside")
  const projectGroup = sidebar.locator(`[data-sidebar-project="${projectId}"]`)
  const section = projectGroup.locator(`[data-section-id="${sectionId}"]`)
  const row = section.locator(`[data-sidebar-session="${sessionId}"]`)
  const shortcut = sidebar.getByRole("region", { name: "当前", exact: true })
    .locator(`[data-sidebar-session-shortcut="${sessionId}"]`)
  const supervisor = sidebar.getByRole("button", { name: "个人助手", exact: true })
  return {
    session: {
      origin: row.getByRole("button", { name: titles[1], exact: true }),
      trigger: row.locator('button[aria-haspopup="menu"]'),
    },
    priority: {
      origin: shortcut,
      trigger: shortcut.locator("xpath=..").getByRole("button", { name: "会话操作", exact: true }),
    },
    project: {
      origin: projectGroup.locator("button[aria-controls]:not([aria-haspopup])").first(),
      trigger: projectGroup.getByRole("button", { name: `${projectName} 项目操作`, exact: true }),
    },
    section: {
      origin: section.locator("[data-sidebar-section-header]"),
      trigger: section.getByRole("button", { name: labels.manageSections, exact: true }),
    },
    supervisor: {
      origin: supervisor,
      trigger: supervisor.locator("xpath=..").locator('button[aria-haspopup="menu"]'),
    },
  }
}

const noActivation = async (page: Page) => {
  const items = sidebarItems(page)
  await expect(page.locator(`[data-sidebar-session="${mainId}"] [aria-current="page"]`)).toBeVisible()
  await expect(items.project.origin).toHaveAttribute("aria-expanded", "true")
  await expect(items.section.origin).toHaveAttribute("aria-expanded", "true")
  await expect(page.getByRole("dialog")).toHaveCount(0)
}

async function openContext(origin: Locator, gesture: "right click" | "ContextMenu" | "Shift+F10" = "right click") {
  await origin.focus()
  if (gesture === "right click") await origin.click({ button: "right" })
  else {
    await expect(origin).toBeFocused()
    await origin.press(gesture)
  }
}

async function dismiss(page: Page, menu: Locator) {
  await page.keyboard.press("Escape")
  await expect(menu).toHaveCount(0)
}

const menuActions = async (menu: Locator) => (await menu.getByRole("menuitem").allTextContents())
  .map((label) => label.trim())

test.beforeEach(async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-chromium", "Desktop sidebar context gestures and focus")
  await page.addInitScript(({id, projectId, sectionId}) => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    if (!localStorage.getItem("lotus.sidebar.grouping-mode.v1")) {
      localStorage.setItem("lotus.sidebar.grouping-mode.v1", "project")
    }
    localStorage.setItem("lotus_next_last_session", id)
    localStorage.setItem("lotus.sidebar.project-disclosure.v1:section:" + JSON.stringify([projectId, sectionId]), "true")
  }, { id: mainId, projectId, sectionId })
  await installArtifactRuntime(page, standaloneScenario)
  const fixtureSessions = sessions.map((session) => session.id === sessionId
    ? { ...session, is_running: true, last_run_status: "running" }
    : { ...session })
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname
    if (path === "/api/v1/projects") return route.fulfill({ json: { projects: [project] } })
    if (path === `/api/v1/projects/${projectId}/worktrees`) {
      return route.fulfill({ json: { project_id: projectId, default_root: null,
        repositories: [{ path: project.project_path, error: null, worktrees: [] }] } })
    }
    if (path === `/api/v1/projects/${projectId}`) {
      return route.fulfill({ json: project, headers: { ETag: '"1"' } })
    }
    if (path === "/api/v1/sessions") {
      const listed = url.searchParams.get("kind") === "child" ? [] : fixtureSessions
      return route.fulfill({ json: { sessions: listed, total: listed.length, limit: 200, offset: 0 } })
    }
    const session = fixtureSessions.find(({ id }) => path === `/api/v1/sessions/${id}`)
    if (session) {
      if (request.method() === "PATCH") Object.assign(session, request.postDataJSON())
      return route.fulfill({ json: { session }, headers: { ETag: '"1"' } })
    }
    const actor = sessions.find(({ id }) => path === `/api/v1/actors/${id}/snapshot`)
    if (actor) return route.fulfill({ json: actorSnapshotFixture(actor.id, 0) })
    if (sessions.some(({ id }) => path === `/api/v1/respond/${id}/pending`)) {
      return route.fulfill({ json: { has_pending_question: false } })
    }
    return route.fallback()
  })
  await page.goto(standaloneScenario.entryUrl)
  await page.getByRole("region", { name: "当前", exact: true }).locator("summary").click()
  await noActivation(page)
})

for (const name of ["session", "priority", "project", "section", "supervisor"] as const) {
  for (const gesture of ["right click", "ContextMenu", "Shift+F10"] as const) {
    test(`${name} opens from ${gesture} without activating the row and restores focus`, async ({ page }) => {
      const { origin } = sidebarItems(page)[name]
      const menu = page.getByRole("menu")
      await openContext(origin, gesture)
      await expect(menu).toBeVisible()
      await expect(menu.getByRole("menuitem").first()).toBeVisible()
      await noActivation(page)
      await dismiss(page, menu)
      await expect(origin).toBeFocused()
    })
  }
  test(`${name} offers identical context and explicit action menus`, async ({ page }) => {
    const { origin, trigger } = sidebarItems(page)[name]
    const menu = page.getByRole("menu")
    await openContext(origin)
    await expect(menu).toBeVisible()
    const contextual = await menuActions(menu)
    expect(contextual.length).toBeGreaterThan(0)
    await dismiss(page, menu)
    await trigger.press("ArrowDown")
    await expect(menu).toBeVisible()
    expect(await menuActions(menu)).toEqual(contextual)
  })
}

for (const name of ["priority", "section"] as const) {
  test(`${name} keeps focus on its action button when focus moves during context-menu dismissal`, async ({ page }, testInfo) => {
    const { origin, trigger } = sidebarItems(page)[name]
    const menu = page.getByRole("menu")
    await openContext(origin)
    await expect(menu).toBeVisible()
    const contextual = await menuActions(menu)
    expect(contextual.length).toBeGreaterThan(0)

    await menu.evaluate((content) => {
      const triggerId = content.getAttribute("aria-labelledby")
      if (!triggerId) throw new Error("The sidebar menu has no action button")
      const focusAfterClose = new MutationObserver(() => {
        if (content.getAttribute("data-state") !== "closed") return
        focusAfterClose.disconnect()
        content.ownerDocument.getElementById(triggerId)?.focus()
      })
      focusAfterClose.observe(content, { attributes: true, attributeFilter: ["data-state"] })
    })
    await dismiss(page, menu)
    // The closing menu can still own a scheduled focus restore while it exits.
    await expect(page.locator('[data-slot="dropdown-menu-content"]')).toHaveCount(0)
    await expect(trigger).toBeFocused()
    await page.keyboard.press("ArrowDown")
    await expect(menu).toBeVisible()
    expect(await menuActions(menu)).toEqual(contextual)
    await noActivation(page)
    await testInfo.attach(`sidebar-${name}-keyboard-menu`, {
      body: await menu.screenshot({ animations: "disabled" }),
      contentType: "image/png",
    })
  })
}

async function observeSidebarFeedback(page: Page) {
  await page.emulateMedia({ reducedMotion: "no-preference" })
  const events = await page.evaluateHandle(() => {
    const labels: string[] = []
    const animate = Element.prototype.animate
    Element.prototype.animate = function (...args) {
      const animation = animate.apply(this, args)
      if (animation.id === "sidebar-change") {
        if (this.matches("h1")) labels.push("draft")
        else if (this.closest("[data-sidebar-pinned-session]")) labels.push("shortcut")
        else if (this.closest("[data-sidebar-session]")) labels.push("original")
        else if (this.closest(".sidebar-disclosure")) labels.push("project")
      }
      return animation
    }
    return labels
  })
  return () => events.jsonValue()
}

test("sidebar feedback waits for pin persistence and targets only the destination", async ({ page }) => {
  const observed = await observeSidebarFeedback(page)
  const { priority } = sidebarItems(page)
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  await page.route(`**/api/v1/sessions/${sessionId}`, async route => {
    if (route.request().method() === "PATCH") await gate
    await route.fallback()
  })
  const toggle = async (name: string) => {
    await priority.trigger.click()
    await page.getByRole("menuitem", { name, exact: true }).click()
  }
  await toggle("置顶")
  await expect(page.locator("[data-sidebar-pinned-session]")).toBeVisible()
  expect(await observed()).toEqual([])
  release()
  await expect.poll(observed).toEqual(["shortcut"])
  await toggle("取消置顶")
  await expect.poll(observed).toEqual(["shortcut", "original"])
  await noActivation(page)
  await page.emulateMedia({ reducedMotion: "reduce" })
  await page.getByRole("button", { name: labels.newSectionSession, exact: true }).click()
  await expect(page.locator("h1[data-session-title]")).not.toHaveText(titles[0])
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())))
  expect(await observed()).toEqual(["shortcut", "original"])
})

test("two lost pin replies keep the recheck available after rollback", async ({ page }) => {
  const calls: string[] = []
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  await page.route(`**/api/v1/sessions/${sessionId}`, async route => {
    const method = route.request().method()
    calls.push(method)
    if (calls.length === 1) await gate
    if (method === "PATCH") return route.abort("connectionreset")
    if (calls.length <= 4) return route.fulfill({ status: 403, json: {} })
    return route.fallback()
  })
  const toggle = async (name: string) => {
    await openContext(sidebarItems(page).session.origin)
    await page.getByRole("menuitem", { name, exact: true }).click()
  }
  await toggle("置顶")
  await expect.poll(() => calls).toEqual(["PATCH"])
  await toggle("取消置顶")
  release()
  const check = page.getByRole("button", { name: "再次核对", exact: true })
  await expect(check).toBeVisible()
  await check.click()
  await expect(check).toHaveCount(0)
  expect(calls).toEqual(["PATCH", "GET", "PATCH", "GET", "GET"])
  await expect(page.locator(`[data-sidebar-pinned-session="${sessionId}"]`)).toHaveCount(0)
})

test("lost pin acknowledgements use detail reads and never replay a sidebar action", async ({ page }) => {
  const shortcut = page.locator(`[data-sidebar-pinned-session="${sessionId}"]`)
  const observed = await observeSidebarFeedback(page)
  const calls: string[] = []
  let saved = sessions[1]
  let unavailable = false
  await page.route(`**/api/v1/sessions/${sessionId}`, route => {
    const request = route.request()
    calls.push(request.method())
    if (request.method() === "PATCH") {
      saved = { ...saved, pinned: request.postDataJSON().pinned, updated_at: new Date().toISOString() }
      return route.abort("connectionreset")
    }
    if (unavailable) return route.fulfill({ status: 403, json: {} })
    return route.fulfill({ json: { session: saved } })
  })
  const toggle = async (name: string) => {
    await openContext(sidebarItems(page).session.origin)
    await page.getByRole("menuitem", { name, exact: true }).click()
  }
  await toggle("置顶")
  await expect.poll(observed).toEqual(["shortcut"])
  await expect(shortcut).toHaveCount(1)
  await toggle("取消置顶")
  await expect.poll(observed).toEqual(["shortcut", "original"])
  await expect(shortcut).toHaveCount(0)
  await expect(page.getByRole("alert")).toHaveCount(0)
  expect(calls).toEqual(["PATCH", "GET", "PATCH", "GET"])

  unavailable = true
  await toggle("置顶")
  const check = page.getByRole("button", { name: "再次核对", exact: true })
  await expect(check).toBeVisible()
  await expect(page.getByRole("status").filter({ hasText: "暂时无法确认会话置顶状态" })).toBeVisible()
  await expect(shortcut).toHaveCount(0)
  unavailable = false
  await check.click()
  await expect(check).toHaveCount(0)
  await expect(shortcut).toHaveCount(1)
  expect(calls.slice(4)).toEqual(["PATCH", "GET", "GET"])
  await noActivation(page)
})

for (const wasPinned of [true, false]) {
  test(`failed session ${wasPinned ? "unpin" : "pin"} restores the saved row and allows retry`, async ({ page }, info) => {
    const shortcut = page.locator(`[data-sidebar-pinned-session="${sessionId}"]`)
    const toggle = async (name: string) => {
      await openContext(sidebarItems(page).session.origin)
      await page.getByRole("menuitem", { name, exact: true }).click()
    }
    const observed = await observeSidebarFeedback(page)
    if (wasPinned) {
      const saved = page.waitForResponse(response => response.request().method() === "PATCH"
        && new URL(response.url()).pathname === `/api/v1/sessions/${sessionId}`)
      await toggle("置顶")
      expect((await saved).ok()).toBe(true)
      await expect(shortcut).toBeVisible()
      await expect.poll(observed).toEqual(["shortcut"])
    }
    const patches: unknown[] = []
    await page.route(`**/api/v1/sessions/${sessionId}`, async route => {
      if (route.request().method() !== "PATCH") return route.fallback()
      patches.push(route.request().postDataJSON())
      return route.fulfill({ status: 503, json: { error: "temporary failure" } })
    })
    const action = wasPinned ? "取消置顶" : "置顶"
    await toggle(action)
    await expect.poll(() => patches).toEqual([{ pinned: !wasPinned }])
    await expect(shortcut).toHaveCount(Number(wasPinned))
    const notice = page.getByRole("alert").filter({ hasText: "未能保存会话置顶设置，请重试。" })
    await expect(notice).toBeVisible()
    expect(await observed()).toEqual(wasPinned ? ["shortcut"] : [])
    await noActivation(page)
    await info.attach("Session pin save failure", { body: await notice.screenshot(), contentType: "image/png" })
    await page.unroute(`**/api/v1/sessions/${sessionId}`)
    await page.reload()
    await noActivation(page)
    await expect(shortcut).toHaveCount(Number(wasPinned))
    const retry = page.waitForResponse(response => response.request().method() === "PATCH"
      && new URL(response.url()).pathname === `/api/v1/sessions/${sessionId}`)
    await toggle(action)
    expect((await retry).ok()).toBe(true)
    await expect(shortcut).toHaveCount(Number(!wasPinned))
  })
}

test("project archive, restore and draft feedback stay on their headings", async ({ page }) => {
  const observed = await observeSidebarFeedback(page)
  for (const [action, status, revision] of [["archive", "archived", 2], ["unarchive", "active", 3]] as const) {
    await page.route(`**/api/v1/projects/${projectId}/${action}`, route =>
      route.fulfill({ json: { ...project, status, revision }, headers: { ETag: `"${revision}"` } }))
  }
  const items = sidebarItems(page)
  await items.project.trigger.click()
  await page.getByRole("menuitem", { name: "移除本地项目" }).click()
  await page.getByRole("dialog").getByRole("button", { name: "移除项目" }).click()
  await expect.poll(observed).toEqual(["project"])
  await items.project.trigger.click()
  await page.getByRole("menuitem", { name: "恢复项目" }).click()
  await expect.poll(observed).toEqual(["project", "project"])
  await page.getByRole("button", { name: labels.newSectionSession, exact: true }).click()
  await expect.poll(observed).toEqual(["project", "project", "draft"])
})

test("Priority actions pin, unpin and rename the same session without opening it", async ({ page }, testInfo) => {
  const { priority, session } = sidebarItems(page)
  const regularRow = page.locator(`[data-sidebar-session="${sessionId}"]`)
  const menu = page.getByRole("menu")
  const waitForUpdate = () => page.waitForRequest((request) =>
    request.method() === "PATCH" && new URL(request.url()).pathname === `/api/v1/sessions/${sessionId}`)

  await openContext(session.origin)
  const regularActions = await menuActions(menu)
  await dismiss(page, menu)
  await priority.trigger.click()
  await expect(menu).toBeVisible()
  expect(await menuActions(menu)).toEqual(regularActions)
  const screenshot = testInfo.outputPath("sidebar-priority-menu.png")
  await page.screenshot({ path: screenshot, animations: "disabled" })
  await testInfo.attach("Priority session actions", { path: screenshot, contentType: "image/png" })

  const pin = waitForUpdate()
  await menu.getByRole("menuitem", { name: "置顶", exact: true }).click()
  expect((await pin).postDataJSON()).toEqual({ pinned: true })
  await expect(session.origin).toBeVisible()
  await expect(regularRow).toHaveCount(1)
  const pinned = page.locator(`[data-sidebar-pinned-session="${sessionId}"]`)
  await expect(pinned.getByRole("button", { name: titles[1], exact: true })).toBeVisible()
  await expect(priority.origin).toBeVisible()

  await openContext(priority.origin)
  const unpin = waitForUpdate()
  await menu.getByRole("menuitem", { name: "取消置顶", exact: true }).click()
  expect((await unpin).postDataJSON()).toEqual({ pinned: false })
  await expect(pinned).toHaveCount(0)
  await expect(session.origin).toBeVisible()

  await openContext(priority.origin)
  await menu.getByRole("menuitem", { name: labels.renameSession, exact: true }).click()
  const input = page.getByRole("region", { name: "当前", exact: true })
    .getByRole("textbox", { name: labels.renameSession, exact: true })
  await expect(input).toBeFocused()
  const title = "Renamed from Priority"
  await input.fill(title)
  const rename = waitForUpdate()
  await input.press("Enter")
  expect((await rename).postDataJSON()).toEqual({ title })
  await expect(priority.origin).toHaveAccessibleName(title)
  await expect(regularRow.getByRole("button", { name: title, exact: true })).toBeVisible()
  await noActivation(page)
})

test("pinned shortcuts preserve both Project and Recent rows, drafts and selection across reload", async ({ page }, info) => {
  const sidebar = page.locator('[data-slot="sidebar"]')
  const original = (id: string) => sidebar.locator(`[data-sidebar-session="${id}"]`)
  const shortcut = (id: string) => sidebar.locator(`[data-sidebar-pinned-session="${id}"]`)
  const order = () => sidebar.locator("[data-sidebar-session]").evaluateAll(rows => rows.map(row => row.getAttribute("data-sidebar-session")))
  const editor = page.getByRole("textbox", { name: "消息", exact: true })
  const toggle = async (id: string, pin: boolean) => {
    const source = pin ? original(id) : shortcut(id)
    const trigger = source.getByRole("button", { name: "会话操作", exact: true })
    await trigger.focus()
    await trigger.press("Enter")
    const update = page.waitForRequest(request => request.method() === "PATCH"
      && new URL(request.url()).pathname === `/api/v1/sessions/${id}` && "pinned" in request.postDataJSON())
    await page.getByRole("menuitem", { name: pin ? "置顶" : "取消置顶", exact: true }).press("Enter")
    expect((await update).postDataJSON()).toEqual({ pinned: pin })
    await expect(shortcut(id)).toHaveCount(pin ? 1 : 0)
    await expect(original(id)).toHaveCount(1)
    await expect(original(id).getByRole("button", { name: "会话操作", exact: true })).toBeFocused()
    await expect(original(mainId).locator('[aria-current="page"]')).toBeVisible()
  }

  const projectOrder = await order()
  await editor.fill("保留当前草稿")
  await toggle(mainId, true)
  await toggle(sessionId, true)
  await expectComposerText(editor, "保留当前草稿")
  await expect(sidebarItems(page).session.origin).toBeVisible()
  await expect(sidebarItems(page).priority.origin).toBeVisible()
  expect(await order()).toEqual(projectOrder)
  await info.attach("Pinned and home rows", { body: await sidebar.screenshot({ animations: "disabled" }), contentType: "image/png" })
  await sidebar.getByRole("button", { name: "切换为最近视图" }).click()
  await expect(original(sessionId)).toBeVisible()
  const recentOrder = await order()
  await page.reload()
  await expect(sidebar.getByRole("button", { name: "切换为项目视图" })).toBeVisible()
  await expect(shortcut(mainId)).toBeVisible()
  await expect(shortcut(sessionId)).toBeVisible()
  expect(await order()).toEqual(recentOrder)
  const search = sidebar.getByPlaceholder("搜索会话")
  await search.fill("Context session")
  await expect(shortcut(mainId)).toHaveCount(0)
  await expect(original(sessionId)).toBeVisible()
  await expect(shortcut(sessionId)).toBeVisible()
  await search.clear()
  await toggle(sessionId, false)
  await toggle(mainId, false)
  expect(await order()).toEqual(recentOrder)
  await sidebar.getByRole("button", { name: "切换为项目视图" }).click()
  await expect(sidebarItems(page).session.origin).toBeVisible()
  expect(await order()).toEqual(projectOrder)
})

test("pinning the active session keeps a scrolled history in place", async ({ page }) => {
  const messages = Array.from({ length: 60 }, (_, i) => ({
    id: "row-" + i, role: "user", content: "Reading position " + i, created_at: at,
  }))
  await page.route(url => url.pathname === "/api/v1/history/" + mainId, route =>
    route.fulfill({ json: { session_id: mainId, messages } }))
  await page.reload()
  const history = page.locator("[data-chat-body] [data-history-viewport]")
  await expect(page.getByText("Reading position 59", { exact: true })).toBeInViewport()
  await history.hover()
  await page.mouse.wheel(0, -600)
  await expect(page.locator("[data-scroll-to-bottom-anchor] button")).toBeVisible()
  const position = () => history.evaluate(element => element.scrollTop)
  const before = await position()
  expect(before).toBeGreaterThan(0)
  for (const name of ["置顶", "取消置顶"]) {
    const home = page.locator(`[data-sidebar-session="${mainId}"] [aria-current="page"]`)
    await openContext(home)
    await page.getByRole("menuitem", { name, exact: true }).click()
    await expect(page.locator(`[data-sidebar-pinned-session="${mainId}"]`)).toHaveCount(name === "置顶" ? 1 : 0)
    await expect(home).toBeVisible()
    expect(await position()).toBe(before)
  }
})

test("session rename keeps the inline input selectable and its native context menu", async ({ page }) => {
  const { session } = sidebarItems(page)
  await expect(session.origin.locator("xpath=..")).toHaveClass(/select-none/)
  await openContext(session.origin)
  await page.getByRole("menuitem", { name: labels.renameSession, exact: true }).click()
  const input = page.locator("aside").getByRole("textbox", { name: labels.renameSession, exact: true })
  await expect(input).toBeVisible()
  expect(await input.evaluate((element) => element.closest(".select-none"))).toBeNull()
  await input.click({ button: "right" })
  await expect(page.getByRole("menu")).toHaveCount(0)
  await expect(page.locator(`[data-sidebar-session="${mainId}"] [aria-current="page"]`)).toBeVisible()
})

test("section management opens the existing project section dialog", async ({ page }) => {
  await openContext(sidebarItems(page).section.origin)
  await page.getByRole("menuitem", { name: labels.manageSections, exact: true }).click()
  await expect(page.getByRole("dialog", { name: `${labels.manageSections} · ${projectName}`, exact: true })).toBeVisible()
})

test("section header starts a new session directly and its menu offers the same action", async ({ page }) => {
  const add = page.locator("aside").getByRole("button", { name: labels.newSectionSession, exact: true })
  const menu = page.getByRole("menu")
  await add.click()
  await expect(page.locator(`[data-sidebar-session="${mainId}"] [aria-current="page"]`)).toHaveCount(0)
  await expect(menu).toHaveCount(0)
  await openContext(add)
  await expect(menu.getByRole("menuitem", { name: labels.newSectionSession, exact: true })).toBeVisible()
  await expect(menu.getByRole("menuitem", { name: labels.manageSections, exact: true })).toBeVisible()
})

test("Supervisor dropdown focuses and activates its first action from the keyboard", async ({ page }) => {
  const { supervisor } = sidebarItems(page)
  const menu = page.getByRole("menu")
  await supervisor.trigger.press("ArrowDown")
  const first = menu.getByRole("menuitem", { name: labels.renameSupervisor, exact: true })
  await expect(first).toBeFocused()
  await page.keyboard.press("Enter")
  await expect(menu).toHaveCount(0)
  await expect(page.getByRole("dialog", { name: labels.renameSupervisor, exact: true })).toBeVisible()
})

test("Supervisor keeps rename, managed sessions, Project scope and clear actions", async ({ page }) => {
  await openContext(sidebarItems(page).supervisor.origin)
  const menu = page.getByRole("menu")
  await expect(menu.getByRole("menuitem")).toHaveText([
    labels.renameSupervisor, "管理会话", "Supervisor Project 范围", "清除会话消息",
  ])
  await menu.getByRole("menuitem", { name: labels.renameSupervisor, exact: true }).click()
  const dialog = page.getByRole("dialog", { name: labels.renameSupervisor, exact: true })
  await expect(dialog).toBeVisible()
  expect(await dialog.getByRole("textbox").evaluate((element) => element.closest(".select-none"))).toBeNull()
  await expect(page.locator(`[data-sidebar-session="${mainId}"] [aria-current="page"]`)).toBeVisible()
})
