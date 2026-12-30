import { rememberWorkSessionBinding } from "@services/tickets/workSessionBindingReceipt"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { changeLocale } from "@shared/i18n/runtime"
import type { ProjectManifest } from "@services/project"
import { projectBoardClient, type ProjectBoardPage } from "@services/tickets/projectBoard"
import { runInBamboo, runOptions, updateTicket } from "@services/tickets/projectRun"
import { ticketClient } from "@services/tickets/client"
import { ApiError, apiClient } from "@services/api"
import { ticketSnapshot } from "@services/tickets/testFixtures"
import { mountProjectWorkBoard, settle } from "./projectWorkTestHarness"

vi.mock("@services/tickets/projectBoard", async (original) => ({ ...await original<typeof import("@services/tickets/projectBoard")>(),
  projectBoardClient: { page: vi.fn(), inspect: vi.fn(), acceptanceBinding: vi.fn(), readAcceptance: vi.fn(), acceptSubmission: vi.fn() } }))
vi.mock("@services/tickets/projectRun", async (original) => ({ ...await original<typeof import("@services/tickets/projectRun")>(),
  runInBamboo: vi.fn(), runOptions: vi.fn(), updateTicket: vi.fn() }))
vi.mock("@services/tickets/codexHandoff", () => ({ localCodexClaimUrl: () => "local", prepareCodexHandoff: vi.fn() }))

const project = { id: "p", name: "P", revision: 3, resource_revision: 2, status: "active", workspace_bindings: [] } as unknown as ProjectManifest
const button = (name: string) => [...document.querySelectorAll("button")].find((b) => b.textContent === name)
const click = (name: string) => settle(() => button(name)!.click())
const input = (value: string) => settle(() => {
  const area = document.querySelector("details textarea") as HTMLTextAreaElement
  area.value = value
  area.dispatchEvent(new Event("input", { bubbles: true }))
})
const fixture = ticketSnapshot()
const binding = fixture.scope.binding
const submission = { id: "result", work_id: "A", assignment_id: "assignment-A", contract_revision: 1,
  generation: 1, updated_seq: 9, stale: false, evidence: ["Reviewed bytes"], artifacts: [], effects: {} }
let board: ProjectBoardPage
let view: ReturnType<typeof mountProjectWorkBoard>
beforeEach(async () => {
  vi.resetAllMocks()
  sessionStorage.clear()
  await changeLocale("en-US")
  view = mountProjectWorkBoard()
  const { ticket } = fixture.views[0]
  board = { ...fixture.scope.overview, project_run_v1: true, ticket_owner_actions_v1: true, codex_handoff_available: true,
    owner_actions: { A: ["start", "pause", "cancel", "set_artifact_verification"] },
    data: { project_id: project.id, counts: { todo: 1, doing: 0, testing: 0, done: 0, blocked: 0, cancelled: 0, total: 1 },
      rows: [{ ticket: { ...ticket, state: "ready", active_assignment: null, blocked: null, scope_id: binding.scope_id,
        depends_on: [], contract: { ...ticket.contract, allowed_tools: ["Task"] } },
      stage: "todo", context: null, adopted_context: null }] } }
  vi.mocked(projectBoardClient.page).mockResolvedValue(board)
  vi.mocked(projectBoardClient.acceptanceBinding).mockResolvedValue(binding)
  vi.mocked(updateTicket).mockImplementation(async (_ticket, _owner, snapshot, _decision, operation_id) =>
    ({ operation_id, committed_seq: snapshot.seq + 1, principal: "user:host-owner" }))
  vi.mocked(projectBoardClient.readAcceptance).mockResolvedValue({ binding, submission, unsettledEffects: false, processStopped: true })
  vi.mocked(runOptions).mockImplementation(async (target) => ({ target, project_revision: 3, sections: [],
    worktrees: [{ worktree: "/repo/linked", head: "hash", branch: "topic" }] }))
  vi.mocked(runInBamboo).mockResolvedValue({ assignmentId: "a", launchFailed: false })
})
afterEach(() => view.dispose())
async function open(artifacts: { uri: string; sha256: string }[] = []) {
  const ticket = board.data.rows[0].ticket
  vi.mocked(projectBoardClient.inspect).mockResolvedValue({ ticket, assignments: [], submissions: [{ ...submission, artifacts }],
    requests: ticket.state === "blocked" ? fixture.views[0].requests : [] })
  await view.update({ ownerAccess: true, project })
  await settle(() => document.querySelector<HTMLButtonElement>('[data-testid="project-work-A"]')!.click())
  await settle()
}

it("requires explicit native dispatch for the selected revision and keeps external commands folded", async () => {
  await open()
  expect(document.querySelector("summary")?.closest("details")?.open).toBe(false)
  expect(document.body.textContent).toContain("External tools")
  expect(runOptions).not.toHaveBeenCalled()
  await click("Run in Bamboo")
  expect(runOptions).toHaveBeenCalledWith({ project_id: "p", scope_id: "scope", work_id: "A",
    record_revision: 2, authority_epoch: 1 }, expect.any(AbortSignal))
  expect(runInBamboo).not.toHaveBeenCalled()
  await click("Confirm dispatch")
  expect(runInBamboo).toHaveBeenCalledWith(expect.objectContaining({ project_revision: 3 }), "/repo/linked", "", expect.any(String))
  expect(projectBoardClient.page).toHaveBeenCalledTimes(2)
})

it("requires fresh consent when the owner changes declared outputs", async () => {
  await open()
  await input("src/Fix.patch")
  await settle(() => document.querySelector<HTMLInputElement>('details input[type="checkbox"]')!.click())
  await input("src/Other.patch")
  expect(button("Save file permissions")!.disabled).toBe(true)
  await settle(() => document.querySelector<HTMLInputElement>('details input[type="checkbox"]')!.click())
  await click("Save file permissions")
  expect(updateTicket).toHaveBeenCalledWith(board.data.rows[0].ticket, binding, board.snapshot,
    { kind: "outputs", files: ["src/Other.patch"] }, expect.any(String))
  expect(runInBamboo).not.toHaveBeenCalled()
})

it("returns only the current submission after stop proof and hides both execution paths", async () => {
  board.owner_actions = { A: ["reject", "accept"] }
  Object.assign(board.data.rows[0].ticket, { state: "submitted", current_submission: "result" })
  await open()
  expect(document.body.textContent).toContain("Reviewed bytes")
  expect(button("Run in Bamboo")).toBeUndefined()
  expect(document.body.textContent).not.toContain("External tools")
  expect(button("Return this submission")!.disabled).toBe(true)
  await input("Include the test report")
  await click("Return this submission")
  expect(updateTicket).toHaveBeenCalledWith(board.data.rows[0].ticket, binding, board.snapshot,
    { kind: "reject", submissionId: "result", reason: "Include the test report" }, expect.any(String))
  expect(projectBoardClient.acceptSubmission).not.toHaveBeenCalled()
})

const approval = () => document.querySelector<HTMLInputElement>('[data-testid="project-work-owner-controls"] input')!
async function reviewSubmission() {
  board.owner_actions = { A: ["reject", "accept", "cancel"] }
  Object.assign(board.data.rows[0].ticket, { state: "submitted", current_submission: "result" })
  await open()
}
async function reopenReview() {
  view.dispose()
  view = mountProjectWorkBoard()
  await open()
}

it("requires a fresh review of the same submission before retrying a lost acceptance after reload", async () => {
  await reviewSubmission()
  vi.mocked(projectBoardClient.acceptSubmission).mockRejectedValueOnce(new Error("response lost"))
  await settle(() => approval().click())
  await click("Accept as User")
  const sent = vi.mocked(projectBoardClient.acceptSubmission).mock.calls[0]
  const operation_id = sent[2]
  await reopenReview()
  expect(document.body.textContent).toContain(operation_id)
  expect(approval().disabled).toBe(true)
  expect(button("Request cancellation")).toBeUndefined()
  expect(button("Return this submission")).toBeUndefined()
  const lookup = vi.spyOn(apiClient, "postOnce").mockResolvedValueOnce({
    operation_id, authority_epoch: 1, observed_seq: 10, committed_seq: null,
  })
  try {
    await click("Reconcile same operation")
    expect(lookup).toHaveBeenCalledExactlyOnceWith("tickets/control-receipt", {
      operation_id, binding, expected_seq: 10, expected_epoch: 1,
      operations: [{ op: "accept", work_id: "A", submission_id: "result",
        evidence: ["The User reviewed and accepted this exact submission."] }],
    }, expect.anything())
    expect(projectBoardClient.acceptSubmission).toHaveBeenCalledTimes(1)
    expect(approval().checked).toBe(false)
    expect(button("Accept as User")!.disabled).toBe(true)
    expect(button("Return this submission")).toBeUndefined()
    await settle(() => approval().click())
    vi.mocked(projectBoardClient.acceptSubmission).mockResolvedValueOnce({ operationId: operation_id })
    await click("Accept as User")
    expect(projectBoardClient.acceptSubmission).toHaveBeenCalledTimes(2)
    expect(vi.mocked(projectBoardClient.acceptSubmission).mock.calls[1]).toEqual(sent)
  } finally { lookup.mockRestore() }
})

it("can read the original rework receipt after the owner action disappears", async () => {
  await reviewSubmission()
  vi.mocked(updateTicket).mockRejectedValueOnce(new Error("response lost"))
  await input("  Missing evidence  ")
  await click("Return this submission")
  const operation_id = vi.mocked(updateTicket).mock.calls[0][4]
  board = { ...board, owner_actions: { A: ["start"] }, snapshot: ticketSnapshot(11).snapshot }
  Object.assign(board.data.rows[0].ticket, { state: "ready", current_submission: null, record_revision: 3 })
  vi.mocked(projectBoardClient.page).mockResolvedValue(board)
  await reopenReview()
  expect(document.body.textContent).toContain(operation_id)
  expect(button("Run in Bamboo")?.disabled).not.toBe(false)
  const lookup = vi.spyOn(apiClient, "postOnce").mockResolvedValueOnce({
    operation_id, authority_epoch: 1, observed_seq: 11, committed_seq: 11,
  })
  try {
    await click("Reconcile same operation")
    expect(lookup).toHaveBeenCalledExactlyOnceWith("tickets/control-receipt", {
      operation_id, binding, expected_seq: 10, expected_epoch: 1,
      operations: [{ op: "reject", work_id: "A", submission_id: "result", reason: "Missing evidence" }],
    }, expect.anything())
    expect(document.body.textContent).toContain("Submission returned for rework")
    expect(button("Run in Bamboo")?.disabled).toBe(false)
    expect(updateTicket).toHaveBeenCalledTimes(1)
    expect(projectBoardClient.acceptSubmission).not.toHaveBeenCalled()
  } finally { lookup.mockRestore() }
})

it("preserves the exact rework reason and operation through a missing receipt and a refused retry", async () => {
  await reviewSubmission()
  vi.mocked(updateTicket).mockRejectedValueOnce(new Error("response lost"))
  await input("Give a reproducible example")
  await click("Return this submission")
  const sent = vi.mocked(updateTicket).mock.calls[0]
  const lookup = vi.spyOn(apiClient, "postOnce").mockResolvedValueOnce({
    operation_id: sent[4], authority_epoch: 1, observed_seq: 10, committed_seq: null,
  })
  try {
    await click("Reconcile same operation")
    expect(approval().disabled).toBe(true)
    const area = document.querySelector<HTMLTextAreaElement>("details textarea")!
    expect(area.readOnly).toBe(true)
    expect(area.value).toBe("Give a reproducible example")
    vi.mocked(updateTicket).mockRejectedValueOnce(new ApiError("stale", 409, "conflict"))
    await click("Return this submission")
    expect(vi.mocked(updateTicket).mock.calls[1]).toEqual(sent)
    await reopenReview()
    expect(document.body.textContent).toContain(sent[4])
    expect(button("Request cancellation")).toBeUndefined()
    expect(approval().disabled).toBe(true)
  } finally { lookup.mockRestore() }
})

it.each(["other owner", "other receipt", "stop proof lost", "superseded"])(
  "never repeats an acceptance without its original authority and fresh proof (%s)", async scenario => {
    await reviewSubmission()
    vi.mocked(projectBoardClient.acceptSubmission).mockRejectedValueOnce(new Error("response lost"))
    await settle(() => approval().click())
    await click("Accept as User")
    const operation = vi.mocked(projectBoardClient.acceptSubmission).mock.calls[0][2]
    if (scenario === "other owner") vi.mocked(projectBoardClient.acceptanceBinding).mockResolvedValueOnce({
      ...binding, supervisor_session_id: "replacement",
    })
    if (scenario === "stop proof lost") vi.mocked(projectBoardClient.readAcceptance).mockResolvedValue(null)
    const lookup = vi.spyOn(apiClient, "postOnce").mockResolvedValueOnce({
      operation_id: scenario === "other receipt" ? "foreign" : operation, authority_epoch: 1,
      observed_seq: scenario === "superseded" ? 12 : 10, committed_seq: null,
    })
    try {
      await click("Reconcile same operation")
      expect(lookup).toHaveBeenCalledTimes(scenario === "other owner" ? 0 : 1)
      expect(button("Accept as User")!.disabled).toBe(true)
      expect(approval().disabled).toBe(true)
      if (scenario === "superseded") expect(document.body.textContent).toContain("without recording this request")
      else expect(document.body.textContent).toContain(operation)
      expect(projectBoardClient.acceptSubmission).toHaveBeenCalledTimes(1)
      expect(updateTicket).not.toHaveBeenCalled()
    } finally { lookup.mockRestore() }
  })

it("blocks every owner operation after reopening an in-flight review and reconciles when the first view is gone", async () => {
  await reviewSubmission()
  let fail!: () => void
  vi.mocked(projectBoardClient.acceptSubmission).mockImplementationOnce(() => new Promise((_, reject) => {
    fail = () => reject(new Error("lost response"))
  }))
  await settle(() => approval().click())
  await settle(() => { const accept = button("Accept as User")!; accept.click(); accept.click() })
  await reopenReview()
  expect(projectBoardClient.acceptSubmission).toHaveBeenCalledTimes(1)
  expect(button("Reconcile same operation")).toBeUndefined()
  expect(button("Request cancellation")).toBeUndefined()
  expect(approval().disabled).toBe(true)
  await settle(fail)
  expect(button("Reconcile same operation")).toBeDefined()
  expect(approval().disabled).toBe(true)
  expect(projectBoardClient.acceptSubmission).toHaveBeenCalledTimes(1)
})

it("keeps a late optional User acceptance available to the reopened detail for exact attribution", async () => {
  board.data.rows[0].ticket.contract.user_acceptance_required = false
  await reviewSubmission()
  let acknowledge!: () => void
  vi.mocked(projectBoardClient.acceptSubmission).mockImplementationOnce((_work, _submission, operationId) =>
    new Promise(resolve => { acknowledge = () => resolve({ operationId }) }))
  await settle(() => approval().click())
  await click("Accept as User")
  const operation_id = vi.mocked(projectBoardClient.acceptSubmission).mock.calls[0][2]
  await click("Close details")
  await settle(() => document.querySelector<HTMLButtonElement>('[data-testid="project-work-A"]')!.click())
  const latest = { ...board, owner_actions: { A: [] }, snapshot: ticketSnapshot(11).snapshot, data: { ...board.data, rows: [{
    ...board.data.rows[0], ticket: { ...board.data.rows[0].ticket, state: "accepted" as const, accepted_submission: "result", record_revision: 3 },
  }] } }
  vi.mocked(projectBoardClient.page).mockResolvedValue(latest)
  await settle(acknowledge)
  expect(document.body.textContent).toContain(operation_id)
  expect(document.body.textContent).not.toContain("Accepted by User")
  const lookup = vi.spyOn(apiClient, "postOnce").mockResolvedValueOnce({
    operation_id, authority_epoch: 1, observed_seq: 11, committed_seq: 11,
  })
  try {
    await click("Reconcile same operation")
    expect(document.body.textContent).toContain("Accepted by User")
    expect(projectBoardClient.acceptSubmission).toHaveBeenCalledTimes(1)
  } finally { lookup.mockRestore() }
})

it("shows the exact request while blocked and never offers a parallel start", async () => {
  board.owner_actions = { A: ["pause"] }
  Object.assign(board.data.rows[0].ticket, fixture.views[0].ticket)
  await open()
  expect(document.body.textContent).toContain("q-A")
  expect(document.body.textContent).toContain(fixture.views[0].requests[0].prompt)
  expect(button("Run in Bamboo")).toBeUndefined()
  expect(document.body.textContent).not.toContain("External tools")
})

it("keeps legacy hosts read-only for new commands", async () => {
  delete board.owner_actions
  delete board.project_run_v1
  delete board.ticket_owner_actions_v1
  await open()
  expect(button("Run in Bamboo")).toBeUndefined()
  expect(button("Save file permissions")).toBeUndefined()
  expect(document.body.textContent).toContain("External tools")
})

it("refreshes the originating project if the owner leaves details while dispatch is in flight", async () => {
  let finish!: (receipt: Awaited<ReturnType<typeof runInBamboo>>) => void
  vi.mocked(runInBamboo).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
  await open()
  await click("Run in Bamboo")
  await click("Confirm dispatch")
  await click("Close details")
  expect(projectBoardClient.page).toHaveBeenCalledTimes(1)
  await settle(() => finish({ assignmentId: "admitted", launchFailed: false }))
  expect(projectBoardClient.page).toHaveBeenCalledTimes(2)
  expect(document.querySelector('[data-testid="project-work-details"]')).toBeNull()
})

it("respects Host dependency blockers on a ready card and scopes pause to the inspected snapshot", async () => {
  board.owner_actions = { A: ["pause"] }
  await open()
  expect(button("Run in Bamboo")).toBeUndefined()
  expect(button("Save file permissions")).toBeUndefined()
  expect(button("Request cancellation")).toBeUndefined()
  await click("Request pause")
  expect(button("Confirm · Request pause")!.disabled).toBe(true)
  await input("Waiting for dependency")
  await click("Confirm · Request pause")
  expect(updateTicket).toHaveBeenCalledWith(board.data.rows[0].ticket, binding, board.snapshot,
    { kind: "pause", reason: "Waiting for dependency" }, expect.any(String))
})

it("opens just the selected question through the shared owner controls and answers once", async () => {
  board.owner_actions = { A: ["pause"] }
  Object.assign(board.data.rows[0].ticket, fixture.views[0].ticket)
  const load = vi.spyOn(ticketClient, "load").mockResolvedValue(ticketSnapshot())
  const send = vi.spyOn(ticketClient, "respond").mockImplementation(async cmd => ({
    operation_id: cmd.operation_id, committed_seq: cmd.expected_seq + 1,
  }))
  try {
    await open()
    expect(load).not.toHaveBeenCalled()
    await click("Review this request")
    await settle()
    const card = document.querySelector('[data-testid="ticket-request-q-A"]')!
    expect(card).toBeTruthy()
    expect(document.querySelector('[data-testid="ticket-request-q-B"]')).toBeNull()
    const field = card.querySelector("input")!
    await settle(() => { field.value = "Green"; field.dispatchEvent(new Event("input", { bubbles: true })) })
    await settle(() => card.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })))
    expect(send).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledWith(expect.objectContaining({
      target: expect.objectContaining({ request_id: "q-A", work_id: "A", generation: 1, prompt_revision: 1 }),
      decision: { kind: "question", answer: "Green" },
    }))
  } finally { load.mockRestore(); send.mockRestore() }
})

it("refuses a replaced prompt and an obsolete scope", async () => {
  Object.assign(board.data.rows[0].ticket, fixture.views[0].ticket)
  const next = ticketSnapshot()
  next.views[0].requests[0].prompt_revision++
  const load = vi.spyOn(ticketClient, "load").mockResolvedValue(next)
  try {
    vi.mocked(projectBoardClient.acceptanceBinding).mockResolvedValueOnce(null)
    await open()
    await click("Review this request")
    expect(load).not.toHaveBeenCalled()
    await click("Review this request")
    await settle()
    expect(load).toHaveBeenCalled()
    expect(document.querySelector('[data-testid="ticket-request-q-A"]')).toBeNull()
    expect(document.body.textContent).toContain("request changed or expired")
  } finally { load.mockRestore() }
})

it("requires an explicit answer for a blocked draft before any dispatch", async () => {
  board.owner_actions = { A: ["resolve_draft_questions"] }
  Object.assign(board.data.rows[0].ticket, { generation: 0, draft_brief: { open_questions: ["Which platform?"] } })
  await open()
  expect(button("Run in Bamboo")).toBeUndefined()
  expect(button("Save answers and resolve questions")!.disabled).toBe(true)
  const field = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Open draft questions"]')!
  await settle(() => { field.value = "Linux"; field.dispatchEvent(new Event("input", { bubbles: true })) })
  await click("Save answers and resolve questions")
  expect(updateTicket).toHaveBeenCalledWith(board.data.rows[0].ticket, binding, board.snapshot, { kind: "clarify", resolution: "Linux" }, expect.any(String))
  expect(runInBamboo).not.toHaveBeenCalled()
})

it("honors only current scoped user decisions even when legacy actions disagree", async () => {
  const action = { action: "start", allowed: true, responsible: "user", display: "Ticket A", target_id: "A",
    target_kind: "ticket" as const, revision: 2, reason: null }
  board.scoped_actions_v2 = { A: [
    { ...action, allowed: false, reason: "dispatch_blocked" },
    { ...action, revision: 1 },
    { ...action, target_id: "other" },
    { ...action, responsible: "project_manager" },
  ] }
  await open()
  expect(document.querySelector("[data-ticket-action]")?.textContent).toBe("Dispatch blocked")
  expect(button("Run in Bamboo")).toBeUndefined()
  expect(runOptions).not.toHaveBeenCalled()
})

it("uses the current revision for V2 dispatch and leaves confirmation to the owner", async () => {
  board.owner_actions = {}
  board.scoped_actions_v2 = { A: [{ action: "start", allowed: true, responsible: "user", display: "Ticket A", target_id: "A",
    target_kind: "ticket", revision: 2, reason: null }] }
  await open()
  await click("Run in Bamboo")
  expect(runOptions).toHaveBeenCalledWith(expect.objectContaining({ work_id: "A", record_revision: 2 }), expect.any(AbortSignal))
  expect(runInBamboo).not.toHaveBeenCalled()
})

it("keeps a lost cancellation bound to the original operation after remounting the board", async () => {
  vi.mocked(updateTicket).mockRejectedValueOnce(new Error("ack lost"))
  await open()
  await click("Request cancellation")
  await click("Confirm · Request cancellation")
  const operation = vi.mocked(updateTicket).mock.calls[0][4]
  expect(updateTicket).toHaveBeenCalledTimes(1)
  view.dispose()
  view = mountProjectWorkBoard()
  await open()
  expect(document.body.textContent).toContain(operation)
  expect(button("Request pause")).toBeUndefined()
  expect(button("Request cancellation")).toBeUndefined()
  expect(updateTicket).toHaveBeenCalledTimes(1)
  const lookup = vi.spyOn(apiClient, "postOnce").mockResolvedValueOnce({
    operation_id: operation, authority_epoch: 1, observed_seq: 10, committed_seq: null,
  })
  await click("Reconcile same operation")
  expect(lookup).toHaveBeenCalledWith("tickets/control-receipt", {
    operation_id: operation, binding, expected_seq: 10, expected_epoch: 1, operations: [{ op: "cancel", work_id: "A" }],
  }, expect.anything())
  lookup.mockRestore()
  expect(updateTicket).toHaveBeenCalledTimes(1)
  await click("Retry with the same operation ID · Request cancellation")
  expect(updateTicket).toHaveBeenCalledTimes(2)
  expect(vi.mocked(updateTicket).mock.calls[1]).toEqual(vi.mocked(updateTicket).mock.calls[0])
})

it("blocks other decisions across details while a cancellation is still sending", async () => {
  let release!: () => void
  vi.mocked(updateTicket).mockImplementationOnce((_ticket, _binding, snapshot, _decision, operation_id) =>
    new Promise(resolve => { release = () => resolve({ principal: "user:owner", committed_seq: snapshot.seq + 1, operation_id }) }))
  await open()
  await click("Request cancellation")
  const confirm = button("Confirm · Request cancellation")!
  await settle(() => { confirm.click(); confirm.click() })
  expect(updateTicket).toHaveBeenCalledTimes(1)
  await click("Close details")
  await settle(() => document.querySelector<HTMLButtonElement>('[data-testid="project-work-A"]')!.click())
  expect(document.body.textContent).toContain("Submitting request")
  expect(button("Reconcile same operation")).toBeUndefined()
  expect(button("Request pause")).toBeUndefined()
  await settle(release)
  expect(updateTicket).toHaveBeenCalledTimes(1)
  expect(projectBoardClient.page).toHaveBeenLastCalledWith("p", true, undefined, expect.any(AbortSignal), null)
})

it.each([11, null])("keeps the exact pause outcome (%s) after the Host removes the action", async committed_seq => {
  vi.mocked(updateTicket).mockRejectedValueOnce(new TypeError("lost response"))
  board.owner_actions = { A: ["pause"] }
  await open()
  await click("Request pause")
  await input("Review first")
  const next = ticketSnapshot(11)
  const latest = { ...board, snapshot: next.snapshot, owner_actions: { A: [] }, data: { ...board.data, rows: [{
    ...board.data.rows[0], ticket: { ...board.data.rows[0].ticket, paused: true, state: "blocked" as const, record_revision: 3 },
  }] } }
  vi.mocked(projectBoardClient.page).mockResolvedValue(latest)
  await click("Confirm · Request pause")
  const operation_id = vi.mocked(updateTicket).mock.calls[0][4]
  expect(document.body.textContent).toContain(operation_id)
  const lookup = vi.spyOn(apiClient, "postOnce").mockResolvedValueOnce({
    operation_id, authority_epoch: 1, observed_seq: 11, committed_seq,
  })
  try {
    await click("Reconcile same operation")
    expect(lookup).toHaveBeenCalledWith("tickets/control-receipt", {
      operation_id, binding, expected_seq: 10, expected_epoch: 1,
      operations: [{ op: "pause", work_id: "A", reason: "Review first" }],
    }, expect.anything())
    expect(updateTicket).toHaveBeenCalledTimes(1)
    expect(button("Reconcile same operation")).toBeUndefined()
    expect(button("Request pause")).toBeUndefined()
    expect(document.body.textContent).toContain(committed_seq === null ? "without recording this request" : "Request recorded")
    expect(document.body.textContent).toContain(operation_id)
  } finally { lookup.mockRestore() }
})

it.each([403, 409])("shows a definitive refusal (%i) without offering an uncertain replay", async status => {
  vi.mocked(updateTicket).mockRejectedValueOnce(new ApiError("refused", status, "refused"))
  await open()
  vi.mocked(projectBoardClient.page).mockResolvedValue({ ...board, snapshot: ticketSnapshot(11).snapshot })
  await click("Request cancellation")
  await click("Confirm · Request cancellation")
  expect(document.body.textContent).toContain(status === 403 ? "backend denied" : "scope changed")
  expect(button("Reconcile same operation")).toBeUndefined()
  expect(updateTicket).toHaveBeenCalledTimes(1)
  expect(projectBoardClient.page).toHaveBeenLastCalledWith("p", false, undefined, expect.any(AbortSignal), null)
})

it("refuses a changed owner and mismatched receipts without enabling a new request", async () => {
  vi.mocked(updateTicket).mockRejectedValueOnce(new TypeError("lost"))
  await open()
  await click("Request cancellation")
  await click("Confirm · Request cancellation")
  const lookup = vi.spyOn(apiClient, "postOnce").mockResolvedValueOnce({
    operation_id: "other", authority_epoch: 1, observed_seq: 11, committed_seq: 11,
  })
  try {
    vi.mocked(projectBoardClient.acceptanceBinding).mockResolvedValueOnce({ ...binding, binding_revision: 77 })
    await click("Reconcile same operation")
    expect(lookup).not.toHaveBeenCalled()
    await click("Reconcile same operation")
    expect(lookup).toHaveBeenCalledTimes(1)
    expect(button("Reconcile same operation")).toBeDefined()
    expect(button("Request pause")).toBeUndefined()
    expect(updateTicket).toHaveBeenCalledTimes(1)
  } finally { lookup.mockRestore() }
})

it.each([true, false])("blocks a new binding and the saved retry while a control is unresolved (retry card loaded %s)", async loaded => {
  board.bind_execution_session_available = true
  vi.mocked(updateTicket).mockRejectedValueOnce(new TypeError("lost"))
  board.owner_actions = { A: ["pause"] }
  await open()
  await click("Request pause")
  await input("Wait for review")
  await click("Confirm · Request pause")
  const executionSession = { id: "s", title: "Owner", createdAt: "2026-10-17", projectId: project.id }
  await view.update({ ownerAccess: true, project, executionSession })
  expect(button("Bind and start in Bamboo")).toBeUndefined()
  view.dispose()
  rememberWorkSessionBinding(executionSession, { operation_id: "bind-before-pause", work_id: "A",
    project_id: project.id, expected_record_revision: 2, session_id: "s", session_created_at: "2026-10-17" })
  if (!loaded) vi.mocked(projectBoardClient.page).mockResolvedValueOnce({ ...board, data: { ...board.data, rows: [] } })
  view = mountProjectWorkBoard()
  await view.update({ ownerAccess: true, project, executionSession })
  expect(button("Retry binding")?.disabled).toBe(true)
})

const codingBox = () => [...document.querySelectorAll("label")].find(label => label.textContent?.includes("Allow edits and host commands"))?.querySelector("input")
async function selectCoding() {
  vi.mocked(runOptions).mockImplementation(async target => ({ target, project_revision: 3, sections: [], coding_available: true,
    worktrees: [{ worktree: "/repo/linked", head: "a".repeat(40), branch: "topic" }] }))
  await open()
  await click("Run in Bamboo")
  await settle(() => codingBox()!.click())
  expect(codingBox()?.checked).toBe(true)
}

it("drops coding consent when the project revision changes without a ticket change", async () => {
  await selectCoding()
  await view.update({ ownerAccess: true, project: { ...project, revision: 4 } })
  expect(codingBox()).toBeUndefined()
  expect(button("Start coding run")).toBeUndefined()
  expect(runInBamboo).not.toHaveBeenCalled()
})

it.each([409, 403])("distinguishes a refused coding run (%s) from uncertain delivery", async status => {
  await selectCoding()
  vi.mocked(runInBamboo).mockRejectedValueOnce(new ApiError("refused", status, "refused"))
  await click("Start coding run")
  await settle()
  expect(document.body.textContent).toContain(status === 409 ? "scope changed" : "backend denied")
  expect(document.body.textContent).not.toContain("Dispatch is unconfirmed")
  expect(codingBox()).toBeUndefined()
  await click("Run in Bamboo")
  expect(codingBox()?.checked).toBe(false)
})

it("requires renewed coding consent after changing checkouts and after uncertain delivery", async () => {
  vi.mocked(runOptions).mockImplementation(async target => ({ target, project_revision: 3, sections: [], coding_available: true,
    worktrees: ["one", "two"].map(branch => ({ worktree: "/repo/" + branch, head: "a".repeat(40), branch })) }))
  const choose = async (value: string) => settle(() => {
    const picker = [...document.querySelectorAll("select")].find(s => s.textContent?.includes("/repo/one"))!
    picker.value = value
    picker.dispatchEvent(new Event("change", { bubbles: true }))
  })
  await open()
  await click("Run in Bamboo")
  await choose("/repo/one")
  expect(codingBox()?.checked).toBe(false)
  await settle(() => codingBox()!.click())
  await choose("/repo/two")
  expect(codingBox()?.checked).toBe(false)
  await settle(() => codingBox()!.click())
  vi.mocked(runInBamboo).mockRejectedValueOnce(new Error("offline"))
  await click("Start coding run")
  await settle()
  expect(document.body.textContent).toContain("Dispatch is unconfirmed")
  const first = vi.mocked(runInBamboo).mock.calls[0]
  expect(first).toEqual([expect.anything(), "/repo/two", "", expect.any(String), "allow_host_commands"])
  await click("Run in Bamboo")
  await choose("/repo/two")
  expect(codingBox()?.checked).toBe(false)
  await settle(() => codingBox()!.click())
  await click("Start coding run")
  expect(vi.mocked(runInBamboo).mock.calls[1]).toEqual(first)
  expect(projectBoardClient.page).toHaveBeenCalledTimes(3)
})

it.each([true, false])("reads a worker report only on demand and checks its digest (valid %s)", async valid => {
  const report = "Checks failed on ab12cd. https://forge.invalid/fixture/pull/7 <img src='bad'>"
  const bytes = new TextEncoder().encode(report)
  const sha256 = valid ? Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    n => n.toString(16).padStart(2, "0")).join("") : "b".repeat(64)
  const read = vi.spyOn(ticketClient, "artifact").mockResolvedValue({ size: bytes.length, arrayBuffer: async () => bytes.buffer } as Blob)
  try {
    board.owner_actions = { A: ["reject", "accept"] }
    Object.assign(board.data.rows[0].ticket, { state: "submitted", current_submission: "result" })
    await open([{ uri: "artifact://ticket/" + sha256, sha256 }])
    expect(read).not.toHaveBeenCalled()
    await click("Read submission")
    await vi.waitFor(() => expect(document.body.textContent).toContain(valid ? "Checks failed on ab12cd" : "artifact could not be read"))
    expect(!!button("https://forge.invalid/fixture/pull/7")).toBe(valid)
    expect(document.querySelector("img[src=bad]")).toBeNull()
    expect(projectBoardClient.acceptSubmission).not.toHaveBeenCalled()
  } finally { read.mockRestore() }
})
