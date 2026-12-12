import { beforeEach, describe, expect, it, vi } from "vitest"

const api = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  patch: vi.fn(),
  request: vi.fn(),
}))

vi.mock("@services/api", () => ({ apiClient: api, isApiError: (e: { status?: number }) => typeof e === "object" && e !== null && "status" in e }))

import { projectService } from "./ProjectService"

const ok = <T,>(value: T) => Promise.resolve(value)

describe("ProjectService", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it("reads the Project category inventory without rewriting names", async () => {
    const categories = [{ name: "*", session_count: 2 }, { name: "__new__", session_count: 1 }]
    const { signal } = new AbortController()
    api.get.mockResolvedValueOnce({ categories })
    await expect(projectService.sessionCategories("id/a", signal)).resolves.toEqual(categories)
    expect(api.get).toHaveBeenCalledExactlyOnceWith("projects/id%2Fa/session-categories", { signal, cache: "no-store" })
  })

  it.each([
    { categories: null },
    { categories: [{ name: "Support", session_count: -1 }] },
    { categories: [{ name: "A", session_count: 1 }, { name: "A", session_count: 2 }] },
  ])("rejects an invalid category inventory (%j)", async (response) => {
    api.get.mockResolvedValueOnce(response)
    await expect(projectService.sessionCategories("alpha", new AbortController().signal)).rejects.toThrow()
  })

  it("lists projects via GET projects", async () => {
    api.get.mockReturnValueOnce(ok({ projects: [] }))
    await projectService.listProjects()
    expect(api.get).toHaveBeenCalledWith("projects", expect.anything())
  })

  it("opens the manager through the exact Project endpoint", async () => {
    api.post.mockReturnValueOnce(ok({ project_id: "fixture project", session_id: "manager-id" }))
    await expect(projectService.openProjectManager("fixture project")).resolves.toBe("manager-id")
    expect(api.post).toHaveBeenCalledWith("projects/fixture%20project/manager", {}, expect.anything())
  })

  it("rejects a manager receipt for a different Project", async () => {
    api.post.mockReturnValueOnce(ok({ project_id: "other-project", session_id: "manager-id" }))
    await expect(projectService.openProjectManager("fixture-project")).rejects.toThrow("Invalid Project Manager response")
  })

  it("sends If-Match CAS headers on patch", async () => {
    api.patch.mockReturnValueOnce(ok({}))
    await projectService.patchProject("p1", 7, { name: "Renamed" })
    expect(api.patch).toHaveBeenCalledWith(
      "projects/p1",
      { name: "Renamed" },
      expect.objectContaining({ headers: { "If-Match": '"7"' } }),
    )
  })

  it("unbinds a workspace via DELETE with a JSON body", async () => {
    api.request.mockReturnValueOnce(ok({}))
    await projectService.unbindWorkspace("p1", 9, { path: "/tmp/w" })
    expect(api.request).toHaveBeenCalledWith(
      "DELETE",
      "projects/p1/workspaces",
      expect.objectContaining({
        headers: { "If-Match": '"9"' },
        body: JSON.stringify({ path: "/tmp/w" }),
      }),
    )
  })
})
