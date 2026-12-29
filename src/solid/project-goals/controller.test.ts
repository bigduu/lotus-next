import { createRoot, createSignal, flush } from "solid-js"
import { afterEach, expect, it, vi } from "vitest"
import { apiClient, ApiError } from "@services/api"
import type { ProjectManifest } from "@services/project/types"
import { projectGoalsApi, type ProjectGoal, type ProjectGoals, type ProjectReport, validTickets } from "@services/projectGoals"
import { createGoalController, goalScope } from "./controller"
import { createGoalLauncher, type GoalPanel } from "./launcher"

const mock = vi.hoisted(() => ({ backend: "one" }))
vi.mock("@services/api", async original => ({ ...await original<typeof import("@services/api")>(),
  apiClient: { getOnce: vi.fn(), postOnce: vi.fn() }, getBackendStorageScope: () => mock.backend }))

const get = vi.mocked(apiClient.getOnce)
const post = vi.mocked(apiClient.postOnce)
const state: ProjectGoals = {
  project_id: "alpha", revision: "1", goal: null, reports: [],
  activity: { paused: false, needs_resume: false, scan_enabled: false },
}
const project = (id: string) => ({ id, status: "active", created_at: "2026-01-01T00:00:00Z" }) as ProjectManifest
const panel = (): GoalPanel => ({
  projectId: "alpha", opener: document.createElement("button"), current: () => true,
  project, close: vi.fn(), drafts: new Map(),
})
const action = { action: "pause_activity" } as const
const options = expect.objectContaining({ cache: "no-store", redirect: "error" })
let dispose = () => {}
afterEach(() => {
  dispose()
  vi.restoreAllMocks()
  vi.resetAllMocks()
  vi.useRealTimers()
  mock.backend = "one"
})

async function settle() {
  for (let i = 0; i < 6; i++) { await Promise.resolve(); flush() }
}
async function mount(owner = panel(), id = "alpha") {
  const c = createRoot(cleanup => {
    dispose = cleanup
    return createGoalController(owner, id, goalScope(owner, id)!)
  })
  await settle()
  return c
}

it("loads only counts on Personal Bot and discards the old launcher when the project changes", async () => {
  vi.useFakeTimers()
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false)
  get.mockResolvedValue({ unread: 2, text: "private" })
  const [scope, select] = createSignal<string | null | undefined>()
  const launcher = createRoot(cleanup => {
    dispose = cleanup
    return createGoalLauncher(scope, () => "session", () => ({ alpha: project("alpha") }))
  })
  await settle()
  select("alpha")
  await settle()
  expect(get).not.toHaveBeenCalled()
  const show = launcher.forProject("alpha")!
  show(document.createElement("button"))
  await settle()
  expect(launcher.panel()?.projectId).toBe("alpha")
  select(null)
  await settle()
  show(document.createElement("button"))
  expect(launcher.panel()).toBeUndefined()
  expect(get).toHaveBeenCalledWith("personal/project-reports/status", options)
  expect(launcher.reports()?.unread).toBe(2)
  hidden.mockReturnValue(true)
  await vi.advanceTimersByTimeAsync(25_000)
  expect(get).toHaveBeenCalledTimes(1)
  hidden.mockReturnValue(false)
  launcher.reports()?.open(document.createElement("button"))
  await settle()
  await vi.advanceTimersByTimeAsync(25_000)
  expect(get).toHaveBeenCalledTimes(1)
  select("unknown")
  await settle()
  expect(launcher.panel()).toBeUndefined()
  expect(launcher.forProject("unknown")).toBeUndefined()
})

it("does not admit a cross-project snapshot, a foreign report or incomplete authority", async () => {
  for (const result of [
    { ...state, project_id: "beta" },
    { ...state, activity: { paused: false } },
    { ...state, dispatch_enabled: "false" },
    { ...state, reports: [{ id: "id", project_id: "beta", goal_id: "g", kind: "review",
      text: "private", created_at: "2026-01-01T00:00:00Z", read: false }] },
    { ...state, goal: { mode: "manage" } },
  ]) {
    get.mockResolvedValueOnce(result)
    await expect(projectGoalsApi.load("alpha", new AbortController().signal)).rejects.toThrow()
  }
  await expect(projectGoalsApi.apply(null, action, "1", new AbortController().signal)).rejects.toThrow()
  expect(post).not.toHaveBeenCalled()
})

it("validates observed counts and report origin without inventing evidence for older hosts", async () => {
  const at = "2026-01-01T00:00:00Z"
  const report: ProjectReport = {
    id: "id", project_id: "alpha", goal_id: "g", kind: "progress", text: "latest", created_at: at, read: false,
  }
  const goal: ProjectGoal = {
    id: "g", objective: "ship", acceptance: "smoke tests", ticket_ids: [], mode: "observe", language: "en-US",
    status: "active", created_at: at, expires_at: null, last_check_at: null, next_check_at: null, progress: "ready",
    blocker: null, next_reason: null, reason: null,
  }
  const observed = { ticket_count: 1, accepted_count: 1, worker_count: 0, pending: false, needs_attention: false, observed_at: at }
  const signal = new AbortController().signal
  for (const evidence of [undefined, null, observed]) {
    const response = { ...state, goal: { ...goal, evidence }, reports: [{ ...report, evidence }] }
    get.mockResolvedValueOnce(response)
    await expect(projectGoalsApi.load("alpha", signal)).resolves.toEqual(response)
  }
  for (const change of [
    { ticket_count: -1 }, { ticket_count: Number.MAX_SAFE_INTEGER + 1 }, { accepted_count: -1 }, { accepted_count: 2 },
    { worker_count: -1 }, { worker_count: 0.1 }, { accepted_count: "1" }, { observed_at: "invalid" },
    { pending: "true" }, { needs_attention: undefined },
  ]) {
    const evidence = { ...observed, ...change }
    get.mockResolvedValueOnce({ ...state, goal: { ...goal, evidence } })
    await expect(projectGoalsApi.load("alpha", signal)).rejects.toThrow("Invalid project goal")
    get.mockResolvedValueOnce({ revision: "1", reports: [{ ...report, origin: "manager", evidence }] })
    await expect(projectGoalsApi.load(null, signal)).rejects.toThrow("Invalid project reports")
  }
  get.mockResolvedValueOnce({ revision: "1", reports: [{ ...report, origin: "unknown" }] })
  await expect(projectGoalsApi.load(null, signal)).rejects.toThrow("Invalid project reports")
})

it("binds actions to one exact snapshot and never retries an ambiguous write", async () => {
  get.mockResolvedValueOnce(state)
  const c = await mount()
  post.mockResolvedValueOnce({ ...state, revision: "2" })
  await Promise.all([c.apply(state, action), c.apply(state, action)])
  await settle()
  await c.apply(state, action)
  expect(post).toHaveBeenCalledExactlyOnceWith("projects/alpha/goals/actions",
    { action: "pause_activity", expected_revision: "1" }, options)
  post.mockRejectedValueOnce(new ApiError("sensitive", 503, "unavailable"))
  await c.apply(c.snapshot()!, action)
  await settle()
  expect(c.snapshot()).toBeUndefined()
  expect(c.error()).toBe("followups_uncertain")
  expect(post).toHaveBeenCalledTimes(2)
  expect(get).toHaveBeenCalledTimes(1)
})

it.each([403, 409])("refreshes once after POST %s without resubmitting consent", async code => {
  get.mockResolvedValueOnce(state).mockResolvedValueOnce({ ...state, revision: "3" })
  post.mockRejectedValueOnce(new ApiError("denied", code, "changed"))
  const c = await mount()
  await c.apply(state, action)
  await settle()
  expect(c.snapshot()?.revision).toBe("3")
  expect(c.error()).toBe(code === 403 ? "goals_rejected" : "followups_conflict")
  await c.apply(state, action)
  expect(post).toHaveBeenCalledTimes(1)
  expect(get).toHaveBeenCalledTimes(2)
})

it("clears private data after revocation and isolates drafts by project", async () => {
  get.mockResolvedValueOnce(state).mockResolvedValueOnce({ ...state, project_id: "beta" }).mockResolvedValueOnce(state)
  const owner = panel()
  const draft = { objective: "private", acceptance: "released", tickets: "" }
  const alpha = await mount(owner)
  alpha.saveDraft(draft)
  dispose()
  const beta = await mount(owner, "beta")
  expect(beta.draft()).toBeUndefined()
  dispose()
  const same = await mount(owner)
  expect(same.draft()).toEqual(draft)
  get.mockRejectedValueOnce(new ApiError("denied", 403, "Forbidden"))
  same.refresh()
  await settle()
  expect(same.snapshot()).toBeUndefined()
  expect(same.draft()).toBeUndefined()
  expect(same.error()).toBe("goals_denied")
})

it("rejects stale actions and isolates drafts when the same project moves", async () => {
  get.mockResolvedValue(state)
  const owner = panel()
  const manifest = { ...project("alpha"), project_path: "/old" }
  owner.project = () => manifest
  const before = await mount(owner)
  before.saveDraft({ objective: "old workspace only", acceptance: "private", tickets: "" })
  manifest.project_path = "/new"
  await before.apply(state, action)
  expect(post).not.toHaveBeenCalled()
  expect(before.draft()).toBeUndefined()
  dispose()
  const moved = await mount(owner)
  expect(moved.draft()).toBeUndefined()
  expect(moved.snapshot()).toEqual(state)
})

it("rejects late reads and actions from a previous host", async () => {
  let finish!: (data: ProjectGoals) => void
  get.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  const c = await mount()
  mock.backend = "two"
  finish(state)
  await settle()
  expect(c.snapshot()).toBeUndefined()
  await c.apply(state, action)
  expect(post).not.toHaveBeenCalled()
})

it("aborts an unfinished read on panel close", async () => {
  get.mockReturnValueOnce(new Promise(() => {}))
  await mount()
  dispose()
  expect(get.mock.calls[0][1]?.signal?.aborted).toBe(true)
})

it("validates ticket identifiers by bytes, count and exact identity", () => {
  expect(validTickets([])).toBe(true)
  expect(validTickets(["工".repeat(85)])).toBe(true)
  for (const ids of [["工".repeat(86)], ["x", "x"], [""], ["abc\nxyz"], ["x "],
    Array.from({ length: 13 }, (_, n) => String(n))]) expect(validTickets(ids)).toBe(false)
})
