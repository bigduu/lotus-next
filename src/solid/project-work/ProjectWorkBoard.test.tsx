import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { changeLocale } from "@shared/i18n/runtime"
import { ApiError } from "@services/api"
import type { ProjectManifest } from "@services/project"
import { projectBoardClient, ProjectBoardPlanningUnavailable, type ProjectBoardPage, type ProjectContext } from "@services/tickets/projectBoard"
import { ticketSnapshot } from "@services/tickets/testFixtures"
import { mountProjectWorkBoard, settle } from "./projectWorkTestHarness"
vi.mock("@services/tickets/projectBoard", async (original) => ({ ...await original<typeof import("@services/tickets/projectBoard")>(), projectBoardClient: { page: vi.fn(), inspect: vi.fn() } }))
let view: ReturnType<typeof mountProjectWorkBoard>
const project = { id: "project", name: "Project", revision: 3, resource_revision: 2, workspace_bindings: [{ path: "/repo/a" }, { path: "/repo/b" }] } as ProjectManifest
const context = (revision: number, path = "/repo/a"): ProjectContext => ({
  project_id: project.id, project_revision: revision, resource_revision: 2,
  workspace_binding: { path }, contract_revision: 1,
  contract: { title: "Work", objective: "Objective", constraints: [], acceptance: [] }, sources: {},
})
const page = (): ProjectBoardPage => ({ ...ticketSnapshot().scope.overview, data: {
  project_id: "project", counts: { todo: 1, doing: 1, testing: 1, done: 1, blocked: 1, cancelled: 1, total: 5 },
  rows: (["ready", "blocked", "submitted", "accepted", "cancelled"] as const).map((state, index) => ({
    ticket: { ...ticketSnapshot().views[0].ticket, id: `work-${index}`, contract: { title: `Work ${index}`, objective: "Objective", constraints: [], acceptance: ["Evidence required"] }, state, blocked: state === "blocked" ? { reason: "Dependency" } : null, scope_id: "scope", depends_on: [], paused: state === "blocked", current_submission: state === "submitted" ? "s" : null },
    stage: (["todo", "doing", "testing", "done", null] as const)[index], context: null, adopted_context: null,
  })),
} })
const click = async (label: string) => { await settle(async () => { const element = [...document.querySelectorAll("button")].find((button) => button.textContent === label); if (!element) throw new Error(label); element.click() }) }
const render = async (owner = true, selectedProject = project) => { await view.update({ ownerAccess: owner, project: selectedProject }) }
beforeEach(async () => {
  await changeLocale("en-US")
  view = mountProjectWorkBoard()
  vi.mocked(projectBoardClient.page).mockReset().mockResolvedValue(page())
  vi.mocked(projectBoardClient.inspect).mockReset().mockResolvedValue({ ...ticketSnapshot().views[0], ticket: page().data.rows[2].ticket, assignments: [{ id: "assignment-A", runtime: { session_id: "owner-session", run_id: "run-id" }, workspace: null, state: "running" }], submissions: [{ id: "s", work_id: "work-2", generation: 1, contract_revision: 1, stale: true, artifacts: [], evidence: ["Historical result"], updated_seq: 10 }] })
})
afterEach(() => view.dispose())
it("renders server stages, blocked overlay, cancelled separately, without mutable or draggable status controls", async () => {
  await render(); await click("Board")
  expect(document.querySelector('section[aria-label="Doing"]')?.textContent).toContain("Work 1")
  expect(document.querySelector('section[aria-label="Doing"]')?.textContent).toContain("Paused")
  expect(document.querySelector('section[aria-label="Accepted"]')?.textContent).toContain("Work 3")
  expect(document.querySelector('section[aria-label="Accepted"]')?.textContent).not.toContain("Work 4")
  expect(document.querySelector('[draggable="true"]')).toBeNull()
  expect(document.body.textContent).toContain("/repo/a")
  expect(document.body.textContent).toContain("/repo/b")
  await click("List")
  expect(document.querySelectorAll('[data-testid^="project-work-work-"]')).toHaveLength(5)
})
it("opens pinned evidence and owner-session detail and closes without changing Work", async () => {
  await render()
  await settle(async () => (document.querySelector('[data-testid="project-work-work-2"]') as HTMLButtonElement).click())
  expect(projectBoardClient.inspect).toHaveBeenCalledWith("work-2", page().snapshot, expect.any(AbortSignal))
  expect(document.body.textContent).toContain("Historical result")
  expect(document.body.textContent).toContain("owner-session")
  await click("Close details")
  expect(document.querySelector('[data-testid="project-work-details"]')).toBeNull()
})
it("does not fetch without owner access and distinguishes unsupported API from empty Work", async () => {
  await render(false)
  expect(projectBoardClient.page).not.toHaveBeenCalled()
  vi.mocked(projectBoardClient.page).mockRejectedValueOnce(new ApiError("missing", 404, "Not Found"))
  await render()
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("does not support")
  expect(document.body.textContent).not.toContain("No explicitly linked Work")
})
it("aborts stale project requests so late results cannot replace newer project data", async () => {
  let finish!: (value: ProjectBoardPage) => void
  vi.mocked(projectBoardClient.page).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
  await render()
  const signal = vi.mocked(projectBoardClient.page).mock.calls[0][3]!
  await render(true, { ...project, id: "another" })
  expect(signal.aborted).toBe(true)
  await settle(async () => { const stale = page(); stale.data.rows[0].ticket.contract.title = "Stale result"; finish(stale) })
  expect(document.body.textContent).not.toContain("Stale result")
})
it("shows unknown counts for incomplete coverage and reloads after cursor expiry", async () => {
  const first = page(); first.coverage = "partial"; first.next_cursor = { commit: first.snapshot.commit, offset: 5, query_hash: "q" }
  vi.mocked(projectBoardClient.page).mockResolvedValueOnce(first).mockRejectedValueOnce(new ApiError("expired", 410, "Gone")).mockResolvedValueOnce(page())
  await render()
  expect(document.body.textContent).toContain("Counts are unknown")
  await click("Load more")
  expect(projectBoardClient.page).toHaveBeenCalledTimes(3)
  expect(vi.mocked(projectBoardClient.page).mock.calls[2][2]).toBeUndefined()
})

it("keeps a planning cursor and its as-of literal together and probes a different project without planning filters", async () => {
  const supported = { ...page(), project_board_planning_v1: true }
  const filtered = { ...supported, next_cursor: { commit: supported.snapshot.commit, offset: 5, query_hash: "overdue-high" } }
  const legacy = page()
  legacy.data.project_id = "legacy"
  vi.mocked(projectBoardClient.page).mockImplementation(async (id, _cancelled, previous, _signal, _sprint, planning) =>
    id === "legacy" ? legacy : planning?.overdue_as_of && !previous ? filtered : supported)
  await render()
  const select = async (id: string, value: string) => settle(() => {
    const control = document.querySelector<HTMLSelectElement>(`[data-testid="${id}"]`)!
    control.value = value
    control.dispatchEvent(new Event("change", { bubbles: true }))
  })
  expect(projectBoardClient.page).toHaveBeenCalledExactlyOnceWith(project.id, false, undefined, expect.any(AbortSignal), null)
  await select("project-work-priority-filter", "high")
  await select("project-work-order", "expected_completion")
  await select("project-work-deadline-filter", "overdue")
  const first = vi.mocked(projectBoardClient.page).mock.calls.at(-1)!
  expect(first[2]).toBeUndefined()
  expect(first[5]).toEqual({ order: "expected_completion", priority: "high", overdue_as_of: expect.stringMatching(/Z$/) })
  await click("Load more")
  const next = vi.mocked(projectBoardClient.page).mock.calls.at(-1)!
  expect(next[2]).toBe(filtered)
  expect(next[5]).toEqual(first[5])
  await render(true, { ...project, id: "legacy" })
  expect(projectBoardClient.page).toHaveBeenLastCalledWith("legacy", false, undefined, expect.any(AbortSignal), null)
  expect(document.querySelector('[data-testid="project-work-order"]')).toBeNull()
  expect(document.querySelector('[data-testid="project-work-planning-unsupported"]')).not.toBeNull()
  expect(document.querySelector('[data-testid="project-work-work-0"]')).not.toBeNull()
})

it.each([
  { failure: new ProjectBoardPlanningUnavailable(), probes: 1 },
  { failure: new ApiError("unknown field priority", 400, "Bad Request"), probes: 2 },
])("opens a fresh unfiltered board after the same Host loses planning support", async ({ failure, probes }) => {
  const supported = { ...page(), project_board_planning_v1: true }
  const legacy = page()
  legacy.data.rows[0].ticket.contract.title = "Legacy Work"
  let currentHost = supported
  vi.mocked(projectBoardClient.page).mockImplementation(async (_id, _cancelled, _previous, _signal, _sprint, planning) => {
    if (planning && currentHost.project_board_planning_v1 !== true) throw failure
    return currentHost
  })
  await render()
  await settle(() => {
    const priority = document.querySelector<HTMLSelectElement>('[data-testid="project-work-priority-filter"]')!
    priority.value = "high"
    priority.dispatchEvent(new Event("change", { bubbles: true }))
  })
  const before = vi.mocked(projectBoardClient.page).mock.calls.length
  currentHost = { ...legacy, project_board_planning_v1: false }
  await click("Refresh")
  const calls = vi.mocked(projectBoardClient.page).mock.calls.slice(before)
  expect(calls.map((call) => call[5])).toEqual([{ priority: "high" }, ...Array(probes).fill(undefined)])
  expect(calls.every((call) => call[2] === undefined)).toBe(true)
  expect(document.querySelector('[data-testid="project-work-planning-unsupported"]')).not.toBeNull()
  expect(document.querySelector('[data-testid="project-work-priority-filter"]')).toBeNull()
  expect(document.body.textContent).toContain("Legacy Work")
  currentHost = supported
  await click("Refresh")
  expect(vi.mocked(projectBoardClient.page).mock.calls.at(-1)?.[5]).toBeUndefined()
  expect(document.querySelector<HTMLSelectElement>('[data-testid="project-work-priority-filter"]')?.value).toBe("all")
})

it("keeps a planning error visible if an unfiltered probe confirms that the Host supports planning", async () => {
  const supported = { ...page(), project_board_planning_v1: true }
  vi.mocked(projectBoardClient.page).mockImplementation(async (_id, _cancelled, _previous, _signal, _sprint, planning) => {
    if (planning) throw new ApiError("invalid priority query", 400, "Bad Request")
    return supported
  })
  await render()
  await settle(() => {
    const priority = document.querySelector<HTMLSelectElement>('[data-testid="project-work-priority-filter"]')!
    priority.value = "low"
    priority.dispatchEvent(new Event("change", { bubbles: true }))
  })
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("invalid priority query")
  expect(document.querySelector<HTMLSelectElement>('[data-testid="project-work-priority-filter"]')?.value).toBe("low")
  expect(document.querySelector('[data-testid="project-work-work-0"]')).toBeNull()
})

it("shows canonical priority and a supplied offset, while distinguishing unset and invalid deadlines", async () => {
  const value = { ...page(), project_board_planning_v1: true }
  value.data.rows[0].ticket.priority = "critical"
  value.data.rows[0].ticket.expected_completion_at = "2020-05-17T00:30:00+08:00"
  value.data.rows[1].ticket.expected_completion_at = "2020-05-17T00:30:00"
  vi.mocked(projectBoardClient.page).mockResolvedValueOnce(value)
  await render()
  const card = (index: number) => document.querySelector(`[data-testid="project-work-work-${index}"]`)!
  expect(card(0).textContent).toContain("Priority: Critical")
  expect(card(0).querySelector("time")?.getAttribute("datetime")).toBe("2020-05-17T00:30:00+08:00")
  expect(card(0).querySelector("[data-deadline-status]")?.getAttribute("data-deadline-status")).toBe("overdue")
  expect(card(1).querySelector("time")).toBeNull()
  expect(card(1).querySelector("[data-deadline-status]")?.getAttribute("data-deadline-status")).toBe("invalid")
  expect(card(2).textContent).toContain("Priority: Medium")
  expect(card(2).querySelector("[data-deadline-status]")?.getAttribute("data-deadline-status")).toBe("unset")
})

it("keeps the selected view pressed after focus moves", async () => {
  await render()
  const find = (name: string) => [...document.querySelectorAll("button")].find((button) => button.textContent === name)!
  expect(find("Board").getAttribute("aria-pressed")).toBe("true")
  expect(find("List").getAttribute("aria-pressed")).toBe("false")
  await click("List")
  await settle(() => find("Refresh").focus())
  expect(find("List").getAttribute("aria-pressed")).toBe("true")
  expect(find("Board").getAttribute("aria-pressed")).toBe("false")
})

it("shows server-authorized pending context separately from the running assignment's adopted version", async () => {
  const value = page()
  const row = value.data.rows[0]
  row.ticket.state = "active"
  row.context = context(2)
  row.pending_context = context(2)
  row.adopted_context = context(1)
  vi.mocked(projectBoardClient.page).mockResolvedValueOnce(value)
  await render()
  const card = document.querySelector('[data-testid="project-work-work-0"]') as HTMLButtonElement
  expect(card.textContent).toContain("Pending context for the next eligible start")
  await settle(async () => card.click())
  expect(document.querySelector('[data-testid="project-work-context-candidate"]')?.textContent).toContain("Project revision 2")
  expect(document.querySelector('[data-testid="project-work-context-pending"]')?.textContent).toContain("Project revision 2")
  expect(document.querySelector('[data-testid="project-work-context-adopted"]')?.textContent).toContain("Project revision 1")
  expect(document.querySelector('[data-testid="project-work-details"]')?.textContent).toContain("The current assignment keeps its adopted context")
  expect(row.adopted_context.project_revision).toBe(1)
})

it.each([null, undefined])("does not infer pending adoption from candidate differences when pending_context is %s", async (pending) => {
  const value = page()
  const row = value.data.rows[0]
  row.context = context(2, "/repo/new-source")
  row.adopted_context = context(1, "/repo/old-source")
  if (pending === null) row.pending_context = null
  vi.mocked(projectBoardClient.page).mockResolvedValueOnce(value)
  await render()
  const card = document.querySelector('[data-testid="project-work-work-0"]') as HTMLButtonElement
  expect(card.textContent).not.toContain("Pending context")
  await settle(async () => card.click())
  expect(document.querySelector('[data-testid="project-work-context-pending"]')).toBeNull()
  expect(document.querySelector('[data-testid="project-work-context-candidate"]')?.textContent).toContain("/repo/new-source")
  expect(document.querySelector('[data-testid="project-work-context-adopted"]')?.textContent).toContain("/repo/old-source")
})

it("retains the last adopted context after an assignment stops without presenting it as a new adoption", async () => {
  const value = page()
  const row = value.data.rows[0]
  row.ticket.active_assignment = null
  row.adopted_context = context(1)
  row.context = context(2)
  row.pending_context = context(2)
  vi.mocked(projectBoardClient.page).mockResolvedValueOnce(value)
  vi.mocked(projectBoardClient.inspect).mockResolvedValueOnce({ ...ticketSnapshot().views[0], ticket: row.ticket, assignments: [] })
  await render()
  await settle(async () => (document.querySelector('[data-testid="project-work-work-0"]') as HTMLButtonElement).click())
  const adopted = document.querySelector('[data-testid="project-work-context-adopted"]')
  expect(adopted?.textContent).toContain("Project revision 1")
  expect(adopted?.previousElementSibling?.textContent).toBe("Last adopted context")
  expect(document.querySelector('[data-testid="project-work-context-pending"]')?.textContent).toContain("Project revision 2")
  expect(document.querySelector('[data-testid="project-work-details"]')?.textContent).not.toContain("owner-session")
})
