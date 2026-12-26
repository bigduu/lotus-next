import { render } from "@solidjs/web"
import { createSignal } from "solid-js"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { changeLocale } from "@shared/i18n/runtime"
import { apiClient } from "@services/api"
import { readyTicketScopeV1, ticketSnapshot } from "@services/tickets/testFixtures"
import { createTicketWork, type TicketWorkController } from "./createTicketWork"
import { TicketWorkPanel } from "./TicketWorkPanel"
import { settleWorkTest as settle } from "./workTestHarness"

vi.mock("@services/api", async (original) => ({ ...await original<typeof import("@services/api")>(),
  apiClient: { get: vi.fn(), getOnce: vi.fn(), post: vi.fn(), postOnce: vi.fn() } }))

function submitted() {
  const scope = readyTicketScopeV1()
  const ticket = { ...ticketSnapshot().views[0].ticket, scope_id: scope.binding.scope_id, state: "submitted",
    blocked: null, active_assignment: null, current_submission: "result", depends_on: [] }
  const submission = { id: "result", assignment_id: "attempt", work_id: ticket.id, generation: 1, contract_revision: 1,
    evidence: ["Reviewed report"], effects: {}, stale: false, artifacts: [{ uri: "report", sha256: "hash" }] }
  const controls = { submission_id: submission.id, assignment_id: submission.assignment_id,
    process_stopped: true, accept_requires_stopped_assignment: true }
  const actions = ["accept", "reject"].map(action => ({ action, target_kind: "ticket", target_id: ticket.id,
    revision: ticket.record_revision, display: ticket.contract.title, responsible: "user", allowed: true, reason: null as string | null }))
  return { scope, ticket, submission, controls, actions }
}
let data = submitted()
let dispose: () => void
let controller: TicketWorkController
let setOwner: (value: boolean) => void
const button = (text: string) => [...document.querySelectorAll("button")].find(b => b.textContent === text)
const accept = () => button("Accept as User")
const check = () => document.querySelector<HTMLInputElement>('input[type="checkbox"]')!
const mount = async () => {
  const [owner, update] = createSignal(true)
  setOwner = update
  dispose = render(() => {
    controller = createTicketWork({ sessionId: () => "root", ownerAccess: owner })
    return <TicketWorkPanel controller={controller} />
  }, document.body)
  await settle()
}
beforeEach(async () => {
  sessionStorage.clear()
  await changeLocale("en-US")
  data = submitted()
  vi.mocked(apiClient.get).mockImplementation(async () => structuredClone(data.scope))
  vi.mocked(apiClient.getOnce).mockImplementation(async () => structuredClone(data.scope))
  vi.mocked(apiClient.post).mockImplementation(async (path, body) => {
    const { scope, ticket, submission, controls, actions } = data
    const page = scope.overview
    if (path === "tickets/search") return { ...page, data: [ticket] }
    if (path === "tickets/changes") return { ...page, data: [] }
    if (path !== "tickets/inspect") throw new Error(String(path))
    const sections = (body as { sections: string[] }).sections
    return structuredClone({ ...page, data: [{ ticket, submissions: [submission], requests: [], assignments: [], sections, controls }],
      scoped_actions_v2: actions.length ? { [ticket.id]: actions } : undefined })
  })
  vi.mocked(apiClient.postOnce).mockImplementation(async (_path, body) => {
    data.ticket.state = (body as { operations: { op: string }[] }).operations[0].op === "reject" ? "ready" : "accepted"
    return { operation_id: (body as { operation_id: string }).operation_id, principal: "user:owner", committed_seq: 11 }
  })
})
afterEach(() => { dispose?.(); document.body.replaceChildren(); vi.resetAllMocks() })

it("accepts a standalone Supervisor submission once after explicit owner confirmation and refreshes", async () => {
  await mount()
  expect(accept()?.disabled).toBe(true)
  await settle(() => check().click())
  await settle(() => { const send = accept()!; send.click(); send.click() })
  expect(apiClient.postOnce).toHaveBeenCalledExactlyOnceWith("tickets/update", {
    operation_id: expect.any(String), binding: data.scope.binding, expected_epoch: 1, expected_seq: 10,
    operations: [{ op: "accept", work_id: "A", submission_id: "result", evidence: [expect.any(String)] }],
  })
  expect(accept()).toBeUndefined()
  expect(apiClient.post).not.toHaveBeenCalledWith("tickets/project-board", expect.anything(), expect.anything())
})

it("returns only this submission with a reason, even if artifact verification prevents acceptance", async () => {
  Object.assign(data.actions[0], { allowed: false, reason: "artifact_unverified" })
  await mount()
  expect(document.body.textContent).toContain("Artifact verification")
  expect(accept()?.disabled).not.toBe(false)
  await settle(() => document.querySelector<HTMLButtonElement>('[data-testid="ticket-work-A"] button[aria-expanded]')!.click())
  const area = document.querySelector("details textarea") as HTMLTextAreaElement
  const send = button("Return this submission")!
  expect(send.disabled).toBe(true)
  await settle(() => { area.value = "  Attach evidence  "; area.dispatchEvent(new Event("input", { bubbles: true })) })
  await settle(() => { send.click(); send.click() })
  expect(apiClient.postOnce).toHaveBeenCalledExactlyOnceWith("tickets/update", expect.objectContaining({
    operations: [{ op: "reject", work_id: "A", submission_id: "result", reason: "Attach evidence" }],
  }))
  const sent = vi.mocked(apiClient.postOnce).mock.calls[0][1] as { operation_id: string }
  const receipt = [...document.querySelectorAll('[role="status"]')].find(node => node.textContent?.includes(sent.operation_id))
  expect(receipt?.textContent).toContain("Submission returned for rework.")
  expect(receipt!.closest("[hidden]")).toBeNull()
})

it("keeps the original Supervisor decision and drops consent until receipt lookup and fresh confirmation", async () => {
  await mount()
  vi.mocked(apiClient.postOnce).mockRejectedValueOnce(new Error("lost response"))
  await settle(() => check().click())
  await settle(() => accept()!.click())
  const sent = vi.mocked(apiClient.postOnce).mock.calls[0][1] as { operation_id: string }
  dispose()
  await mount()
  expect(check().disabled).toBe(true)
  expect(button("Return this submission")).toBeUndefined()
  vi.mocked(apiClient.postOnce).mockResolvedValueOnce({
    operation_id: sent.operation_id, authority_epoch: 1, observed_seq: 10, committed_seq: null,
  })
  await settle(() => button("Reconcile same operation")!.click())
  expect(apiClient.postOnce).toHaveBeenNthCalledWith(2, "tickets/control-receipt", sent, expect.anything())
  expect(check().checked).toBe(false)
  expect(accept()!.disabled).toBe(true)
  await settle(() => check().click())
  await settle(() => accept()!.click())
  expect(apiClient.postOnce).toHaveBeenNthCalledWith(3, "tickets/update", sent)
})

it("keeps retry locked while fresh Supervisor inspection is outstanding or drops the stop proof", async () => {
  await mount()
  vi.mocked(apiClient.postOnce).mockRejectedValueOnce(new Error("response lost"))
  await settle(() => check().click())
  await settle(() => accept()!.click())
  const sent = vi.mocked(apiClient.postOnce).mock.calls[0][1] as { operation_id: string }
  vi.mocked(apiClient.postOnce).mockResolvedValueOnce({
    operation_id: sent.operation_id, authority_epoch: 1, observed_seq: 10, committed_seq: null,
  })
  const original = vi.mocked(apiClient.post).getMockImplementation()!
  let release!: () => void
  const inspecting = new Promise<void>(resolve => { release = resolve })
  vi.mocked(apiClient.post).mockImplementation(async (path, body, options) => {
    if (path === "tickets/inspect") await inspecting
    return original(path, body, options)
  })
  await settle(() => button("Reconcile same operation")!.click())
  expect(controller.refreshing).toBe(true)
  expect(check()?.disabled).not.toBe(false)
  expect(accept()?.disabled).not.toBe(false)
  data.controls.process_stopped = false
  await settle(release)
  expect(check()?.disabled).not.toBe(false)
  expect(accept()?.disabled).not.toBe(false)
  expect(apiClient.postOnce).toHaveBeenCalledTimes(2)
})

it("does not unlock a retry from the cached view when full reinspection reads an older snapshot", async () => {
  await mount()
  vi.mocked(apiClient.postOnce).mockRejectedValueOnce(new Error("response lost"))
  await settle(() => check().click())
  await settle(() => accept()!.click())
  const sent = vi.mocked(apiClient.postOnce).mock.calls[0][1] as { operation_id: string }
  vi.mocked(apiClient.postOnce).mockImplementationOnce(async () => {
    data.scope.overview.snapshot = { commit: "older", seq: 9, authority_epoch: 1 }
    data.scope.overview.index_seq = 9
    return { operation_id: sent.operation_id, authority_epoch: 1, observed_seq: 10, committed_seq: null }
  })
  await settle(() => button("Reconcile same operation")!.click())
  expect(controller.state?.current.snapshot.seq).toBe(10)
  expect(check().disabled).toBe(true)
  expect(button("Reconcile same operation")).toBeDefined()
  expect(apiClient.postOnce).toHaveBeenCalledTimes(2)
})

it("keeps a delayed receipt across an unchanged Supervisor poll after the action disappears", async () => {
  vi.useFakeTimers()
  await mount()
  vi.mocked(apiClient.postOnce).mockImplementationOnce(async () => {
    data.scope.overview.snapshot = { commit: "committed", seq: 11, authority_epoch: 1 }
    data.scope.overview.index_seq = 11
    Object.assign(data.ticket, { record_revision: 3, state: "accepted", accepted_submission: "result" })
    data.actions = []
    throw new Error("response lost")
  })
  await settle(() => check().click())
  await settle(() => accept()!.click())
  const sent = vi.mocked(apiClient.postOnce).mock.calls[0][1] as { operation_id: string }
  let finish!: () => void
  vi.mocked(apiClient.postOnce).mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve({ operation_id: sent.operation_id, authority_epoch: 1, observed_seq: 11, committed_seq: 11 })
  }))
  await settle(() => button("Reconcile same operation")!.click())
  await settle(() => vi.advanceTimersByTimeAsync(2600))
  expect(apiClient.post).toHaveBeenCalledWith("tickets/changes", { since_seq: 11, limit: 100, cursor: null }, expect.anything())
  await settle(finish)
  expect(button("Reconcile same operation")).toBeUndefined()
  expect(document.body.textContent).toContain("Bamboo recorded the acceptance")
  expect(apiClient.postOnce).toHaveBeenCalledTimes(2)
})

it.each(["accept", "reject"])("can still check a committed Supervisor %s after the action disappears", async decision => {
  await mount()
  vi.mocked(apiClient.postOnce).mockImplementationOnce(async () => {
    data.scope.overview.snapshot = { commit: "committed", seq: 11, authority_epoch: 1 }
    data.scope.overview.index_seq = 11
    Object.assign(data.ticket, { record_revision: 3, state: decision === "accept" ? "accepted" : "ready",
      current_submission: decision === "accept" ? "result" : null, accepted_submission: decision === "accept" ? "result" : null })
    data.actions = []
    throw new Error("lost response")
  })
  if (decision === "accept") {
    await settle(() => check().click())
    await settle(() => accept()!.click())
  } else {
    const area = document.querySelector("details textarea") as HTMLTextAreaElement
    await settle(() => { area.value = "Recheck"; area.dispatchEvent(new Event("input", { bubbles: true })) })
    await settle(() => button("Return this submission")!.click())
  }
  const sent = vi.mocked(apiClient.postOnce).mock.calls[0][1] as { operation_id: string }
  dispose()
  await mount()
  expect(document.body.textContent).toContain(sent.operation_id)
  expect(accept()).toBeUndefined()
  expect(button("Return this submission")).toBeUndefined()
  vi.mocked(apiClient.postOnce).mockResolvedValueOnce({
    operation_id: sent.operation_id, authority_epoch: 1, observed_seq: 11, committed_seq: 11,
  })
  await settle(() => button("Reconcile same operation")!.click())
  expect(apiClient.postOnce).toHaveBeenNthCalledWith(2, "tickets/control-receipt", sent, expect.anything())
  expect(apiClient.postOnce).toHaveBeenCalledTimes(2)
  expect(button("Reconcile same operation")).toBeUndefined()
  expect(document.body.textContent).toContain(decision === "accept" ? "Bamboo recorded the acceptance" : "Submission returned for rework")
  expect(document.body.textContent).toContain(sent.operation_id)
})

it.each(["legacy", "stale", "revision", "target", "role", "scope", "running", "attempt", "duplicate", "read-only"])(
  "preserves the result without enabling an unsafe acceptance (%s)", async (cause) => {
    if (cause === "legacy") data.actions = []
    if (cause === "stale") data.submission.stale = true
    if (cause === "revision") data.actions[0].revision++
    if (cause === "target") data.actions[0].target_id = "B"
    if (cause === "role") data.actions[0].responsible = "supervisor"
    if (cause === "scope") data.ticket.scope_id = "foreign"
    if (cause === "running") data.controls.process_stopped = false
    if (cause === "attempt") data.controls.assignment_id = "previous"
    if (cause === "duplicate") data.actions.push(data.actions[0])
    if (cause === "read-only") data.scope.health = "read_only"
    await mount()
    expect(button("Read artifact 1")).toBeDefined()
    expect(check()?.disabled).not.toBe(false)
    if (cause === "running") expect(button("Return this submission")).toBeDefined()
    expect(apiClient.postOnce).not.toHaveBeenCalled()
  })

it("discards confirmation for a newer submission and fences an owner change during binding recheck", async () => {
  await mount()
  await settle(() => check().click())
  data.scope.overview.snapshot = { commit: "next", seq: 11, authority_epoch: 1 }
  data.scope.overview.index_seq = 11
  data.ticket.current_submission = data.submission.id = data.controls.submission_id = "replacement"
  await settle(() => controller.refresh())
  expect(check().checked).toBe(false)
  let finish!: () => void
  vi.mocked(apiClient.getOnce).mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve(data.scope) }))
  await settle(() => check().click())
  await settle(() => accept()!.click())
  await settle(() => setOwner(false))
  await settle(() => finish())
  expect(apiClient.postOnce).not.toHaveBeenCalled()
})

it("keeps the explicit confirmation through a no-change poll and blocks a replaced live binding", async () => {
  vi.useFakeTimers()
  await mount()
  await settle(() => check().click())
  await settle(() => vi.advanceTimersByTimeAsync(2600))
  expect(apiClient.post).toHaveBeenCalledWith("tickets/changes", expect.anything(), expect.anything())
  expect(check().checked).toBe(true)
  vi.mocked(apiClient.getOnce).mockResolvedValueOnce({ ...data.scope, binding: { ...data.scope.binding, binding_revision: 2 } })
  await settle(() => accept()!.click())
  expect(apiClient.postOnce).not.toHaveBeenCalled()
  expect(document.querySelector('[role="alert"]')).toBeTruthy()
})

it("does not carry a cached decision into a newer partial overview", async () => {
  await mount()
  expect(check().disabled).toBe(false)
  data.scope.overview.snapshot = { commit: "partial", seq: 11, authority_epoch: 1 }
  vi.mocked(apiClient.post).mockResolvedValueOnce({ ...data.scope.overview, data: [], truncated: true })
  await settle(() => controller.refresh())
  expect(button("Read artifact 1")).toBeDefined()
  expect(check()).toBeNull()
})

it("keeps rework feedback on a full refresh, uses the latest sequence, and clears it on replacement", async () => {
  await mount()
  const area = () => document.querySelector<HTMLTextAreaElement>("details textarea")!
  const enter = () => { area().value = "Keep the appendix"; area().dispatchEvent(new Event("input", { bubbles: true })) }
  await settle(enter)
  data.scope.overview.snapshot = { commit: "other-ticket", seq: 12, authority_epoch: 1 }
  data.scope.overview.index_seq = 12
  await settle(() => controller.refresh())
  expect(area().value).toBe("Keep the appendix")
  data.ticket.current_submission = data.submission.id = data.controls.submission_id = "replacement"
  data.scope.overview.snapshot = { commit: "new-result", seq: 13, authority_epoch: 1 }
  data.scope.overview.index_seq = 13
  await settle(() => controller.refresh())
  expect(area().value).toBe("")
  await settle(enter)
  await settle(() => controller.refresh())
  await settle(() => button("Return this submission")!.click())
  expect(apiClient.postOnce).toHaveBeenCalledExactlyOnceWith("tickets/update", expect.objectContaining({
    expected_seq: 13, operations: [{ op: "reject", work_id: "A", submission_id: "replacement", reason: "Keep the appendix" }],
  }))
})

it("does not invalidate an in-flight confirmation when polling the same snapshot", async () => {
  vi.useFakeTimers()
  await mount()
  let finish!: () => void
  vi.mocked(apiClient.getOnce).mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve(data.scope) }))
  await settle(() => check().click())
  await settle(() => accept()!.click())
  await settle(() => vi.advanceTimersByTimeAsync(2600))
  await settle(() => finish())
  expect(apiClient.postOnce).toHaveBeenCalledTimes(1)
})
