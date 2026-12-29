import { createContext, Show, useContext } from "solid-js"
import { render, type JSX } from "@solidjs/web"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { conversationTicket } from "./conversationTicket"
import { SupervisorOverview } from "./SupervisorOverview"
import { ticketSnapshot } from "@services/tickets/testFixtures"
import { applyTicketSnapshot } from "@services/tickets/state"
import type { TicketSnapshot } from "@services/tickets/types"

import { settleWorkTest } from "./workTestHarness"

// The Work browser spec exercises the actual controlled Popover, focus and
// placement. This fixture isolates how the native overview presents data.
vi.mock("../../ui/popover", () => {
  const Context = createContext<{ open: () => boolean; toggle: () => void }>()
  type Content = { children: JSX.Element; "data-testid": string; "aria-label": string }
  return {
    Popover: (props: { open: boolean; onOpenChange: (open: boolean) => void; children: JSX.Element }) =>
      <Context value={{ open: () => props.open, toggle: () => props.onOpenChange(!props.open) }}>{props.children}</Context>,
    PopoverTrigger: (props: Content) => {
      const context = useContext(Context)!
      return <button type="button" data-testid={props["data-testid"]} onClick={context.toggle}>{props.children}</button>
    },
    PopoverContent: (props: Content) => {
      const context = useContext(Context)!
      return <Show when={context.open()}><div data-testid={props["data-testid"]} aria-label={props["aria-label"]}>{props.children}</div></Show>
    },
  }
})

let host: HTMLDivElement
let dispose: () => void
beforeEach(() => { host = document.body.appendChild(document.createElement("div")) })
afterEach(() => { dispose?.(); host.remove() })

it("only features outstanding decisions from a confirmed board beside the conversation", () => {
  const snapshot = ticketSnapshot()
  const [active, blocked, accepted, archived, goal] = snapshot.views
  active.ticket.state = "active"
  active.requests = []
  active.ticket.updated_seq = 10
  archived.ticket.archived = true
  goal.ticket.kind = "goal"
  accepted.ticket.state = "accepted"
  accepted.requests = []
  accepted.ticket.accepted_submission = "published"
  accepted.submissions = [{ id: "published", work_id: accepted.ticket.id, contract_revision: 1, generation: 1,
    stale: false, artifacts: [{ uri: "output", sha256: "hash" }], evidence: [], updated_seq: 7 }]
  const read = (connected = true, error: string | null = null) =>
    conversationTicket({ connected, error, state: applyTicketSnapshot(null, snapshot) })?.ticket.id
  expect(read()).toBe(blocked.ticket.id)
  expect(read(false)).toBeUndefined()
  expect(read(true, "offline")).toBeUndefined()
  snapshot.complete = false
  expect(read()).toBeUndefined()
  snapshot.complete = true
  blocked.requests[0].generation++
  expect(read()).toBeUndefined()
  blocked.requests = []
  expect(read()).toBeUndefined()
  accepted.ticket.state = "submitted"
  accepted.ticket.current_submission = "published"
  accepted.ticket.accepted_submission = null
  expect(read()).toBeUndefined()
  accepted.ownerDecisions = [{ target_kind: "ticket", target_id: accepted.ticket.id, display: "Accept",
    action: "accept", responsible: "user", allowed: true, reason: null }]
  expect(read()).toBe(accepted.ticket.id)
  accepted.submissions[0].stale = true
  expect(read()).toBeUndefined()
})

async function open(snapshot: TicketSnapshot, connected = true, running = false) {
  const onSelectWork = vi.fn()
  await settleWorkTest(() => {
    dispose = render(() => <SupervisorOverview running={running} onSelectWork={onSelectWork} controller={{
      state: applyTicketSnapshot(null, snapshot), connected, negotiated: true, availability: { kind: "ready" },
      refreshing: false, canRefresh: true, initializing: false, initializationError: null, canInitialize: false,
      initialize: async () => false, error: null, busy: {}, uncertain: {}, respond: async () => false,
      refresh: async () => {}, canRespond: false, canSendIngress: false, canConfigureTokenLimits: false, canDecideSubmission: false,
      reinspectSubmission: async () => undefined, answerDraft: () => "", setAnswerDraft: () => {},
    }} />, host)
  })
  await settleWorkTest(() => host.querySelector<HTMLButtonElement>('[data-testid="ticket-work-status"]')!.click())
  return { panel: host.querySelector<HTMLElement>('[data-testid="supervisor-overview"]')!, onSelectWork }
}

it("distinguishes an active Supervisor conversation from ticket execution", async () => {
  const snapshot = ticketSnapshot()
  snapshot.views = []
  Object.assign(snapshot.scope.overview.data, { ticket_count: 0, work_count: 0, states: {}, open_questions: 0 })
  const { panel } = await open(snapshot, true, true)
  expect(panel.textContent).toContain("0 张工单")
  expect(panel.getAttribute("aria-label")).toBe("个人助手概览")
  expect(panel.textContent).toContain("会话活跃")
  expect(panel.textContent).not.toContain("正在处理工单")
})

it.each([true, false])("does not infer physical dispatch from an active Work, Supervisor running=%s", async (running) => {
  const snapshot = ticketSnapshot()
  const work = snapshot.views[0]
  work.ticket.state = "active"; work.ticket.blocked = null; work.requests = []
  work.sections = ["assignments", "requests", "submissions"]
  work.assignments = [{ id: "assignment-A", work_id: "A", generation: 1, contract_revision: 1,
    state: "dispatch_pending", runtime: null }]
  snapshot.scope.overview.data.states = { active: 1, blocked: 4 }
  const { panel } = await open(snapshot, true, running)
  expect(panel.textContent).toContain("等待派发确认")
  if (running) expect(panel.textContent).toContain("会话活跃")
  else {
    expect(panel.textContent).not.toContain("会话活跃")
    expect(panel.textContent).toContain("请查看当前工单状态")
  }
})

it.each([true, false])("does not claim absence from an unloaded nonempty scope, connected=%s", async (connected) => {
  const snapshot = ticketSnapshot(); snapshot.complete = false; snapshot.views = []
  const { panel, onSelectWork } = await open(snapshot, connected)
  expect(panel.textContent).toContain("5 张工单")
  expect(panel.textContent).toContain("详细信息待更新")
  expect(panel.textContent).not.toContain("还没有工单")
  expect(panel.textContent).not.toContain("还没有交付成果")
  const all = [...panel.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.includes("查看全部工单"))!
  await settleWorkTest(() => all.click())
  expect(onSelectWork).toHaveBeenCalledExactlyOnceWith(null)
})

it("keeps stale submissions and archived Work out of current output navigation", async () => {
  const snapshot = ticketSnapshot()
  snapshot.views[0].ticket.archived = true
  const work = snapshot.views[1]
  work.ticket.current_submission = "stale-submission"
  work.submissions = [{ id: "stale-submission", work_id: work.ticket.id, generation: 1, contract_revision: 1,
    updated_seq: 5, stale: true, artifacts: [{ uri: "managed:result.rs", sha256: "a".repeat(64) }], evidence: ["private-path"] }]
  const { panel } = await open(snapshot)
  expect(panel.textContent).not.toContain("报告A")
  expect(panel.textContent).toContain("报告B")
  expect(panel.textContent).toContain("还没有交付成果")
  expect(panel.textContent).not.toContain("读取成果 1")
  expect(panel.textContent).not.toContain("private-path")
})

it("puts older open decisions before recent records and opens the right ticket without exposing the prompt", async () => {
  const snapshot = ticketSnapshot()
  for (const view of snapshot.views.slice(0, 4)) view.requests = []
  const work = snapshot.views[4]
  work.ticket.updated_seq = 1
  const question = work.requests[0]
  work.requests.push({ ...question, id: "approval", kind: { kind: "approval", fingerprint: "private", action: {
    kind: "file_write", target: "private", amount: null, data_hash: "private", permissions: ["Write"], risk: "private",
  } } })
  Object.assign(snapshot.scope.overview.data, { open_questions: 1, open_approvals: 1 })
  const { panel, onSelectWork } = await open(snapshot)
  const first = panel.querySelector("button")!
  expect(first.textContent).toContain("报告E")
  expect(first.textContent).toContain("待回答")
  expect(first.textContent).toContain("待审批")
  expect(panel.textContent).not.toContain(question.prompt)
  expect(panel.textContent).not.toContain("private")
  await settleWorkTest(() => first.click())
  expect(onSelectWork).toHaveBeenCalledExactlyOnceWith("E")
})

it("does not promote superseded questions as decisions", async () => {
  const snapshot = ticketSnapshot()
  snapshot.views[0].ticket.generation++
  snapshot.scope.overview.data.open_questions--
  const { panel } = await open(snapshot)
  const row = [...panel.querySelectorAll("button")].find(button => button.textContent?.includes("报告A"))
  expect(row?.textContent).toContain("报告A")
  expect(row?.textContent).not.toContain("待回答")
})
