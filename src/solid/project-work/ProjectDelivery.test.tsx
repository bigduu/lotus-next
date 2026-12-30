import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { changeLocale } from "@shared/i18n/runtime"
import { uiText } from "@shared/i18n/text"
import { apiClient, ApiError } from "@services/api"
import { orchestrationClient, type Orchestration } from "@services/chat/orchestration"
import type { ProjectManifest } from "@services/project"
import { projectBoardClient, type BoardWorkView, type ProjectBoardPage } from "@services/tickets/projectBoard"
import { ticketSnapshot } from "@services/tickets/testFixtures"
import { worktreeService } from "@services/workspace/WorktreeService"
import { mountProjectWorkBoard, settle } from "./projectWorkTestHarness"

vi.mock("@services/api", async original => ({ ...await original<typeof import("@services/api")>(),
  apiClient: { get: vi.fn(), post: vi.fn(), postOnce: vi.fn() } }))
vi.mock("@services/tickets/projectBoard", async original => ({ ...await original<typeof import("@services/tickets/projectBoard")>(),
  projectBoardClient: { page: vi.fn(), inspect: vi.fn() } }))
vi.mock("@services/chat/orchestration", () => ({ orchestrationClient: { read: vi.fn() } }))
vi.mock("@services/workspace/WorktreeService", () => ({ worktreeService: { list: vi.fn() } }))

const project = { id: "project", status: "active", name: "Calendar", revision: 3, resource_revision: 1,
  workspace_bindings: [], project_manager_session_id: "manager" } as unknown as ProjectManifest
const at = "2026-12-28T09:00:00Z"
const session = { id: "worker", kind: "root", project_id: project.id, created_at: at }
const summary: Orchestration = {
  session_id: "manager", created_at: at, observed_at: at, scoped_actions_v2: { project_id: project.id, items: [] },
  ready: [], blocked: [], next_action: "wait", delivery_status: "awaiting_evidence", delivery_targets: [{
    observed_at: at, satisfied: false, timed_out: false, observations: ["pending"],
    evidence: { 0: { url: "https://github.com/example/team/pull/42" } },
    request: { delivery_task: "ship", delivery: true, repository: "example/team", base: "dev", head: "a".repeat(40),
      conditions: [{ kind: "ci_passed", target: "42" }] },
  }],
}
const sample = ticketSnapshot()
const ticket = { ...sample.views[0].ticket, scope_id: "scope", depends_on: [] }
const page: ProjectBoardPage = { ...sample.scope.overview!, data: {
  project_id: project.id, counts: { todo: 0, doing: 1, testing: 0, done: 0, blocked: 1, cancelled: 0, total: 1 },
  rows: [{ ticket, stage: "doing", context: null, adopted_context: null }],
} }
const fact: BoardWorkView = { ...sample.views[0], ticket, sections: ["assignments", "requests", "submissions"],
  assignments: [{ id: "assignment-A", work_id: "A", generation: 1, contract_revision: 1, authority_epoch: 1,
    awaiting_request: "q-A", state: "blocked", runtime: { session_id: session.id, run_id: "run" }, workspace: null }],
  managed_admissions: { "assignment-A": { target_session_id: session.id, run_id: "run", target_created_at: at } },
}
const opened = vi.fn()
const props = { ownerAccess: true, project, onOpenSession: async (id: string, verify: () => Promise<boolean>, current: () => boolean) => {
  if (!await verify() || !current()) return false
  opened(id)
  return true
} }
let board: ReturnType<typeof mountProjectWorkBoard>
beforeEach(async () => {
  await changeLocale("en-US")
  vi.resetAllMocks()
  vi.mocked(apiClient.postOnce).mockRejectedValue(new ApiError("Legacy", 404, "Not Found"))
  vi.mocked(apiClient.get).mockResolvedValue({ session })
  vi.mocked(projectBoardClient.page).mockResolvedValue(page)
  vi.mocked(projectBoardClient.inspect).mockResolvedValue(fact)
  vi.mocked(orchestrationClient.read).mockResolvedValue(summary)
  vi.mocked(worktreeService.list).mockRejectedValue(new Error("Older Host"))
  board = mountProjectWorkBoard()
})
afterEach(() => { board.dispose(); vi.useRealTimers() })
const overview = () => document.querySelector<HTMLElement>('[data-testid="project-delivery"]')
const button = (part: string) => [...document.querySelectorAll("button")].find(b => b.textContent?.includes(part))
const enter = async () => {
  await board.update(props)
  expect(orchestrationClient.read).not.toHaveBeenCalled()
  expect(projectBoardClient.inspect).not.toHaveBeenCalled()
  await settle(() => button(uiText("delivery_tab"))!.click())
}

it("reads only on demand, verifies birth and project again on click, and never writes", async () => {
  await enter()
  expect(overview()?.textContent).toContain("Needs you · 1")
  expect(overview()?.textContent).toContain("example/team #42")
  expect(projectBoardClient.inspect).toHaveBeenCalledExactlyOnceWith("A", page.snapshot, expect.any(AbortSignal))
  await settle(() => button("worker")!.click())
  expect(opened).toHaveBeenCalledExactlyOnceWith(session.id)
  expect(apiClient.get).toHaveBeenLastCalledWith("sessions/worker", { signal: expect.any(AbortSignal), cache: "no-store" })
  vi.mocked(apiClient.get).mockResolvedValue({ session: { ...session, created_at: "2026-12-28T10:00:00Z" } })
  await settle(() => button("worker")!.click())
  expect(opened).toHaveBeenCalledTimes(1)
  expect(button("worker")?.disabled).toBe(true)
  expect(vi.mocked(apiClient.post).mock.calls.every(([path]) => path === "tickets/sprints/list")).toBe(true)
  expect(apiClient.postOnce).not.toHaveBeenCalled()
})

it("retains a yielded question after the Worker stops without promoting its historical session", async () => {
  const yielded = { ...ticket, active_assignment: null }
  vi.mocked(projectBoardClient.page).mockResolvedValue({ ...page, data: { ...page.data, rows: [{ ...page.data.rows[0], ticket: yielded }] } })
  vi.mocked(projectBoardClient.inspect).mockResolvedValue({ ...fact, ticket: yielded,
    assignments: [{ ...fact.assignments[0], process_stopped: true }] })
  await enter()
  expect(overview()?.textContent).toContain("Needs you · 1")
  expect(button("worker")).toBeUndefined()
  expect(overview()?.querySelector<HTMLButtonElement>('[data-testid="project-work-A"]')?.disabled).toBe(false)
})

it.each(["another", null])("denies a cross-project or unbound Worker (%s) and ignores a mismatched Manager", async other => {
  vi.mocked(apiClient.get).mockResolvedValue({ session: { ...session, project_id: other } })
  vi.mocked(orchestrationClient.read).mockResolvedValue({ ...summary, scoped_actions_v2: { project_id: "another", items: [] } })
  await enter()
  expect(button("worker")).toBeUndefined()
  expect(overview()?.textContent).not.toContain("example/team")
  expect(overview()?.textContent).toContain("Unconfirmed")
})

it("cancels outstanding reads on permission loss and rejects late data", async () => {
  let release!: (row: BoardWorkView) => void
  vi.mocked(projectBoardClient.inspect).mockReturnValue(new Promise(resolve => { release = resolve }))
  await enter()
  const signal = vi.mocked(projectBoardClient.inspect).mock.calls[0][2]!
  expect(signal.aborted).toBe(false)
  await board.update({ ...props, ownerAccess: false })
  expect(signal.aborted).toBe(true)
  await settle(() => release(fact))
  expect(overview()).toBeNull()
  expect(button("Delivery")).toBeUndefined()
  expect(apiClient.get).not.toHaveBeenCalledWith("sessions/worker", expect.anything())
})

it("removes links when offline and when an observation expires without a board revision", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] })
  await enter()
  expect(button("example/team")).toBeDefined()
  await settle(() => vi.advanceTimersByTime(900_000))
  expect(button("example/team")).toBeUndefined()
  expect(overview()?.textContent).toContain("Unconfirmed")
  await settle(() => window.dispatchEvent(new Event("offline")))
  expect(overview()?.querySelector("button")).toBeNull()
})

it("keeps partial and legacy snapshots read-only and suppresses stale pointers after refresh", async () => {
  vi.mocked(projectBoardClient.page).mockResolvedValueOnce({ ...page, truncated: true, omitted_count: 1 })
  vi.mocked(projectBoardClient.inspect).mockResolvedValue({ ...fact, sections: undefined })
  vi.mocked(orchestrationClient.read).mockResolvedValue(undefined)
  await enter()
  expect(overview()?.querySelector("button")).toBeNull()
  expect(projectBoardClient.inspect).not.toHaveBeenCalled()
  await settle(() => button("Refresh")!.click())
  expect(overview()?.querySelector("button")?.disabled).toBe(true)
  expect(overview()?.textContent).toContain("Record unavailable")
  expect(overview()?.textContent).toContain("some unchecked")
  expect(button("worker")).toBeUndefined()
})

it("marks an incomplete count until the last question is loaded and preserves the expanded rows on refresh", async () => {
  const ready = Array.from({ length: 12 }, (_, i) => ({ ...page.data.rows[0],
    ticket: { ...ticket, id: "r-" + i, active_assignment: null, state: "ready" as const } }))
  vi.mocked(projectBoardClient.page).mockResolvedValue({ ...page, data: { ...page.data, rows: [...ready, ...page.data.rows] } })
  await enter()
  expect(overview()?.textContent).toContain("some unchecked")
  expect(projectBoardClient.inspect).not.toHaveBeenCalled()
  await settle(() => button("Show more")!.click())
  expect(overview()?.textContent).toContain("Needs you · 1")
  expect(overview()?.textContent).not.toContain("some unchecked")
  await settle(() => button("Refresh")!.click())
  expect(overview()?.querySelectorAll("[data-delivery-ticket]")).toHaveLength(13)
  expect(overview()?.textContent).toContain("Needs you · 1")
})

it("loads a dozen rows at a time with at most three concurrent reads", async () => {
  const rows = Array.from({ length: 15 }, (_, i) => ({ ...page.data.rows[0], ticket: { ...ticket, id: "t-" + i } }))
  vi.mocked(projectBoardClient.page).mockResolvedValue({ ...page, data: { ...page.data, rows } })
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  vi.mocked(projectBoardClient.inspect).mockImplementation(async () => { await pending; return fact })
  await enter()
  expect(projectBoardClient.inspect).toHaveBeenCalledTimes(3)
  await settle(() => release())
  expect(projectBoardClient.inspect).toHaveBeenCalledTimes(12)
  await settle(() => button("Show more")!.click())
  expect(projectBoardClient.inspect).toHaveBeenCalledTimes(15)
  expect(overview()?.querySelectorAll("[data-delivery-ticket]")).toHaveLength(15)
})
