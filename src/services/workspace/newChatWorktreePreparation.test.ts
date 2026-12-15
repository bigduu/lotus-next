import { describe, expect, it, vi } from "vitest"
import { ApiError, NetworkRequestError, RequestTimeoutError } from "@services/api/errors"
import type { ProjectManifest } from "@services/project/types"
import type { GitWorktree, WorktreeRepository } from "./WorktreeService"
import { NewChatWorktreePreparation } from "./newChatWorktreePreparation"

const selection = { repository: "/repo", root: "/trees", name: "task", branch: "task-branch" }
const path = "/trees/task"
// Real Bamboo omits workspace_bindings when empty. Keep this fixture omitted.
function project(revision = 1, bound = false): ProjectManifest {
  return { id: "p1", status: "active", revision, project_path: "/repo",
    ...(bound ? { workspace_bindings: [{ path }] } : {}),
  } as ProjectManifest
}
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}
const source = (repoPath: string): WorktreeRepository => ({ path: repoPath, error: null, worktrees: [] })
const inventory = (repositories = [source("/repo")], defaultRoot: string | null = "/trees") => ({
  project_id: "p1", default_root: defaultRoot, repositories,
})
const ownedWorktree = (ownedPath: string, availability: Partial<GitWorktree> = {}): GitWorktree => ({
  path: ownedPath, project_owned: true, openable: true, branch: "chat/task", head: "abc123",
  locked: false, prunable: false, dirty: false, error: null, occupied: false, sessions: [],
  ...availability,
})

function setup(projectId: string | null = "p1", automatic = false) {
  const dependencies = {
    getProject: vi.fn().mockResolvedValue({ ...project(), new_chat_worktree: automatic }),
    list: vi.fn().mockResolvedValue(inventory()),
    create: vi.fn().mockResolvedValue({ path }),
    bindWorkspace: vi.fn().mockResolvedValue(project(2, true)),
  }
  const ledger = new NewChatWorktreePreparation(projectId, vi.fn(), dependencies)
  if (!automatic) ledger.select(selection)
  return { ledger, ...dependencies }
}

describe("new-chat worktree preparation", () => {
  it.each([
    { repositories: [source("/other"), source("/repo")], expected: "/repo" },
    { repositories: [source("/repo/nested")], expected: "/repo/nested" },
  ])("uses the Project checkout or its only discovered repository ($expected)", async ({ repositories, expected }) => {
    const context = setup("p1", true)
    context.list.mockResolvedValueOnce(inventory(repositories))
    await expect(context.ledger.prepare(() => true, true)).resolves.toBe(path)
    const request = context.create.mock.calls[0][1]
    expect(context.list).toHaveBeenNthCalledWith(1, "p1", { sourcesOnly: true })
    expect(request).toMatchObject({ repository: expected, root: "/trees", name: expect.stringMatching(/^chat-\d{8}-[a-z0-9]{6}$/) })
    expect(request.branch).toBe(`chat/${request.name}`)
    expect(context.bindWorkspace).toHaveBeenCalledExactlyOnceWith("p1", 1, { path })
  })

  it.each([
    { listing: inventory([source("/repo")], null), kind: "missing-root" },
    { listing: inventory([]), kind: "no-source" },
    { listing: inventory([{ ...source("/repo"), error: "Checkout disappeared" }, source("/other")]), kind: "source-unavailable" },
    { listing: inventory([source("/a"), source("/b")]), kind: "ambiguous-source" },
  ])("does not mutate Git when the Project default cannot be resolved ($kind)", async ({ listing, kind }) => {
    const context = setup("p1", true)
    context.list.mockResolvedValueOnce(listing)
    await expect(context.ledger.prepare(() => true, true)).rejects.toMatchObject({ kind })
    expect(context.create).not.toHaveBeenCalled()
    expect(context.bindWorkspace).not.toHaveBeenCalled()
    expect(context.ledger.selection).toBeNull()
    expect(context.ledger.locked).toBe(false)
    await expect(context.ledger.prepare(() => true, true)).resolves.toBe(path)
  })

  it("resolves a manual draft against the latest root and freezes it before dispatch and bind retry", async () => {
    const context = setup()
    const draft = { ...selection, root: null, repository: "/chosen" }
    context.ledger.select(draft)
    context.list.mockResolvedValueOnce(inventory([source("/other"), source("/chosen")], "/new"))
    const response = deferred<{ path: string }>()
    context.create.mockReturnValueOnce(response.promise)
    context.bindWorkspace.mockRejectedValueOnce(new Error("conflict"))
    const first = context.ledger.prepare(() => true)
    const resolved = { ...draft, root: "/new" }
    await vi.waitFor(() => expect(context.create).toHaveBeenCalledExactlyOnceWith("p1", resolved))
    expect(context.ledger.selection).toEqual(resolved)
    context.ledger.select(selection)
    const created = "/new/task"
    response.resolve({ path: created })
    await expect(first).rejects.toMatchObject({ kind: "failed" })
    context.list.mockResolvedValue(inventory([source("/chosen")], "/later"))
    context.bindWorkspace.mockResolvedValue({ ...project(2), workspace_bindings: [{ path: created }] } as ProjectManifest)
    await expect(context.ledger.prepare(() => true)).resolves.toBe(created)
    expect(context.ledger.selection).toEqual(resolved)
    expect(context.create).toHaveBeenCalledOnce()
    expect(context.list.mock.calls.filter(([, options]) => options?.sourcesOnly)).toHaveLength(1)
  })

  it("keeps the resolved root locked when a create acknowledgement is lost", async () => {
    const context = setup()
    context.ledger.select({ ...selection, root: null })
    context.create.mockRejectedValueOnce(new RequestTimeoutError())
    await expect(context.ledger.prepare(() => true)).rejects.toMatchObject({ kind: "uncertain" })
    context.list.mockResolvedValue(inventory([source("/repo")], "/later"))
    await expect(context.ledger.prepare(() => true)).rejects.toMatchObject({ kind: "uncertain" })
    expect(context.ledger.selection).toEqual(selection)
    expect(context.list).toHaveBeenCalledOnce()
    expect(context.create).toHaveBeenCalledExactlyOnceWith("p1", selection)
  })

  it.each([
    { listing: inventory([source("/repo")], null), kind: "missing-root" },
    { listing: inventory([source("/repo")], "../relative"), kind: "invalid" },
    { listing: inventory([source("/other")]), kind: "source-unavailable" },
    { listing: inventory([{ ...source("/repo"), error: "missing" }]), kind: "source-unavailable" },
  ])("preserves inherited drafts when revalidation fails ($kind)", async ({ listing, kind }) => {
    const context = setup()
    const draft = { ...selection, root: null }
    context.ledger.select(draft)
    context.list.mockResolvedValueOnce(listing)
    await expect(context.ledger.prepare(() => true)).rejects.toMatchObject({ kind })
    expect(context.ledger.selection).toEqual(draft)
    expect(context.ledger.locked).toBe(false)
    expect(context.create).not.toHaveBeenCalled()
    await expect(context.ledger.prepare(() => true)).resolves.toBe(path)
    expect(context.create).toHaveBeenCalledExactlyOnceWith("p1", selection)
  })

  it("requires a source before preparing an explicit draft even with automatic mode available", async () => {
    const context = setup("p1", true)
    context.ledger.select({ ...selection, repository: "", root: "" })
    await expect(context.ledger.prepare(() => true, true)).rejects.toMatchObject({ kind: "ambiguous-source" })
    expect(context.getProject).not.toHaveBeenCalled()
    expect(context.create).not.toHaveBeenCalled()
    expect(context.bindWorkspace).not.toHaveBeenCalled()
    expect(context.ledger.locked).toBe(false)
    context.ledger.select(selection)
    await expect(context.ledger.prepare(() => true, false)).resolves.toBe(path)
  })

  it("stops before creation if the user leaves during automatic source discovery", async () => {
    const context = setup("p1", true)
    const discovery = deferred<ReturnType<typeof inventory>>()
    context.list.mockReturnValueOnce(discovery.promise)
    let current = true
    const pending = context.ledger.prepare(() => current, true)
    await vi.waitFor(() => expect(context.list).toHaveBeenCalledOnce())
    current = false
    discovery.resolve(inventory())
    await expect(pending).rejects.toMatchObject({ kind: "context-changed" })
    expect(context.create).not.toHaveBeenCalled()
  })

  it.each([1, 4])("uses server-confirmed Project ownership at revision %s without adding an overlapping binding", async (revision) => {
    const context = setup("p1", true)
    context.create.mockResolvedValueOnce({ path, project_owned_at_revision: 1 })
    context.getProject.mockResolvedValueOnce({ ...project(), new_chat_worktree: true }).mockResolvedValueOnce(project(revision))
    context.list.mockResolvedValueOnce(inventory()).mockResolvedValueOnce(inventory([
      { ...source("/repo"), worktrees: [ownedWorktree(path)] },
    ]))
    await expect(context.ledger.prepare(() => true, true)).resolves.toBe(path)
    expect(context.list).toHaveBeenCalledTimes(revision === 1 ? 1 : 2)
    expect(context.bindWorkspace).not.toHaveBeenCalled()
  })

  it.each([
    { repository: "/Q/repo", workspace_bindings: [{ path: "/Q/repo" }], openable: true },
    { repository: "/P/repo", workspace_bindings: [], openable: undefined },
  ])("uses inventory ownership for a path-only create acknowledgement from $repository", async ({ repository, workspace_bindings, openable }) => {
    const context = setup()
    const ownedPath = "/P/worktrees/task"
    context.ledger.select({ ...selection, repository, root: "/P/worktrees" })
    context.getProject.mockResolvedValue({ ...project(7), project_path: "/P", workspace_bindings })
    context.create.mockResolvedValueOnce({ path: ownedPath })
    context.list.mockResolvedValueOnce(inventory([
      { ...source(repository), worktrees: [ownedWorktree(ownedPath, { openable })] },
    ]))
    context.bindWorkspace.mockRejectedValueOnce(new ApiError("Workspace is already owned by this Project", 409, "Conflict"))

    await expect(context.ledger.prepare(() => true)).resolves.toBe(ownedPath)
    expect(context.list).toHaveBeenCalledExactlyOnceWith("p1")
    expect(context.bindWorkspace).not.toHaveBeenCalled()
    expect(context.create).toHaveBeenCalledExactlyOnceWith("p1", { ...selection, repository, root: "/P/worktrees" })
  })

  it.each([false, undefined])("keeps the CAS binding fallback when the exact inventory entry reports ownership %s", async (project_owned) => {
    const context = setup()
    context.getProject.mockResolvedValueOnce(project(1)).mockResolvedValueOnce(project(7))
    context.list.mockResolvedValueOnce(inventory([
      { ...source("/repo"), worktrees: [ownedWorktree(`${path}-other`), ownedWorktree(path, { project_owned })] },
    ]))
    await expect(context.ledger.prepare(() => true)).resolves.toBe(path)
    expect(context.list).toHaveBeenCalledExactlyOnceWith("p1")
    expect(context.bindWorkspace).toHaveBeenCalledExactlyOnceWith("p1", 7, { path })
  })

  it("uses the binding fallback when a matching inventory entry belongs to a different Project", async () => {
    const context = setup()
    context.list.mockResolvedValueOnce({
      ...inventory([{ ...source("/repo"), worktrees: [ownedWorktree(path)] }]), project_id: "p2",
    })
    await expect(context.ledger.prepare(() => true)).resolves.toBe(path)
    expect(context.bindWorkspace).toHaveBeenCalledExactlyOnceWith("p1", 1, { path })
  })

  it("retries failed ownership discovery without creating or binding the acknowledged checkout again", async () => {
    const context = setup()
    context.list.mockRejectedValueOnce(new NetworkRequestError()).mockResolvedValueOnce(inventory([
      { ...source("/repo"), worktrees: [ownedWorktree(path)] },
    ]))
    await expect(context.ledger.prepare(() => true)).rejects.toMatchObject({ kind: "failed" })
    expect(context.ledger.path).toBe(path)
    expect(context.bindWorkspace).not.toHaveBeenCalled()
    await expect(context.ledger.prepare(() => true)).resolves.toBe(path)
    expect(context.create).toHaveBeenCalledTimes(1)
    expect(context.bindWorkspace).not.toHaveBeenCalled()
  })

  it("retains the acknowledged checkout when the user leaves while reading its ownership", async () => {
    const context = setup()
    const reply = deferred<ReturnType<typeof inventory>>()
    context.list.mockReturnValueOnce(reply.promise)
    let current = true
    const admission = context.ledger.prepare(() => current).catch((error: unknown) => error)
    await vi.waitFor(() => expect(context.list).toHaveBeenCalledOnce())
    current = false
    reply.resolve(inventory())
    await expect(admission).resolves.toMatchObject({ kind: "context-changed" })
    expect(context.ledger.path).toBe(path)
    expect(context.create).toHaveBeenCalledTimes(1)
    expect(context.bindWorkspace).not.toHaveBeenCalled()
  })

  it.each([{ openable: false }, { path_encoding: "escaped" as const }])(
    "reports an owned but unusable checkout (%o) without trying to bind it", async (availability) => {
      const context = setup()
      context.list.mockResolvedValueOnce(inventory([
        { ...source("/repo"), worktrees: [ownedWorktree(path, availability)] },
      ]))
      await expect(context.ledger.prepare(() => true)).rejects.toMatchObject({ kind: "failed" })
      expect(context.ledger.path).toBe(path)
      expect(context.bindWorkspace).not.toHaveBeenCalled()
    },
  )

  it("creates once with frozen config, tolerates omitted bindings, and binds using a fresh revision", async () => {
    const context = setup()
    context.getProject.mockResolvedValueOnce(project(1)).mockResolvedValueOnce(project(7))
    await expect(context.ledger.prepare(() => true)).resolves.toBe(path)
    expect(context.create).toHaveBeenCalledExactlyOnceWith("p1", selection)
    expect(context.bindWorkspace).toHaveBeenCalledExactlyOnceWith("p1", 7, { path })
    expect(context.ledger.path).toBe(path)
    expect(context.ledger.locked).toBe(true)
    context.ledger.select(null)
    expect(context.ledger.selection).toEqual(selection)
  })

  it("keeps the acknowledged path after binding failure and retries binding only with refreshed CAS", async () => {
    const context = setup()
    context.getProject.mockResolvedValueOnce(project(1)).mockResolvedValueOnce(project(2)).mockResolvedValueOnce(project(9))
    context.bindWorkspace.mockRejectedValueOnce(new ApiError("stale revision", 409, "Conflict"))
    await expect(context.ledger.prepare(() => true)).rejects.toMatchObject({ kind: "failed" })
    expect(context.ledger.path).toBe(path)
    await expect(context.ledger.prepare(() => true)).resolves.toBe(path)
    expect(context.create).toHaveBeenCalledTimes(1)
    expect(context.bindWorkspace).toHaveBeenNthCalledWith(2, "p1", 9, { path })
  })

  it("reconciles a binding whose response was lost using the exact acknowledged path", async () => {
    const context = setup()
    context.bindWorkspace.mockRejectedValueOnce(new RequestTimeoutError())
    await expect(context.ledger.prepare(() => true)).rejects.toMatchObject({ kind: "failed" })
    context.getProject.mockResolvedValue(project(8, true))
    await expect(context.ledger.prepare(() => true)).resolves.toBe(path)
    expect(context.create).toHaveBeenCalledTimes(1)
    expect(context.bindWorkspace).toHaveBeenCalledTimes(1)
  })

  it.each([
    new RequestTimeoutError(), new NetworkRequestError(),
    new ApiError("checkout failed after git worktree add", 400, "Bad Request"),
    new ApiError("server failed", 500, "Server Error"),
  ])("fails closed after any dispatched creation error (%s), never retries or unlocks", async (failure) => {
    const context = setup()
    context.create.mockRejectedValue(failure)
    await expect(context.ledger.prepare(() => true)).rejects.toMatchObject({ kind: "uncertain" })
    expect(context.ledger.uncertain).toBe(true)
    expect(context.ledger.locked).toBe(true)
    context.ledger.select({ ...selection, name: "another" })
    expect(context.ledger.selection).toEqual(selection)
    await expect(context.ledger.prepare(() => true)).rejects.toMatchObject({ kind: "uncertain" })
    expect(context.create).toHaveBeenCalledTimes(1)
    expect(context.getProject).toHaveBeenCalledTimes(1)
    expect(context.bindWorkspace).not.toHaveBeenCalled()
  })

  it("does not adopt a matching manifest binding after an unknown create response", async () => {
    const context = setup()
    context.create.mockResolvedValue({})
    await expect(context.ledger.prepare(() => true)).rejects.toMatchObject({ kind: "uncertain" })
    context.getProject.mockResolvedValue(project(10, true))
    await expect(context.ledger.prepare(() => true)).rejects.toMatchObject({ kind: "uncertain" })
    expect(context.ledger.path).toBeNull()
    expect(context.bindWorkspace).not.toHaveBeenCalled()
  })

  it.each([null, ""]) ("validates Project before requests (%s)", async (id) => {
    const context = setup(id)
    await expect(context.ledger.prepare(() => true)).rejects.toMatchObject({ kind: "invalid" })
    expect(context.getProject).not.toHaveBeenCalled()
    expect(context.create).not.toHaveBeenCalled()
    expect(context.ledger.locked).toBe(false)
  })

  it("keeps incomplete local configuration editable and allows corrected submission", async () => {
    const context = setup()
    context.ledger.select({ ...selection, branch: " " })
    await expect(context.ledger.prepare(() => true)).rejects.toMatchObject({ kind: "invalid" })
    expect(context.create).not.toHaveBeenCalled()
    expect(context.ledger.locked).toBe(false)
    context.ledger.select(selection)
    await expect(context.ledger.prepare(() => true)).resolves.toBe(path)
  })

  it.each([
    { name: "../bad" }, { name: "bad/name" }, { name: "a".repeat(81) },
    { root: "relative/path" }, { root: "~/trees" }, { root: "C:relative" }, { root: "/bad\0path" },
    { root: "/bad\npath" }, { branch: "HEAD" }, { branch: "-option" },
  ])("rejects obvious invalid config locally (%j) and remains editable", async (invalid) => {
    const context = setup()
    context.ledger.select({ ...selection, ...invalid })
    await expect(context.ledger.prepare(() => true)).rejects.toMatchObject({ kind: "invalid" })
    expect(context.getProject).not.toHaveBeenCalled()
    expect(context.create).not.toHaveBeenCalled()
    expect(context.ledger.locked).toBe(false)
    context.ledger.select(selection)
    await expect(context.ledger.prepare(() => true)).resolves.toBe(path)
  })

  it.each(["", "   "])("identifies a missing draft root before any request (%j)", async (root) => {
    const context = setup()
    context.ledger.select({ ...selection, root })
    await expect(context.ledger.prepare(() => true)).rejects.toMatchObject({ kind: "missing-root" })
    expect(context.getProject).not.toHaveBeenCalled()
    expect(context.create).not.toHaveBeenCalled()
    context.ledger.select(selection)
    expect(context.ledger.error).toBeNull()
    await expect(context.ledger.prepare(() => true)).resolves.toBe(path)
    expect(context.create).toHaveBeenCalledExactlyOnceWith("p1", selection)
  })

  it("requires the authoritative selected active Project", async () => {
    const context = setup()
    context.getProject.mockResolvedValue({ ...project(), id: "different" })
    await expect(context.ledger.prepare(() => true)).rejects.toMatchObject({ kind: "invalid" })
    expect(context.create).not.toHaveBeenCalled()
  })

  it("does not accept an unconfirmed binding response", async () => {
    const context = setup()
    context.bindWorkspace.mockResolvedValue(project(3))
    await expect(context.ledger.prepare(() => true)).rejects.toMatchObject({ kind: "failed" })
    expect(context.ledger.path).toBe(path)
  })

  it("locks synchronously before awaits and refuses duplicate preparation", async () => {
    const context = setup()
    const reading = deferred<ProjectManifest>()
    context.getProject.mockReturnValueOnce(reading.promise)
    const first = context.ledger.prepare(() => true)
    expect(context.ledger.busy).toBe(true)
    await expect(context.ledger.prepare(() => true)).rejects.toMatchObject({ kind: "failed" })
    reading.resolve(project())
    await expect(first).resolves.toBe(path)
    expect(context.create).toHaveBeenCalledTimes(1)
  })

  it("stops before mutation when context changes during the Project read", async () => {
    const context = setup()
    const reading = deferred<ProjectManifest>()
    context.getProject.mockReturnValueOnce(reading.promise)
    let current = true
    const pending = context.ledger.prepare(() => current)
    current = false
    reading.resolve(project())
    await expect(pending).rejects.toMatchObject({ kind: "context-changed" })
    expect(context.create).not.toHaveBeenCalled()
  })

  it("records a create ACK after navigation but never binds the stale context", async () => {
    const context = setup()
    const creating = deferred<{ path: string }>()
    context.create.mockReturnValue(creating.promise)
    let current = true
    const pending = context.ledger.prepare(() => current)
    await vi.waitFor(() => expect(context.create).toHaveBeenCalledTimes(1))
    current = false
    creating.resolve({ path })
    await expect(pending).rejects.toMatchObject({ kind: "context-changed" })
    expect(context.ledger.path).toBe(path)
    expect(context.ledger.locked).toBe(true)
    expect(context.bindWorkspace).not.toHaveBeenCalled()
    await expect(context.ledger.prepare(() => true)).resolves.toBe(path)
    expect(context.create).toHaveBeenCalledTimes(1)
  })

  it("does not return a ready path if context changed during binding", async () => {
    const context = setup()
    const binding = deferred<ProjectManifest>()
    context.bindWorkspace.mockReturnValueOnce(binding.promise)
    let current = true
    const pending = context.ledger.prepare(() => current)
    await vi.waitFor(() => expect(context.bindWorkspace).toHaveBeenCalledTimes(1))
    current = false
    binding.resolve(project(3, true))
    await expect(pending).rejects.toMatchObject({ kind: "context-changed" })
    expect(context.ledger.path).toBe(path)
  })
})
