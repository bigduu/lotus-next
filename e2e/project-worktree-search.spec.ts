import { expect, test, type Page } from "@playwright/test"
import type { ProjectManifest } from "../src/services/project/types.js"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"
import { expectComposerText, revealComposerSettings } from "./support/composer.js"

const date = "2026-10-15T00:00:00Z"
const root = "/data/worktree-drafts"
const europeProject = "/projects/europe/release"
const europeRepository = "/checkouts/europe/build"
const americaRepository = "/checkouts/america/build"
const projects: ProjectManifest[] = Array.from({ length: 40 }, (_, index) => ({
  id: `project-${index + 1}`, name: index >= 38 ? "Release" : `Project ${index + 1}`,
  project_path: index < 38 ? `/projects/team-${index + 1}` : index === 38 ? "/projects/america/release" : europeProject,
  status: "active", project_path_status: "configured", revision: 1, resource_revision: 1, schema_version: 3,
  created_at: date, updated_at: date, workspace_count: 1, workspace_bindings: [],
}))
const repositories = [
  ...Array.from({ length: 30 }, (_, index) => ({ path: `/checkouts/team-${index + 1}/build`, error: null, worktrees: [] })),
  { path: americaRepository, error: null, worktrees: [] },
  { path: europeRepository, error: null, worktrees: [] },
  { path: "/checkouts/unavailable-source", error: "Repository is unavailable", worktrees: [] },
]
const editor = (page: Page) => page.getByRole("textbox", { name: "消息", exact: true })

async function fixture(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", "zh-CN")
  })
  const observation = await installArtifactRuntime(page, standaloneScenario)
  const inventoryReads: string[] = []
  const writes: { path: string; body: unknown }[] = []
  await page.route("**/api/v1/projects", (route) => route.fulfill({ json: {
    projects: [...projects, { ...projects[0], id: "archived", status: "archived", name: "Archived" },
      { ...projects[0], id: "unconfigured", project_path: null, project_path_status: "needs_selection", name: "Unconfigured" }],
  } }))
  await page.route("**/api/v1/worktrees/preferences", (route) => route.fulfill({ json: { default_root: root } }))
  await page.route("**/api/v1/projects/*/worktrees**", (route) => {
    const path = new URL(route.request().url()).pathname
    const projectId = path.split("/").at(-2)!
    if (route.request().method() === "POST") {
      const body = route.request().postDataJSON() as { root: string; name: string }
      writes.push({ path, body })
      return route.fulfill({ status: 201, json: { path: `${body.root}/${body.name}` } })
    }
    inventoryReads.push(projectId)
    return route.fulfill({ json: { project_id: projectId, default_root: root, repositories } })
  })
  await page.goto(standaloneScenario.entryUrl)
  await expect(editor(page)).toBeVisible()
  return { observation, inventoryReads, writes }
}

async function clickSidebar(page: Page, name: string) {
  const button = page.getByRole("button", { name, exact: true })
  const bounds = await button.boundingBox()
  if (!bounds || bounds.x < 0 || bounds.x + bounds.width > (page.viewportSize()?.width ?? Infinity)) {
    await page.getByRole("button", { name: "菜单", exact: true }).click()
  }
  await button.click()
}

test("searches next-chat Projects and source checkouts without changing the draft until selection", async ({ page }) => {
  const { observation, writes, inventoryReads } = await fixture(page)
  await clickSidebar(page, "新建会话")
  await expect(page.getByRole("heading", { name: "开始新任务", exact: true })).toBeVisible()
  await editor(page).fill("Keep this project and checkout draft")
  await revealComposerSettings(page)

  const project = page.getByRole("button", { name: "选择项目", exact: true })
  const projectList = page.getByRole("listbox", { name: "选择项目", exact: true })
  const projectSearch = page.getByRole("combobox", { name: "搜索项目", exact: true })
  await project.press("Enter")
  await expect(projectSearch).toBeFocused()
  await expect(projectList.getByRole("option")).toHaveCount(5)
  await expect(projectList.getByRole("option", { name: "不指定项目", exact: true })).toBeVisible()
  await page.getByRole("button", { name: "显示更多结果", exact: true }).click()
  await expect(projectList.getByRole("option")).toHaveCount(10)
  await expect(projectSearch).toBeFocused()
  for (const excluded of ["Archived", "Unconfigured"]) {
    await projectSearch.fill(excluded)
    await expect(projectList.getByRole("option")).toHaveCount(0)
  }
  await projectSearch.fill("Release europe")
  await expect(projectList.getByRole("option")).toContainText(europeProject)
  await projectSearch.press("ArrowDown")
  await expect(projectList.getByRole("option")).toHaveAttribute("aria-selected", "true")
  await projectSearch.dispatchEvent("compositionstart", { data: "发" })
  await projectSearch.press("Enter")
  await expect(projectSearch).toBeFocused()
  await expect(project).toHaveText("选择项目")
  expect(inventoryReads).toEqual([])
  await projectSearch.dispatchEvent("compositionend", { data: "发布" })
  await projectSearch.press("Escape")
  await expect(project).toBeFocused()
  await expect(projectSearch).toHaveCount(0)

  await project.click()
  await projectSearch.fill("Release")
  await expect(projectList.getByRole("option")).toHaveCount(2)
  await projectList.getByText(europeProject, { exact: true }).click()
  await expect(project).toHaveAttribute("title", europeProject)

  await revealComposerSettings(page)
  await page.getByRole("button", { name: "会话工作区", exact: true }).click()
  const workspace = page.getByRole("dialog", { name: "会话工作区", exact: true })
  await workspace.getByRole("button", { name: "新建 worktree", exact: true }).click()
  const source = workspace.getByRole("button", { name: "来源检出目录", exact: true })
  const search = workspace.getByRole("combobox", { name: "搜索源仓库", exact: true })
  const list = workspace.getByRole("listbox", { name: "来源检出目录", exact: true })
  const folder = workspace.getByRole("textbox", { name: "文件夹名称", exact: true })
  await folder.fill("my-unsent-checkout")
  await source.click()
  await expect(search).toBeFocused()
  await expect(list.getByRole("option")).toHaveCount(5)
  await search.fill("europe/build")
  await expect(list.getByRole("option")).toContainText(europeRepository)
  await search.press("Escape")
  await expect(workspace).toBeVisible()
  await expect(source).toBeFocused()
  await expect(source).toHaveAttribute("title", repositories[0]!.path)
  await source.click()
  await search.fill("europe/build")
  await list.getByText(europeRepository, { exact: true }).click()
  await expect(source).toHaveAttribute("title", europeRepository)
  await expect(workspace.getByText(new RegExp(europeRepository))).toBeVisible()
  await expect(folder).toHaveValue("my-unsent-checkout")
  await page.keyboard.press("Escape")
  await expectComposerText(editor(page), "Keep this project and checkout draft")
  expect(inventoryReads).toEqual(["project-40"])
  expect(writes).toEqual([])
  expect(observation.httpRequests.filter(({ method }) => method !== "GET")).toEqual([])
  expect(observation.pageErrors).toEqual([])
})

test("finds duplicate Worktree names by path and creates from the exact selected repository", async ({ page }) => {
  const { observation, writes, inventoryReads } = await fixture(page)
  const manager = page.getByRole("dialog", { name: "Worktree 管理", exact: true })
  const project = manager.getByRole("button", { name: "项目", exact: true })
  const source = manager.getByRole("button", { name: "源仓库", exact: true })
  const folder = manager.getByRole("textbox", { name: "目录名", exact: true })
  const branch = manager.getByRole("textbox", { name: "从当前 HEAD 创建新分支", exact: true })
  const rootField = manager.getByRole("textbox", { name: "本次创建的根目录", exact: true })
  await clickSidebar(page, "Worktree 管理")
  await folder.fill("review")
  await branch.fill("feature/review")
  await project.click()
  const projectSearch = manager.getByRole("combobox", { name: "搜索项目", exact: true })
  const projectList = manager.getByRole("listbox", { name: "项目", exact: true })
  await expect(projectSearch).toBeFocused()
  await expect(projectList.getByRole("option")).toHaveCount(5)
  await projectSearch.fill("Release")
  await expect(projectList.getByRole("option")).toHaveCount(2)
  await projectList.getByText(europeProject, { exact: true }).hover()
  await projectSearch.press("ArrowDown")
  expect(inventoryReads).toEqual(["project-1"])
  await projectList.getByText(europeProject, { exact: true }).click()
  await expect(project).toHaveAttribute("title", europeProject)

  await rootField.fill("/data/one-off")
  await expect(rootField).toHaveValue("/data/one-off")
  await source.click()
  const search = manager.getByRole("combobox", { name: "搜索源仓库", exact: true })
  const list = manager.getByRole("listbox", { name: "源仓库", exact: true })
  await expect(search).toBeFocused()
  await search.fill("unavailable-source")
  await expect(list.getByRole("option")).toHaveCount(0)
  await search.fill("build america")
  await expect(list.getByRole("option")).toContainText(americaRepository)
  await search.fill("europe/build")
  await expect(list.getByRole("option")).toContainText(europeRepository)
  const bounds = await list.boundingBox()
  expect(bounds!.x).toBeGreaterThanOrEqual(0)
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(page.viewportSize()!.width + 1)
  await list.getByText(europeRepository, { exact: true }).click()
  await expect(source).toHaveAttribute("title", europeRepository)
  await expect(rootField).toHaveValue("/data/one-off")
  await expect(folder).toHaveValue("review")
  await expect(branch).toHaveValue("feature/review")
  expect(writes).toEqual([])
  await page.keyboard.press("Escape")
  await expect(manager).toHaveCount(0)
  await clickSidebar(page, "Worktree 管理")
  await expect(source).toHaveAttribute("title", europeRepository)
  await expect(folder).toHaveValue("review")
  await expect(branch).toHaveValue("feature/review")
  await rootField.fill("/data/one-off")
  await expect(manager.getByText(new RegExp(europeRepository)).filter({ hasText: "当前 HEAD" })).toBeVisible()
  await manager.getByRole("button", { name: "创建 worktree", exact: true }).click()
  await expect.poll(() => writes).toEqual([{ path: "/api/v1/projects/project-40/worktrees", body: {
    repository: europeRepository, root: "/data/one-off", name: "review", branch: "feature/review",
  } }])
  expect(observation.pageErrors).toEqual([])
})
