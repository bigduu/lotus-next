import { expect, test, type Page } from "@playwright/test"
import { artifactFileForSource, installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"
import { expectComposerText, revealComposerSettings } from "./support/composer.js"
import type { ProjectManifest } from "../src/services/project/types.js"

const at = "2026-10-15T00:00:00Z"
const sessionId = "all-surface-session"
const project: ProjectManifest = {
  id: "project-a", name: "Zenith", status: "active", revision: 1, resource_revision: 1,
  schema_version: 3, project_path: "/repo/zenith", project_path_status: "configured",
  workspace_bindings: [], workspace_count: 1, created_at: at, updated_at: at,
}

const messages = (page: Page) => page.getByRole("textbox", { name: "消息", exact: true })

async function enterBlankChat(page: Page) {
  await page.goto(standaloneScenario.entryUrl)
  await expect(messages(page)).toBeVisible()
  const openSidebar = page.getByRole("button", { name: "菜单", exact: true })
  const create = page.getByRole("button", { name: "新建会话", exact: true })
  if (await openSidebar.isVisible()) {
    const bounds = await create.boundingBox()
    if (!bounds || bounds.x < 0) await openSidebar.click()
  }
  await create.click()
  await expect(page.getByRole("heading", { name: "今天想做什么？", exact: true })).toBeVisible()
  await revealComposerSettings(page)
}

async function fixture(page: Page, projectsAvailable = true) {
  await page.addInitScript((id) => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", "zh-CN")
    localStorage.setItem("lotus_next_last_session", id)
  }, sessionId)
  const observation = await installArtifactRuntime(page, standaloneScenario)
  await page.route("**/api/v1/projects", (route) => projectsAvailable
    ? route.fulfill({ json: { projects: [project, { ...project, id: "archived", name: "Archived", status: "archived" }] } })
    : route.fulfill({ status: 404, json: { error: "Not found" } }))
  await page.route(`**/api/v1/projects/${project.id}`, (route) => route.fulfill({ json: project }))
  await page.route(`**/api/v1/projects/${project.id}/worktrees**`, (route) => route.fulfill({
    json: { project_id: project.id, default_root: null, repositories: [{ path: project.project_path, error: null, worktrees: [] }] },
  }))
  return observation
}

test("switches the next chat's Project without changing the draft or manually picking its workspace", async ({ page }) => {
  const observed = await fixture(page)
  const chats: Array<Record<string, unknown>> = []
  await page.route("**/api/v1/chat", (route) => {
    chats.push(route.request().postDataJSON())
    return route.fulfill({ json: { session_id: sessionId, status: "started", run_id: "new-project-run", message_id: "new-project-user" } })
  })
  await enterBlankChat(page)
  const workspaces = page.getByRole("button", { name: "选择工作目录", exact: true })
  const editor = messages(page)
  await expect(workspaces).toBeVisible()
  await editor.fill("Keep this exact draft")
  await revealComposerSettings(page)
  const choose = page.getByRole("button", { name: /^选择项目(?: · .+)?$/ })
  await choose.click()
  await expect(page.getByRole("option", { name: "Archived", exact: true })).toHaveCount(0)
  await page.getByRole("option").filter({ hasText: project.project_path ?? "" }).click()
  await expect(choose).toHaveText(project.name)
  await expect(choose).toHaveAccessibleName("选择项目 · Zenith")
  await expect(workspaces).toHaveCount(0)
  const worktree = page.locator("[data-new-chat-worktree-control]")
  await expect(worktree).toBeVisible()
  await expect(worktree.getByRole("button", { name: "当前工作区", exact: true })).toHaveAttribute("aria-pressed", "true")
  await expect(page.locator("[data-composer-secondary-controls] [data-new-chat-worktree-control]")).toHaveCount(0)
  await expectComposerText(editor, "Keep this exact draft")
  await choose.click()
  await page.getByRole("option", { name: "不指定项目", exact: true }).click()
  await expect(workspaces).toBeVisible()
  await choose.click()
  await page.getByRole("option").filter({ hasText: project.project_path ?? "" }).click()
  await page.getByRole("button", { name: "发送消息", exact: true }).click()
  await expect.poll(() => chats).toEqual([expect.objectContaining({
    message: "Keep this exact draft", project_id: project.id, workspace_path: project.project_path,
  })])
  await expect(choose).toHaveCount(0)
  await expect(worktree).toHaveCount(0)
  expect(observed.pageErrors).toEqual([])
  expect(observed.errorResponses).toEqual([])
})

test("a failed Project picker download keeps the draft and offers native selection", async ({ page }, info) => {
  const observed = await fixture(page)
  const picker = await artifactFileForSource("src/solid/ui/searchable-picker.tsx")
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  let navigations = 0
  page.on("framenavigated", frame => { if (frame === page.mainFrame()) navigations++ })
  await page.route("**/" + picker, async route => {
    await held
    await route.abort("failed")
  })
  const draft = "Keep the draft while the project menu loads"
  try {
    await enterBlankChat(page)
    await messages(page).fill(draft)
    await revealComposerSettings(page)
    await expect(page.getByRole("status").filter({ hasText: "不指定项目" })).toBeVisible()
  } finally {
    release()
  }
  const select = page.getByRole("combobox", { name: /^选择项目 · / })
  await expect(select).toHaveValue("")
  await expect(select.getByRole("option")).toHaveCount(2)
  await select.selectOption(project.id)
  await revealComposerSettings(page)
  await expect(select).toHaveAccessibleName("选择项目 · Zenith")
  await expect(select).toHaveValue(project.id)
  await info.attach("project-select-fallback", { body: await select.screenshot(), contentType: "image/png" })
  await select.selectOption("")
  await expectComposerText(messages(page), draft)
  expect(navigations).toBe(1)
  expect(observed.pageErrors).toEqual([])
})

test("hides only Project selection when the backend has no Projects API", async ({ page }) => {
  const observed = await fixture(page, false)
  await enterBlankChat(page)
  await expect.poll(() => observed.errorResponses).toContain(`404 ${standaloneScenario.origin}/api/v1/projects`)
  await expect(page.getByRole("button", { name: /^选择项目(?: · .+)?$/ })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "选择工作目录", exact: true })).toBeVisible()
  expect(observed.pageErrors).toEqual([])
})

for (const [configured, label] of [[undefined, "自动"], ["max", "最大"], ["none", "关闭"]] as const) {
  test(`keeps the configured Chat effort ${configured ?? "auto"} while editing and sends the override`, async ({ page }) => {
    const observed = await fixture(page)
    const chats: Array<Record<string, unknown>> = []
    await page.route("**/api/v1/bamboo/settings/provider-instances", (route) => route.fulfill({ json: {
      default_provider_instance_id: "fixture-provider",
      instances: [{ id: "fixture-provider", type: "openai", enabled: true, label: "Fixture provider", config: { model: "fixture-model" } }],
      defaults: { chat: { provider: "fixture-provider", model: "fixture-model", reasoning_effort: configured } },
      features: { provider_model_ref: true },
    } }))
    await page.route("**/api/v1/chat", (route) => {
      chats.push(route.request().postDataJSON())
      return route.fulfill({ json: { session_id: sessionId, status: "started", message_id: "effort-user" } })
    })
    await enterBlankChat(page)
    if (await page.getByRole("dialog", { name: "更多", exact: true }).isVisible()) await page.keyboard.press("Escape")
    const picker = page.getByRole("button", { name: /^模型与推理强度 · .+$/ })
    await expect(picker).toContainText(label)
    await expect(picker).toHaveAccessibleName(`模型与推理强度 · fixture-model · ${label}`)
    await messages(page).fill("Use the requested reasoning setting")
    await expect(picker).toContainText(label)
    await picker.click()
    const effort = page.getByRole("slider", { name: "推理强度", exact: true })
    await effort.press("Home")
    await effort.press("ArrowRight")
    await expect(picker).toContainText("关闭")
    await page.keyboard.press("Escape")
    await page.getByRole("button", { name: "发送消息", exact: true }).click()
    await expect.poll(() => chats).toEqual([expect.objectContaining({
      message: "Use the requested reasoning setting", reasoning_effort: "none",
    })])
    expect(observed.pageErrors).toEqual([])
  })
}

test("invalidates the first send if the user leaves while execution capability is pending", async ({ page }) => {
  const observed = await fixture(page)
  let resolveDefaults!: () => void
  const pending = new Promise<void>((resolve) => { resolveDefaults = resolve })
  let defaultsRequested = false
  await page.route("**/api/v1/execute/defaults", async (route) => {
    defaultsRequested = true
    await pending
    return route.fulfill({ json: { live_bootstrap_resume: {
      protocol_version: 1, offer_timeout_ms: 600000, waiting_endpoint: "execute/{session_id}/retry",
      continue_run_header: "Bamboo-Run-Id", initial_opt_in_field: "live_bootstrap_resume",
    } } })
  })
  const chats: unknown[] = []
  await page.route("**/api/v1/chat", (route) => {
    chats.push(route.request().postDataJSON())
    return route.fulfill({ json: { session_id: sessionId, status: "started" } })
  })
  try {
    await enterBlankChat(page)
    if (await page.getByRole("dialog", { name: "更多", exact: true }).isVisible()) await page.keyboard.press("Escape")
    const editor = messages(page)
    await editor.fill("Keep this preflight draft")
    await expect.poll(() => defaultsRequested).toBe(true)
    const destination = page.getByRole("button", { name: /All-surface acceptance/ }).first()
    const openSidebar = page.getByRole("button", { name: "菜单", exact: true })
    if (await openSidebar.isVisible()) {
      const bounds = await destination.boundingBox()
      if (!bounds || bounds.x < 0) await openSidebar.click()
    }
    // Both actions are genuine button events dispatched together so the
    // bounded capability wait cannot expire between pointer automations.
    const send = page.getByRole("button", { name: "发送消息", exact: true })
    await expect(send).toBeEnabled()
    const target = await destination.elementHandle()
    expect(target).not.toBeNull()
    await send.evaluate((button, next) => {
      if (!(button instanceof HTMLButtonElement) || !(next instanceof HTMLButtonElement)) throw new Error("Expected both chat controls")
      button.click()
      next.click()
    }, target)
    resolveDefaults()
    await expect(page.getByRole("banner")).toContainText("All-surface acceptance")
    await expect(page.getByRole("button", { name: "正在发送", exact: true })).toHaveCount(0)
    expect(chats).toEqual([])
    expect(observed.pageErrors).toEqual([])
  } finally {
    resolveDefaults()
  }
})

test("opens the saved default prompt preset once and restores focus after Escape", async ({ page }, info) => {
  const observed = await fixture(page)
  await page.route("**/api/v1/prompt-presets", (route) => route.fulfill({
    json: { prompts: [{ id: "general_assistant", name: "Bodhi", content: "Default Bodhi prompt", is_default: true }] },
  }))
  await enterBlankChat(page)
  const column = page.locator("[data-composer-column]")
  const compact = await column.getAttribute("data-composer-compact") === "true"
  const more = page.getByRole("dialog", { name: "更多", exact: true })
  if (await more.isVisible()) await page.keyboard.press("Escape")
  const draft = "Keep this draft when closing the preset menu"
  await messages(page).fill(draft)
  await revealComposerSettings(page)
  const trigger = page.getByRole("button", { name: "系统提示词：Bodhi", exact: true })
  await expect(trigger).toHaveText("系统提示词：Bodhi")
  await expect(trigger).toBeVisible()
  await trigger.press("Enter")
  await expect(page.getByRole("menuitem")).toHaveText(["Bodhi"])
  await expect(page.getByRole("menuitem", { name: "Bodhi", exact: true })).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(page.getByRole("menuitem")).toHaveCount(0)
  if (compact) await expect(more).toBeVisible()
  await expect(trigger).toBeFocused()
  await expectComposerText(messages(page), draft)
  await info.attach("Preset trigger focus after Escape", { body: await page.screenshot({ animations: "disabled" }), contentType: "image/png" })
  expect(observed.pageErrors).toEqual([])
  expect(observed.errorResponses).toEqual([])
})

test("switches Worktree inline at compact width and closes More before opening the workspace picker", async ({ page }) => {
  const observed = await fixture(page)
  await page.route("**/api/v1/workspace/suggestions", (route) => route.fulfill({ json: { suggestions: [] } }))
  await page.route("**/api/v1/workspace/recent**", (route) => route.fulfill({ json: [] }))
  await enterBlankChat(page)
  const editor = messages(page)
  await editor.fill("Preserve this draft through both workspace dialogs")
  const column = page.locator("[data-composer-column]")
  await column.evaluate((element) => { element.style.maxWidth = "420px" })
  await expect(column).toHaveAttribute("data-composer-compact", "true")
  await revealComposerSettings(page)

  const more = page.getByRole("dialog", { name: "更多", exact: true })
  await more.getByRole("button", { name: /^选择项目(?: · .+)?$/ }).click()
  await page.getByRole("option").filter({ hasText: project.project_path ?? "" }).click()
  await page.keyboard.press("Escape")
  await expect(more).toHaveCount(0)
  const worktree = page.locator("[data-new-chat-worktree-control]")
  await worktree.getByRole("button", { name: "新建 worktree", exact: true }).click()
  await expect(worktree.getByLabel("目标根目录", { exact: true })).toBeVisible()
  await worktree.getByRole("button", { name: "当前工作区", exact: true }).click()
  await expect(worktree.getByLabel("目标根目录", { exact: true })).toHaveCount(0)
  await expectComposerText(editor, "Preserve this draft through both workspace dialogs")
  await revealComposerSettings(page)
  await more.getByRole("button", { name: /^选择项目(?: · .+)?$/ }).click()
  await page.getByRole("option", { name: "不指定项目", exact: true }).click()
  await more.getByRole("button", { name: "选择工作目录", exact: true }).click()
  const workspaceDialog = page.getByRole("dialog", { name: "选择工作目录", exact: true })
  await expect(more).toHaveCount(0)
  await expect(workspaceDialog).toBeVisible()
  await expect(workspaceDialog.getByRole("textbox")).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(workspaceDialog).toHaveCount(0)
  await expectComposerText(editor, "Preserve this draft through both workspace dialogs")
  expect(observed.httpRequests.filter(({ method, url }) => method !== "GET" && ["chat", "execute", "workspace", "projects"].includes(new URL(url).pathname.split("/")[3]))).toEqual([])
  expect(observed.pageErrors).toEqual([])
  expect(observed.errorResponses).toEqual([])
})

test("a delayed workspace picker can be dismissed and a failed load keeps the draft", async ({ page }, info) => {
  await fixture(page)
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  await page.route("**/assets/WorkspacePicker-*.js", async route => {
    await held
    await route.abort("failed")
  })
  await enterBlankChat(page)
  const editor = messages(page)
  const draft = "Keep this draft through a failed picker download"
  await editor.fill(draft)
  const navigations: string[] = []
  page.on("framenavigated", frame => { if (frame === page.mainFrame()) navigations.push(frame.url()) })
  const launch = page.getByRole("button", { name: "选择工作目录", exact: true })
  const dialog = page.getByRole("dialog", { name: "选择工作目录", exact: true })
  const close = dialog.getByRole("button", { name: "关闭", exact: true })
  await revealComposerSettings(page)
  await launch.click()
  try {
    await expect(dialog.getByRole("status")).toBeVisible()
    await info.attach("workspace-picker-loading", { body: await dialog.screenshot(), contentType: "image/png" })
    await close.click()
    await expect(dialog).toHaveCount(0)
    await expectComposerText(editor, draft)
    await revealComposerSettings(page)
    await launch.click()
    await expect(dialog.getByRole("status")).toBeVisible()
  } finally {
    release()
  }
  await expect(dialog.getByRole("alert")).toContainText("选择工作目录")
  await info.attach("workspace-picker-unavailable", { body: await dialog.screenshot(), contentType: "image/png" })
  await close.click()
  await expect(dialog).toHaveCount(0)
  await expectComposerText(editor, draft)
  await expect(editor).toBeFocused()
  expect(navigations).toEqual([])
})
