import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { changeLocale } from "@shared/i18n/runtime"
import { ApiError } from "@services/api"
import type { ProjectManifest } from "@services/project"
import { projectBoardClient, ProjectBoardPlanningUnavailable, type ProjectBoardPage, type ProjectContext } from "@services/tickets/projectBoard"
import { ticketSnapshot } from "@services/tickets/testFixtures"
import { mountProjectWorkBoard, settle } from "./projectWorkTestHarness"
vi.mock("@services/tickets/projectBoard", async (original) => ({ ...await original<typeof import("@services/tickets/projectBoard")>(),
  projectBoardClient: { page: vi.fn(), inspect: vi.fn(), planningBinding: vi.fn(), setPlanningMetadata: vi.fn() } }))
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
const planningEditor = () => document.querySelector('[data-testid="project-work-planning-controls"]')!
const planningDeadline = () => planningEditor().querySelector<HTMLInputElement>("input")!
const savePlanning = () => planningEditor().querySelector<HTMLButtonElement>('button[type="submit"]')!
async function planningFixture(id: string) {
  const activeProject = { ...project, id, status: "active" } as const
  const original = { ...page(), project_board_planning_v1: true }
  original.data.project_id = id
  const binding = { scope_id: "scope", supervisor_session_id: "owner", binding_revision: 2 }
  let canonical: ProjectBoardPage = original
  vi.mocked(projectBoardClient.page).mockImplementation(async () => canonical)
  vi.mocked(projectBoardClient.planningBinding).mockResolvedValue(binding)
  const open = async () => {
    await render(true, activeProject)
    await settle(() => document.querySelector<HTMLButtonElement>('[data-testid="project-work-work-0"]')!.click())
  }
  await open()
  return { activeProject, original, binding, publish: (value: ProjectBoardPage) => { canonical = value } }
}
const enterPlanningDeadline = (value: string) => settle(() => {
  const input = planningDeadline()
  input.value = value
  input.dispatchEvent(new Event("input", { bubbles: true }))
})
beforeEach(async () => {
  await changeLocale("en-US")
  view = mountProjectWorkBoard()
  vi.mocked(projectBoardClient.page).mockReset().mockResolvedValue(page())
  vi.mocked(projectBoardClient.planningBinding).mockReset().mockResolvedValue(null)
  vi.mocked(projectBoardClient.setPlanningMetadata).mockReset()
  vi.mocked(projectBoardClient.inspect).mockReset().mockResolvedValue({ ...ticketSnapshot().views[0], ticket: page().data.rows[2].ticket, assignments: [{ id: "assignment-A", runtime: { session_id: "owner-session", run_id: "run-id" }, workspace: null, state: "running" }], submissions: [{ id: "s", work_id: "work-2", generation: 1, contract_revision: 1, stale: true, artifacts: [], evidence: ["Historical result"], updated_seq: 10 }] })
})
afterEach(() => view.dispose())

it("saves planning from the production detail using the current scope and Work revision", async () => {
  const editableProject = { ...project, id: "planning-editor", status: "active" } as const
  const first = { ...page(), project_board_planning_v1: true }
  first.data.project_id = editableProject.id
  first.data.rows[0].ticket.generation = 0
  first.data.rows[0].ticket.state = "draft"
  const binding = { scope_id: "scope", supervisor_session_id: "owner", binding_revision: 2 }
  const expected = "2032-04-08T00:15:01.1234+09:30"
  let displayed = first
  vi.mocked(projectBoardClient.page).mockImplementation(async () => displayed)
  vi.mocked(projectBoardClient.planningBinding).mockResolvedValue(binding)
  vi.mocked(projectBoardClient.setPlanningMetadata).mockImplementation(async (command) => {
    displayed = structuredClone(first)
    displayed.snapshot = { ...first.snapshot, seq: first.snapshot.seq + 1, commit: "planning-save" }
    displayed.index_seq = displayed.snapshot.seq
    const ticket = displayed.data.rows[0].ticket
    ticket.record_revision += 1
    ticket.priority = "high"
    ticket.expected_completion_at = expected
    return { operationId: command.operation_id, committedSeq: displayed.snapshot.seq }
  })

  await render(true, editableProject)
  await settle(() => document.querySelector<HTMLButtonElement>('[data-testid="project-work-work-0"]')!.click())
  const editor = document.querySelector('[data-testid="project-work-planning-controls"]')
  expect(editor).not.toBeNull()
  const priority = editor!.querySelector("select")!
  const deadline = editor!.querySelector("input")!
  await settle(() => {
    priority.value = "high"
    priority.dispatchEvent(new Event("change", { bubbles: true }))
    deadline.value = expected
    deadline.dispatchEvent(new Event("input", { bubbles: true }))
  })
  await settle(() => editor!.querySelector<HTMLButtonElement>('button[type="submit"]')!.click())
  expect(projectBoardClient.setPlanningMetadata).toHaveBeenCalledExactlyOnceWith({
    operation_id: expect.any(String), binding, expected_seq: first.snapshot.seq, expected_epoch: first.snapshot.authority_epoch,
    operations: [{ op: "set_planning_metadata", ticket_id: "work-0", expected_record_revision: first.data.rows[0].ticket.record_revision,
      priority: "high", expected_completion_at: expected }],
  })
  expect(document.querySelector(`time[datetime="${expected}"]`)).not.toBeNull()
})

it("retains an edited deadline after conflict and preserves the newly read priority before the owner saves again", async () => {
  const fixture = await planningFixture("planning-conflict")
  const deadline = "2032-08-12T23:05:00-05:30"
  await enterPlanningDeadline(deadline)
  const concurrent = structuredClone(fixture.original)
  concurrent.snapshot = { ...concurrent.snapshot, seq: concurrent.snapshot.seq + 1, commit: "other-owner-edit" }
  concurrent.index_seq = concurrent.snapshot.seq
  concurrent.data.rows[0].ticket.priority = "critical"
  concurrent.data.rows[0].ticket.record_revision += 1
  fixture.publish(concurrent)
  vi.mocked(projectBoardClient.setPlanningMetadata)
    .mockRejectedValueOnce(new ApiError("stale scope", 409, "Conflict"))
    .mockImplementationOnce(async (request) => ({ operationId: request.operation_id, committedSeq: request.expected_seq + 1 }))

  await settle(() => savePlanning().click())
  expect(planningEditor().textContent).toContain("The ticket snapshot changed")
  expect(planningDeadline().value).toBe(deadline)
  expect(savePlanning().disabled).toBe(true)
  await click("Reload ticket")
  expect(planningDeadline().value).toBe(deadline)
  expect(planningEditor().querySelector("select")?.value).toBe("critical")
  expect(projectBoardClient.setPlanningMetadata).toHaveBeenCalledOnce()
  await settle(() => savePlanning().click())
  expect(projectBoardClient.setPlanningMetadata).toHaveBeenLastCalledWith(expect.objectContaining({
    expected_seq: concurrent.snapshot.seq,
    operations: [{ op: "set_planning_metadata", ticket_id: "work-0", expected_record_revision: concurrent.data.rows[0].ticket.record_revision,
      priority: "critical", expected_completion_at: deadline }],
  }))
})

it("retains an uncertain request on pane reopening and only replays its exact command after checking the same binding", async () => {
  const fixture = await planningFixture("planning-uncertain")
  const deadline = "2032-08-12T23:05:00+02:00"
  await enterPlanningDeadline(deadline)
  vi.mocked(projectBoardClient.setPlanningMetadata).mockRejectedValueOnce(new TypeError("Transport closed"))
    .mockImplementationOnce(async (request) => ({ operationId: request.operation_id, committedSeq: request.expected_seq + 1 }))
  await settle(() => savePlanning().click())
  const original = vi.mocked(projectBoardClient.setPlanningMetadata).mock.calls[0][0]
  expect(planningEditor().textContent).toContain("Bamboo may have saved this request")
  expect(savePlanning().disabled).toBe(true)

  view.dispose()
  view = mountProjectWorkBoard()
  await render(true, fixture.activeProject)
  expect(document.body.textContent).toContain(original.operation_id)
  expect(projectBoardClient.setPlanningMetadata).toHaveBeenCalledOnce()
  vi.mocked(projectBoardClient.planningBinding).mockResolvedValueOnce({ ...fixture.binding, binding_revision: 3 })
  await click("Retry same operation")
  expect(projectBoardClient.setPlanningMetadata).toHaveBeenCalledOnce()
  expect(document.body.textContent).toContain("The current Bamboo scope cannot verify the original operation.")
  await settle(() => document.querySelector<HTMLButtonElement>('[data-testid="project-work-work-0"]')!.click())
  expect(planningDeadline().value).toBe(deadline)
  expect(savePlanning().disabled).toBe(true)
  await click("Retry same operation")
  expect(projectBoardClient.setPlanningMetadata).toHaveBeenCalledTimes(2)
  expect(projectBoardClient.setPlanningMetadata).toHaveBeenLastCalledWith(original)
  expect(document.body.textContent).toContain("Bamboo saved the planning fields")
})

it("keeps other Work drafts when saving a Work whose details were closed", async () => {
  const fixture = await planningFixture("planning-drafts")
  const firstDeadline = "2032-08-12T23:05:00+02:00"
  const secondDeadline = "2032-09-01T09:00:00+02:00"
  const open = (work: number) => settle(() =>
    document.querySelector<HTMLButtonElement>(`[data-testid="project-work-work-${work}"]`)!.click())
  await enterPlanningDeadline(firstDeadline)
  await open(1)
  await enterPlanningDeadline(secondDeadline)
  await open(0)
  expect(planningDeadline().value).toBe(firstDeadline)

  type Receipt = Awaited<ReturnType<typeof projectBoardClient.setPlanningMetadata>>
  let finish!: (receipt: Receipt) => void
  vi.mocked(projectBoardClient.setPlanningMetadata).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
  await settle(() => savePlanning().click())
  const sent = vi.mocked(projectBoardClient.setPlanningMetadata).mock.calls[0][0]
  await open(1)
  expect(planningDeadline().value).toBe(secondDeadline)
  const next = structuredClone(fixture.original)
  next.snapshot = { ...next.snapshot, seq: next.snapshot.seq + 1, commit: "planning-save" }
  next.index_seq = next.snapshot.seq
  next.data.rows[0].ticket.record_revision += 1
  next.data.rows[0].ticket.expected_completion_at = firstDeadline
  fixture.publish(next)
  await settle(() => finish({ operationId: sent.operation_id, committedSeq: next.snapshot.seq }))

  expect(planningDeadline().value).toBe(secondDeadline)
  await open(0)
  expect(planningDeadline().value).toBe(firstDeadline)
  expect(document.body.textContent).not.toContain("Reload ticket")
  expect(document.body.textContent).toContain("Bamboo saved the planning fields")
})

it("allows draft review when the same owner scope certifies a replay revision conflict", async () => {
  const fixture = await planningFixture("planning-replay-conflict")
  const deadline = "2032-08-12T23:05:00+02:00"
  await enterPlanningDeadline(deadline)
  vi.mocked(projectBoardClient.setPlanningMetadata).mockRejectedValueOnce(new TypeError("Transport closed"))
    .mockRejectedValueOnce(new ApiError("idempotency_conflict", 409, "Conflict"))
    .mockRejectedValueOnce(new ApiError("revision_conflict", 409, "Conflict"))
  await settle(() => savePlanning().click())
  const original = vi.mocked(projectBoardClient.setPlanningMetadata).mock.calls[0][0]
  const concurrent = structuredClone(fixture.original)
  concurrent.snapshot = { ...concurrent.snapshot, seq: concurrent.snapshot.seq + 1, commit: "other-update" }
  concurrent.index_seq = concurrent.snapshot.seq
  fixture.publish(concurrent)

  await click("Retry same operation")
  expect(planningEditor().textContent).toContain("Bamboo may have saved this request")
  await click("Retry same operation")
  expect(planningEditor().textContent).toContain("The ticket snapshot changed")
  expect(projectBoardClient.setPlanningMetadata).toHaveBeenCalledTimes(3)
  expect(projectBoardClient.setPlanningMetadata).toHaveBeenNthCalledWith(2, original)
  expect(projectBoardClient.setPlanningMetadata).toHaveBeenNthCalledWith(3, original)

  fixture.publish(structuredClone(concurrent))
  await click("Reload ticket")
  expect(planningDeadline().value).toBe(deadline)
  expect(savePlanning().disabled).toBe(false)
  expect(projectBoardClient.setPlanningMetadata).toHaveBeenCalledTimes(3)
})

it("preserves the snapshot instant and counts without repeating an empty state in each column", async () => {
  const empty = { ...page(), project_board_planning_v1: true }
  empty.data.rows = []
  empty.data.counts = { todo: 0, doing: 0, testing: 0, done: 0, blocked: 0, cancelled: 0, total: 0 }
  vi.mocked(projectBoardClient.page).mockResolvedValue(empty)
  await render()
  expect(document.querySelectorAll("[data-stage]")).toHaveLength(4)
  expect(document.querySelectorAll("[data-stage] p")).toHaveLength(0)
  expect(document.body.textContent).toContain("No tickets are explicitly linked")
  expect(document.body.textContent).toContain("Describe the first ticket")
  const instant = document.querySelector<HTMLTimeElement>("time[title]")!
  expect(instant.title).toBe(instant.dateTime)
  expect(instant.textContent).toBe(new Intl.DateTimeFormat("en-US", {
    dateStyle: "medium", timeStyle: "short",
  }).format(new Date(instant.dateTime)))
})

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
  expect(document.body.textContent).not.toContain("No tickets are explicitly linked")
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

it("opens a manager's Inspector link on the current Project board and lets the user close it", async () => {
  await view.update({ ownerAccess: true, project, initialTicketId: "work-2" })
  await settle()
  const detail = document.querySelector<HTMLElement>("[data-project-work-task-detail]")
  expect(detail?.getAttribute("aria-label")).toBe("Work 2")
  await settle(() => detail?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })))
  expect(document.querySelector("[data-project-work-task-detail]")).toBeNull()
})

it("does not substitute a different card when the Inspector selection has disappeared", async () => {
  await view.update({ ownerAccess: true, project, initialTicketId: "removed" })
  await settle()
  expect(document.querySelector("[data-project-work-task-detail]")).toBeNull()
})

it("follows an Inspector link across the board snapshot until the selected Ticket appears", async () => {
  const first = page(), second = page(), last = page()
  first.data.rows.length = 1
  second.data.rows.length = 2
  first.next_cursor = { commit: first.snapshot.commit, offset: 1, query_hash: "cards" }
  second.next_cursor = { ...first.next_cursor, offset: 2 }
  vi.mocked(projectBoardClient.page).mockResolvedValueOnce(first).mockResolvedValueOnce(second).mockResolvedValueOnce(last)
  await view.update({ ownerAccess: true, project, initialTicketId: "work-2" })
  await settle()
  await settle()
  await settle()
  expect(vi.mocked(projectBoardClient.page).mock.calls.map((call) => call[2])).toEqual([undefined, first, second])
  expect(document.querySelector("[data-project-work-task-detail]")?.getAttribute("aria-label")).toBe("Work 2")
})

it("lets a manual choice supersede a pending Inspector link", async () => {
  const first = page()
  first.data.rows.length = 1
  first.next_cursor = { commit: first.snapshot.commit, offset: 1, query_hash: "cards" }
  let finish!: (value: ProjectBoardPage) => void
  vi.mocked(projectBoardClient.page).mockResolvedValueOnce(first).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  await view.update({ ownerAccess: true, project, initialTicketId: "work-2" })
  await settle()
  await settle(() => document.querySelector<HTMLButtonElement>('[data-testid="project-work-work-0"]')!.click())
  await settle(() => finish(page()))
  expect(document.querySelector("[data-project-work-task-detail]")?.getAttribute("aria-label")).toBe("Work 0")
})
