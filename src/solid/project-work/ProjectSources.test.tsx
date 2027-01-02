import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { apiClient, ApiError, getBackendStorageScope } from "@services/api"
import { jianduMemoryApi } from "@services/memory/jianduMemoryApi"
import type { ProjectManifest } from "@services/project"
import { projectBoardClient, type ProjectBoardPage } from "@services/tickets/projectBoard"
import { ticketSnapshot } from "@services/tickets/testFixtures"
import { workspaceService } from "@services/workspace/WorkspaceService"
import { changeLocale } from "@shared/i18n/runtime"
import { mountProjectWorkBoard, settle } from "./projectWorkTestHarness"
import { decision, relativeFile, ScopeChanged } from "./readProjectSources"

const project: ProjectManifest = { id: "alpha", name: "Alpha", revision: 2, resource_revision: 2,
  status: "active", schema_version: 3, project_path: "/work", project_path_status: "configured",
  workspace_count: 1, workspace_bindings: [], created_at: "2026-11-01", updated_at: "2026-11-01" }
const page: ProjectBoardPage = { ...ticketSnapshot().scope.overview, data: { project_id: "alpha", rows: [],
  counts: { todo: 0, doing: 0, testing: 0, done: 0, blocked: 0, cancelled: 0, total: 0 } } }
const context = { activeSessionId: "s", activeSessionTitle: "S", authoritySessionId: "root",
  authoritySessionTitle: "Root", projectId: project.id }
const file = { name: "plan.md", path: "/work/plan.md", is_directory: false }
let view: ReturnType<typeof mountProjectWorkBoard>
const reuse = vi.fn(() => true)
const props = { project, ownerAccess: true, sourceSession: "s", onReuseSource: reuse }
const sources = () => [...document.querySelectorAll("details")].find(item => item.querySelector("summary")?.textContent === "Project sources")
async function open() {
  await settle(() => {
    sources()!.open = true
    sources()!.dispatchEvent(new Event("toggle"))
  })
  await settle()
}
const choose = async () => {
  await settle(() => sources()!.querySelector<HTMLButtonElement>('[data-source="file"] button')!.click())
  await settle()
}
beforeEach(async () => {
  await changeLocale("en-US")
  vi.spyOn(projectBoardClient, "page").mockResolvedValue(page)
  vi.spyOn(apiClient, "getOnce").mockImplementation(async path => {
    if (path === "projects/alpha") return project
    throw new ApiError("unsupported", 404, "Not Found")
  })
  vi.spyOn(jianduMemoryApi, "resolveProjectContext").mockResolvedValue(context)
  vi.spyOn(jianduMemoryApi, "queryProjectMemories").mockResolvedValue({
    items: [], returnedCount: 0, remainingCount: 0, matchedCount: 0, truncated: false,
  })
  vi.spyOn(workspaceService, "listWorkspaceFiles").mockResolvedValue([file])
  reuse.mockClear()
  view = mountProjectWorkBoard()
})
afterEach(() => {
  view.dispose()
  vi.restoreAllMocks()
})

it("keeps file references relative and rejects other roots, hidden entries and unrepresentable paths", () => {
  expect(relativeFile("/work", "/work/docs/a b.md")).toBe("docs/a b.md")
  expect(relativeFile("C:\\work", "C:\\work\\notes.md")).toBe("notes.md")
  for (const path of ["/work-copy/file", "/work/../file", "/work/.hidden", "/work/a\nb", "/work//absolute"]) {
    expect(relativeFile("/work", path)).toBeUndefined()
  }
})

it("reads only after an owner opens the disclosure and tolerates old Hosts without files or a current project session", async () => {
  await view.update({ ...props, ownerAccess: false })
  expect(sources()).toBeUndefined()
  await view.update({ ...props, sourceSession: null })
  expect(workspaceService.listWorkspaceFiles).not.toHaveBeenCalled()
  vi.mocked(workspaceService.listWorkspaceFiles).mockRejectedValue(new ApiError("legacy", 404, "Not Found"))
  await open()
  expect(sources()!.textContent).toContain("Source missing")
  expect(sources()!.textContent).toContain("Open a conversation")
  expect(jianduMemoryApi.resolveProjectContext).not.toHaveBeenCalled()
})

it("blocks foreign memory before query and does not replace an existing draft", async () => {
  vi.mocked(jianduMemoryApi.resolveProjectContext).mockResolvedValue({ ...context, projectId: "other" })
  await view.update(props)
  await open()
  expect(jianduMemoryApi.queryProjectMemories).not.toHaveBeenCalled()
  expect(sources()!.textContent).toContain("project or source changed")
  reuse.mockReturnValueOnce(false)
  await choose()
  expect(reuse).toHaveBeenCalledWith("@/work/plan.md")
  expect(sources()!.textContent).toContain("existing draft")
})

it("rechecks the project and the file before use and discards a revoked listing", async () => {
  await view.update(props)
  await open()
  vi.mocked(workspaceService.listWorkspaceFiles).mockRejectedValue(new ApiError("no", 403, "Forbidden"))
  await choose()
  expect(sources()!.textContent).toContain("Access denied")
  expect(sources()!.textContent).not.toContain("plan.md")
  expect(reuse).not.toHaveBeenCalled()
})

it("does not reuse a file removed since search", async () => {
  await view.update(props)
  await open()
  vi.mocked(workspaceService.listWorkspaceFiles).mockResolvedValue([])
  await choose()
  expect(sources()!.textContent).toContain("Source missing")
  expect(reuse).not.toHaveBeenCalled()
})

it("invalidates a pending handoff when the active session changes", async () => {
  await view.update(props)
  await open()
  let finish!: (files: typeof file[]) => void
  vi.mocked(workspaceService.listWorkspaceFiles).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  await choose()
  await view.update({ ...props, sourceSession: null })
  await settle(() => finish([file]))
  expect(reuse).not.toHaveBeenCalled()
})

it("rejects a changed resource revision before handing a path to a new conversation", async () => {
  await view.update(props)
  await open()
  vi.mocked(apiClient.getOnce).mockResolvedValue({ ...project, resource_revision: 3 })
  await choose()
  expect(sources()!.textContent).toContain("project or source changed")
  expect(reuse).not.toHaveBeenCalled()
})

it("discards a Jiandu read if the authority changes before it resolves", async () => {
  vi.mocked(jianduMemoryApi.resolveProjectContext).mockResolvedValueOnce(context)
    .mockResolvedValueOnce({ ...context, authoritySessionId: "new-root" })
  vi.spyOn(jianduMemoryApi, "getProjectMemory").mockResolvedValue({ id: "decision", title: "Choice", body: "private",
    status: "active", type: "project", tags: [], keywords: [], entities: [], summary: "summary",
    bodyTruncated: false, retrievalMetadataTruncated: false, createdAt: "2026-11-01", updatedAt: "2026-11-01" })
  await expect(decision({ project, session: "s", host: getBackendStorageScope(),
    signal: new AbortController().signal }, context, "decision")).rejects.toBeInstanceOf(ScopeChanged)
})

it.each(["switched detail", "renamed result"])("does not reuse unseen Jiandu changes after a %s", async scenario => {
  const items = ["a", "b"].map(id => ({ id, title: "Decision " + id, type: "project" as const,
    status: "active" as const, summary: "original", tags: [] }))
  vi.mocked(jianduMemoryApi.queryProjectMemories).mockResolvedValue({
    items, returnedCount: 2, remainingCount: 0, matchedCount: 2, truncated: false,
  })
  let version = "2026-10-01"
  vi.spyOn(jianduMemoryApi, "getProjectMemory").mockImplementation(async (_, id) => {
    const item = items.find(entry => entry.id === id)!
    return { ...item, title: scenario === "renamed result" ? "Renamed" : item.title,
      createdAt: "2026-09-01", updatedAt: version, keywords: [], entities: [],
      body: "Detail " + id, bodyTruncated: false, retrievalMetadataTruncated: false }
  })
  await view.update(props)
  await open()
  const click = async (index: number, action: string) => {
    const row = sources()!.querySelectorAll('[data-source="memory"]')[index]
    const button = [...row.querySelectorAll("button")].find(button => button.textContent === action)!
    await settle(() => button.click())
    await settle()
  }
  if (scenario === "switched detail") {
    await click(0, "View decision")
    expect(sources()!.textContent).toContain("Detail a")
    await click(1, "View decision")
    expect(sources()!.textContent).toContain("Detail b")
    version = "2026-11-01"
  }
  await click(0, "Use in new chat")
  expect(reuse).not.toHaveBeenCalled()
  expect(sources()!.textContent).toContain("project or source changed")
})
