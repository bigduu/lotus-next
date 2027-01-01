import { render } from "@solidjs/web"
import { flush } from "solid-js"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { appStore } from "@shared/store/appStore/state"
import type { ProjectManifest } from "@services/project"
import type { ProjectWorktrees } from "@services/workspace/WorktreeService"

const mocks = vi.hoisted(() => ({ preferences: vi.fn(), list: vi.fn(), saveRoot: vi.fn(), create: vi.fn(), getProject: vi.fn() }))
vi.mock("@services/workspace/WorktreeService", async (importOriginal) => ({
  ...await importOriginal<typeof import("@services/workspace/WorktreeService")>(),
  worktreeService: mocks,
}))
vi.mock("@services/project", () => ({ projectService: { getProject: mocks.getProject } }))
import { WorktreeManager } from "./WorktreeManager"

const compiledPrimitive = vi.hoisted(() => async (name: string) => {
  const { createRequire } = await vi.importActual<{
    createRequire: (url: string) => { resolve: (specifier: string) => string }
  }>("node:module")
  return vi.importActual(createRequire(import.meta.url).resolve(name).replace(/\.jsx$/, ".js"))
})
vi.mock("@kobalte/core/dialog", () => compiledPrimitive("@kobalte/core/dialog"))
vi.mock("@kobalte/core/popover", () => compiledPrimitive("@kobalte/core/popover"))
vi.mock("@kobalte/core/switch", () => compiledPrimitive("@kobalte/core/switch"))
vi.mock("@lucide/solid", () => ({ Check: () => null, ChevronDown: () => null, Folder: () => null, GitBranch: () => null, RefreshCw: () => null,
  Search: () => null, X: () => null }))

const project = { id: "project-a", name: "Zenith", status: "active", project_path: "/repo", workspace_bindings: [], revision: 7 } as unknown as ProjectManifest
const listing = (): ProjectWorktrees => ({ project_id: project.id, default_root: "/Volumes/External/worktrees", repositories: [{
  path: "/repo", error: null, worktrees: [{ path: "/Volumes/External/worktrees/existing", branch: "feature/existing", head: "abc", locked: false, prunable: false,
    dirty: true, occupied: true, error: null, sessions: [{ id: "session-a", title: "Active task", active: true }] }],
}] })
let dispose: (() => void) | undefined
const initialStore = appStore.getState()
function dispatch(action: () => void) { action(); flush() }
async function settle(action: () => unknown) {
  await action()
  for (let turn = 0; turn < 8; turn += 1) {
    await Promise.resolve()
    flush()
  }
}
const input = (id: string) => document.getElementById(id) as HTMLInputElement
const fill = (id: string, value: string) => dispatch(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(id), value)
  input(id).dispatchEvent(new Event("input", { bubbles: true }))
})
const repositoryPicker = () => document.querySelector<HTMLButtonElement>('button[aria-label="源仓库"]')!
const repositoryOptions = () => [...document.querySelectorAll<HTMLElement>('[role="option"]')]
async function selectRepository(path: string) {
  if (repositoryPicker().getAttribute("aria-expanded") !== "true") await settle(() => repositoryPicker().click())
  const option = repositoryOptions().find((entry) => [...entry.querySelectorAll("span")].some((element) => element.textContent === path))
  expect(option).toBeDefined()
  await settle(() => option!.click())
}
const buttons = (text: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].filter((button) => button.textContent?.trim() === text)
const mount = async (onOpen = vi.fn(), onSession = vi.fn()) => {
  const host = document.body.appendChild(document.createElement("div"))
  dispose = render(() => <WorktreeManager open onClose={vi.fn()} onOpen={onOpen} onSession={onSession} />, host)
  await settle(() => {})
}
beforeEach(() => {
  appStore.setState({ projects: { [project.id]: project }, bindWorkspace: vi.fn().mockResolvedValue(project) })
  mocks.preferences.mockResolvedValue({ default_root: "/Volumes/External/worktrees", project_roots: {} })
  mocks.list.mockImplementation(async () => listing())
  mocks.getProject.mockResolvedValue(project)
  mocks.create.mockResolvedValue({ path: "/Volumes/External/one-off/new" })
})
afterEach(() => {
  dispose?.()
  dispose = undefined
  document.body.replaceChildren()
  appStore.setState(initialStore, true)
  vi.resetAllMocks()
})

it("reserves repository rows while loading and retains independent preferences and retry on failure", async () => {
  let fail!: (error: Error) => void
  mocks.list.mockReturnValueOnce(new Promise((_, reject) => { fail = reject }))
  await mount()
  const status = document.querySelector('[role="status"]')!
  expect(status.querySelector(".sr-only")?.textContent).toContain("加载中")
  expect(status.querySelectorAll('[aria-hidden="true"] [data-slot="skeleton"]').length).toBeGreaterThan(1)
  expect(buttons("刷新")[0]?.disabled).toBe(true)
  expect(document.querySelector("form")).toBeNull()
  await settle(() => fail(new Error("Inventory unavailable")))
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("Inventory unavailable")
  expect(document.querySelector('[data-slot="skeleton"]')).toBeNull()
  expect(buttons("刷新")[0]?.disabled).toBe(false)
  expect(input("worktree-global-root").value).toBe("/Volumes/External/worktrees")
  expect(input("worktree-global-root").disabled).toBe(false)
  await settle(() => buttons("刷新")[0]!.click())
  expect(mocks.list).toHaveBeenCalledTimes(2)
  expect(document.querySelector('[role="alert"]')).toBeNull()
  expect(document.querySelector("form")).not.toBeNull()
})

it("does not present repository placeholders when only preferences are loading", async () => {
  appStore.setState({ projects: {} })
  let finish!: () => void
  mocks.preferences.mockReturnValueOnce(new Promise((resolve) => { finish = () => resolve({ project_roots: {} }) }))
  await mount()
  expect(document.querySelector('[role="status"]')).not.toBeNull()
  expect(document.body.textContent).not.toContain("仓库与 worktree")
  expect(buttons("刷新")).toHaveLength(0)
  expect(mocks.list).not.toHaveBeenCalled()
  await settle(finish)
  expect(document.querySelector('[role="status"]')).toBeNull()
})

it("shows native status and sessions, then creates in the explicit one-off root without saving it", async () => {
  await mount()
  expect(document.body.textContent).toContain("有未提交修改")
  expect(document.body.textContent).toContain("占用中")
  expect(document.body.textContent).toContain("Active task")
  mocks.create.mockResolvedValueOnce({ path: "/Volumes/External/one-off /new" })
  fill("worktree-root", "/Volumes/External/one-off ")
  fill("worktree-name", "new")
  fill("worktree-branch", "feature/new")
  await settle(async () => { document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })) })
  expect(mocks.create).toHaveBeenCalledWith("project-a", { repository: "/repo", root: "/Volumes/External/one-off ", name: "new", branch: "feature/new" })
  expect(mocks.saveRoot).not.toHaveBeenCalled()
  expect(document.body.textContent).toContain("已创建 worktree：/Volumes/External/one-off /new")
  expect(mocks.list).toHaveBeenCalledTimes(2)
})

it("saves and clears only the selected project override, keeping the global root", async () => {
  await mount()
  mocks.saveRoot.mockResolvedValueOnce({ default_root: "/Volumes/External/worktrees", project_roots: { "project-a": "/Volumes/Project/worktrees " } })
  fill("worktree-project-root", "/Volumes/Project/worktrees ")
  await settle(async () => buttons("保存")[1]!.click())
  expect(mocks.saveRoot).toHaveBeenLastCalledWith("/Volumes/Project/worktrees ", "project-a")
  expect(input("worktree-root").value).toBe("/Volumes/Project/worktrees ")
  mocks.saveRoot.mockResolvedValueOnce({ default_root: "/Volumes/External/worktrees", project_roots: {} })
  fill("worktree-project-root", "")
  await settle(async () => buttons("保存")[1]!.click())
  expect(mocks.saveRoot).toHaveBeenLastCalledWith(null, "project-a")
  expect(input("worktree-root").value).toBe("/Volumes/External/worktrees")
})

it("binds an existing native worktree with the current Project revision before opening it", async () => {
  const onOpen = vi.fn()
  const onSession = vi.fn()
  const external = listing()
  external.repositories[0]!.worktrees[0]!.project_owned = false
  mocks.list.mockResolvedValueOnce(external)
  await mount(onOpen, onSession)
  await settle(async () => buttons("打开并新建会话")[0]!.click())
  expect(appStore.getState().bindWorkspace).toHaveBeenCalledWith("project-a", 7, { path: "/Volumes/External/worktrees/existing" })
  expect(onOpen).toHaveBeenCalledWith("project-a", "/Volumes/External/worktrees/existing")
  await settle(async () => buttons("Active task · 活跃")[0]!.click())
  expect(onSession).toHaveBeenCalledWith("session-a")
})

it("opens an owned child repository without adding an overlapping Project binding", async () => {
  const onOpen = vi.fn()
  const nested = listing()
  nested.repositories[0]!.path = "/repo/frontend"
  Object.assign(nested.repositories[0]!.worktrees[0]!, { path: "/repo/frontend", project_owned: true })
  mocks.list.mockResolvedValueOnce(nested)
  await mount(onOpen)
  await settle(async () => buttons("打开并新建会话")[0]!.click())
  expect(appStore.getState().bindWorkspace).not.toHaveBeenCalled()
  expect(mocks.getProject).not.toHaveBeenCalled()
  expect(onOpen).toHaveBeenCalledWith("project-a", "/repo/frontend")
  expect(appStore.getState().projects[project.id]?.project_path).toBe("/repo")
})

it("keeps older-server exact Project bindings usable without rebinding", async () => {
  const onOpen = vi.fn()
  const existing = listing()
  existing.repositories[0]!.worktrees[0]!.path = "/repo"
  mocks.list.mockResolvedValueOnce(existing)
  await mount(onOpen)
  await settle(async () => buttons("打开并新建会话")[0]!.click())
  expect(mocks.getProject).toHaveBeenCalledWith("project-a")
  expect(appStore.getState().bindWorkspace).not.toHaveBeenCalled()
  expect(onOpen).toHaveBeenCalledWith("project-a", "/repo")
})

it("disables a metadata-only entry while keeping a valid linked checkout openable", async () => {
  const onOpen = vi.fn()
  const mixed = listing()
  const linked = { ...mixed.repositories[0]!.worktrees[0]!, openable: true }
  mixed.repositories[0]!.worktrees = [
    { ...linked, path: "/repo/.git/modules/backend", openable: false, project_owned: true, dirty: null,
      error: "Git metadata does not identify an available checkout" },
    linked,
  ]
  mocks.list.mockResolvedValueOnce(mixed)
  await mount(onOpen)
  expect(document.body.textContent).toContain("Git metadata does not identify an available checkout")
  expect(buttons("打开并新建会话")[0]!.disabled).toBe(true)
  expect(buttons("打开并新建会话")[1]!.disabled).toBe(false)
  await settle(async () => buttons("打开并新建会话")[0]!.click())
  expect(onOpen).not.toHaveBeenCalled()
  expect(appStore.getState().bindWorkspace).not.toHaveBeenCalled()
  await settle(async () => buttons("打开并新建会话")[1]!.click())
  expect(appStore.getState().bindWorkspace).toHaveBeenCalledWith("project-a", 7, { path: linked.path })
  expect(onOpen).toHaveBeenCalledWith("project-a", linked.path)
})

it("creates from the selected child repository while retaining nonfatal discovery warnings", async () => {
  const nested = listing()
  nested.repositories = [
    { path: "/repo/frontend", error: null, warnings: ["Discovery reached its depth limit"], worktrees: [] },
    { path: "/repo/backend", error: null, worktrees: [] },
    { path: "/repo/broken", error: "Repository metadata is unavailable", worktrees: [] },
  ]
  mocks.list.mockResolvedValue(nested)
  await mount()
  expect(document.body.textContent).toContain("Discovery reached its depth limit")
  await settle(() => repositoryPicker().click())
  expect(repositoryOptions().map((option) => option.querySelector("span span:last-child")?.textContent)).toEqual(["/repo/frontend", "/repo/backend"])
  await selectRepository("/repo/backend")
  fill("worktree-name", "task")
  fill("worktree-branch", "feature/task")
  await settle(async () => { document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })) })
  expect(mocks.create).toHaveBeenCalledWith("project-a", { repository: "/repo/backend", root: "/Volumes/External/worktrees", name: "task", branch: "feature/task" })
  expect(repositoryPicker().title).toBe("/repo/backend")
  expect(appStore.getState().projects[project.id]?.project_path).toBe("/repo")
})

it("preserves a valid source choice on refresh and replaces a removed or failed source", async () => {
  const nested = listing()
  nested.repositories = [
    { path: "/repo/frontend", error: null, worktrees: [] },
    { path: "/repo/backend", error: null, worktrees: [] },
  ]
  mocks.list.mockResolvedValue(nested)
  await mount()
  await selectRepository("/repo/backend")
  await settle(async () => buttons("刷新")[0]!.click())
  expect(repositoryPicker().title).toBe("/repo/backend")
  mocks.list.mockResolvedValueOnce({ ...nested, repositories: [nested.repositories[0]] })
  await settle(async () => buttons("刷新")[0]!.click())
  expect(repositoryPicker().title).toBe("/repo/frontend")
  mocks.list.mockResolvedValueOnce({ ...nested, repositories: [{ ...nested.repositories[0], error: "Repository is unavailable" }] })
  await settle(async () => buttons("刷新")[0]!.click())
  expect(repositoryPicker().disabled).toBe(true)
  expect(buttons("创建 worktree")[0]!.disabled).toBe(true)
})

it("selects a repository discovered after refreshing an initially empty Project", async () => {
  mocks.list.mockResolvedValueOnce({ ...listing(), repositories: [] })
  await mount()
  expect(document.body.textContent).toContain("未在该项目的源目录中发现 Git 仓库")
  expect(repositoryPicker().disabled).toBe(true)
  await settle(async () => buttons("刷新")[0]!.click())
  expect(repositoryPicker().title).toBe("/repo")
})

it("opens a native worktree when Project GET omits empty workspace bindings", async () => {
  const onOpen = vi.fn()
  mocks.getProject.mockResolvedValueOnce({ ...project, workspace_bindings: undefined })
  await mount(onOpen)
  await settle(async () => buttons("打开并新建会话")[0]!.click())
  expect(appStore.getState().bindWorkspace).toHaveBeenCalledWith("project-a", 7, { path: "/Volumes/External/worktrees/existing" })
  expect(onOpen).toHaveBeenCalledWith("project-a", "/Volumes/External/worktrees/existing")
})

it("reports an offline volume and preserves the user's path for retry without fallback", async () => {
  await mount()
  mocks.create.mockRejectedValueOnce(new Error("External volume is unavailable"))
  fill("worktree-root", "/Volumes/Offline/worktrees")
  fill("worktree-name", "new")
  fill("worktree-branch", "feature/new")
  await settle(async () => { document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })) })
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("External volume is unavailable")
  expect(input("worktree-root").value).toBe("/Volumes/Offline/worktrees")
  expect(mocks.create).toHaveBeenCalledTimes(1)
  expect(mocks.saveRoot).not.toHaveBeenCalled()
})

it("does not open a checkout when the Project binding is rejected", async () => {
  const onOpen = vi.fn()
  appStore.setState({ bindWorkspace: vi.fn().mockRejectedValue(new Error("Project revision changed")) })
  const unknown = listing()
  unknown.repositories[0]!.worktrees[0]!.dirty = null
  unknown.repositories[0]!.worktrees[0]!.error = "Submodule working-copy changes were not inspected"
  mocks.list.mockResolvedValueOnce(unknown)
  await mount(onOpen)
  await settle(async () => buttons("打开并新建会话")[0]!.click())
  expect(onOpen).not.toHaveBeenCalled()
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("Project revision changed")
})

it("opens a valid native path with unknown dirty state through Project binding validation", async () => {
  const onOpen = vi.fn()
  const unknown = listing()
  unknown.repositories[0]!.worktrees[0]!.dirty = null
  unknown.repositories[0]!.worktrees[0]!.error = "Submodule working-copy changes were not inspected"
  mocks.list.mockResolvedValueOnce(unknown)
  await mount(onOpen)
  expect(document.body.textContent).toContain("Submodule working-copy changes were not inspected")
  expect(buttons("打开并新建会话")[0]!.disabled).toBe(false)
  await settle(async () => buttons("打开并新建会话")[0]!.click())
  expect(appStore.getState().bindWorkspace).toHaveBeenCalledWith("project-a", 7, { path: "/Volumes/External/worktrees/existing" })
  expect(onOpen).toHaveBeenCalledWith("project-a", "/Volumes/External/worktrees/existing")
})

it("keeps a prunable unavailable worktree disabled even when status is unknown", async () => {
  const onOpen = vi.fn()
  const unavailable = listing()
  unavailable.repositories[0]!.worktrees[0]!.dirty = null
  unavailable.repositories[0]!.worktrees[0]!.error = "Worktree path is unavailable"
  unavailable.repositories[0]!.worktrees[0]!.prunable = true
  mocks.list.mockResolvedValueOnce(unavailable)
  await mount(onOpen)
  expect(buttons("打开并新建会话")[0]!.disabled).toBe(true)
  await settle(async () => buttons("打开并新建会话")[0]!.click())
  expect(appStore.getState().bindWorkspace).not.toHaveBeenCalled()
  expect(onOpen).not.toHaveBeenCalled()
})


it("shows an escaped raw-byte path as unavailable without opening its label", async () => {
  const onOpen = vi.fn()
  const unavailable = listing()
  Object.assign(unavailable.repositories[0]!.worktrees[0]!, { path: '"/raw/invalid-\\xFF"', path_encoding: "escaped", dirty: null,
    error: "Worktree path contains non-UTF-8 bytes and is displayed as an escaped label" })
  mocks.list.mockResolvedValueOnce(unavailable)
  await mount(onOpen)
  expect(document.body.textContent).toContain("状态未知")
  expect(document.body.textContent).toContain("non-UTF-8")
  expect(buttons("打开并新建会话")[0]!.disabled).toBe(true)
  await settle(async () => buttons("打开并新建会话")[0]!.click())
  expect(appStore.getState().bindWorkspace).not.toHaveBeenCalled()
  expect(onOpen).not.toHaveBeenCalled()
})

it("keeps the original session action and activity beside a formatted inventory timestamp", async () => {
  const inventory = listing()
  inventory.repositories[0]!.worktrees[0]!.sessions[0]!.title = "Check (2026-12-12T07:29:59.316602+00:00)"
  mocks.list.mockResolvedValueOnce(inventory)
  const onSession = vi.fn()
  await mount(vi.fn(), onSession)
  const button = document.querySelector("article time")!.closest("button")!
  expect(button.textContent).toContain("Check")
  expect(button.textContent).toContain("活跃")
  expect(button.textContent).not.toContain("316602")
  button.click()
  expect(onSession).toHaveBeenCalledWith("session-a")
})

it("does not treat an unsuccessful preferences read as an empty saved default", async () => {
  mocks.preferences.mockRejectedValueOnce(new Error("Preferences unavailable"))
  await mount()
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("Preferences unavailable")
  expect(input("worktree-global-root").disabled).toBe(true)
  expect(buttons("保存")[0]!.disabled).toBe(true)
  fill("worktree-name", "new")
  fill("worktree-branch", "feature/new")
  expect(buttons("创建 worktree")[0]!.disabled).toBe(true)
  await settle(() => buttons("刷新")[0]!.click())
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("Preferences unavailable")
  expect(mocks.saveRoot).not.toHaveBeenCalled()
  expect(mocks.create).not.toHaveBeenCalled()
})

it("keeps confirmed Project preferences editable while retrying an unavailable inventory", async () => {
  let release!: (value: ProjectWorktrees) => void
  mocks.list.mockRejectedValueOnce(new Error("Inventory unavailable"))
    .mockReturnValueOnce(new Promise((resolve) => { release = resolve }))
  await mount()
  await settle(() => buttons("刷新")[0]!.click())
  expect(input("worktree-project-root").disabled).toBe(false)
  expect(buttons("保存")[1]!.disabled).toBe(false)
  expect(document.querySelector("form")).toBeNull()
  const next = "/confirmed/project"
  mocks.saveRoot.mockResolvedValueOnce({ default_root: listing().default_root, project_roots: { [project.id]: next } })
  fill("worktree-project-root", next)
  await settle(() => buttons("保存")[1]!.click())
  await settle(() => release(listing()))
  expect(input("worktree-root").value).toBe(next)
  expect(mocks.list).toHaveBeenCalledTimes(2)
  expect(mocks.create).not.toHaveBeenCalled()
})

it("keeps a saved root usable while the post-save inventory read is pending", async () => {
  let release!: (value: ProjectWorktrees) => void
  await mount()
  mocks.list.mockReturnValueOnce(new Promise((resolve) => { release = resolve }))
  mocks.saveRoot.mockResolvedValueOnce({ default_root: "/confirmed", project_roots: {} })
  fill("worktree-global-root", "/confirmed")
  await settle(() => buttons("保存")[0]!.click())
  expect(input("worktree-global-root").disabled).toBe(false)
  expect(buttons("保存")[0]!.disabled).toBe(false)
  expect(input("worktree-root").value).toBe("/confirmed")
  fill("worktree-root", "/one-off")
  await settle(() => release(listing()))
  expect(input("worktree-root").value).toBe("/one-off")
  expect(mocks.create).not.toHaveBeenCalled()
})

it("ignores a late inventory from a Project that is no longer selected", async () => {
  let release!: (value: ProjectWorktrees) => void
  const other = { ...project, id: "project-b", name: "Other Project", project_path: "/repo-b" }
  mocks.list.mockReturnValueOnce(new Promise((resolve) => { release = resolve }))
    .mockResolvedValueOnce({ project_id: other.id, default_root: "/other", repositories: [{ path: "/repo-b", error: null, worktrees: [] }] })
  mocks.preferences.mockResolvedValue({ default_root: "/global", project_roots: { [other.id]: "/other" } })
  await mount()
  await settle(() => appStore.setState({ projects: { [other.id]: other } }))
  expect(mocks.list).toHaveBeenLastCalledWith(other.id)
  await settle(() => release(listing()))
  expect(input("worktree-project-root").value).toBe("/other")
  expect(input("worktree-root").value).toBe("/other")
  expect(repositoryPicker().getAttribute("title")).toBe("/repo-b")
  expect(mocks.create).not.toHaveBeenCalled()
})
