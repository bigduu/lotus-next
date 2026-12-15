import { beforeEach, describe, expect, it, vi } from "vitest"

const api = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  patch: vi.fn(),
  request: vi.fn(),
}))

vi.mock("@services/api", () => ({
  apiClient: api,
  isApiError: (e: unknown) =>
    typeof e === "object" && e !== null && "status" in (e as Record<string, unknown>),
}))

import { confirmedProjectRevision, createProjectSlice, type ProjectSlice } from "../projectSlice"
import { createSliceHarness } from "./sliceHarness"
import type { ProjectManifest } from "@services/project"

type Store = ProjectSlice & {
  chats: unknown[]
  currentSessionId: string | null
}

const createStore = () =>
  createSliceHarness<Store>(
    createProjectSlice as never,
    { chats: [], currentSessionId: null },
  )

const manifest = (id: string, overrides: Partial<ProjectManifest> = {}): ProjectManifest => ({
  id,
  name: `Project ${id}`,
  status: "active",
  revision: 1,
  resource_revision: 1,
  project_path: `/tmp/${id}`,
  project_path_status: "configured",
  workspace_count: 1,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
  schema_version: 2,
  workspace_bindings: [],
  ...overrides,
})

const summaryOf = ({ schema_version: _s, workspace_bindings: _w, ...summary }: ProjectManifest) =>
  summary

describe("projectSlice", () => {
  let store: ReturnType<typeof createStore>
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    store = createStore()
  })

  it("discards a saved default even with a single eligible Project", async () => {
    localStorage.setItem("lotus_active_project_v1", JSON.stringify({ projectId: "p1" }))
    store = createStore()
    api.get.mockReturnValueOnce(
      Promise.resolve({
        projects: [summaryOf(manifest("p1")), summaryOf(manifest("p2", { status: "archived" }))],
      }),
    )
    await store.getState().loadProjects()

    expect(store.getState().projectsAvailable).toBe(true)
    expect(Object.keys(store.getState().projects).sort()).toEqual(["p1", "p2"])
    expect(localStorage.getItem("lotus_active_project_v1")).toBeNull()
  })

  it("marks the API unavailable on 404 without clearing unknown availability otherwise", async () => {
    api.get.mockRejectedValueOnce(Object.assign(new Error("not found"), { status: 404 }))
    await expect(store.getState().loadProjects()).rejects.toBeDefined()
    expect(store.getState().projectsAvailable).toBe(false)
  })

  it("creates a Project without assigning future drafts to it", async () => {
    api.post.mockReturnValueOnce(Promise.resolve(manifest("p9")))
    await store.getState().createProject({ name: "New", project_path: "/tmp/p9" })

    expect(store.getState().projects["p9"]?.name).toBe("Project p9")
    expect(localStorage.getItem("lotus_active_project_v1")).toBeNull()
  })

  it("archives a Project without storing a new destination", async () => {
    api.get.mockReturnValueOnce(
      Promise.resolve({ projects: [summaryOf(manifest("p1"))] }),
    )
    await store.getState().loadProjects()
    expect(localStorage.getItem("lotus_active_project_v1")).toBeNull()

    api.post.mockReturnValueOnce(
      Promise.resolve(manifest("p1", { status: "archived", revision: 2 })),
    )
    await store.getState().archiveProject("p1", 1)

    expect(store.getState().projects["p1"]?.status).toBe("archived")
    expect(localStorage.getItem("lotus_active_project_v1")).toBeNull()
  })

  it("tombstones projects that 404 in ensureProject", async () => {
    api.get.mockRejectedValueOnce(Object.assign(new Error("gone"), { status: 404 }))
    await store.getState().ensureProject("missing")
    expect(store.getState().projectsMissing["missing"]).toBe(true)
  })

  it("keeps the sidebar snapshot's CAS revision while a newer feed event awaits its payload", async () => {
    const sidebar = { sections: [], session_sections: {}, hidden_legacy: false }
    api.get.mockResolvedValueOnce({ projects: [summaryOf(manifest("p1", { sidebar }))] })
    await store.getState().loadProjects()
    let reply!: (project: ProjectManifest) => void
    api.get.mockReturnValueOnce(new Promise((resolve) => { reply = resolve }))
    store.getState().applyProjectEvent({ type: "project_updated", project_id: "p1", revision: 2 })
    const pending = store.getState().projects.p1!
    expect(pending.revision).toBe(2)
    expect(pending.sidebar).toEqual(sidebar)
    expect(confirmedProjectRevision(pending)).toBe(1)
    reply(manifest("p1", { revision: 2, sidebar: { ...sidebar, hidden_legacy: true } }))
    await store.getState().ensureProject("p1", { force: true })
    expect(confirmedProjectRevision(store.getState().projects.p1!)).toBe(2)
    expect(store.getState().projects.p1!.sidebar?.hidden_legacy).toBe(true)
  })

  it("refreshes the Project again if a shared read predates a Manager update", async () => {
    api.get.mockResolvedValueOnce({ projects: [summaryOf(manifest("p1"))] })
    await store.getState().loadProjects()
    let staleReply!: (project: ProjectManifest) => void
    api.get.mockReturnValueOnce(new Promise((resolve) => { staleReply = resolve }))
    const first = store.getState().ensureProject("p1", { force: true })
    store.getState().applyProjectEvent({ type: "project_updated", project_id: "p1", revision: 3 })
    api.get.mockResolvedValueOnce(manifest("p1", { revision: 3, project_manager_session_id: "new-manager" }))
    staleReply(manifest("p1", { revision: 2, project_manager_session_id: null }))
    await first
    await vi.waitFor(() => {
      expect(store.getState().projects.p1?.project_manager_session_id).toBe("new-manager")
    })
    expect(api.get).toHaveBeenCalledTimes(3)
  })
})
