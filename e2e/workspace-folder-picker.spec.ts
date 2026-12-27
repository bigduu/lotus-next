import { sidebarAction } from "./support/managementDialogs.js"
import { expect, test, type Page } from "@playwright/test"
import type { ProjectManifest } from "../src/services/project/types.js"
import { artifactFileForSource, installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"
import { expectComposerText, revealComposerSettings } from "./support/composer.js"

type FolderRequest = { path?: string; scope?: string }
type FolderFixture = { root: string; separator: string }

const mac = { root: "/Users/fixture/Workspaces", separator: "/" }
const linux = { root: "/srv/workspaces", separator: "/" }
const windows = { root: "D:\\Workspaces", separator: "\\" }
const time = "2026-11-01T00:00:00Z"
const browseLabel = "浏览文件夹"
const selectLabel = "选择此文件夹"
const child = ({ root, separator }: FolderFixture, name: string) => root + separator + name

async function install(page: Page, fixture: FolderFixture, options: {
  legacy?: boolean
  sessionWorkspacePath?: string
  beforeBrowse?: (path: string) => Promise<void>
  beforeValidate?: (path: string) => Promise<void>
} = {}) {
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", "zh-CN")
  })
  const observation = await installArtifactRuntime(page, standaloneScenario, [], {
    sessionWorkspacePath: options.sessionWorkspacePath,
    sessionFeatures: options.legacy ? [] : ["workspace_folder_picker"],
  })
  const browses: FolderRequest[] = []
  const validations: FolderRequest[] = []
  const recents: FolderRequest[] = []
  const projects: ProjectManifest[] = []
  const sends: unknown[] = []
  const rootName = fixture.root.split(fixture.separator).at(-1)!
  const children = ["alpha", "denied", "slow"].map((name) => ({ name, path: child(fixture, name) }))
  const allowed = new Set([fixture.root, child(fixture, "alpha"), child(fixture, "slow")])

  await page.route("**/api/v1/**", async (route) => {
    const request = route.request()
    const method = request.method()
    const path = new URL(request.url()).pathname
    if (path === "/api/v1/workspace/suggestions") return route.fulfill({ json: { suggestions: [] } })
    if (path === "/api/v1/workspace/recent") {
      if (method === "POST") recents.push(request.postDataJSON())
      return route.fulfill({ json: [] })
    }
    if (path === "/api/v1/workspace/browse-folder") {
      const body = request.postDataJSON() as FolderRequest
      browses.push(body)
      const requested = body.path ?? fixture.root
      if (!allowed.has(requested)) {
        return route.fulfill({ status: 403, json: { error: { type: "api_error", message: "Folder unavailable" } } })
      }
      await options.beforeBrowse?.(requested)
      const isRoot = requested === fixture.root
      const breadcrumbs = [{ name: rootName, path: fixture.root }]
      if (!isRoot) breadcrumbs.push({ name: requested.split(fixture.separator).at(-1)!, path: requested })
      return route.fulfill({ json: {
        current_path: requested, parent_path: isRoot ? null : fixture.root,
        breadcrumbs, folders: isRoot ? children : [],
      } })
    }
    if (path === "/api/v1/workspace/validate") {
      const body = request.postDataJSON() as FolderRequest
      validations.push(body)
      const selectedPath = body.path?.endsWith(fixture.separator) ? body.path.slice(0, -1) : body.path
      if (!selectedPath || !allowed.has(selectedPath)) {
        return route.fulfill({ status: 403, json: { error: { type: "api_error", message: "Folder unavailable" } } })
      }
      await options.beforeValidate?.(selectedPath)
      return route.fulfill({ json: { path: selectedPath, is_valid: true } })
    }
    if (path === "/api/v1/projects") {
      if (method === "GET") return route.fulfill({ json: { projects } })
      const { name, project_path } = request.postDataJSON() as { name: string; project_path: string }
      const project: ProjectManifest = {
        id: "fixture-project", name, project_path, project_path_status: "configured", status: "active",
        revision: 1, resource_revision: 1, schema_version: 3, workspace_bindings: [],
        workspace_count: 1, created_at: time, updated_at: time,
      }
      projects.push(project)
      return route.fulfill({ status: 201, json: project })
    }
    if (method === "POST" && path === "/api/v1/chat") {
      sends.push(request.postDataJSON())
      return route.fulfill({ json: { session_id: "all-surface-session", status: "started" } })
    }
    return route.fallback()
  })
  await page.goto(standaloneScenario.entryUrl)
  await expect(page.getByRole("textbox", { name: "消息", exact: true })).toBeVisible()
  return { browses, validations, recents, projects, sends, observation }
}

async function openDraftPicker(page: Page) {
  await sidebarAction(page, "新建会话")
  await revealComposerSettings(page)
  await page.locator('button[title="默认工作目录"]').click()
  return page.getByRole("dialog", { name: "选择工作目录", exact: true })
}

async function browse(page: Page, root: string) {
  await page.getByRole("button", { name: browseLabel, exact: true }).click()
  const dialog = page.getByRole("dialog", { name: browseLabel, exact: true })
  await expect(dialog.locator("[data-host-folder-path]")).toHaveText(root)
  return dialog
}

test("closing the picker while its code loads leaves the Host untouched", async ({ page }) => {
  const asset = await artifactFileForSource("src/solid/workspace/HostFolderBrowser.tsx")
  const state = await install(page, linux)
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  await page.route("**/" + asset, async route => {
    await pending
    await route.fallback()
  })
  await openDraftPicker(page)
  await page.getByRole("button", { name: browseLabel, exact: true }).click()
  const dialog = page.getByRole("dialog", { name: browseLabel, exact: true })
  const loaded = page.waitForResponse("**/" + asset)
  try {
    await expect(dialog.getByRole("status")).toBeVisible()
    await dialog.getByRole("button", { name: "关闭", exact: true }).click()
    await expect(dialog).toBeHidden()
  } finally {
    release()
  }
  await (await loaded).finished()
  expect(state.browses).toEqual([])
  await browse(page, linux.root)
  expect(state.browses).toHaveLength(1)
})

test("loads the folder picker on demand and retries a failed chunk without reloading", async ({ page }, info) => {
  const [original, alternate] = await Promise.all([
    artifactFileForSource("src/solid/workspace/HostFolderBrowser.tsx"),
    artifactFileForSource("src/solid/workspace/HostFolderBrowser.tsx?folder-retry"),
  ])
  expect(original).not.toBe(alternate)
  const requests: string[] = []
  let navigations = 0
  page.on("framenavigated", frame => { if (frame === page.mainFrame()) navigations++ })
  page.on("request", (request) => {
    const file = new URL(request.url()).pathname.slice(1)
    if (file === original || file === alternate) requests.push(file)
  })
  const state = await install(page, linux)
  await page.route("**/" + original, route => route.abort("failed"))
  await openDraftPicker(page)
  expect(requests).toEqual([])
  await page.getByRole("button", { name: browseLabel, exact: true }).click()
  const dialog = page.getByRole("dialog", { name: browseLabel, exact: true })
  await expect(dialog.getByRole("alert")).toHaveText("文件夹选择器加载失败。")
  expect(requests).toEqual([original])
  expect(state.browses).toEqual([])
  await info.attach("folder-picker-retry", { body: await dialog.screenshot(), contentType: "image/png" })
  await dialog.getByRole("button", { name: "重试", exact: true }).click()
  await expect(dialog.locator("[data-host-folder-path]")).toHaveText(linux.root)
  expect(requests).toEqual([original, alternate])
  expect(navigations).toBe(1)
  expect(state.browses).toHaveLength(1)
})

for (const [host, fixture] of [["macOS", mac], ["Linux", linux], ["Windows", windows]] as const) {
  test("navigates the " + host + " Host from an empty draft picker and applies the path only on confirmation", async ({ page }) => {
    const state = await install(page, fixture)
    const picker = await openDraftPicker(page)
    await expect(picker.getByText("暂无", { exact: true })).toBeVisible()
    await expect(picker.getByRole("textbox", { name: "工作目录路径" })).toHaveValue("")
    expect(state.browses).toEqual([])

    const dialog = await browse(page, fixture.root)
    await expect(dialog.getByText("Bamboo Host · " + new URL(standaloneScenario.origin).host)).toBeVisible()
    await expect(dialog.getByRole("button", { name: "上级目录", exact: true })).toBeDisabled()
    expect(state.browses).toEqual([{ scope: "workspace" }])

    const folder = child(fixture, "alpha")
    await dialog.getByRole("button", { name: "alpha", exact: true }).click()
    await expect(dialog.locator("[data-host-folder-path]")).toHaveText(folder)
    await expect(dialog.getByText("没有子文件夹")).toBeVisible()
    const breadcrumbs = dialog.getByRole("navigation", { name: "目录层级" })
    const current = breadcrumbs.locator('[aria-current="location"]')
    await expect(current).toHaveText("alpha")
    await expect(current).toHaveCSS("transition-duration", "0.14s, 0.22s")
    await breadcrumbs.getByRole("button", { name: fixture.root.split(fixture.separator).at(-1)! }).click()
    await expect(dialog.locator("[data-host-folder-path]")).toHaveText(fixture.root)
    await dialog.getByRole("button", { name: "alpha", exact: true }).click()
    await dialog.getByRole("button", { name: "上级目录", exact: true }).click()
    await expect(dialog.locator("[data-host-folder-path]")).toHaveText(fixture.root)
    await dialog.getByRole("button", { name: "alpha", exact: true }).click()
    await expect(dialog.locator("[data-host-folder-path]")).toHaveText(folder)
    expect(state.validations).toEqual([])
    expect(state.recents).toEqual([])
    expect(state.sends).toEqual([])
    await dialog.getByRole("button", { name: selectLabel, exact: true }).click()
    await expect(picker).toHaveCount(0)
    await expect.poll(() => state.recents).toEqual([{ path: folder }])
    expect(state.validations).toEqual([{ path: folder, scope: "workspace" }])

    if (host === "Windows") {
      await page.getByRole("textbox", { name: "消息", exact: true }).fill("New draft on the Windows Host")
      await page.getByRole("button", { name: "发送消息", exact: true }).click()
      await expect.poll(() => state.sends).toMatchObject([{ workspace_path: folder }])
    }
  })
}

test("shows a browse rejection and ignores earlier browse and selection responses after cancellation", async ({ page }) => {
  const delay = Promise.withResolvers<void>()
  const released = Promise.withResolvers<void>()
  const validation = Promise.withResolvers<void>()
  const validationReleased = Promise.withResolvers<void>()
  const slow = child(linux, "slow")
  const state = await install(page, linux, { beforeBrowse: async (path) => {
    if (path === slow) {
      await delay.promise
      released.resolve()
    }
  }, beforeValidate: async (path) => {
    if (path === slow) {
      await validation.promise
      validationReleased.resolve()
    }
  } })
  try {
    await openDraftPicker(page)
    const dialog = await browse(page, linux.root)
    await dialog.getByRole("button", { name: "denied", exact: true }).click()
    await expect(dialog.getByRole("alert")).toHaveText("请选择 Bamboo Host 允许访问的目录。")
    await expect(dialog.getByRole("button", { name: selectLabel, exact: true })).toBeDisabled()
    await dialog.getByRole("button", { name: "重试", exact: true }).click()
    await expect.poll(() => state.browses.filter(({ path }) => path === child(linux, "denied"))).toHaveLength(2)
    await dialog.getByRole("button", { name: "起始目录", exact: true }).click()
    await dialog.getByRole("button", { name: "slow", exact: true }).click()
    await expect(dialog.getByRole("status")).toBeVisible()
    await expect.poll(() => state.browses.at(-1)?.path).toBe(slow)
    await dialog.getByRole("button", { name: "取消", exact: true }).click()
    await expect(dialog).toHaveCount(0)
    expect(state.recents).toEqual([])

    const reopened = await browse(page, linux.root)
    delay.resolve()
    await released.promise
    await reopened.getByRole("button", { name: "slow", exact: true }).click()
    await expect(reopened.locator("[data-host-folder-path]")).toHaveText(slow)
    await reopened.getByRole("button", { name: selectLabel, exact: true }).click()
    await expect.poll(() => state.validations.at(-1)?.path).toBe(slow)
    await reopened.getByRole("button", { name: "取消", exact: true }).click()
    expect(state.recents).toEqual([])

    await browse(page, linux.root)
    await reopened.getByRole("button", { name: "alpha", exact: true }).click()
    await expect(reopened.locator("[data-host-folder-path]")).toHaveText(child(linux, "alpha"))
    await reopened.getByRole("button", { name: selectLabel, exact: true }).click()
    await expect.poll(() => state.recents).toEqual([{ path: child(linux, "alpha") }])
    validation.resolve()
    await validationReleased.promise
    await expect(reopened).toHaveCount(0)
    expect(state.recents).toEqual([{ path: child(linux, "alpha") }])
    expect(state.validations).toEqual([
      { path: slow, scope: "workspace" }, { path: child(linux, "alpha"), scope: "workspace" },
    ])
  } finally {
    delay.resolve()
    validation.resolve()
  }
})

test("keeps a locked session directory when selecting from the session header", async ({ page }) => {
  const locked = child(mac, "previous-session")
  const state = await install(page, mac, { sessionWorkspacePath: locked })
  await sidebarAction(page, "新建会话")
  await sidebarAction(page, "All-surface acceptance")
  const editor = page.getByRole("textbox", { name: "消息", exact: true })
  await editor.fill("Draft before browsing")
  const header = page.getByRole("banner")
  const open = header.getByRole("button", { name: "选择工作目录", exact: true })
  if (page.viewportSize()!.width < 512) {
    await header.getByRole("button", { name: "更多", exact: true }).click()
    await page.getByRole("menuitem", { name: "选择工作目录", exact: true }).click()
  } else {
    await expect(open).toHaveAttribute("title", locked)
    await open.click()
  }
  await expect(page.getByText(/当前会话已锁定/)).toBeVisible()
  const dialog = await browse(page, mac.root)
  await dialog.getByRole("button", { name: "alpha", exact: true }).click()
  await dialog.getByRole("button", { name: "用于新会话", exact: true }).click()
  await expect.poll(() => state.recents).toEqual([{ path: child(mac, "alpha") }])
  await expect(editor).toBeVisible()
  await expectComposerText(editor, "Draft before browsing")
  if (page.viewportSize()!.width >= 512) await expect(open).toHaveAttribute("title", locked)
  expect(state.sends).toEqual([])
  expect(state.observation.httpRequests.filter(({ method, url }) =>
    method === "PATCH" && url.endsWith("/sessions/all-surface-session"))).toEqual([])
  await sidebarAction(page, "新建会话")
  await revealComposerSettings(page)
  await expect(page.getByRole("button", { name: "alpha", exact: true })).toHaveAttribute("title", child(mac, "alpha"))
})

test("applies a folder picked from the Inspector after switching sessions", async ({ page }) => {
  test.skip(page.viewportSize()!.width < 1_000, "The desktop case exercises the Inspector entry.")
  const state = await install(page, mac, { sessionWorkspacePath: child(mac, "previous-session") })
  await sidebarAction(page, "新建会话")
  await sidebarAction(page, "All-surface acceptance")
  await page.getByRole("button", { name: "打开侧边面板", exact: true }).click()
  const workbench = page.locator("#right-workbench")
  await workbench.getByRole("button", { name: /检查器.*查看当前会话/ }).click()
  await workbench.getByRole("button", { name: "更改", exact: true }).click()
  const dialog = await browse(page, mac.root)
  await dialog.getByRole("button", { name: "alpha", exact: true }).click()
  await dialog.getByRole("button", { name: "用于新会话", exact: true }).click()
  await expect.poll(() => state.recents).toEqual([{ path: child(mac, "alpha") }])
})

test("the project form preserves the draft on cancel and creates with a confirmed Host folder", async ({ page }) => {
  const state = await install(page, linux)
  await sidebarAction(page, "管理项目")
  const manager = page.getByRole("dialog", { name: "管理项目", exact: true })
  const name = manager.getByRole("textbox", { name: "名称", exact: true })
  const path = manager.getByRole("textbox", { name: "主目录（绝对路径）", exact: true })
  const chosen = child(linux, "alpha")
  await name.fill("Host project")
  await path.fill(linux.root)
  const dialog = await browse(page, linux.root)
  await dialog.getByRole("button", { name: "alpha", exact: true }).click()
  await dialog.getByRole("button", { name: "取消", exact: true }).click()
  await expect(name).toHaveValue("Host project")
  await expect(path).toHaveValue(linux.root)
  expect(state.validations).toEqual([])
  expect(state.projects).toEqual([])

  const reopened = await browse(page, linux.root)
  await reopened.getByRole("button", { name: "alpha", exact: true }).click()
  await reopened.getByRole("button", { name: selectLabel, exact: true }).click()
  await expect(path).toHaveValue(chosen)
  expect(state.projects).toEqual([])
  await manager.getByRole("button", { name: "创建", exact: true }).click()
  await expect.poll(() => state.projects).toMatchObject([{ name: "Host project", project_path: chosen }])
  expect(state.validations).toEqual([{ path: chosen, scope: "workspace" }, { path: chosen, scope: "workspace" }])
})

test("keeps the typed-path shortcut on a Host without scoped browsing", async ({ page }) => {
  const state = await install(page, mac, { legacy: true })
  const picker = await openDraftPicker(page)
  await expect(picker.getByRole("button", { name: browseLabel, exact: true })).toHaveCount(0)
  const path = picker.getByRole("textbox", { name: "工作目录路径", exact: true })
  await path.fill(child(mac, "al"))
  await picker.getByRole("button", { name: /^alpha/ }).click()
  await expect(path).toHaveValue(child(mac, "alpha") + mac.separator)
  await path.press("Enter")
  await expect(picker).toHaveCount(0)
  await expect.poll(() => state.recents).toEqual([{ path: child(mac, "alpha") }])
  expect(state.validations).toEqual([{ path: child(mac, "alpha") + mac.separator }])
  expect(state.browses[0]).toEqual({ path: mac.root })
})

for (const shared of [false, true]) {
  test(`keeps the unassigned draft after a ${shared ? "shared" : "legacy"} Project conflict until explicit selection`, async ({ page }) => {
    const state = await install(page, linux)
    const folder = child(linux, "alpha")
    const ids = shared ? ["alpha", "beta"] : ["alpha"]
    for (const id of ids) {
      state.projects.push({
        id, name: "Team " + id, project_path: id === "beta" ? "/beta" : folder, status: "active", project_path_status: "configured",
        schema_version: 3, revision: 1, resource_revision: 1, workspace_count: id === "beta" ? 2 : 1,
        workspace_bindings: id === "beta" ? [{ path: folder }] : [],
        created_at: time, updated_at: time,
      })
      await page.route("**/api/v1/projects/" + id, route => route.fulfill({ json: state.projects.find(p => p.id === id) }))
    }
    await page.addInitScript(() => localStorage.setItem("lotus_active_project_v1", JSON.stringify({ projectId: "alpha" })))
    const requests: Record<string, unknown>[] = []
    await page.route("**/api/v1/chat", route => {
      const body = route.request().postDataJSON()
      requests.push(body)
      if (body.project_id) return route.fulfill({ json: { session_id: "all-surface-session", status: "started" } })
      return route.fulfill({ status: 409, json: {
        error: { type: "api_error", code: "project_workspace_conflict" }, workspace: folder,
        session_project_id: "unassigned", ...(shared ? { candidate_project_ids: ids } : { owner_project_id: "alpha" }),
      } })
    })
    await page.reload()
    await expect(page.getByRole("textbox", { name: "消息", exact: true })).toBeVisible()
    await sidebarAction(page, "新建会话")
    await revealComposerSettings(page)
    const project = page.getByRole("button", { name: /^选择项目(?: · .+)?$/ })
    await project.click()
    await page.getByRole("option", { name: "不指定项目", exact: true }).click()
    await page.locator('button[title="默认工作目录"]').click()
    const browser = await browse(page, linux.root)
    await browser.getByRole("button", { name: "alpha", exact: true }).click()
    await browser.getByRole("button", { name: selectLabel, exact: true }).click()
    await expect(browser).toHaveCount(0)
    const editor = page.getByRole("textbox", { name: "消息", exact: true })
    const send = page.getByRole("button", { name: "发送消息", exact: true })
    const message = "Keep this unassigned draft"
    await editor.fill(message)
    await send.click()
    await expect(page.getByRole("alert").filter({ hasText: "请选择" })).toContainText("Team alpha", { timeout: 4000 })
    expect(requests).toEqual([expect.objectContaining({ workspace_path: folder, message })])
    expect(requests[0]).not.toHaveProperty("project_id")
    await expectComposerText(editor, message)
    await revealComposerSettings(page)
    await expect(project).toHaveText("不指定项目")
    await project.click()
    if (shared) {
      await page.getByRole("option").filter({ hasText: "Team alpha" }).click()
      await project.click()
    }
    const chosen = shared ? "beta" : "alpha"
    await page.getByRole("option").filter({ hasText: "Team " + chosen }).click()
    if (await page.getByRole("dialog", { name: "更多", exact: true }).isVisible()) await page.keyboard.press("Escape")
    await expectComposerText(editor, message)
    await expect(page.getByRole("alert").filter({ hasText: "请选择" })).toHaveCount(0, { timeout: 2000 })
    expect(requests).toHaveLength(1)
    await send.click()
    await expect.poll(() => requests.length).toBe(2)
    expect(requests[1]).toMatchObject({ workspace_path: folder, message, project_id: chosen })
    expect(state.observation.pageErrors).toEqual([])
  })
}
