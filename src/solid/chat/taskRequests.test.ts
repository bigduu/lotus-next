import { createRoot, flush } from "solid-js"
import { afterEach, describe, expect, it, vi } from "vitest"
import { apiClient } from "@services/api"
import { agentClient, type SessionSummary, type TaskItem, type TaskList } from "@services/chat/AgentService"
import { appStore } from "@shared/store/appStore/state"
import { canRetryTask, taskPayload, type TaskChange } from "./taskPlan"
import { createTaskRequests } from "./taskRequests"

const id = "report"
const at = "2026-10-07T00:00:00.000Z"
const session: SessionSummary = {
  id, kind: "root", title: id, title_version: 1, pinned: false, root_session_id: id, spawn_depth: 0,
  model: "fixture", created_at: at, updated_at: at, last_activity_at: at, message_count: 2,
  has_attachments: false, is_running: false,
}
const read: TaskItem = { id: "read", description: "Read inputs", status: "completed", notes: "", depends_on: [] }
const write: TaskItem = { id: "write", description: "Write report", status: "blocked", notes: "", depends_on: ["read"],
  active_form: "Draft first", phase: "execution", priority: "medium" }
const plan: TaskList = { session_id: id, version: 4, title: "Report", created_at: at, updated_at: at, items: [read, write] }
const edit = { kind: "edit", approach: " Verify first ", priority: "high", phase: "execution" } as const

describe("task change validation", () => {
  it("sends only trimmed changes and rejects empty, oversized or invalid patches", () => {
    expect(taskPayload(write, 4, edit)).toEqual({ replan: { expected_version: 4, reason: expect.any(String),
      changes: [{ id: "write", approach: "Verify first", priority: "high" }] } })
    for (const patch of [
      { approach: " Draft first ", priority: "medium" }, { approach: " " }, { approach: "界".repeat(171) },
      { priority: "urgent" }, { phase: "unknown" },
    ]) expect(taskPayload(write, 4, { ...edit, ...patch })).toBeNull()
    for (const version of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1]) expect(taskPayload(write, version, edit)).toBeNull()
    for (const bad of ["", "界".repeat(22), "unsafe\nid"]) expect(taskPayload({ ...write, id: bad }, 4, edit)).toBeNull()
    expect(taskPayload(read, 4, edit)).toBeNull()
    expect(taskPayload({ ...write, status: "pending" }, 4, { kind: "retry" })).toBeNull()
  })

  it("requires a blocked leaf and completed prerequisites along its entire parent chain", () => {
    const parent = { ...write, id: "group", status: "pending" as const }
    const leaf = { ...write, parent_id: parent.id, depends_on: [] }
    expect(canRetryTask(leaf, [parent, read, leaf])).toBe(true)
    expect(canRetryTask(leaf, [{ ...parent, status: "blocked" }, read, leaf])).toBe(false)
    expect(canRetryTask(leaf, [{ ...parent, blockers: [{ kind: "user_input", summary: "hold" }] }, read, leaf])).toBe(false)
    const group = { ...parent, status: "blocked" as const }
    expect(canRetryTask(group, [group, read, leaf])).toBe(false)
    expect(canRetryTask(leaf, [parent, { ...read, status: "pending" }, leaf])).toBe(false)
    expect(canRetryTask(leaf, [read, leaf])).toBe(false)
    expect(canRetryTask(leaf, [{ ...parent, parent_id: parent.id }, read, leaf])).toBe(false)
  })
})

const initial = appStore.getInitialState()
let dispose: (() => void) | undefined
afterEach(() => {
  dispose?.()
  dispose = undefined
  vi.restoreAllMocks()
  appStore.setState(initial, true)
})

const preview = {
  session_id: id, session_birth: at, operation: "replan", task_id: write.id,
  expected_version: 4, request_id: "request", request_generation: "generation", policy_revision: 9,
  allowed_decisions: ["allow_once", "deny_once"], expires_at: new Date(Date.now() + 600000).toISOString(),
  operation_summary: "Server-owned operation",
}
const receipt = {
  request_id: "request", session_id: id, operation: "replan", decision: "allow_once", status: "applied",
}
const path = "sessions/report/task-requests"

function fixture() {
  const refresh = vi.fn(async () => plan)
  appStore.setState({ currentSessionId: id, taskLists: { [id]: plan }, taskListVersions: { [id]: 4 }, loadTaskList: refresh })
  const owner = vi.spyOn(agentClient, "getSession").mockResolvedValue({ session })
  const list = vi.spyOn(agentClient, "getTaskList").mockResolvedValue(plan)
  const question = vi.spyOn(agentClient, "getPendingQuestion").mockResolvedValue({ has_pending_question: false })
  const send = vi.spyOn(apiClient, "postOnce").mockResolvedValue(preview)
  const watch = vi.fn()
  const history = vi.fn(async () => {})
  const refreshQuestion = vi.fn(async () => {})
  appStore.setState({ markForceSubscribe: watch, loadChatHistory: history, refreshChatsNow: vi.fn(async () => {}) })
  const chat = { currentSessionId: id, currentChat: { id, createdAtExact: at }, executionCompatibility: { blocked: false }, refreshQuestion }
  let visit = {}
  const actions = createRoot(cleanup => {
    dispose = cleanup
    return createTaskRequests(chat as unknown as Parameters<typeof createTaskRequests>[0],
      () => chat.currentSessionId, () => visit, () => true)
  })
  flush()
  const target = actions.capture(write)!
  expect(target).toBeTruthy()
  const submit = (change: TaskChange = edit) => actions.submit(target, change, () => true)
  return { chat, submit, send, watch, history, refreshQuestion, actions, owner, list, question, refresh, revisit: () => { visit = {} } }
}

describe("task request preflight", () => {
  it("hides controls while the snapshot lags live progress", () => {
    const f = fixture()
    expect(f.actions.enabled()).toBe(true)
    appStore.setState({ taskListVersions: { [id]: 5 } })
    flush()
    expect(f.actions.enabled()).toBe(false)
    expect(f.actions.capture(write)).toBeNull()
  })

  it("checks the selected session before a delayed read can reach the preview endpoint", async () => {
    const f = fixture()
    const pending = f.submit()
    appStore.setState({ currentSessionId: "other" })
    expect(await pending).toBe("stale")
    expect(f.send).not.toHaveBeenCalled()
  })

  it("issues at most one preview and decision and observes retry without submitting chat", async () => {
    const f = fixture()
    f.send.mockResolvedValueOnce({ ...preview, operation: "retry" })
      .mockResolvedValueOnce({ ...receipt, operation: "retry", status: "started" })
    const [review, second] = await Promise.all([f.submit({ kind: "retry" }), f.submit()])
    expect(second).toBe("stale")
    expect(f.list).toHaveBeenCalledTimes(1)
    expect(f.send).toHaveBeenCalledExactlyOnceWith(path, { session_birth: at, retry: { id: write.id, expected_version: 4 } })
    expect(f.watch).not.toHaveBeenCalled()
    if (typeof review === "string") throw Error(review)
    expect(review.summary).toBe(preview.operation_summary)
    expect(await Promise.all([review.decide("allow_once"), review.decide("deny_once")])).toEqual(["started", "stale"])
    expect(f.send).toHaveBeenLastCalledWith(path + "/decision", { request_id: "request",
      request_generation: "generation", expected_policy_revision: 9, decision: "allow_once" })
    expect(f.send).toHaveBeenCalledTimes(2)
    expect(f.watch).toHaveBeenCalledWith(id)
    expect(f.history).toHaveBeenCalledTimes(1)
    expect(f.refreshQuestion).toHaveBeenCalledTimes(1)
  })

  it("refreshes a directly applied plan without starting a turn", async () => {
    const f = fixture()
    const review = await f.submit()
    if (typeof review === "string") throw Error(review)
    f.send.mockResolvedValueOnce(receipt)
    expect(await review.decide("allow_once")).toBe("applied")
    expect(f.refresh).toHaveBeenCalledExactlyOnceWith(id)
    expect(f.watch).not.toHaveBeenCalled()
    expect(f.history).not.toHaveBeenCalled()
  })

  it.each([
    { session_id: "other" }, { session_birth: "other" }, { operation: "retry" }, { expected_version: 5 },
    { task_id: read.id }, { expires_at: "2020-01-01T00:00:00Z" }, { request_generation: "" },
    { allowed_decisions: ["allow_once", "allow_session"] }, { policy_revision: -1 },
  ])("rejects a mismatched or unsafe preview %#", async fields => {
    const f = fixture()
    f.send.mockResolvedValueOnce({ ...preview, ...fields })
    expect(await f.submit()).toBe("stale")
    expect(f.send).toHaveBeenCalledTimes(1)
  })

  it("refuses an old approval after navigating away and back", async () => {
    const f = fixture()
    const review = await f.submit()
    if (typeof review === "string") throw Error(review)
    f.revisit()
    expect(await review.decide("allow_once")).toBe("stale")
    expect(f.send).toHaveBeenCalledTimes(1)
  })

  it("does not retry a decision after a mismatched receipt", async () => {
    const f = fixture()
    const review = await f.submit()
    if (typeof review === "string") throw Error(review)
    f.send.mockResolvedValueOnce({ ...receipt, request_id: "other" })
    expect(await review.decide("allow_once")).toBe("unconfirmed")
    expect(await review.decide("allow_once")).toBe("stale")
    expect(f.send).toHaveBeenCalledTimes(2)
  })

  it("never sends chat when the server lacks task approvals", async () => {
    const f = fixture()
    f.send.mockRejectedValueOnce(new Error("Unavailable"))
    expect(await f.submit()).toBe("failed")
    expect(f.send).toHaveBeenCalledTimes(1)
    expect(f.watch).not.toHaveBeenCalled()
  })

  it.each(["switch", "revisit", "replace", "permission"])("discards a pending read after %s", async action => {
    const f = fixture()
    let release!: (list: TaskList) => void
    f.list.mockReturnValueOnce(new Promise(resolve => { release = resolve }))
    const pending = f.submit()
    expect(f.list).toHaveBeenCalledWith(id)
    if (action === "switch") f.chat.currentSessionId = "different"
    if (action === "revisit") f.revisit()
    if (action === "replace") f.chat.currentChat.createdAtExact = "2026-11-08T00:00:00Z"
    if (action === "permission") Object.assign(f.chat, { pendingQuestion: { interaction_kind: "permission" } })
    release(plan)
    expect(await pending).toBe("stale")
    expect(f.send).not.toHaveBeenCalled()
  })

  it("refuses a fresh permission question even when the session summary is idle", async () => {
    const f = fixture()
    f.question.mockResolvedValue({ has_pending_question: true, interaction_kind: "permission",
      question: "Confirm?", options: [], tool_call_id: "ask", allow_custom: false,
      permission_request: { session_id: id, request_id: "ask", request_generation: "1", policy_revision: 1,
        tool_name: "Bash", permission_type: "execute_command", resource: "echo test",
        operation_summary: "Print", allowed_decisions: ["allow_once", "deny_once"] } })
    expect(await f.submit()).toBe("stale")
    expect(f.send).not.toHaveBeenCalled()
  })

  it("refreshes a newer plan without silently rebasing the request", async () => {
    const f = fixture()
    f.list.mockResolvedValue({ ...plan, version: 5 })
    expect(await f.submit()).toBe("stale")
    expect(f.refresh).toHaveBeenCalledWith(id)
    expect(f.send).not.toHaveBeenCalled()
  })

  it("refuses a different session birth and a mismatched task owner", async () => {
    const f = fixture()
    f.owner.mockResolvedValueOnce({ session: { ...session, created_at: "2026-11-08T00:00:00Z" } })
    expect(await f.submit()).toBe("stale")
    flush()
    f.list.mockResolvedValueOnce({ ...plan, session_id: "other", version: 5 })
    expect(await f.submit()).toBe("stale")
    expect(f.list).toHaveBeenCalledTimes(2)
    expect(f.refresh).not.toHaveBeenCalled()
    expect(f.send).not.toHaveBeenCalled()
  })

  it.each<{ items: TaskItem[] }>([
    { items: [read, { ...write, status: "pending" }] }, { items: [read, { ...write, priority: "high" }] },
    { items: [read, write, write] }, { items: [{ ...read, status: "in_progress" }, write] },
  ])("rejects stale task data at an unchanged version %#", async ({ items }) => {
    const f = fixture()
    f.list.mockResolvedValue({ ...plan, items })
    expect(await f.submit({ kind: "retry" })).toBe("stale")
    expect(f.send).not.toHaveBeenCalled()
  })
})
