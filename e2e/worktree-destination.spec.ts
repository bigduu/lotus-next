import { expectManagementLayout, expectTargetInDialog, sidebarAction } from "./support/managementDialogs.js"
import { expect, test, type Page } from "@playwright/test"
import type { ProjectManifest } from "../src/services/project/types.js"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"
import { expectComposerText, revealComposerSettings } from "./support/composer.js"

const globalRoot = "/data/defaults/global"
const projectRoot = "/data/defaults/project"
const foldersRoot = "/data/destinations"
const customRoot = foldersRoot + "/one-off"
const rejectedRoot = foldersRoot + "/unavailable"
const checkoutName = "release-review"
const branchName = "feature/release-review"
const source = "/repo/tools"
const time = "2026-11-01T00:00:00Z"
const folderNames: Record<string, string[]> = {
  [foldersRoot]: ["one-off", "unavailable"],
  [customRoot]: [],
  [rejectedRoot]: [],
  [globalRoot]: [],
  [projectRoot]: [],
}
const checkout = { repository: source, root: customRoot, name: checkoutName, branch: branchName }
const expectedPath = customRoot + "/" + checkoutName
const browseName = (label: string) => "浏览目录 · " + label

async function install(page: Page, withDefaults: boolean, locale = "zh-CN", count = 0, automaticSources?: string[]) {
  await page.addInitScript((locale) => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", locale)
  }, locale)
  const observation = await installArtifactRuntime(page, standaloneScenario, [], { sessionFeatures: ["worktree_root_validation"] })
  const projects = new Map<string, ProjectManifest>(["Atlas", "Boreal"].map((name, index) => {
    const id = "project-" + (index + 1)
    return [id, {
      id, name, status: "active", revision: 1, resource_revision: 1, schema_version: 3,
      new_chat_worktree: Boolean(automaticSources),
      project_path: "/repo/core", project_path_status: "configured", workspace_bindings: [],
      workspace_count: 1, created_at: time, updated_at: time,
    }]
  }))
  const preferences: { default_root: string | null; project_roots: Record<string, string> } = {
    default_root: withDefaults ? globalRoot : null,
    project_roots: withDefaults ? { "project-2": projectRoot } : {},
  }
  const preferenceWrites: unknown[] = []
  const creates: unknown[] = []
  const bindings: unknown[] = []
  const chats: unknown[] = []
  const order: string[] = []
  const validations: string[] = []

  await page.route("**/api/v1/**", (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    const method = request.method()
    if (path === "/api/v1/projects") return route.fulfill({ json: { projects: [...projects.values()] } })
    if (path === "/api/v1/worktrees/preferences") {
      if (method === "PUT") {
        const { root, project_id } = request.postDataJSON() as { root: string | null; project_id?: string }
        preferenceWrites.push(request.postDataJSON())
        if (project_id && root) preferences.project_roots[project_id] = root
        else if (project_id) delete preferences.project_roots[project_id]
        else preferences.default_root = root
      }
      return route.fulfill({ json: preferences })
    }
    if (path === "/api/v1/workspace/browse-folder") {
      const requested = (request.postDataJSON() as { path?: string }).path ?? foldersRoot
      return route.fulfill({ json: { current_path: requested, parent_path: requested === foldersRoot ? null : foldersRoot,
        folders: folderNames[requested]!.map((name) => ({ name, path: requested + "/" + name })),
      } })
    }
    if (path === "/api/v1/worktrees/validate-root") {
      const { root } = request.postDataJSON() as { root: string }
      validations.push(root)
      return root === rejectedRoot
        ? route.fulfill({ status: 400, json: { error: { type: "api_error", message: "Worktree root cannot be used" } } })
        : route.fulfill({ json: { path: root } })
    }
    if (path === "/api/v1/chat" && method === "POST") {
      chats.push(request.postDataJSON())
      order.push("chat")
      return route.fulfill({ json: { session_id: "all-surface-session", status: "started" } })
    }
    const match = /^\/api\/v1\/projects\/(project-\d+)(?:\/(worktrees|workspaces))?$/.exec(path)
    if (!match) return route.fallback()
    const id = match[1]!
    const project = projects.get(id)!
    if (!match[2]) return route.fulfill({ json: project, headers: { ETag: '"' + project.revision + '"' } })
    if (match[2] === "workspaces") {
      const binding = request.postDataJSON() as { path: string }
      bindings.push(binding)
      order.push("bind")
      const saved = { ...project, revision: project.revision + 1, workspace_count: 2, workspace_bindings: [binding] }
      projects.set(id, saved)
      return route.fulfill({ json: saved })
    }
    if (method === "POST") {
      const body = request.postDataJSON() as typeof checkout
      creates.push(body)
      order.push("create")
      return route.fulfill({ status: 201, json: { path: body.root + "/" + body.name } })
    }
    const override = id === "project-2" ? preferences.project_roots["project-2"] : undefined
    return route.fulfill({ json: {
      project_id: id,
      default_root: override ?? preferences.default_root,
      default_root_source: override ? "project" : preferences.default_root ? "global" : null,
      repositories: (automaticSources ?? ["/repo/core", source, ...Array.from({ length: count }, (_, i) => "/repo/" + "tools/".repeat(40) + i)]).map((path) => ({ path, error: null, worktrees: [] })),
    } })
  })
  await page.goto(standaloneScenario.entryUrl)
  await expect(page.getByRole("textbox", { name: locale === "en-US" ? "Messages" : "消息", exact: true })).toBeVisible()
  return { observation, preferenceWrites, creates, bindings, chats, order, validations }
}

async function browse(page: Page, field: string) {
  const name = browseName(field)
  await page.getByRole("button", { name, exact: true }).click()
  const dialog = page.getByRole("dialog", { name, exact: true })
  await expect(dialog.locator("[data-host-folder-path]")).not.toBeEmpty()
  return dialog
}

async function pickCustomFolder(page: Page, field: string) {
  const dialog = await browse(page, field)
  await dialog.getByRole("button", { name: "主目录", exact: true }).click()
  await dialog.getByRole("button", { name: "one-off", exact: true }).click()
  await expect(dialog.locator("[data-host-folder-path]")).toHaveText(customRoot)
  await dialog.getByRole("button", { name: "使用此目录", exact: true }).click()
  await expect(dialog).toHaveCount(0)
}

async function chooseSource(page: Page, label: string) {
  const selector = page.getByRole("button", { name: label, exact: true })
  await selector.click()
  await page.getByRole("combobox", { name: "搜索源仓库" }).fill("tools")
  await page.getByRole("listbox", { name: label, exact: true }).getByText(source, { exact: true }).click()
  await expect(selector).toHaveAttribute("title", source)
}

test("uses saved destination scopes and a browsed one-off root in Worktree Manager", async ({ page }) => {
  const state = await install(page, true)
  const label = "本次创建的根目录"
  await sidebarAction(page, "Worktree 管理")
  const manager = page.getByRole("dialog", { name: "Worktree 管理", exact: true })
  const root = manager.getByRole("textbox", { name: label, exact: true })
  const preview = manager.locator("[data-worktree-target]")
  await expect(root).toHaveValue(globalRoot)
  await expect(manager.getByText("全局默认目录 · " + globalRoot, { exact: true })).toBeVisible()

  await pickCustomFolder(page, "全局 worktree 根目录")
  await expect(manager.getByRole("textbox", { name: "全局 worktree 根目录", exact: true })).toHaveValue(customRoot)
  await pickCustomFolder(page, "项目 worktree 根目录")
  await expect(manager.getByRole("textbox", { name: "项目 worktree 根目录", exact: true })).toHaveValue(customRoot)
  await expect(root).toHaveValue(globalRoot)
  expect(state.preferenceWrites).toEqual([])
  expect(state.creates).toEqual([])

  await manager.getByRole("button", { name: "项目", exact: true }).click()
  await manager.getByRole("option", { name: /Boreal/ }).click()
  await expect(root).toHaveValue(projectRoot)
  await expect(manager.getByText("项目默认目录 · " + projectRoot, { exact: true })).toBeVisible()
  await manager.getByRole("textbox", { name: "目录名", exact: true }).fill(checkoutName)
  await manager.getByRole("textbox", { name: "从当前 HEAD 创建新分支", exact: true }).fill(branchName)

  const cancelled = await browse(page, label)
  await cancelled.getByRole("button", { name: "主目录", exact: true }).click()
  await cancelled.getByRole("button", { name: "one-off", exact: true }).click()
  await cancelled.getByRole("button", { name: "取消", exact: true }).click()
  await expect(manager).toBeVisible()
  await expect(root).toHaveValue(projectRoot)
  expect(state.validations).toEqual([customRoot, customRoot])
  expect(state.preferenceWrites).toEqual([])
  expect(state.creates).toEqual([])

  await pickCustomFolder(page, label)
  await expect(preview).toHaveText(expectedPath)
  await expect(manager.getByText("仅本次检出", { exact: true })).toBeVisible()
  await manager.getByRole("button", { name: "使用默认目录", exact: true }).click()
  await expect(preview).toHaveText(projectRoot + "/" + checkoutName)
  await pickCustomFolder(page, label)
  await chooseSource(page, "源仓库")
  await expect(preview).toHaveText(expectedPath)
  await manager.getByRole("button", { name: "创建 worktree", exact: true }).click()
  await expect.poll(() => state.creates).toEqual([checkout])
  expect(state.preferenceWrites).toEqual([])
  expect(state.observation.pageErrors).toEqual([])
})

async function selectDraftProject(page: Page, project: RegExp) {
  await revealComposerSettings(page)
  await page.getByRole("button", { name: /^选择项目(?: · .+)?$/ }).click()
  await page.getByRole("option", { name: project }).click()
  if (await page.getByRole("dialog", { name: "更多", exact: true }).isVisible()) await page.keyboard.press("Escape")
  return page.locator("[data-new-chat-worktree-control]")
}

async function openChatWorktree(page: Page, project: RegExp) {
  const workspace = await selectDraftProject(page, project)
  await workspace.getByRole("button", { name: "新建 worktree", exact: true }).click()
  return workspace
}

async function closeChatWorktree(page: Page) {
  await page.keyboard.press("Escape")
  if (await page.getByRole("dialog", { name: "更多", exact: true }).isVisible()) await page.keyboard.press("Escape")
}

test("labels inherited and Project default destinations in new chat", async ({ page }) => {
  const state = await install(page, true)
  await sidebarAction(page, "新建会话")
  for (const [project, origin, path] of [
    [/Atlas/, "全局默认目录", globalRoot],
    [/Boreal/, "项目默认目录", projectRoot],
  ] as const) {
    const workspace = await openChatWorktree(page, project)
    await expect(workspace.getByRole("textbox", { name: "目标根目录", exact: true })).toHaveValue(path)
    await expect(workspace.getByText(origin + " · " + path, { exact: true })).toBeVisible()
    await closeChatWorktree(page)
  }
  expect(state.validations).toEqual([])
  expect(state.preferenceWrites).toEqual([])
  expect(state.order).toEqual([])
})

async function saveGlobalRoot(page: Page, state: Awaited<ReturnType<typeof install>>, next: string | null) {
  await sidebarAction(page, "Worktree 管理")
  const manager = page.getByRole("dialog", { name: "Worktree 管理", exact: true })
  const save = manager.getByRole("button", { name: "保存", exact: true }).first()
  await manager.getByRole("textbox", { name: "全局 worktree 根目录", exact: true }).fill(next ?? "")
  await save.click()
  await expect.poll(() => state.preferenceWrites).toEqual([{ root: next }])
  await expect(save).toBeEnabled()
  await page.keyboard.press("Escape")
  await expect(manager).toHaveCount(0)
}

for (const action of ["source", "explicit", "restore", "clear", "branch", "manual"] as const) {
  test(`draft destination follows saved changes independently of other edits (${action})`, async ({ page }, info) => {
    const repository = action === "manual" ? "/repo/core" : "/teamB/repo"
    const manual = action === "manual"
    const state = await install(page, true, "zh-CN", 0, manual ? undefined : ["/teamA/repo", repository])
    await sidebarAction(page, "新建会话")
    const workspace = manual ? await openChatWorktree(page, /Atlas/) : await selectDraftProject(page, /Atlas/)
    const picker = workspace.getByRole("button", { name: "来源检出目录", exact: true })
    if (!manual) {
      await picker.click()
      await page.getByRole("listbox", { name: "来源检出目录" }).getByText(repository, { exact: true }).click()
    }
    const root = workspace.getByLabel("目标根目录", { exact: true })
    await expect(root).toHaveValue(globalRoot)
    if (action === "explicit" || action === "restore") {
      await root.fill(customRoot)
      await root.fill(globalRoot)
      const restore = workspace.getByRole("button", { name: "使用默认目录", exact: true })
      await expect(restore).toBeVisible()
      if (action === "restore") await restore.click()
    }
    if (action === "branch") {
      await workspace.getByLabel("文件夹名称", { exact: true }).fill(checkoutName)
      await workspace.getByLabel("新分支", { exact: true }).fill(branchName)
    }
    const editor = page.getByRole("textbox", { name: "消息", exact: true })
    await editor.fill("Use team B")
    const next = action === "clear" ? null : "/data/updated-global"
    await saveGlobalRoot(page, state, next)
    await expect(picker).toHaveAttribute("title", repository)
    await expectComposerText(editor, "Use team B")
    const expected = action === "explicit" ? globalRoot : next
    await expect(root).toHaveValue(expected ?? "")
    expect(state.order).toEqual([])
    const send = page.getByRole("button", { name: "发送消息", exact: true })
    if (!expected) {
      await send.click()
      await expect(root).toBeFocused()
      await expect(root).toHaveAttribute("aria-invalid", "true")
      await expectComposerText(editor, "Use team B")
      expect(state.order).toEqual([])
      return
    }
    const name = await workspace.getByLabel("文件夹名称", { exact: true }).inputValue()
    const path = expected + "/" + name
    await expect(workspace.locator("[data-worktree-target]")).toHaveText(path)
    if (action === "source") await info.attach("Inherited worktree destination", {
      body: await page.screenshot({ scale: "css", animations: "disabled" }), contentType: "image/png",
    })
    await send.click()
    await expect.poll(() => state.order).toEqual(["create", "bind", "chat"])
    expect(state.creates).toEqual([expect.objectContaining({ root: expected, repository, name })])
    if (action === "branch") expect(state.creates[0]).toMatchObject({ name: checkoutName, branch: branchName })
    expect(state.bindings).toEqual([{ path }])
    expect(state.chats).toEqual([expect.objectContaining({ message: "Use team B", workspace_path: path })])
    expect(state.observation.pageErrors).toEqual([])
  })
}

for (const explicit of [false, true]) {
  test(`refreshes the saved destination on an open Project draft (explicit=${explicit})`, async ({ page }) => {
    const state = await install(page, true)
    await sidebarAction(page, "新建会话")
    const workspace = await openChatWorktree(page, /Atlas/)
    const root = workspace.getByRole("textbox", { name: "目标根目录", exact: true })
    await expect(root).toHaveValue(globalRoot)
    if (explicit) await root.fill(customRoot)
    else await workspace.getByRole("button", { name: "当前工作区", exact: true }).click()
    const editor = page.getByRole("textbox", { name: "消息", exact: true })
    await editor.fill("Preserve my destination")
    const next = "/data/updated-global"
    await saveGlobalRoot(page, state, next)

    if (!explicit) await workspace.getByRole("button", { name: "新建 worktree", exact: true }).click()
    const expected = explicit ? customRoot : next
    await expect(root).toHaveValue(expected)
    await expect(workspace.getByText("全局默认目录 · " + next, { exact: true })).toBeVisible()
    await expectComposerText(editor, "Preserve my destination")
    expect(state.order).toEqual([])
    await page.getByRole("button", { name: "发送消息", exact: true }).click()
    await expect.poll(() => state.order).toEqual(["create", "bind", "chat"])
    expect(state.creates).toEqual([expect.objectContaining({ root: expected })])
    expect(state.observation.pageErrors).toEqual([])
  })
}

test("browses a new chat destination without a default and creates only on first send", async ({ page }) => {
  const state = await install(page, false)
  await sidebarAction(page, "新建会话")
  const editor = page.getByRole("textbox", { name: "消息", exact: true })
  await expect(page.getByRole("heading", { name: "今天想做什么？", exact: true })).toBeVisible()
  await editor.fill("Draft with a selected Worktree destination")
  const workspace = await openChatWorktree(page, /Atlas/)
  const root = workspace.getByRole("textbox", { name: "目标根目录", exact: true })
  await expect(root).toHaveValue("")
  await expect(workspace.getByText("未设置默认目录", { exact: true })).toBeVisible()

  await expect(root).toHaveAttribute("placeholder", "选择文件夹")
  await closeChatWorktree(page)
  await page.getByRole("button", { name: "发送消息", exact: true }).click()
  await expect(root).toBeFocused()
  await closeChatWorktree(page)
  await editor.press("Enter")
  await expect(root).toBeFocused()
  await expect(root).toHaveAttribute("aria-invalid", "true")
  await expect(root).toHaveAccessibleDescription("请选择本次检出的目标根目录。")
  await expectComposerText(editor, "Draft with a selected Worktree destination")
  expect(state.order).toEqual([])

  const chooser = await browse(page, "目标根目录")
  const bounds = await chooser.boundingBox()
  expect(bounds!.x).toBeGreaterThanOrEqual(0)
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(page.viewportSize()!.width + 1)
  await chooser.getByRole("button", { name: "unavailable", exact: true }).click()
  await chooser.getByRole("button", { name: "使用此目录", exact: true }).click()
  await expect(chooser.getByRole("alert")).toContainText("Worktree root cannot be used")
  await expect(root).toHaveValue("")
  expect(state.creates).toEqual([])
  expect(state.preferenceWrites).toEqual([])

  await chooser.getByRole("button", { name: "上级目录", exact: true }).click()
  await chooser.getByRole("button", { name: "one-off", exact: true }).click()
  await chooser.getByRole("button", { name: "使用此目录", exact: true }).click()
  await expect(chooser).toHaveCount(0)
  await expect(workspace).toBeVisible()
  await expect(root).toHaveValue(customRoot)
  await expect(root).not.toHaveAttribute("aria-invalid", "true")
  await expect(workspace.getByText("请选择本次检出的目标根目录。")).toHaveCount(0)
  await expect(workspace.getByText("未设置默认目录", { exact: true })).toBeVisible()
  await workspace.getByRole("textbox", { name: "文件夹名称", exact: true }).fill(checkoutName)
  await workspace.getByRole("textbox", { name: "新分支", exact: true }).fill(branchName)
  await chooseSource(page, "来源检出目录")
  await expect(workspace.locator("[data-worktree-target]")).toHaveText(expectedPath)
  const cancelled = await browse(page, "目标根目录")
  await page.keyboard.press("Escape")
  await expect(cancelled).toHaveCount(0)
  await expect(workspace).toBeVisible()
  await expect(root).toHaveValue(customRoot)
  expect(state.order).toEqual([])
  expect(state.validations).toEqual([rejectedRoot, customRoot])

  await closeChatWorktree(page)
  await expectComposerText(editor, "Draft with a selected Worktree destination")
  await page.getByRole("button", { name: "发送消息", exact: true }).click()
  await expect.poll(() => state.order).toEqual(["create", "bind", "chat"])
  expect(state.creates).toEqual([checkout])
  expect(state.bindings).toEqual([{ path: expectedPath }])
  expect(state.chats).toEqual([expect.objectContaining({ project_id: "project-1", workspace_path: expectedPath })])
  expect(state.preferenceWrites).toEqual([])
  expect(state.observation.pageErrors).toEqual([])
})

async function prepareCheckout(page: Page) {
  const state = await install(page, true)
  await sidebarAction(page, "Worktree 管理")
  const manager = page.getByRole("dialog", { name: "Worktree 管理", exact: true })
  await manager.getByRole("button", { name: "项目", exact: true }).click()
  await manager.getByRole("option", { name: /Boreal/ }).click()
  const checkoutRoot = manager.getByRole("textbox", { name: "本次创建的根目录", exact: true })
  const useDefault = manager.getByRole("button", { name: "使用默认目录", exact: true })
  await expect(checkoutRoot).toHaveValue(projectRoot)
  await manager.getByRole("textbox", { name: "目录名", exact: true }).fill(checkoutName)
  await manager.getByRole("textbox", { name: "从当前 HEAD 创建新分支", exact: true }).fill(branchName)
  await pickCustomFolder(page, "本次创建的根目录")
  await chooseSource(page, "源仓库")

  async function saveDefault(scope: "global" | "project", root: string | null) {
    const field = scope === "global" ? "全局 worktree 根目录" : "项目 worktree 根目录"
    const save = manager.getByRole("button", { name: "保存", exact: true }).nth(scope === "global" ? 0 : 1)
    const expected = [...state.preferenceWrites, scope === "global" ? { root } : { root, project_id: "project-2" }]
    await manager.getByRole("textbox", { name: field, exact: true }).fill(root ?? "")
    await save.click()
    await expect.poll(() => state.preferenceWrites).toEqual(expected)
    await expect(save).toBeEnabled()
  }

  async function expectCheckout(root: string) {
    const field = await checkoutRoot.inputValue()
    const preview = await manager.locator("[data-worktree-target]").textContent()
    await manager.getByRole("button", { name: "创建 worktree", exact: true }).click()
    await expect.poll(() => state.creates.length).toBe(1)
    expect(state.observation.pageErrors).toEqual([])
    expect({ field, preview, creates: state.creates }).toEqual({
      field: root, preview: root + "/" + checkoutName, creates: [{ ...checkout, root }],
    })
  }
  return { manager, useDefault, saveDefault, expectCheckout }
}

for (const scope of ["global", "project"] as const) {
  for (const reuseDefault of [false, true]) {
    test(`uses the ${reuseDefault ? "restored default" : "one-off checkout destination"} when saving a ${scope} default`, async ({ page }) => {
      const { useDefault, saveDefault, expectCheckout } = await prepareCheckout(page)
      if (reuseDefault) await useDefault.click()
      const nextRoot = "/data/defaults/new-" + scope
      await saveDefault(scope, nextRoot)
      await expectCheckout(reuseDefault ? (scope === "global" ? projectRoot : nextRoot) : customRoot)
    })
  }
}

for (const follow of [false, true]) {
  test(`an equal Project default only takes over on explicit request (follow=${follow})`, async ({ page }) => {
    const { useDefault, saveDefault, expectCheckout } = await prepareCheckout(page)
    await saveDefault("project", customRoot)
    if (follow) {
      await expect(useDefault).toBeVisible()
      await useDefault.click()
      await expect(useDefault).toHaveCount(0)
    }
    await saveDefault("project", projectRoot)
    await expectCheckout(follow ? projectRoot : customRoot)
  })
}

for (const nextRoot of ["/data/defaults/new-project", null]) {
  test(`uses the confirmed default after a failed inventory refresh (clear=${!nextRoot})`, async ({ page }) => {
    const { manager, useDefault, saveDefault, expectCheckout } = await prepareCheckout(page)
    await page.route("**/api/v1/projects/project-2/worktrees", (route) => route.request().method() === "GET"
      ? route.fulfill({ status: 400, json: { error: { type: "api_error", message: "Inventory unavailable" } } })
      : route.fallback())
    await saveDefault("project", nextRoot)
    await expect(manager.getByRole("alert")).toContainText("Inventory unavailable")
    await useDefault.click()
    await expectCheckout(nextRoot ?? globalRoot)
  })
}

test("reflows worktree roots and keeps saved preferences separate from one-off creation", async ({ page }, info) => {
  await install(page, true, "en-US", 22)
  await sidebarAction(page, "Worktrees", "Menu")
  const dialog = page.getByRole("dialog", { name: "Worktrees", exact: true })
  const root = dialog.locator("#worktree-global-root")
  const create = dialog.locator("form button[type=submit]")
  const close = dialog.getByRole("button", { name: "Close", exact: true })
  await expect(create).toBeVisible()
  await expectManagementLayout(dialog)
  if (page.viewportSize()!.width === 1440) await expect(create).toBeInViewport({ ratio: 0.99 })
  await info.attach("worktree-layout", { body: await dialog.screenshot({ animations: "disabled" }), contentType: "image/png" })
  const width = Math.min(960, page.viewportSize()!.width)
  await page.setViewportSize({ width, height: 420 })
  const long = "/data/" + "long-checkout-name/".repeat(30)
  await root.press("Tab")
  const browse = dialog.getByRole("button", { name: "Browse for Default worktree directory" })
  await expect(browse).toBeFocused()
  await expectTargetInDialog(dialog, browse)
  await browse.click()
  const picker = page.getByRole("dialog", { name: "Browse for Default worktree directory" })
  const cancel = picker.getByRole("button", { name: "Cancel" })
  await expectTargetInDialog(picker, cancel)
  await cancel.click()
  await root.fill(long)
  await root.press("Tab")
  await page.keyboard.press("Tab")
  const save = dialog.getByRole("button", { name: "Save", exact: true }).first()
  await expect(save).toBeFocused()
  await expectTargetInDialog(dialog, save)
  await expect(root).toHaveValue(long)
  await page.route("**/api/v1/worktrees/preferences", (route) => route.request().method() === "PUT"
    ? route.fulfill({ status: 400, json: { error: { type: "api_error", message: "Invalid directory " + long } } })
    : route.fallback())
  await save.click()
  await expect(dialog.getByRole("alert")).toBeInViewport()
  await expect(close).toBeInViewport({ ratio: 0.99 })
  await dialog.locator("#worktree-root").fill(long)
  await dialog.locator("#worktree-name").fill(checkoutName)
  await dialog.locator("#worktree-branch").fill(branchName)
  await expectManagementLayout(dialog)
  await expectTargetInDialog(dialog, create)
  await expect(create).toBeEnabled()
  await create.focus()
  await page.keyboard.press("Tab")
  await expect(close).toBeFocused()
  await page.keyboard.press("Shift+Tab")
  await expect(create).toBeFocused()
  await expect(create).toBeInViewport({ ratio: 0.99 })
  await expectTargetInDialog(dialog, close)
  await close.click()
  await expect(dialog).toHaveCount(0)
})

test("saved Worktree preferences remain available while the repository inventory is slow or unavailable", async ({ page }, info) => {
  const state = await install(page, true)
  let release: () => void = () => {}
  const gate = new Promise<void>(resolve => { release = resolve })
  let pending = false
  await page.route("**/api/v1/projects/project-1/worktrees", async route => {
    if (route.request().method() !== "GET") return route.fallback()
    pending = true
    await gate
    await route.fulfill({ status: 503, json: { error: { type: "api_error", message: "Inventory unavailable (fixture)" } } })
  })
  const preferences = page.waitForResponse(r => r.url().endsWith("/api/v1/worktrees/preferences") && r.request().method() === "GET" && r.status() === 200)
  await sidebarAction(page, "Worktree 管理")
  const dialog = page.getByRole("dialog", { name: "Worktree 管理", exact: true })
  const global = dialog.getByRole("textbox", { name: "全局 worktree 根目录", exact: true })
  const save = dialog.getByRole("button", { name: "保存", exact: true }).first()
  await preferences
  await expect.poll(() => pending).toBe(true)
  await expect(global).toHaveValue(globalRoot)
  await expect(global).toBeEnabled()
  await expect(save).toBeEnabled()
  const held = { value: await global.inputValue(), enabled: await global.isEnabled(), save: await save.isEnabled() }
  await info.attach("preferences-read-inventory-held", { body: await dialog.screenshot({ animations: "disabled" }), contentType: "image/png" })
  release()
  await expect(dialog.getByRole("alert")).toContainText("Inventory unavailable (fixture)")
  const failed = { value: await global.inputValue(), enabled: await global.isEnabled(), save: await save.isEnabled() }
  await info.attach("preferences-read-inventory-failed", { body: await dialog.screenshot({ animations: "disabled" }), contentType: "image/png" })
  console.log("PREFERENCES", { held, failed, pageErrors: state.observation.pageErrors })
  expect(state.preferenceWrites).toEqual([])
  expect(state.creates).toEqual([])
  expect(state.observation.pageErrors).toEqual([])
  expect({held,failed}).toEqual({held:{value:globalRoot,enabled:true,save:true},failed:{value:globalRoot,enabled:true,save:true}})
  await expect(dialog.locator("form")).toHaveCount(0)
  const next = "/data/defaults/confirmed"
  await global.fill(next)
  await save.click()
  await expect.poll(() => state.preferenceWrites).toEqual([{ root: next }])
  await expect(save).toBeEnabled()
  await page.unroute("**/api/v1/projects/project-1/worktrees")
  await dialog.getByRole("button", { name: "刷新", exact: true }).click()
  await expect(dialog.getByRole("alert")).toHaveCount(0)
  await expect(dialog.getByRole("textbox", { name: "本次创建的根目录", exact: true })).toHaveValue(next)
  expect(state.creates).toEqual([])
})

test("a preference write during initial repository discovery wins over the late inventory default", async ({ page }) => {
  const state = await install(page, true)
  let release: () => void = () => {}
  const gate = new Promise<void>(resolve => { release = resolve })
  let pending = false
  await page.route("**/api/v1/projects/project-1/worktrees", async route => {
    if (route.request().method() !== "GET") return route.fallback()
    pending = true
    await gate
    await route.fulfill({ json: { project_id: "project-1", default_root: globalRoot, default_root_source: "global",
      repositories: [{ path: "/repo/core", error: null, worktrees: [] }] } })
  })
  await sidebarAction(page, "Worktree 管理")
  const dialog = page.getByRole("dialog", { name: "Worktree 管理", exact: true })
  const global = dialog.getByRole("textbox", { name: "全局 worktree 根目录", exact: true })
  const save = dialog.getByRole("button", { name: "保存", exact: true }).first()
  await expect.poll(() => pending).toBe(true)
  await expect(global).toHaveValue(globalRoot)
  await expect(save).toBeEnabled()
  const next = "/data/defaults/confirmed"
  await global.fill(next)
  await save.click()
  await expect.poll(() => state.preferenceWrites).toEqual([{ root: next }])
  await expect(save).toBeEnabled()
  await expect(dialog.locator("form")).toHaveCount(0)
  release()
  await expect(dialog.getByRole("textbox", { name: "本次创建的根目录", exact: true })).toHaveValue(next)
  await dialog.getByRole("textbox", { name: "目录名", exact: true }).fill(checkoutName)
  await dialog.getByRole("textbox", { name: "从当前 HEAD 创建新分支", exact: true }).fill(branchName)
  await expect(dialog.locator("[data-worktree-target]")).toHaveText(next + "/" + checkoutName)
  await dialog.getByRole("button", { name: "创建 worktree", exact: true }).click()
  await expect.poll(() => state.creates).toEqual([{ ...checkout, repository: "/repo/core", root: next }])
  expect(state.observation.pageErrors).toEqual([])
})
