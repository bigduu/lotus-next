import { expectManagementLayout, expectTargetInDialog, sidebarAction } from "./support/managementDialogs.js"
import { expect, test, type Page } from "@playwright/test"
import type { CreateProjectRequest, ProjectManifest } from "../src/services/project/types.js"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"
import { expectComposerText, revealComposerSettings } from "./support/composer.js"

const root = "/srv/projects"
const projectPath = root + "/field-notes"
const canonicalPath = root + "/Field Notes"
const time = "2026-12-09T00:00:00Z"
const name = "Field Notes"

function apiError(message: string) {
  return { error: { type: "api_error", message } }
}

async function install(page: Page, { legacy = false, createConflict = false, beforeValidate, beforeCreate, bindings = [], locale = "zh-CN", count = 0 }: {
  locale?: string
  count?: number
  bindings?: string[]
  legacy?: boolean
  createConflict?: boolean
  beforeValidate?: () => Promise<void>
  beforeCreate?: () => Promise<void>
} = {}) {
  await page.addInitScript((locale) => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", locale)
  }, locale)
  await installArtifactRuntime(page, standaloneScenario, [], {
    sessionFeatures: legacy ? [] : ["workspace_folder_picker"],
  })
  const validates: Array<{ path: string; scope?: string }> = []
  const creates: CreateProjectRequest[] = []
  const sends: unknown[] = []
  const existing: ProjectManifest[] = Array.from({ length: count }, (_, index) => ({
    id: "sample-" + index, name: "Project " + index, project_path: "/srv/" + "long/".repeat(60) + index,
    project_path_status: "configured", status: "active", revision: 1, resource_revision: 1, schema_version: 3,
    workspace_bindings: [], workspace_count: 1, created_at: time, updated_at: time,
  }))
  let saved: ProjectManifest | undefined
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    const method = request.method()
    if (path === "/api/v1/workspace/validate") {
      const body = request.postDataJSON() as (typeof validates)[number]
      validates.push(body)
      await beforeValidate?.()
      if (body.path === projectPath || body.path === canonicalPath) {
        return route.fulfill({ json: { path: canonicalPath, is_valid: true } })
      }
      if (legacy) return route.fulfill({ json: { path: body.path, is_valid: false, error_message: "No such file or directory (os error 2)" } })
      if (body.path === "/outside") return route.fulfill({ status: 403, json: apiError("Outside the workspace root") })
      return route.fulfill({ status: body.path.startsWith("/") ? 404 : 400, json: apiError("Select an existing absolute directory") })
    }
    if (path === "/api/v1/workspace/browse-folder") {
      const { path: requested = root } = request.postDataJSON() as { path?: string }
      return route.fulfill({ json: {
        current_path: requested, parent_path: requested === root ? null : root,
        folders: requested === root ? [{ name: "Field Notes", path: canonicalPath }] : [],
        breadcrumbs: [{ name: "projects", path: root }, ...(requested === root ? [] : [{ name: "Field Notes", path: canonicalPath }])],
      } })
    }
    if (path === "/api/v1/projects" && method === "GET") return route.fulfill({ json: { projects: saved ? [saved, ...existing] : existing } })
    if (path === "/api/v1/projects" && method === "POST") {
      const body = request.postDataJSON() as CreateProjectRequest
      creates.push(body)
      await beforeCreate?.()
      if (createConflict) return route.fulfill({ status: 409, json: {
        error: { type: "api_error", code: "project_path_conflict", message: "Project path belongs to another Project" },
      } })
      saved = {
        id: "new-project", name: body.name, project_path: body.project_path, project_path_status: "configured",
        status: "active", revision: 1, resource_revision: 1, schema_version: 3, workspace_bindings: bindings.map((path) => ({ path })),
        workspace_count: bindings.length + 1, created_at: time, updated_at: time,
      }
      return route.fulfill({ status: 201, json: saved })
    }
    if (path === "/api/v1/projects/new-project" && saved) return route.fulfill({ json: saved, headers: { ETag: '"1"' } })
    if (path === "/api/v1/chat" && method === "POST") {
      sends.push(request.postDataJSON())
      return route.fulfill({ json: { session_id: "all-surface-session", status: "started" } })
    }
    return route.fallback()
  })
  await page.goto(standaloneScenario.entryUrl)
  await expect(page.getByRole("textbox", { name: locale === "en-US" ? "Messages" : "消息", exact: true })).toBeVisible()
  return { validates, creates, sends }
}

async function manager(page: Page) {
  const trigger = await sidebarAction(page, "管理项目")
  const dialog = page.getByRole("dialog", { name: "管理项目", exact: true })
  return {
    trigger, dialog,
    projectName: dialog.getByRole("textbox", { name: "名称", exact: true }),
    path: dialog.getByRole("textbox", { name: "主目录（绝对路径）", exact: true }),
    submit: dialog.getByRole("button", { name: "创建", exact: true }),
  }
}

test("dismissing a delayed first project manager load keeps it closed until reopened", async ({ page }) => {
  await install(page)
  let release!: () => void
  const gate = new Promise<void>((resolve) => { release = resolve })
  const chunk = "**/assets/ProjectManagerModal-*.js"
  await page.route(chunk, async route => {
    await gate
    await route.fallback()
  })
  const loaded = page.waitForResponse(chunk)
  const first = await manager(page)
  try {
    await expect(first.dialog.getByRole("status")).toHaveText("加载中…")
    await expect(first.dialog.getByRole("button", { name: "关闭", exact: true })).toBeFocused()
    await page.keyboard.press("Escape")
    await expect(first.dialog).toHaveCount(0)
    const returnTarget = page.viewportSize()!.width >= 768 ? first.trigger : page.getByRole("button", { name: "菜单", exact: true })
    await expect(returnTarget).toBeFocused()
  } finally {
    release()
  }
  await loaded
  await expect(first.dialog).toHaveCount(0)
  const second = await manager(page)
  await expect(second.projectName).toBeFocused()
})

test("a failed project manager download can be dismissed without leaving chat", async ({ page }) => {
  await install(page)
  const navigations: string[] = []
  page.on("framenavigated", frame => { if (frame === page.mainFrame()) navigations.push(frame.url()) })
  await page.route("**/assets/ProjectManagerModal-*.js", route => route.abort("failed"))
  const { dialog } = await manager(page)
  await expect(dialog.getByRole("alert")).toContainText("管理项目")
  await dialog.getByRole("button", { name: "关闭", exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await expect(page.getByRole("textbox", { name: "消息", exact: true })).toBeVisible()
  expect(navigations).toEqual([])
})

test("shows localized field errors and recovers the project draft and focus after closing", async ({ page }) => {
  const { validates, creates } = await install(page, { legacy: true })
  const first = await manager(page)
  await expect(first.projectName).toBeFocused()
  await expect(first.dialog.getByRole("button", { name: "关闭", exact: true })).toBeVisible()
  await expect(first.dialog.getByText("Bamboo Host · " + new URL(standaloneScenario.origin).host)).toBeVisible()
  await first.projectName.fill(name)
  await first.path.fill("relative")
  await first.projectName.press("Enter")
  await expect(first.dialog.getByRole("alert")).toHaveText("请输入 Bamboo Host 上的绝对目录路径。")
  await expect(first.path).toBeFocused()
  await expect(first.path).toHaveAttribute("aria-invalid", "true")
  expect(validates).toEqual([])

  await first.path.fill(root + "/missing")
  await first.projectName.press("Enter")
  await expect(first.dialog.getByRole("alert")).toHaveText("Bamboo Host 无法打开此目录。请检查路径后重试。")
  await expect(first.path).toHaveAttribute("aria-describedby", "project-path-host project-path-error")
  expect(validates).toEqual([{ path: root + "/missing" }])
  expect(creates).toEqual([])

  await page.keyboard.press("Escape")
  await expect(first.dialog).toHaveCount(0)
  const returnTarget = page.viewportSize()!.width >= 768 ? first.trigger : page.getByRole("button", { name: "菜单", exact: true })
  await expect(returnTarget).toBeFocused()
  const second = await manager(page)
  await expect(second.projectName).toBeFocused()
  await expect(second.projectName).toHaveValue(name)
  await expect(second.path).toHaveValue(root + "/missing")
  await second.dialog.getByRole("button", { name: "关闭", exact: true }).click()
  await expect(second.dialog).toHaveCount(0)
  await expect(returnTarget).toBeFocused()
})

test("creates with the selected Host directory and starts a project chat only on explicit action", async ({ page }) => {
  const { validates, creates, sends } = await install(page)
  await sidebarAction(page, "新建会话")
  const editor = page.getByRole("textbox", { name: "消息", exact: true })
  const draft = "Unsent draft before creating a project"
  await editor.fill(draft)

  const form = await manager(page)
  await form.projectName.fill(name)
  await form.path.fill("/outside")
  await form.projectName.press("Enter")
  await expect(form.dialog.getByRole("alert")).toHaveText("请选择 Bamboo Host 允许访问的目录。")
  await form.dialog.getByRole("button", { name: "浏览文件夹", exact: true }).click()
  const browser = page.getByRole("dialog", { name: "浏览文件夹", exact: true })
  await expect(browser.locator("[data-host-folder-path]")).toHaveText(root)
  await browser.getByRole("button", { name, exact: true }).click()
  await expect(browser.locator("[data-host-folder-path]")).toHaveText(canonicalPath)
  await browser.getByRole("button", { name: "选择此文件夹", exact: true }).click()
  await expect(form.path).toHaveValue(canonicalPath)
  expect(creates).toEqual([])

  await form.projectName.press("Enter")
  const confirmation = form.dialog.getByRole("status").filter({ hasText: "已创建 " + name })
  await expect(confirmation.getByText("项目目录 · " + canonicalPath, { exact: true })).toBeVisible()
  const startChat = form.dialog.getByRole("button", { name: "在此项目中开始会话", exact: true })
  await expect(startChat).toBeFocused()
  await expect(form.dialog.getByText("未发送的新会话草稿将用于此项目。")).toBeVisible()
  expect(creates).toEqual([{ name, project_path: canonicalPath }])
  expect(validates).toEqual([
    { path: "/outside", scope: "workspace" },
    { path: canonicalPath, scope: "workspace" },
    { path: canonicalPath, scope: "workspace" },
  ])
  expect(sends).toEqual([])

  await form.dialog.getByRole("button", { name: "关闭", exact: true }).click()
  await expect(form.dialog).toHaveCount(0)
  await expectComposerText(editor, draft)
  await expect(page.getByText("项目目录 · " + canonicalPath, { exact: true })).toHaveCount(0)
  await revealComposerSettings(page)
  await expect(page.locator('[data-composer-secondary-controls] button[title="默认工作目录"]').filter({ visible: true })).toBeVisible()

  await manager(page)
  await startChat.click()
  await expect(form.dialog).toHaveCount(0)
  await expect(editor).toBeFocused()
  await expectComposerText(editor, draft)
  await expect(page.getByText("项目目录 · " + canonicalPath, { exact: true })).toBeVisible()
  expect(sends).toEqual([])
  await page.getByRole("button", { name: "发送消息", exact: true }).click()
  await expect.poll(() => sends).toMatchObject([{ project_id: "new-project", workspace_path: canonicalPath }])
})

test("dismissal during validation preserves the form and does not create a project", async ({ page }) => {
  const held = Promise.withResolvers<void>()
  const state = await install(page, { beforeValidate: () => held.promise })
  try {
    const form = await manager(page)
    await form.projectName.fill(name)
    await form.path.fill(projectPath)
    await form.submit.click()
    await expect.poll(() => state.validates).toHaveLength(1)
    await page.keyboard.press("Escape")
    await expect(form.dialog).toHaveCount(0)
    held.resolve()

    const reopened = await manager(page)
    await expect(reopened.projectName).toHaveValue(name)
    await expect(reopened.path).toHaveValue(projectPath)
    expect(state.creates).toEqual([])
    await expect(reopened.submit).toBeEnabled()
    await reopened.projectName.press("Enter")
    await expect(reopened.dialog.getByText("已创建 " + name, { exact: true })).toBeVisible()
    expect(state.creates).toEqual([{ name, project_path: canonicalPath }])
  } finally {
    held.resolve()
  }
})

test("puts a Project directory conflict on the path field and preserves the form", async ({ page }) => {
  const { validates, creates } = await install(page, { createConflict: true })
  const form = await manager(page)
  await form.projectName.fill(name)
  await form.path.fill(projectPath)
  await form.projectName.press("Enter")
  await expect(form.dialog.getByRole("alert")).toHaveText("此目录与另一个项目的目录冲突。请选择没有嵌套关系的目录。旧版 Bamboo 也不支持共用同一目录。")
  await expect(form.path).toBeFocused()
  await expect(form.path).toHaveAttribute("aria-invalid", "true")
  await expect(form.projectName).toHaveValue(name)
  await expect(form.path).toHaveValue(canonicalPath)
  expect(validates).toEqual([{ path: projectPath, scope: "workspace" }])
  expect(creates).toEqual([{ name, project_path: canonicalPath }])
})

test("a creation acknowledged after dismissal leaves a confirmation and cannot be resubmitted", async ({ page }) => {
  const held = Promise.withResolvers<void>()
  const state = await install(page, { beforeCreate: () => held.promise })
  try {
    const form = await manager(page)
    await form.projectName.fill(name)
    await form.path.fill(projectPath)
    await form.projectName.press("Enter")
    await expect.poll(() => state.creates).toHaveLength(1)
    await form.dialog.getByRole("button", { name: "关闭", exact: true }).click()
    await expect(form.dialog).toHaveCount(0)
    held.resolve()

    const reopened = await manager(page)
    await expect(reopened.dialog.getByText("已创建 " + name, { exact: true })).toBeVisible()
    await expect(reopened.projectName).toHaveValue("")
    await expect(reopened.path).toHaveValue("")
    await expect(reopened.submit).toBeDisabled()
    expect(state.creates).toEqual([{ name, project_path: canonicalPath }])
  } finally {
    held.resolve()
  }
})

test("bound folders are disclosed together, with a labelled Host picker for the next one", async ({ page }) => {
  const bindings = Array.from({ length: 12 }, (_, i) => root + "/worktree-" + i + "/" + "folder".repeat(12))
  await install(page, { bindings })
  const form = await manager(page)
  await form.projectName.fill(name)
  await form.path.fill(projectPath)
  await form.submit.click()
  const summary = form.dialog.locator("summary").filter({ hasText: "已绑定的工作目录（12）" })
  await expect(summary).toBeVisible()
  const folders = summary.locator("..").getByRole("list")
  await expect(folders).toBeHidden()
  await summary.click()
  await expect(folders.getByRole("listitem")).toHaveCount(12)
  await expect(folders.getByTitle(bindings[11])).toBeVisible()
  expect(await folders.evaluate((list) => list.scrollHeight > list.clientHeight && list.scrollWidth <= list.clientWidth)).toBe(true)
  await form.dialog.getByRole("button", { name: "绑定目录", exact: true }).click()
  const field = form.dialog.getByRole("textbox", { name: "工作目录绝对路径", exact: true })
  await expect(field).toBeFocused()
  await field.locator("..").getByRole("button", { name: "浏览文件夹", exact: true }).click()
  const browser = page.getByRole("dialog", { name: "浏览文件夹", exact: true })
  await browser.getByRole("button", { name, exact: true }).click()
  await browser.getByRole("button", { name: "选择此文件夹", exact: true }).click()
  await expect(field).toHaveValue(canonicalPath)
  await expect(form.path).toHaveValue("")
})

test("keeps the new project form anchored across validation, creation and close", async ({ page }, info) => {
  await install(page)
  const { dialog, projectName, path, submit, trigger } = await manager(page)
  await expect(projectName).toBeFocused()
  await expectManagementLayout(dialog)
  const anchor = () => dialog.evaluate((node) => [node.getBoundingClientRect().top,
    node.querySelector("#project-name")!.getBoundingClientRect().top])
  const start = await anchor()
  await projectName.fill(name)
  await path.fill("/missing")
  await expectTargetInDialog(dialog, submit)
  await submit.click()
  await expect(dialog.getByRole("alert")).toBeVisible()
  expect(await anchor()).toEqual(start)
  await path.fill(projectPath)
  await path.press("Tab")
  const browse = dialog.getByRole("button", { name: "浏览文件夹", exact: true })
  await expect(browse).toBeFocused()
  await expectTargetInDialog(dialog, browse)
  await page.keyboard.press("Shift+Tab")
  await expect(path).toBeFocused()
  await submit.click()
  await expect(dialog.getByRole("status")).toBeVisible()
  await expectManagementLayout(dialog)
  expect(await anchor()).toEqual(start)
  await info.attach("manage-projects", { body: await dialog.screenshot({ animations: "disabled" }), contentType: "image/png" })
  const close = dialog.getByRole("button", { name: "关闭", exact: true })
  await expectTargetInDialog(dialog, close)
  await close.click()
  await expect(dialog).toHaveCount(0)
  await expect(page.viewportSize()!.width >= 768 ? trigger : page.getByRole("button", { name: "菜单", exact: true })).toBeFocused()
})

test("keeps long project lists and folder controls reachable in a short window", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" })
  await install(page, { locale: "en-US", count: 24 })
  const label = "Manage projects"
  await sidebarAction(page, label, "Menu")
  const dialog = page.getByRole("dialog", { name: label, exact: true })
  const field = dialog.locator("#project-path")
  await expect(field).toBeVisible()
  const entries = dialog.getByRole("listitem")
  await expect(entries.first()).toHaveCSS("border-bottom-width", "1px")
  await expect(entries.nth(1)).toHaveCSS("border-top-width", "0px")
  await expect(entries.last()).toHaveCSS("border-bottom-width", "0px")
  const width = Math.min(960, page.viewportSize()!.width)
  await page.setViewportSize({ width, height: 420 })
  const long = "/srv/" + "very-long-directory/".repeat(30)
  await field.fill(long)
  await expect(field).toHaveValue(long)
  await expectManagementLayout(dialog)
  const browse = dialog.getByRole("button", { name: "Browse folders" })
  await expectTargetInDialog(dialog, browse)
  await browse.click()
  const picker = page.getByRole("dialog", { name: "Browse folders" })
  const cancel = picker.getByRole("button", { name: "Cancel" })
  await expectTargetInDialog(picker, cancel)
  await cancel.click()
  await expect(field).toHaveValue(long)
  const last = dialog.getByRole("listitem").last().getByRole("button").last()
  await expectTargetInDialog(dialog, last)
  await last.focus()
  await page.keyboard.press("Tab")
  await expect(dialog.getByRole("button", { name: "Close", exact: true })).toBeFocused()
  await page.keyboard.press("Shift+Tab")
  await expect(last).toBeFocused()
  await expect(last).toBeInViewport({ ratio: 0.99 })
})

test("opening autofocus respects a folder field focused before the first paint", async ({ page }) => {
  await install(page)
  await page.evaluate(() => {
    const opening = new MutationObserver(() => {
      const path = document.querySelector<HTMLInputElement>("#project-path")
      if (!path) return
      opening.disconnect()
      path.focus()
    })
    opening.observe(document.body, { childList: true, subtree: true })
  })
  const { dialog, path, projectName } = await manager(page)
  await expect(path).toBeFocused()
  await expectManagementLayout(dialog)
  await page.keyboard.insertText(projectPath)
  await expect(path).toHaveValue(projectPath)
  await expect(projectName).toHaveValue("")
})

test("recent project folders require confirmation, survive reload and respect revoked access", async ({ page }, info) => {
  const { creates, validates } = await install(page)
  const form = await manager(page)
  await form.projectName.fill(name)
  const browse = form.dialog.getByRole("button", { name: "浏览文件夹", exact: true })
  const picker = page.getByRole("dialog", { name: "浏览文件夹", exact: true })
  const pick = picker.getByRole("button", { name: "选择此文件夹" })
  const cancel = picker.getByRole("button", { name: "取消" })
  const history = picker.getByRole("region", { name: "最近选择的文件夹" })
  await browse.click()
  await picker.getByRole("button", { name, exact: true }).click()
  await expect(picker.locator("[data-host-folder-path]")).toHaveText(canonicalPath)
  await cancel.click()
  await browse.click()
  await expect(picker.locator("[data-host-folder-path]")).toHaveText(root)
  await expect(history).toHaveCount(0)
  await cancel.click()

  await form.path.fill(projectPath)
  await browse.click()
  await pick.click()
  await expect(picker).toHaveCount(0)
  await expect(form.path).toHaveValue(canonicalPath)
  await form.path.fill("")
  await browse.click()
  await expect(history.getByText(canonicalPath, { exact: true })).toBeVisible()
  await cancel.click()
  await expect(form.projectName).toHaveValue(name)

  await page.reload()
  await expect(page.getByRole("textbox", { name: "消息", exact: true })).toBeVisible()
  await manager(page)
  await form.projectName.fill("Keep this name")
  await browse.click()
  const recent = history.getByRole("button", { name: "Field Notes " + canonicalPath, exact: true })
  await expect(recent).toBeEnabled()
  await info.attach("project-folder-history", { body: await picker.screenshot(), contentType: "image/png" })
  await recent.press("Enter")
  await expect(picker.locator("[data-host-folder-path]")).toHaveText(canonicalPath)
  await cancel.click()
  await expect(form.path).toHaveValue("")
  await expect(form.projectName).toHaveValue("Keep this name")
  await browse.click()
  await recent.click()
  await expect(picker.locator("[data-host-folder-path]")).toHaveText(canonicalPath)
  await pick.click()
  await expect(picker).toHaveCount(0)
  await expect(form.path).toHaveValue(canonicalPath)
  expect(validates.at(-1)).toEqual({ path: canonicalPath, scope: "workspace" })

  await page.route("**/workspace/validate", (route) => route.fulfill({ status: 403, json: apiError("Denied") }))
  await form.path.fill("")
  await browse.click()
  await expect(history.getByRole("listitem")).toHaveCount(1)
  await recent.click()
  await expect(history.getByText("不可用")).toBeVisible()
  await expect(pick).toBeDisabled()
  await history.getByRole("button", { name: "移除 " + canonicalPath, exact: true }).click()
  await expect(history).toHaveCount(0)
  await cancel.click()
  await browse.click()
  await expect(picker.locator("[data-host-folder-path]")).toHaveText(root)
  await expect(history).toHaveCount(0)
  await cancel.click()
  await expect(form.path).toHaveValue("")
  expect(creates).toEqual([])
})

test("same-name folders remain distinct and a recent updates only the binding draft", async ({ page }) => {
  const { creates } = await install(page, { count: 1 })
  const sibling = "/other/Field Notes"
  await page.route("**/workspace/validate", (route) => route.request().postDataJSON().path === sibling
    ? route.fulfill({ json: { path: sibling, is_valid: true } })
    : route.fallback())
  const form = await manager(page)
  const browse = form.dialog.getByRole("button", { name: "浏览文件夹", exact: true })
  const picker = page.getByRole("dialog", { name: "浏览文件夹", exact: true })
  const pick = picker.getByRole("button", { name: "选择此文件夹" })
  for (const path of [canonicalPath, sibling, projectPath]) {
    await form.path.fill(path)
    await browse.click()
    await expect(picker.locator("[data-host-folder-path]")).toHaveText(path)
    await pick.click()
    await expect(picker).toHaveCount(0)
    await expect(form.path).toHaveValue(path === projectPath ? canonicalPath : path)
  }
  await form.projectName.fill("Preserved")
  await form.dialog.getByRole("button", { name: "绑定目录", exact: true }).click()
  const binding = form.dialog.locator("#project-binding-path")
  await binding.locator("..").getByRole("button", { name: "浏览文件夹" }).click()
  const history = picker.getByRole("region", { name: "最近选择的文件夹" })
  const rows = history.getByRole("listitem")
  await expect(rows).toHaveCount(2)
  await expect(rows.nth(0)).toContainText(canonicalPath)
  await expect(rows.nth(1)).toContainText(sibling)
  await page.route("**/workspace/validate", (route) => route.fulfill({ status: 404, json: apiError("Moved") }), { times: 1 })
  await history.getByTitle(canonicalPath).click()
  await expect(rows.nth(0)).toContainText("不可用")
  await history.getByTitle(sibling).click()
  await expect(picker.locator("[data-host-folder-path]")).toHaveText(sibling)
  await pick.click()
  await expect(picker).toHaveCount(0)
  await expect(binding).toHaveValue(sibling)
  await expect(form.path).toHaveValue(canonicalPath)
  await expect(form.projectName).toHaveValue("Preserved")
  expect(creates).toEqual([])
})

test("cancelling a pending folder confirmation leaves no recent selection", async ({ page }) => {
  const held = Promise.withResolvers<void>()
  const { validates } = await install(page, { beforeValidate: () => held.promise })
  const form = await manager(page)
  const browse = form.dialog.getByRole("button", { name: "浏览文件夹", exact: true })
  const picker = page.getByRole("dialog", { name: "浏览文件夹", exact: true })
  await browse.click()
  await picker.getByRole("button", { name, exact: true }).click()
  await expect(picker.locator("[data-host-folder-path]")).toHaveText(canonicalPath)
  try {
    await picker.getByRole("button", { name: "选择此文件夹" }).click()
    await expect.poll(() => validates.length).toBe(1)
    await picker.getByRole("button", { name: "取消" }).click()
    await expect(picker).toHaveCount(0)
  } finally {
    held.resolve()
  }
  await browse.click()
  await expect(picker.locator("[data-host-folder-path]")).toHaveText(root)
  await expect(picker.getByRole("region", { name: "最近选择的文件夹" })).toHaveCount(0)
  await picker.getByRole("button", { name: "取消" }).click()
  await expect(form.path).toHaveValue("")
})
