import { orchestrationClient, type Orchestration as Snapshot } from "@services/chat/orchestration"
import { render } from "@solidjs/web"
import { createSignal, flush } from "solid-js"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { appStore } from "@shared/store/appStore/state"
import type { ChatItem } from "@shared/types/chatMessages"
import { changeLocale } from "@shared/i18n/runtime"
import type { ProjectManifest } from "@services/project"
import { projectBoardClient, type ProjectBoardPage } from "@services/tickets/projectBoard"
import { ticketSnapshot } from "@services/tickets/testFixtures"
import { applyTicketSnapshot } from "@services/tickets/state"
import { Organization } from "./Organization"

const original = appStore.getState()
const project = { id: "p", project_manager_session_id: "manager", name: "Lotus", status: "active" } as ProjectManifest
const session = (id: string, projectId = "p"): ChatItem => ({
  id, kind: "root", title: id, createdAt: 1, messages: [],
  config: { projectId, systemPromptId: "", baseSystemPrompt: "", lastUsedEnhancedPrompt: null },
})
const page = (): ProjectBoardPage => ({
  ...ticketSnapshot().scope.overview,
  data: {
    project_id: "p", counts: { total: 1, blocked: 1, doing: 0, todo: 0, done: 0, testing: 0, cancelled: 0 },
    rows: [{ ticket: { ...ticketSnapshot().views[0].ticket, scope_id: "scope", depends_on: [] },
      context: null, adopted_context: null, stage: null }],
  },
})
const settle = async () => {
  for (let i = 0; i < 5; i++) { await Promise.resolve(); flush() }
}
let dispose: () => void
beforeEach(async () => {
  vi.spyOn(orchestrationClient, "read").mockResolvedValue(undefined)
  await changeLocale("en-US")
  appStore.setState({ projects: { p: project }, chats: [
    session("manager"), session("unassigned"), { ...session("design"), workerOrigin: "project_manager", activity: "waiting_user" },
    { ...session("other", "q"), workerOrigin: "project_manager" },
    { ...session("unrelated"), workerOrigin: "supervisor" },
  ] })
})
afterEach(() => { dispose?.(); appStore.setState(original, true); vi.restoreAllMocks(); document.body.replaceChildren() })
const mount = () => document.body.appendChild(document.createElement("div"))

it("opens only the bound Project's board, distinguishes Worker origin and links the selected card", async () => {
  const load = vi.spyOn(projectBoardClient, "page").mockResolvedValue(page())
  const board = vi.fn(), select = vi.fn()
  const [chat, setChat] = createSignal(session("manager"))
  dispose = render(() => <Organization session={chat()} managerProjectId="p" onProjectBoard={board} onProjectSession={select} />, mount())
  await settle()
  expect(load).toHaveBeenCalledWith("p", false, undefined, expect.any(AbortSignal))
  expect(document.body.textContent).toContain("等待用户")
  const worker = Array.from(document.querySelectorAll("[data-manager-organization] button")).find(button => button.textContent?.includes("design"))
  expect(worker?.textContent).toContain("Worker")
  expect(document.body.textContent).toContain("Needs a response")
  expect(document.body.textContent).not.toMatch(/unassigned|unrelated|other/)
  const press = (label: string) => Array.from(document.querySelectorAll("button")).find((button) => button.textContent?.includes(label))!.click()
  press("报告A")
  expect(board).toHaveBeenCalledWith(expect.any(HTMLElement), "A")
  press("design")
  expect(select).toHaveBeenCalledWith("design", "p")
  setChat({ ...session("design"), workerOrigin: "project_manager" })
  await settle()
  expect(document.querySelector("[data-manager-organization]")).toBeNull()
  expect(document.body.textContent).toContain("Worker created by Project Manager")
  expect(load).toHaveBeenCalledTimes(1)
})

it("discards a late page after a binding change and never grants scope from a title", async () => {
  let finish!: (p: ProjectBoardPage) => void
  const load = vi.spyOn(projectBoardClient, "page").mockImplementation(() => new Promise((resolve) => { finish = resolve }))
  dispose = render(() => <Organization session={{ ...session("manager"), title: "Supervisor" }} managerProjectId="p" />, mount())
  await settle()
  appStore.setState({ projects: { p: { ...project, project_manager_session_id: "new" } } })
  await settle()
  expect(load.mock.calls[0][3]?.aborted).toBe(true)
  finish(page())
  await settle()
  expect(document.body.textContent).not.toContain("报告A")
  expect(document.body.textContent).toContain("Root session")
})

it("retries an unavailable snapshot without implying that the board is empty", async () => {
  const load = vi.spyOn(projectBoardClient, "page").mockRejectedValueOnce(new Error("offline")).mockResolvedValue(page())
  dispose = render(() => <Organization session={session("manager")} managerProjectId="p" />, mount())
  await settle()
  expect(document.body.textContent).not.toContain("No tickets")
  document.querySelector<HTMLButtonElement>('[role="status"] button')!.click()
  await settle()
  expect(load).toHaveBeenCalledTimes(2)
  expect(document.body.textContent).toContain("报告A")
})

it("shows the exact current assignment in the Supervisor snapshot and rejects a stale generation", async () => {
  const load = vi.spyOn(projectBoardClient, "page")
  const snapshot = ticketSnapshot()
  snapshot.scope.binding.supervisor_session_id = "bamboo-default-supervisor"
  const view = snapshot.views[0]
  view.sections = ["assignments"]
  view.assignments = [{ id: "assignment-A", work_id: "A", generation: 1, contract_revision: 1,
    state: "running", runtime: { session_id: "worker-1", run_id: "attempt-1" } }]
  const [state, setState] = createSignal(applyTicketSnapshot(null, snapshot))
  const select = vi.fn()
  dispose = render(() => <Organization session={session("bamboo-default-supervisor", "")}
    onSupervisorTicket={select} supervisorTickets={{ state: state(), connected: true, error: null }} />, mount())
  await settle()
  expect(document.body.textContent).toContain("worker-1 · attempt-1")
  document.querySelector<HTMLButtonElement>("li button")!.click()
  expect(select).toHaveBeenCalledWith("A")
  const changed = structuredClone(snapshot)
  changed.views[0].ticket.generation++
  setState(applyTicketSnapshot(null, changed))
  await settle()
  expect(document.body.textContent).not.toContain("attempt-1")
  expect(load).not.toHaveBeenCalled()
})

const delivery = (id: string): Snapshot => ({
  session_id: id, created_at: "2026-11-23T12:00:00Z", next_action: "verify_evidence", ready: [], blocked: [],
  delivery_status: "completed_with_open_loops",
  delivery: { request: { repository: "example/lotus", head: "a".repeat(40), base: "dev", conditions: [
    { kind: "ci_passed", target: "17" }, { kind: "pr_merged", target: "17" },
  ] }, observations: ["satisfied", "revision_changed"], timed_out: false, satisfied: false },
})

const handoff = () => document.querySelector<HTMLTextAreaElement>("[data-delivery-handoff] textarea")

it("shows outstanding delivery evidence in both languages and refreshes to verified", async () => {
  const item = delivery("reader")
  vi.mocked(orchestrationClient.read).mockResolvedValueOnce(item).mockResolvedValueOnce({ ...item, delivery_status: "verified",
    next_action: "none", delivery: { ...item.delivery!, satisfied: true, observations: ["satisfied", "satisfied"] } })
  dispose = render(() => <Organization session={session("reader")} />, mount())
  await settle()
  const indicator = () => document.querySelector('[data-orchestration] [role="status"][aria-label]')
  expect(indicator()?.textContent).toBe("Run ended with requirements still open")
  expect(indicator()?.querySelector("svg.lucide-triangle-alert")?.getAttribute("aria-hidden")).toBe("true")
  expect(document.body.textContent).toContain("Revision changed")
  expect(handoff()?.readOnly).toBe(true)
  expect(handoff()?.value).toContain("Run ended with requirements still open")
  expect(handoff()?.value).toContain("[x] CI checks · 17")
  expect(handoff()?.value).toContain("[ ] PR merge · 17 · Revision changed")
  await changeLocale("zh-CN")
  await settle()
  expect(document.body.textContent).toContain("版本已变化")
  expect(handoff()?.value).toContain("[ ] 合并 PR · 17 · 版本已变化")
  document.querySelector<HTMLButtonElement>("[data-orchestration] button")!.click()
  await settle()
  expect(indicator()?.textContent).toBe("交付已验证")
  expect(indicator()?.querySelector("svg.lucide-circle-check")).not.toBeNull()
  expect(document.body.textContent).not.toContain("版本已变化")
  expect(handoff()?.value).toContain("[x] 合并 PR · 17 · 已确认")
  expect(handoff()?.value).not.toContain("版本已变化")
})

it.each([
  ["zh-TW", "交接清單", "合併 PR", "版本已變更"],
  ["ja-JP", "納品の引き継ぎチェックリスト", "PR のマージ", "リビジョン変更"],
  ["fr-FR", "Liste de passation de la livraison", "Fusion de la PR", "Révision modifiée"],
  ["hi-IN", "डिलीवरी हैंडओवर की सूची", "PR मर्ज करना", "संशोधन बदल गया"],
] as const)("localizes the delivery handoff during an unrelated wait in %s", async (locale, title, merge, reason) => {
  const read = vi.mocked(orchestrationClient.read).mockResolvedValueOnce({ ...delivery("reader"),
    wait: { reason: "conditions", waited_on: ["another"], elapsed_seconds: 4,
      until: { delivery: false, conditions: [{ kind: "task_ready", target: "another" }] } },
  })
  dispose = render(() => <Organization session={session("reader")} />, mount())
  await settle()
  await changeLocale(locale)
  await settle()
  expect(handoff()?.getAttribute("aria-label")).toBe(title)
  expect(handoff()?.value).toContain(`[ ] ${merge} · 17 · ${reason}`)
  expect(handoff()?.value).not.toContain("another")
  expect(read).toHaveBeenCalledTimes(1)
})

it("ties a timeout to its saved delivery across unrelated waits and clears it after refresh", async () => {
  const item = delivery("reader")
  const expired = { ...item.delivery!, request: { ...item.delivery!.request, delivery: true }, timed_out: true }
  const other = { ...item.delivery!, request: { delivery: false, conditions: [{ kind: "task_ready", target: "other-step" }] },
    observations: ["satisfied"], satisfied: true }
  vi.mocked(orchestrationClient.read)
    .mockResolvedValueOnce({ ...item, delivery: expired, last_wait: other })
    .mockResolvedValueOnce({ ...item, delivery: expired, last_wait: expired })
    .mockResolvedValueOnce({ ...item, delivery: expired, wait: {
      reason: "conditions", waited_on: ["other-step"], elapsed_seconds: 1, until: other.request,
    } })
    .mockResolvedValueOnce(item)
  dispose = render(() => <Organization session={session("reader")} />, mount())
  await settle()
  const notices = () => [...document.querySelectorAll("[data-orchestration] p")].filter(p => p.textContent === "The wait timed out")
  const refresh = async () => {
    document.querySelector<HTMLButtonElement>("[data-orchestration] button")!.click()
    await settle()
  }
  for (let i = 0; i < 3; i++) {
    expect(notices()).toHaveLength(1)
    expect(notices()[0].previousElementSibling?.textContent).toContain("example/lotus")
    expect(notices()[0].nextElementSibling?.textContent).toContain("Revision changed")
    expect(handoff()?.value).toContain("The wait timed out")
    await refresh()
  }
  expect(notices()).toHaveLength(0)
  expect(handoff()?.value).not.toContain("The wait timed out")
})

it("keeps a timed-out delivery visible and leaves ordinary waits out of the handoff", async () => {
  const item = delivery("reader")
  vi.mocked(orchestrationClient.read).mockResolvedValueOnce({ ...item,
    delivery: { ...item.delivery!, timed_out: true },
    last_wait: { ...item.delivery!, request: { delivery: false, conditions: [{ kind: "task_ready", target: "other-step" }] } },
  }).mockResolvedValueOnce({ ...item, delivery_status: "untracked", delivery: null, last_wait: item.delivery })
  dispose = render(() => <Organization session={session("reader")} />, mount())
  await settle()
  expect(handoff()?.value).toContain("The wait timed out")
  expect(handoff()?.value).not.toContain("other-step")
  document.querySelector<HTMLButtonElement>("[data-orchestration] button")!.click()
  await settle()
  expect(handoff()).toBeNull()
  expect(document.querySelector('[data-orchestration] [role="status"][aria-label]')).toBeNull()
})

it("shows only the event time for each satisfied condition and removes it on refresh", async () => {
  const item = delivery("reader")
  const mergedAt = "2026-12-11T18:02:00.123+08:00"
  const closedAt = "2026-12-11T10:03:00Z"
  const receipt = { ...item.delivery!, observations: ["satisfied", "satisfied"], satisfied: true,
    observed_at: "2026-12-11T11:00:00Z",
    evidence: { "0": { mergedAt }, "1": { mergedAt, closedAt } } }
  const issue = { ...receipt, request: { repository: "example/lotus", delivery: true, delivery_task: "ship",
    delivery_v3: { id: "issue", revision: 1, source: { provider: "github" as const } },
    conditions: [{ kind: "issue_closed", target: "21" }] }, observations: ["satisfied"], evidence: { "0": { closedAt } } }
  vi.mocked(orchestrationClient.read)
    .mockResolvedValueOnce({ ...item, delivery: receipt, delivery_targets: [issue] })
    .mockResolvedValueOnce({ ...item, delivery: { ...receipt, observations: ["satisfied", "revision_changed"], satisfied: false },
      delivery_targets: [{ ...issue, timed_out: true, satisfied: false }] })
  dispose = render(() => <Organization session={session("reader")} />, mount())
  await settle()
  const times = () => Array.from(document.querySelectorAll<HTMLTimeElement>("[data-orchestration] li time"))
  expect(times().map(node => node.dateTime)).toEqual([mergedAt, closedAt])
  expect(times()[0]?.textContent).toContain("Merged")
  expect(times()[1]?.textContent).toContain("Issue closed")
  expect(handoff()?.value).toContain(`PR merge · 17 · Confirmed · Merged ${mergedAt}`)
  expect(handoff()?.value).toContain(`Issue closed ${closedAt}`)
  expect(handoff()?.value.split(mergedAt)).toHaveLength(2)
  expect(handoff()?.value).not.toContain(receipt.observed_at)
  await changeLocale("zh-CN")
  await settle()
  expect(times()[0]?.textContent).toContain("合并于")
  expect(times()[1]?.textContent).toContain("关闭于")
  expect(handoff()?.value).toContain(`合并于 ${mergedAt}`)
  expect(handoff()?.value).toContain(`关闭于 ${closedAt}`)
  document.querySelector<HTMLButtonElement>("[data-orchestration] button")!.click()
  await settle()
  expect(times()).toHaveLength(0)
  expect([...document.querySelectorAll("[data-orchestration] p")].filter(p => p.textContent === "等待已超时")).toHaveLength(1)
  expect(handoff()?.value).not.toContain(mergedAt)
  expect(handoff()?.value).not.toContain(closedAt)
})

it.each([undefined, "not-a-date", "1234"])("omits absent or invalid event time %s even with an observation time", async (mergedAt) => {
  const item = delivery("reader")
  vi.mocked(orchestrationClient.read).mockResolvedValue({ ...item, delivery: {
    ...item.delivery!, observed_at: "2026-12-11T11:00:00Z", observations: ["satisfied", "satisfied"],
    evidence: { "1": { mergedAt } },
  } })
  dispose = render(() => <Organization session={session("reader")} />, mount())
  await settle()
  expect(document.querySelectorAll("[data-orchestration] li time")).toHaveLength(0)
  expect(handoff()?.value).not.toContain("Merged ")
  expect(handoff()?.value).not.toContain("2026-12-11T11:00:00Z")
})

it("never displays late delivery details for another session or an older Host", async () => {
  let finish!: (data: Snapshot) => void
  const client = vi.mocked(orchestrationClient.read).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  const [current, change] = createSignal(session("one"))
  dispose = render(() => <Organization session={current()} />, mount())
  await settle()
  change(session("two"))
  await settle()
  expect(client.mock.calls[0][1].aborted).toBe(true)
  finish(delivery("one"))
  await settle()
  expect(document.querySelector("[data-orchestration]")).toBeNull()
})

it("recovers a transient delivery read without changing the selected session", async () => {
  vi.useFakeTimers()
  try {
    vi.mocked(orchestrationClient.read).mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(delivery("reader"))
    dispose = render(() => <Organization session={session("reader")} />, mount())
    await settle()
    expect(document.querySelector("[data-orchestration-retry]")).toBeTruthy()
    await vi.advanceTimersByTimeAsync(5000)
    await settle()
    expect(document.body.textContent).toContain("Revision changed")
    expect(document.querySelector("[data-orchestration-retry]")).toBeNull()
  } finally { vi.useRealTimers() }
})

it("reports a slow child and its release without querying an idle session repeatedly", async () => {
  vi.useFakeTimers()
  try {
    const idle: Snapshot = { ...delivery("reader"), delivery_status: "untracked", delivery: null, next_action: "none" }
    const pending = (elapsed: number): Snapshot => ({ ...idle, wait: { reason: "children", waited_on: ["design"], elapsed_seconds: elapsed } })
    const read = vi.mocked(orchestrationClient.read).mockResolvedValueOnce(pending(1)).mockResolvedValueOnce(pending(16)).mockResolvedValueOnce(idle)
    dispose = render(() => <Organization session={session("reader")} />, mount())
    await settle()
    const status = () => document.querySelector("[data-orchestration] [role=status]")?.textContent
    expect(status()).toContain("Waiting for subagents")
    await vi.advanceTimersByTimeAsync(15000)
    await settle()
    expect(status()).toContain("16 s")
    await vi.advanceTimersByTimeAsync(15000)
    await settle()
    expect(status()).toContain("Wait ended for design")
    await vi.advanceTimersByTimeAsync(60000)
    expect(read).toHaveBeenCalledTimes(3)
  } finally { vi.useRealTimers() }
})

it("hides opaque cursors and opens only fresh Host-resolved Manager targets", async () => {
  vi.spyOn(projectBoardClient, "page").mockResolvedValue(page())
  const worker = { kind: "worker_changed", target: "design:" + "b".repeat(115) }
  const question = { kind: "question_answered", target: "q-A" }
  const ticket = { kind: "ticket_changed", target: "A:" + "c".repeat(65) }
  const item: Snapshot = { ...delivery("manager"), delivery: null, delivery_status: "untracked",
    wait: { reason: "conditions", waited_on: [worker.target, ticket.target, question.target], elapsed_seconds: 2,
      until: { conditions: [worker, ticket, question] } },
    wait_routes: { project_id: "p", items: [{ ...worker, session_id: "design" }, { ...ticket, ticket_id: "A" }] },
  }
  const client = vi.mocked(orchestrationClient.read).mockResolvedValue(item)
  const board = vi.fn(), select = vi.fn()
  dispose = render(() => <Organization session={session("manager")} managerProjectId="p" onProjectBoard={board} onProjectSession={select} />, mount())
  await settle()
  const area = document.querySelector("[data-orchestration]")!
  expect(area.textContent).toContain("Worker state change")
  expect(area.textContent).toContain("Ticket progress")
  expect(area.textContent).toContain("Question answered")
  expect(area.textContent).not.toContain("b".repeat(24))
  const buttons = () => area.querySelectorAll<HTMLButtonElement>("li button")
  buttons()[0].click()
  await settle()
  expect(select).toHaveBeenCalledWith("design", "p")
  buttons()[1].click()
  await settle()
  expect(board).toHaveBeenCalledWith(expect.any(HTMLElement), "A")
  client.mockResolvedValueOnce({ ...item, wait_routes: undefined })
  buttons()[0].click()
  await settle()
  expect(select).toHaveBeenCalledTimes(1)
  await changeLocale("zh-CN")
  await settle()
  expect(area.textContent).toContain("问题已回答")
  expect(area.textContent).toContain("目标已变化")
})

it("keeps resumed Worker links and revalidated delivery evidence in separate rows", async () => {
  vi.spyOn(projectBoardClient, "page").mockResolvedValue(page())
  const worker = { kind: "worker_changed", target: "design:" + "d".repeat(115) }
  const item: Snapshot = { ...delivery("manager"),
    last_wait: { request: { delivery: false, conditions: [worker] },
      satisfied: true, timed_out: false, observations: ["satisfied"] },
    wait_routes: { project_id: "p", items: [{ ...worker, session_id: "design" }] },
  }
  vi.mocked(orchestrationClient.read).mockResolvedValue(item)
  const select = vi.fn()
  dispose = render(() => <Organization session={session("manager")} managerProjectId="p" onProjectSession={select} />, mount())
  await settle()
  const area = document.querySelector("[data-orchestration]")!
  expect(area.textContent).toContain("Worker state change")
  expect(area.textContent).toContain("Revision changed")
  expect(area.textContent).not.toContain("d".repeat(24))
  area.querySelector<HTMLButtonElement>("li button")!.click()
  await settle()
  expect(select).toHaveBeenCalledWith("design", "p")
})

it("shows independent results without a wait and rechecks authority, target and expiry on navigation", async () => {
  vi.spyOn(projectBoardClient, "page").mockResolvedValue(page())
  const items = ["review_result", "review_result", "route_input", "wait_for_change"].map((action, i) => ({
    action, allowed: i < 2, display: "Job " + i, target_id: "worker-" + i, target_kind: "worker" as const,
    reason: null, responsible: i < 2 ? "project_manager" : i === 2 ? "authorized_session_user" : "worker",
    reference: "binding-" + i, expires_at: new Date(Date.now() + 60000).toISOString(),
  }))
  const item: Snapshot = { ...delivery("manager"), delivery: null, delivery_status: "untracked",
    scoped_actions_v2: { project_id: "p", items } }
  const client = vi.mocked(orchestrationClient.read).mockResolvedValue(item)
  const select = vi.fn()
  dispose = render(() => <Organization session={session("manager")} managerProjectId="p" onProjectSession={select} />, mount())
  await settle()
  const area = document.querySelector("[data-orchestration]")!
  expect(area.querySelectorAll('[data-scoped-action="review_result"]')).toHaveLength(2)
  expect(area.textContent).toContain("Worker running")
  expect(area.textContent).toContain("Needs input from the session user")
  const click = async () => {
    area.querySelector<HTMLButtonElement>('[data-scoped-action="route_input"] button')!.click()
    await settle()
  }
  await click()
  expect(select).toHaveBeenCalledWith("worker-2", "p")
  for (const changed of [
    { project_id: "foreign", items },
    { project_id: "p", items: items.map(i => ({ ...i, reference: "replaced" })) },
    { project_id: "p", items: items.map(i => ({ ...i, expires_at: "2020-01-01T00:00:00Z" })) },
    { project_id: "p", items: items.map(i => ({ ...i, target_id: "alien" })) },
  ]) {
    client.mockResolvedValueOnce({ ...item, scoped_actions_v2: changed })
    await click()
    expect(select).toHaveBeenCalledTimes(1)
  }
  await changeLocale("zh-CN")
  await settle()
  expect(area.textContent).toContain("等待会话用户处理")
  expect(area.textContent).toContain("目标已变化")
})

it("keeps the other PR on a shared task visible while one plan is active", async () => {
  const item = delivery("reader")
  const request = { ...item.delivery!.request, delivery_task: "ship", delivery: true }
  const other = { ...request, conditions: [{ kind: "ci_passed", target: "18" }] }
  const mergedAt = "2026-12-11T10:02:00Z"
  const result = { ...item.delivery!, request, observations: ["satisfied", "satisfied"], evidence: { "1": { mergedAt } } }
  vi.mocked(orchestrationClient.read).mockResolvedValue({ ...item, delivery: result,
    delivery_targets: [result, { ...result, request: other, observations: ["revision_changed"] }],
    wait: { reason: "conditions", waited_on: ["17"], elapsed_seconds: 4, until: request } })
  dispose = render(() => <Organization session={session("reader")} />, mount())
  await settle()
  const area = document.querySelector("[data-orchestration]")!
  expect(area.textContent).toContain("Revision changed")
  expect(area.textContent).toContain("18")
  expect(area.querySelectorAll("li")).toHaveLength(3)
  expect(handoff()?.value).toContain("[ ] CI checks · 17 · Pending")
  expect(handoff()?.value).toContain("[ ] CI checks · 18 · Revision changed")
  expect(handoff()?.value).not.toContain(mergedAt)
  expect(handoff()?.value).not.toContain("[x]")
})


it("keeps same-number GitLab instances and the GitHub PR visible and explains missing review evidence", async () => {
  const item = delivery("reader")
  const mr = (id: string, instance: string) => ({
    ...item.delivery!.request, delivery_task: "ship", delivery: true,
    delivery_v3: { id, revision: 1, source: { provider: "gitlab" as const, instance, project_id: 72 } },
    conditions: [{ kind: "pr_merged", target: "17" }, { kind: "review_passed", target: "17" }],
  })
  const active = mr("first", "gitlab.com")
  const second = mr("second", "git.example:8443/lab")
  const pr = { ...item.delivery!.request, delivery_task: "ship", delivery: true,
    delivery_v3: { id: "third", revision: 1, source: { provider: "github" as const } } }
  const result = item.delivery!
  vi.mocked(orchestrationClient.read).mockResolvedValue({ ...item, delivery: { ...result, request: pr },
    delivery_targets: [{ ...result, request: active, observed_at: "2026-12-12T10:00:00Z",
      evidence: { "1": { detail: "pipeline_revision_unproven" } } }, { ...result, request: second,
      evidence: { "1": { detail: "approval_revision_unproven" } }, observations: ["satisfied", "unavailable"] },
    { ...result, request: pr }],
    wait: { reason: "conditions", waited_on: ["17"], elapsed_seconds: 4, until: active } })
  dispose = render(() => <Organization session={session("reader")} />, mount())
  await settle()
  const area = document.querySelector("[data-orchestration]")!
  expect(area.querySelectorAll("[data-delivery-target]")).toHaveLength(3)
  expect(area.textContent).toContain("gitlab.com")
  expect(area.textContent).toContain("git.example:8443/lab")
  expect(area.textContent).toContain("MR !17")
  expect(area.textContent).toContain("PR #17")
  expect(area.textContent).toContain("No approval tied to this commit")
  expect(area.textContent).toContain("Cannot link this pipeline to the requested commit")
  expect(area.textContent).toContain("Last observation")
  await changeLocale("zh-CN")
  await settle()
  expect(area.textContent).toContain("合并 MR")
  expect(area.textContent).toContain("无法确认审批对应当前提交")
})

it("rechecks only a Host-issued requirement reference and preserves the evidence after conflict", async () => {
  const item = delivery("reader")
  const request = { ...item.delivery!.request, delivery_task: "ship", delivery: true,
    delivery_v3: { id: "api", revision: 1, source: { provider: "github" as const } } }
  const result = { ...item.delivery!, request }
  const post = vi.spyOn(orchestrationClient, "recheck").mockRejectedValueOnce(new Error("stale"))
  vi.mocked(orchestrationClient.read).mockResolvedValue({ ...item, delivery: result, delivery_targets: [result],
    delivery_refresh_v3: [{ id: "api", delivery_task: "ship", reference: "current" }] })
  dispose = render(() => <Organization session={session("reader")} />, mount())
  await settle()
  const area = document.querySelector("[data-orchestration]")!
  Array.from(area.querySelectorAll("button")).find(button => button.textContent === "Recheck evidence")!.click()
  await settle()
  expect(post).toHaveBeenCalledWith("reader", "current", expect.any(AbortSignal))
  expect(area.querySelector('[role="alert"]')).toBeTruthy()
  expect(area.textContent).toContain("Revision changed")
})


it("shows the unfinished owner once even when both delivery checks passed", async () => {
  const item = delivery("reader")
  const check = (id: string) => ({
    request: { delivery: true, delivery_task: "ship", delivery_v3: { id, revision: 1, source: { provider: "host" as const } },
      conditions: [{ kind: "process_succeeded", target: id }] },
    satisfied: true, timed_out: false, observations: ["satisfied"],
  })
  const targets = [check("build"), check("test")]
  const current = { ...item, delivery: targets[1], delivery_targets: targets }
  const pending = { ...current, pending_delivery_tasks: ["ship", "ship", "other"] }
  vi.mocked(orchestrationClient.read)
    .mockResolvedValueOnce(pending)
    .mockResolvedValueOnce({ ...current, delivery_status: "awaiting_evidence" })
    .mockResolvedValueOnce({ ...pending, delivery_status: "verified" })
  dispose = render(() => <Organization session={session("reader")} />, mount())
  await settle()
  const banner = () => document.querySelector('[data-orchestration] [role="status"][aria-label]')?.textContent
  expect(handoff()?.value?.match(/\[x\]/g)).toHaveLength(2)
  expect(handoff()?.value?.match(/\[ \] Task ship is still open/g)).toHaveLength(1)
  expect(banner()).toContain("Task ship is still open")
  expect(banner()).not.toContain("other")
  await changeLocale("zh-CN")
  await settle()
  expect(handoff()?.value).toContain("[ ] 任务 ship 尚未完成")
  expect(banner()).toContain("任务 ship 尚未完成")
  for (const status of ["等待交付证据", "交付已验证"]) {
    document.querySelector<HTMLButtonElement>("[data-orchestration] button")!.click()
    await settle()
    expect(banner()).toBe(status)
    expect(handoff()?.value).not.toContain("[ ]")
  }
})

it("keeps each deployment environment in the handoff and drops old jobs when waiting again", async () => {
  const item = delivery("reader")
  const finishedAt = "2026-12-12T18:00:00.123+08:00"
  const deployment = (environment: number, job: number) => ({
    request: { delivery: true, delivery_task: "release", repository: "example/lotus", head: "a".repeat(40),
      delivery_v3: { id: "deploy-" + environment, revision: 1, source: { provider: "gitlab" as const,
        instance: "gitlab.com", project_id: 72, environment_id: environment } },
      conditions: [{ kind: "deployment_succeeded", target: String(job + 10) }] },
    observations: ["satisfied"], timed_out: false, satisfied: true,
    evidence: { "0": { deployment: { jobId: job, finishedAt } } },
  })
  const staging = deployment(81, 25)
  const production = deployment(82, 26)
  vi.mocked(orchestrationClient.read)
    .mockResolvedValueOnce({ ...item, delivery: staging, delivery_status: "verified", delivery_targets: [staging, production] })
    .mockResolvedValueOnce({ ...item, delivery: staging, delivery_targets: [staging,
      { ...production, timed_out: true, satisfied: false, observations: ["pending"] }],
      wait: { reason: "conditions", waited_on: ["35"], elapsed_seconds: 2, until: staging.request } })
  dispose = render(() => <Organization session={session("reader")} />, mount())
  await settle()
  expect(handoff()?.value).toContain(`Environment #81 · Job #25 · Finished ${finishedAt}`)
  expect(handoff()?.value).toContain(`Environment #82 · Job #26 · Finished ${finishedAt}`)
  for (const [locale, expected] of [
    ["fr-FR", "Environnement n° 81 · Job n° 25 · Fin le "],
    ["hi-IN", "एनवायरमेंट #81 · जॉब #25 · समाप्ति का समय "],
    ["ja-JP", "環境 #81 · ジョブ #25 · 終了日時 "],
    ["zh-TW", "環境 #81 · 作業 #25 · 結束於 "],
    ["zh-CN", "环境 #81 · 作业 #25 · 结束于 "],
  ] as const) {
    await changeLocale(locale)
    await settle()
    expect(handoff()?.value).toContain(expected + finishedAt)
  }
  document.querySelector<HTMLButtonElement>("[data-orchestration] button")!.click()
  await settle()
  expect(handoff()?.value).toContain("环境 #81")
  expect(handoff()?.value).toContain("环境 #82")
  expect(handoff()?.value).not.toContain("作业 #")
  expect(handoff()?.value).not.toContain(finishedAt)
})

it("shows the historical deployment job and leaves an unproven digest open in both languages", async () => {
  const item = delivery("reader")
  const request = { ...item.delivery!.request, base: undefined, delivery: true, delivery_task: "release",
    delivery_v3: { id: "deploy", revision: 1, source: { provider: "gitlab" as const, instance: "gitlab.com",
      project_id: 72, environment_id: 81, artifact_sha256: "a".repeat(64) } },
    conditions: [{ kind: "deployment_succeeded", target: "38" }] }
  const receipt = { ...item.delivery!, request, satisfied: false, observations: ["unavailable"],
    evidence: { "0": { detail: "artifact_digest_unproven", deployment: { jobId: 25, finishedAt: "2026-12-12T10:00:00Z" } } } }
  vi.mocked(orchestrationClient.read).mockResolvedValue({ ...item, delivery: receipt, delivery_targets: [receipt] })
  dispose = render(() => <Organization session={session("reader")} />, mount())
  await settle()
  const area = document.querySelector("[data-orchestration]")!
  expect(area.textContent).toContain("Environment #81")
  expect(area.textContent).toContain("Job #25")
  expect(area.textContent).toContain("Finished")
  expect(area.textContent).toContain("No artifact digest tied to this deployment")
  await changeLocale("zh-CN")
  await settle()
  expect(area.textContent).toContain("指定部署曾成功")
  expect(area.textContent).toContain("无法核实该部署使用的制品摘要")
})

it("reviews the selected revision without copying identifiers, evidence, or accepting a changed graph", async () => {
  const item = delivery("reader")
  const process_v1 = { revision: "7", total: 1, valid: true, created_at: item.created_at, steps: [
    { id: "internal-step", parent: null, group: false, ready: false, status: "completed" as const,
      completed: true, depends_on: [], held_by: null, phase: "verification", criteria: 2, evidence: 3 },
  ] }
  const review_outline = { review_only: true, secret: "omitted", steps: [
    { step: 1, parent: null, after: [], phase: "verification", criteria_to_define: 2, command: "omitted" },
  ] }
  const request = { delivery_task: "internal-step", delivery: true,
    delivery_v3: { id: "check-export", revision: 1, background: true, source: { provider: "host" as const } },
    conditions: [{ kind: "process_succeeded", target: "owned-command" }] }
  const receipt = { ...item.delivery!, request, observations: ["pending"] }
  const row = { ...item, process_v1, delivery: receipt, delivery_targets: [receipt] }
  const fresh = structuredClone(row)
  fresh.process_v1.steps[0].evidence++
  const changed = structuredClone(row)
  changed.process_v1.steps[0].criteria++
  vi.mocked(orchestrationClient.read).mockResolvedValueOnce(row).mockResolvedValueOnce({ ...row, review_outline })
    .mockResolvedValueOnce(fresh).mockResolvedValueOnce(changed)
    .mockResolvedValueOnce({ ...row, process_v1: { ...process_v1, revision: "8" }, review_outline })
  vi.useFakeTimers()
  try {
    dispose = render(() => <Organization session={session("reader")} />, mount())
    await settle()
    expect(document.querySelector("[data-delivery-target]")?.textContent).toBe("internal-step · check-export")
    const area = document.querySelector("[data-process-plan]")!
    expect(area.textContent).toContain("Reported complete")
    expect(area.querySelector("textarea")).toBeNull()
    area.querySelector("button")!.click()
    await settle()
    const preview = area.querySelector("textarea")!.value
    expect(preview).toContain("criteria_to_define")
    expect(preview).not.toMatch(/internal-step|omitted|owned-command/)
    await vi.advanceTimersByTimeAsync(15000)
    await settle()
    expect(area.querySelector("textarea")?.value).toBe(preview)
    await vi.advanceTimersByTimeAsync(15000)
    await settle()
    expect(area.querySelector("textarea")).toBeNull()
    area.querySelector("button")!.click()
    await settle()
    expect(area.querySelector("textarea")).toBeNull()
    expect(area.textContent).toContain("plan changed")
  } finally { vi.useRealTimers() }
})
