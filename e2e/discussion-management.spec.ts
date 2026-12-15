import { expect, test, type Locator, type Page } from "@playwright/test"
import type { DiscussionBinding, DiscussionOperation } from "../src/services/discussions.js"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"

const birth = "2026-10-06T00:00:00.000Z"
const sessionId = "all-surface-session"
const target = "section:00000000-0000-4000-8000-000000000001"
const row = (page: Page, room = "design") => page.locator(`[data-discussion-row="${room}"]`)
const channel = (page: Page) => page.locator("[data-discussion-channel]")
const dialog = (page: Page) => page.getByRole("dialog")
const item = (page: Page, name: string) => page.getByRole("menuitem", { name, exact: true })
const button = (page: Page | Locator, name: string) => page.getByRole("button", { name, exact: true })
const more = (page: Page) => button(page, "更多新建选项")
const menu = (page: Page) => button(page, "菜单")
const origin = (page: Page) => page.locator(`[data-sidebar-session="${sessionId}"]`)

async function fixture(page: Page, supported = true) {
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus.sidebar.grouping-mode.v1", "project")
    localStorage.setItem("lotus_ui_locale_v1", "zh-CN")
    localStorage.setItem("lotus_next_last_session", "all-surface-session")
  })
  const features = ["agent_discussions_v1", ...(supported ? ["agent_discussion_management_v1"] : [])]
  const observation = await installArtifactRuntime(page, standaloneScenario, [])
  const session = {
    id: sessionId, title: "私人会话", kind: "root", project_id: "alpha", title_version: 1,
    root_session_id: sessionId, parent_session_id: null, pinned: false,
    model: "fixture-model", model_ref: { provider: "fixture-provider", model: "fixture-model" },
    created_at: birth, updated_at: birth, last_activity_at: birth, message_count: 0,
    has_attachments: false, is_running: false, last_run_status: "completed", permission_mode: "default",
    bypass_permissions: false, root_orchestration_only: false, thinking_mode: "standard", reasoning_effort: "medium",
    root_mode_transition_epoch: 0, root_mode_birth_token: "a".repeat(64),
  }
  const projects = ["alpha", "beta"].map((id, index) => ({
    id, name: index ? "文档中心" : "桌面工作台", status: "active", revision: 5, resource_revision: 1,
    project_path: "/workspace/" + id, project_path_status: "configured", workspace_count: 1,
    schema_version: 3, workspace_bindings: [], created_at: birth, updated_at: birth,
    sidebar: { sections: [{ id: index ? target.replace(/1$/, "2") : target, name: index ? "开发指南" : "体验优化" }],
      session_sections: {}, hidden_legacy: true },
  }))
  const rooms: DiscussionBinding[] = ["design", "other"].map(group_id => ({
    group_id, title: "交互评审", member: { id: group_id + "-owner", name: "Lin", role: "主持人" },
    local_members: [{ session_id: sessionId, session_birth: birth, member_id: group_id + "-owner" }],
    can_add_members: true, can_manage_members: true, revision: supported ? 0 : undefined,
  }))
  const writes: { id: string; revision: number; operation: DiscussionOperation }[] = []
  const failures: number[] = []
  await page.route("**/api/v1/**", async route => {
    const request = route.request()
    const path = new URL(request.url()).pathname.slice("/api/v1/".length)
    if (path === "sessions") return route.fulfill({ json: { sessions: [session], features, total: 1, limit: 200, offset: 0 } })
    if (path === "sessions/" + sessionId) return route.fulfill({ json: { session }, headers: { ETag: '"1"' } })
    if (path === "projects") return route.fulfill({ json: { projects } })
    if (path === "discussions") return route.fulfill({ json: rooms.filter(r => !r.archived) })
    if (path === "discussions/archived") return route.fulfill({ json: rooms.filter(r => r.archived) })
    if (!path.startsWith("discussions/")) return route.fallback()
    const room = rooms.find(r => r.group_id === path.split("/")[1])
    if (!room) return route.fulfill({ status: 404, json: { error: "Unavailable" } })
    if (path.endsWith("/manage")) {
      const { revision, operation } = request.postDataJSON() as { revision: number; operation: DiscussionOperation }
      writes.push({ id: room.group_id, revision, operation })
      const failure = failures.shift()
      if (failure === 409) room.revision = revision + 1
      if (failure || room.revision !== revision) return route.fulfill({ status: failure ?? 409, json: { error: "Changed" } })
      room.revision = revision + 1
      if (operation.action === "rename") room.title = operation.title
      if (operation.action === "move") room.placement = operation.placement
      if (operation.action === "archive" || operation.action === "restore") room.archived = operation.action === "archive"
      if (operation.action === "delete") {
        rooms.splice(rooms.indexOf(room), 1)
        return route.fulfill({ contentType: "application/json", body: "null" })
      }
      return route.fulfill({ json: room })
    }
    return route.fulfill({ json: { group_id: room.group_id, title: room.title, members: [room.member],
      last_sequence: 1, messages: [{ sequence: 1, created_at: birth, author: room.member, kind: "agent",
        post: { operation_id: "entry", text: "确认本周的改动范围", mention: null } }] } })
  })
  await page.goto(standaloneScenario.entryUrl)
  await expect(page.getByRole("heading", { name: session.title })).toBeVisible()
  return { observation, writes, failures, projects }
}

test("row and keyboard actions preserve the selected room, draft and member sessions", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-chromium")
  const { observation, failures, writes, projects } = await fixture(page)
  await more(page).click()
  await expect(item(page, "新建项目")).toBeVisible()
  await item(page, "创建分区").click()
  await expect(dialog(page)).toContainText("桌面工作台")
  // The menu can still own keyboard focus while the dialog portal mounts.
  await expect(dialog(page).getByRole("textbox", { name: "分区名称", exact: true })).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(dialog(page)).toHaveCount(0)
  await expect(more(page)).toBeFocused()
  await info.attach("Sidebar focus after Escape", {
    body: await page.locator("#sidebar-navigation").screenshot(), contentType: "image/png",
  })
  await row(page).click({ button: "right" })
  await expect(item(page, "讨论组成员与角色")).toBeVisible()
  await expect(channel(page)).toHaveCount(0)
  await page.keyboard.press("Escape")
  await expect(item(page, "讨论组成员与角色")).toHaveCount(0)
  await expect(row(page)).toBeFocused()
  await row(page).press("Enter")
  const draft = channel(page).locator("textarea")
  await draft.fill("未发送的草稿")
  await channel(page).getByRole("button", { name: /讨论组操作/ }).click()
  await item(page, "讨论组成员与角色").click()
  await expect(dialog(page).getByRole("button", { name: "打开 Lin 的会话", exact: true })).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(button(channel(page), "讨论组成员与角色")).toBeFocused()
  await expect(draft).toHaveValue("未发送的草稿")
  await row(page).press("Shift+F10")
  await item(page, "重命名讨论组").click()
  const input = dialog(page).getByRole("textbox")
  await expect(input).toHaveValue("交互评审")
  await input.fill("  ")
  await button(dialog(page), "保存").click()
  await expect(dialog(page).getByRole("alert")).toBeVisible()
  await button(dialog(page), "取消").click()
  expect(writes).toEqual([])
  await row(page).click({ button: "right" })
  await item(page, "重命名讨论组").click()
  const title = "工作台导航与交互评审 · 第三轮"
  await input.fill(title)
  failures.push(503, 409)
  const save = button(dialog(page), "保存")
  await save.click()
  await expect(dialog(page).getByRole("alert")).toBeVisible()
  await expect(input).toHaveValue(title)
  await save.click()
  await expect(dialog(page).getByRole("alert")).toContainText("请核对")
  await save.click()
  await expect(channel(page).getByRole("heading", { name: title })).toBeVisible()
  expect(writes.map(w => w.revision)).toEqual([0, 0, 1])
  await expect(row(page, "other")).toHaveText("交互评审")
  const search = page.locator("#sidebar-navigation input").first()
  await search.fill("第三轮")
  await expect(row(page)).toBeVisible()
  await expect(row(page, "other")).toHaveCount(0)
  await search.clear()
  await row(page).press("Shift+F10")
  await item(page, "移动到分区…").click()
  await dialog(page).getByRole("combobox").selectOption(target)
  await save.click()
  const destination = page.locator('[data-project-section="体验优化"]')
  await expect(destination.locator('[data-discussion-row="design"]')).toHaveAttribute("aria-current", "page")
  expect(writes.at(-1)).toEqual({ id: "design", revision: 2, operation: {
    action: "move", project_revision: 5, placement: { project_id: "alpha", section_id: target },
  } })
  await expect(draft).toHaveValue("未发送的草稿")
  await expect(origin(page)).toContainText("私人会话")
  await page.reload()
  // Reload restores the private session. The moved room's temporary reveal ends.
  const toggle = destination.locator("button[aria-expanded]").first()
  await expect(toggle).toHaveAttribute("aria-expanded", "false")
  await toggle.click()
  await expect(destination.locator('[data-discussion-row="design"]')).toHaveText(title)
  await row(page).press("Shift+F10")
  await item(page, "移动到分区…").click()
  await expect(dialog(page).getByRole("combobox")).toHaveValue(target)
  await button(dialog(page), "取消").click()
  projects[0]!.sidebar.sections = []
  await page.reload()
  await expect(row(page)).toHaveText(title)
  expect(observation.pageErrors).toEqual([])
})

test("owner can cancel deletion, archive a namesake, restore and permanently delete with confirmation", async ({ page }, info) => {
  await page.addInitScript(port => {
    Object.assign(window, { __TAURI_INTERNALS__: { invoke: async () => null }, __BAMBOO_BACKEND_PORT__: port })
  }, Number(new URL(standaloneScenario.origin).port))
  const { observation, writes } = await fixture(page)
  const phone = info.project.name === "phone-chromium"
  if (phone) await menu(page).click()
  await row(page).click()
  const draft = channel(page).locator("textarea")
  await draft.fill("只属于这个组")
  const actions = button(channel(page), "讨论组操作 · 交互评审")
  await actions.click()
  await item(page, "永久删除讨论组").click()
  await expect(dialog(page)).toContainText("私人会话")
  await expect(dialog(page)).toContainText("design")
  await button(dialog(page), "取消").click()
  expect(writes).toHaveLength(0)
  await actions.click()
  await item(page, "归档讨论组").click()
  await button(dialog(page), "归档讨论组").click()
  await expect(channel(page)).toHaveCount(0)
  if (phone) await menu(page).click()
  await expect(row(page)).toHaveCount(0)
  await expect(row(page, "other")).toBeVisible()
  await expect(origin(page)).toBeVisible()
  await more(page).click()
  await item(page, "已归档的讨论组").click()
  await button(dialog(page), "恢复讨论组").click()
  await expect(dialog(page)).toHaveCount(0)
  await page.reload()
  if (phone) await menu(page).click()
  await row(page).click()
  await expect(draft).toHaveValue("只属于这个组")
  await expect(channel(page)).toContainText("确认本周的改动范围")
  await actions.click()
  await item(page, "永久删除讨论组").click()
  await button(dialog(page), "永久删除讨论组").click()
  await expect(channel(page)).toHaveCount(0)
  if (phone) await menu(page).click()
  await expect(row(page, "other")).toBeVisible()
  await expect(origin(page)).toContainText("私人会话")
  expect(writes.map(w => [w.id, w.operation.action])).toEqual([["design", "archive"], ["design", "restore"], ["design", "delete"]])
  expect(observation.pageErrors).toEqual([])
})

test("title drag accepts collapsed sections only in the same project and Escape cancels", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-chromium")
  const { writes } = await fixture(page)
  const section = page.locator('[data-project-section="体验优化"]')
  const toggle = section.locator('button[aria-expanded]').first()
  await expect(toggle).toHaveAttribute("aria-expanded", "false")
  const drag = async (to: Locator) => {
    await row(page).hover({ position: { x: 54, y: 16 } })
    await page.mouse.down()
    await to.hover()
  }
  await drag(page.locator('[data-project-drop="beta"]'))
  await expect(page.locator("[data-discussion-drop]")).toContainText("同一项目")
  await page.mouse.up()
  await drag(toggle)
  await expect(page.locator("[data-discussion-drop]")).toContainText("体验优化")
  await page.keyboard.press("Escape")
  await page.mouse.up()
  expect(writes).toHaveLength(0)
  await drag(toggle)
  await page.mouse.up()
  await expect.poll(() => writes.length).toBe(1)
  await expect(dialog(page)).toHaveCount(0)
  await expect(toggle).toHaveAttribute("aria-expanded", "true")
  await expect(section.locator('[data-discussion-row="design"]')).toBeVisible()
  await expect(section.locator("[data-sidebar-session]")).toHaveCount(0)
  await expect(channel(page)).toHaveCount(0)
  await expect(origin(page)).toBeVisible()
  const projectWrites: string[] = []
  page.on("request", request => {
    if (request.method() === "PATCH" && new URL(request.url()).pathname === "/api/v1/projects/alpha") {
      projectWrites.push(request.url())
    }
  })
  const room = section.locator('[data-discussion-row="design"]')
  const menu = room.locator("..").getByRole("button", { name: /讨论组操作/ })
  const grip = origin(page).locator("[data-sidebar-drag-handle]:not([inert])")
  for (const hit of [room, menu]) {
    const source = origin(page).locator("[data-session-title]")
    await source.hover()
    const from = (await source.boundingBox())!
    await page.mouse.down()
    await page.mouse.move(from.x + from.width / 2 + 10, from.y + from.height / 2, { steps: 3 })
    await expect(grip).toHaveAttribute("data-sidebar-dragging", "true")
    const to = (await hit.boundingBox())!
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 12 })
    const rejection = page.locator("aside").getByRole("status").filter({ hasText: "讨论组不能接收会话" })
    await expect(rejection).toBeVisible()
    await expect(section).not.toHaveAttribute("data-drop-active", "true")
    await page.mouse.up()
    await expect(grip).not.toHaveAttribute("data-sidebar-dragging", "true")
    await expect(rejection).toBeVisible()
  }
  expect(projectWrites).toEqual([])
  expect(writes).toHaveLength(1)
})

test("older hosts keep the member shortcut and do not offer unavailable writes", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-chromium")
  const { writes } = await fixture(page, false)
  await row(page).locator("..").getByRole("button", { name: /讨论组操作/ }).click()
  await expect(item(page, "重命名讨论组")).toHaveCount(0)
  const roster = page.getByRole("heading", { name: "讨论组成员与角色" })
  const member = dialog(page).getByRole("button", { name: "打开 Lin 的会话", exact: true })
  const trigger = channel(page).getByRole("button", { name: "讨论组成员与角色", exact: true })
  await item(page, "讨论组成员与角色").click()
  await expect(roster).toBeVisible()
  await expect(member).toBeFocused()
  await info.attach("Members opened from the sidebar", { body: await dialog(page).screenshot(), contentType: "image/png" })
  await page.keyboard.press("Escape")
  await expect(roster).toBeHidden()
  await expect(trigger).toBeFocused()

  await row(page).press("Shift+F10")
  await item(page, "讨论组成员与角色").press("Enter")
  await expect(member).toBeFocused()
  await expect(row(page)).toHaveAttribute("aria-current", "page")
  await page.keyboard.press("Escape")
  await expect(trigger).toBeFocused()
  expect(writes).toHaveLength(0)
})
