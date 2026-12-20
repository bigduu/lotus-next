import { createRoot } from "solid-js"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { apiClient } from "@services/api"
import { agentClient, type ExecuteResponse, type GetSessionResponse, type SessionSummary } from "@services/chat/AgentService"
import { clearSessionCompatibilityObservations } from "@services/chat/sessionExecutionCompatibility"
import { appStore } from "@shared/store/appStore/state"
import { sessionSummaryToChatItem } from "@shared/store/appStore/slices/chatSessionSlice/messageMapping"
import { applySessionsList } from "@shared/store/appStore/slices/chatSessionSlice/refreshChats"
import { selectShouldObserve } from "@shared/store/appStore/selectors/executionSelectors"
import type { ChatItem } from "@shared/types/chatMessages"
import { resetCompletedAnswerHandoffsForTest } from "@/lib/completedAnswerHandoffRegistry"
import { createChat } from "./createChat"
import { settleChat } from "./chatInteractionTestHarness"

const id = "orphaned-owned-stream"
const at = "2026-10-06T10:00:00Z"
const absent = { has_pending_question: false } as const
const question = {
  has_pending_question: true as const, interaction_kind: "clarification" as const,
  question: "Which branch?", options: ["main", "dev"], allow_custom: true,
  tool_call_id: "clarification/a", permission_request: null,
}
let dispose: (() => void) | undefined

function detail(overrides: Partial<SessionSummary> = {}): GetSessionResponse {
  return { session: {
    id, kind: "root", title: id, title_version: 0, pinned: false, root_session_id: id,
    spawn_depth: 0, model: "test-model", created_at: at, updated_at: at, last_activity_at: at,
    message_count: 0, has_attachments: false, is_running: false, last_run_status: "completed",
    ...overrides,
  } }
}

const started: ExecuteResponse = { session_id: id, status: "started", run_id: "owned-fixture-run", events_url: "/v2/stream" }

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

function publish(patch: Partial<ChatItem>) {
  appStore.setState((state) => ({ chats: state.chats.map((chat) => chat.id === id ? { ...chat, ...patch } : chat) }))
}

const read = () => vi.mocked(agentClient.getSession)
const history = () => vi.mocked(appStore.getState().loadChatHistory)
const refresh = () => vi.mocked(appStore.getState().refreshChatsNow)
const subscriptions = () => vi.mocked(agentClient.subscribeToEvents).mock.calls
const advance = (milliseconds: number) => settleChat(() => vi.advanceTimersByTimeAsync(milliseconds))
function unmount() {
  dispose?.()
  dispose = undefined
}

async function submit() {
  const chat = createRoot((cleanup) => {
    dispose = cleanup
    return createChat(() => id)
  })
  await settleChat()
  // Startup's compatibility read belongs to a separate authority check.
  expect(read()).toHaveBeenCalledExactlyOnceWith(id, { shareObservation: true })
  read().mockClear()
  await settleChat(async () => {
    await expect(chat.send("inspect the worktree")).resolves.toMatchObject({ kind: "accepted", sessionId: id })
  })
  return chat
}

async function start() {
  const chat = await submit()
  const subscription = subscriptions()[0]
  expect(subscription?.[2]).toBeInstanceOf(AbortController)
  return { chat, handlers: subscription[1], controller: subscription[2]! }
}

beforeEach(() => {
  vi.useFakeTimers()
  resetCompletedAnswerHandoffsForTest()
  clearSessionCompatibilityObservations()
  appStore.setState({ ...appStore.getInitialState(),
    chats: [sessionSummaryToChatItem(detail({ is_running: true }).session)],
    loadSubagentSessions: vi.fn(async () => {}),
    loadChatHistory: vi.fn(async () => {}),
    refreshChatsNow: vi.fn(async () => publish({ isRunning: false })),
  }, true)
  vi.spyOn(agentClient, "sendMessage").mockResolvedValue({ session_id: id, status: "started" })
  vi.spyOn(agentClient, "execute").mockResolvedValue(started)
  vi.spyOn(agentClient, "getSession").mockResolvedValue(detail())
  vi.spyOn(agentClient, "getHistory").mockResolvedValue({ session_id: id, messages: [], is_delta: false, truncated: false, cursor_found: false })
  vi.spyOn(agentClient, "getPendingQuestion").mockResolvedValue(absent)
  vi.spyOn(agentClient, "getRunningSessions").mockResolvedValue({ sessions: [] })
  vi.spyOn(agentClient, "stopGeneration").mockResolvedValue(undefined)
  vi.spyOn(agentClient, "subscribeToEvents").mockImplementation((_id, _handlers, controller) =>
    new Promise<void>((resolve) => controller?.signal.addEventListener("abort", () => resolve(), { once: true })))
})

afterEach(async () => {
  unmount()
  await settleChat()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe("background command waits after the owning stream yields", () => {
  const waiting = detail({ last_run_status: "suspended", activity: "waiting_bash", message_count: 1 })
  async function observe() {
    applySessionsList([waiting.session], appStore.setState, { kind: "upsert" })
    read().mockResolvedValue(waiting)
    const chat = createRoot((cleanup) => {
      dispose = cleanup
      return createChat(() => id)
    })
    await settleChat()
    read().mockClear()
    history().mockClear()
    return chat
  }

  it("retries a missed command completion, preserves errors and retires the passive stream", async () => {
    const chat = await observe()
    read().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(detail({ activity: "terminal",
      last_run_status: "error", last_run_error: "failed after resuming" }))
    history().mockRejectedValueOnce(new Error("history not ready"))
    await advance(15_000)
    expect(chat.currentChat?.activity).toBe("waiting_bash")
    await advance(20_000)
    expect(chat.currentChat).toMatchObject({ activity: "terminal", lastRunStatus: "error", lastRunError: "failed after resuming" })
    expect(history()).toHaveBeenCalledTimes(2)
    await advance(2_000)
    expect(subscriptions()[0][2]?.signal.aborted).toBe(true)
    await advance(60_000)
    expect(read()).toHaveBeenCalledTimes(3)
    expect(refresh()).not.toHaveBeenCalled()
    expect(agentClient.execute).not.toHaveBeenCalled()
    expect(agentClient.stopGeneration).not.toHaveBeenCalled()
  })

  it("recovers after reconnect despite an unavailable index, fencing old responses without clearing global uncertainty", async () => {
    const chat = await observe()
    const store = appStore.getState()
    const stale = deferred<GetSessionResponse>()
    read().mockReturnValueOnce(stale.promise)
    await advance(5_000)
    store.setAgentAvailability(false)
    store.setAgentAvailability(true)
    await settleChat(() => stale.resolve(detail({ activity: "terminal" })))
    expect(history()).not.toHaveBeenCalled()
    store.setAgentAvailability(false)
    await advance(10_000)
    expect(read()).toHaveBeenCalledOnce()
    store.setAgentAvailability(true)
    const token = appStore.getState().pendingSessionActivityRefresh
    expect(token).not.toBeNull()
    read().mockResolvedValue(detail({ activity: "terminal" }))
    await advance(20_000)
    expect(chat.currentChat?.activity).toBe("terminal")
    expect(appStore.getState().pendingSessionActivityRefresh).toBe(token)
  })

  it("does not reload unchanged history when hydration advanced the local update clock", async () => {
    await observe()
    await settleChat(() => publish({ updatedAt: "2026-10-06T10:02:00Z" }))
    await advance(35_000)
    expect(read()).toHaveBeenCalledTimes(3)
    expect(history()).not.toHaveBeenCalled()
  })

  it("catches up to the next command when the index advanced without its history", async () => {
    await observe()
    const next = { ...waiting.session, message_count: 4 }
    await settleChat(() => applySessionsList([next], appStore.setState, { kind: "upsert" }))
    read().mockResolvedValue(detail(next))
    await advance(35_000)
    expect(history()).toHaveBeenCalledOnce()
  })

  it("does not allow slow results to overwrite another wait or a replacement session", async () => {
    const chat = await observe()
    const slow = deferred<GetSessionResponse>()
    read().mockReturnValueOnce(slow.promise)
    await advance(60_000)
    expect(read()).toHaveBeenCalledTimes(1)
    const next = { ...waiting.session, message_count: 4 }
    applySessionsList([next], appStore.setState, { kind: "upsert" })
    await settleChat(() => slow.resolve(detail({ activity: "terminal" })))
    read().mockResolvedValue(detail({ created_at: "2026-11-12T00:00:00Z", activity: "terminal" }))
    await advance(30_000)
    expect(history()).not.toHaveBeenCalled()
    expect(chat.currentChat).toMatchObject({ activity: "waiting_bash", messageCount: 4 })
    unmount()
    const count = read().mock.calls.length
    await advance(60_000)
    expect(read()).toHaveBeenCalledTimes(count)
  })

  it("restores new history for successive commands and observes a resuming runner", async () => {
    const chat = await observe()
    await advance(5_000)
    expect(history()).not.toHaveBeenCalled()
    read().mockResolvedValue(detail({ ...waiting.session, message_count: 4 }))
    await advance(10_000)
    expect(chat.currentChat).toMatchObject({ activity: "waiting_bash", messageCount: 4 })
    expect(history()).toHaveBeenCalledOnce()
    read().mockResolvedValue(detail({ ...waiting.session, activity: "idle", message_count: 5 }))
    await advance(20_000)
    expect(chat.currentChat?.activity).toBe("idle")
    read().mockResolvedValue(detail({ is_running: true, last_run_status: "suspended", activity: "running" }))
    await advance(30_000)
    expect(chat.currentChat?.isRunning).toBe(true)
    expect(subscriptions().at(-1)?.[2]?.signal.aborted).toBe(false)
    read().mockResolvedValue(detail({ activity: "terminal" }))
    await advance(30_000)
    expect(chat.currentChat).toMatchObject({ lastRunStatus: "completed", isRunning: false, activity: "terminal" })
    expect(agentClient.execute).not.toHaveBeenCalled()
    expect(agentClient.sendMessage).not.toHaveBeenCalled()
  })
})

describe("Solid owned streams without a terminal frame", () => {
  it("applies Goal changes from the current run without regressing to an older status", async () => {
    const { chat, handlers } = await start()
    const goal = {
      objective: "Verify the build", status: "active", continuation_count: 0,
      eval_history: [], created_at: at, updated_at: at,
    }
    const completed = { ...goal, status: "complete", updated_at: "2026-10-06T10:00:00.000000002Z" }
    await settleChat(() => handlers.onGoalStatusChanged?.({
      type: "goal_status_changed", session_id: id, goal_state: completed,
    }))
    expect(chat.currentChat?.config.goalState).toEqual(completed)
    await settleChat(() => {
      handlers.onGoalStatusChanged?.({ type: "goal_status_changed", session_id: id, goal_state: goal })
      handlers.onGoalStatusChanged?.({ type: "goal_status_changed", session_id: "other", goal_state: {
        ...goal, updated_at: "2026-10-06T10:02:00Z",
      } })
    })
    expect(chat.currentChat?.config.goalState).toEqual(completed)
  })

  it("clears an owned run after two idle reads without trusting an old completed status", async () => {
    const { chat, controller } = await start()
    expect(chat.sending).toBe(true)
    await advance(5_000)
    expect(controller.signal.aborted).toBe(false)
    expect(read()).toHaveBeenCalledTimes(1)
    await advance(2_000)
    expect(controller.signal.aborted).toBe(true)
    expect(chat.sending).toBe(false)
    expect(chat.streaming).toBeNull()
    expect(chat.sendFailure).toMatchObject({ kind: "generation-failed", sessionId: id })
    expect(history()).toHaveBeenLastCalledWith(id, { mode: "monotonic", throwOnError: true })
    const count = read().mock.calls.length
    await advance(20_000)
    expect(read()).toHaveBeenCalledTimes(count)
  })

  it("does not read an idle pre-start summary until Chat acknowledges admission", async () => {
    const execution = deferred<ExecuteResponse>()
    vi.mocked(agentClient.sendMessage).mockReturnValueOnce(execution.promise)
    const starting = start()
    await settleChat()
    await advance(15_000)
    expect(read()).not.toHaveBeenCalled()
    expect(subscriptions()).toHaveLength(0)
    await settleChat(() => execution.resolve(started))
    const { chat, controller } = await starting
    await advance(7_000)
    expect(controller.signal.aborted).toBe(true)
    expect(chat.sending).toBe(false)
  })

  it("restarts idle confirmation when a fresh status read fails", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const { chat, controller } = await start()
    await advance(5_000)
    read().mockRejectedValueOnce(new Error("status offline"))
    await advance(2_000)
    expect(controller.signal.aborted).toBe(false)
    expect(chat.sendFailure).toBeNull()
    await advance(5_000)
    expect(read()).toHaveBeenCalledTimes(3)
    expect(refresh()).not.toHaveBeenCalled()
    expect(controller.signal.aborted).toBe(false)
    await advance(2_000)
    expect(controller.signal.aborted).toBe(true)
    expect(chat.sendFailure).toMatchObject({ kind: "generation-failed", sessionId: id })
  })

  it("keeps a successor and a suspended question alive after the first idle read", async () => {
    const { chat, controller } = await start()
    await advance(5_000)
    read().mockResolvedValue(detail({ is_running: true }))
    await advance(2_000)
    expect(controller.signal.aborted).toBe(false)
    read().mockResolvedValue(detail({ has_pending_question: true }))
    await advance(10_000)
    expect(controller.signal.aborted).toBe(false)
    expect(chat.sending).toBe(true)
    expect(chat.sendFailure).toBeNull()
    expect(refresh()).not.toHaveBeenCalled()
  })

  function suspendForChild() {
    read().mockResolvedValue(detail({ last_run_status: "suspended", has_pending_question: false }))
    refresh().mockImplementation(async () => publish({ isRunning: false, lastRunStatus: "suspended" }))
  }

  it("releases a child-wait suspension without a terminal frame and accepts another message", async () => {
    const { chat, controller, handlers } = await start()
    suspendForChild()
    const response = "Waiting for the background agent."
    await settleChat(() => handlers.onToken?.(response))
    history().mockImplementation(async () => publish({ messages: [
      { id: "waiting-reply", role: "assistant", type: "text", content: response, createdAt: at },
    ] }))
    await advance(5_000)
    expect(controller.signal.aborted).toBe(false)
    await advance(2_000)
    expect(controller.signal.aborted).toBe(true)
    expect(chat.sending).toBe(false)
    expect(chat.streamPhase).toBeNull()
    expect(chat.streaming).toBeNull()
    expect(chat.sendFailure).toBeNull()
    expect(agentClient.stopGeneration).not.toHaveBeenCalled()

    // An independently busy execution rail does not make a suspended parent eligible to attach.
    await settleChat(() => appStore.getState().markForceSubscribe(id))
    expect(selectShouldObserve(id)(appStore.getState())).toBe(true)
    await advance(10_000)
    expect(subscriptions()).toHaveLength(1)
    await settleChat(async () => {
      await expect(chat.send("How is the work going?")).resolves.toMatchObject({ kind: "accepted" })
    })
    expect(agentClient.sendMessage).toHaveBeenCalledTimes(2)
    expect(agentClient.execute).not.toHaveBeenCalled()
  })

  it("passively observes a parent that resumes after its child-wait suspension", async () => {
    const { chat, controller } = await start()
    suspendForChild()
    await advance(7_000)
    expect(controller.signal.aborted).toBe(true)
    await settleChat(() => {
      publish({ isRunning: true })
      appStore.getState().markForceSubscribe(id)
    })
    expect(subscriptions()).toHaveLength(2)
    expect(agentClient.execute).not.toHaveBeenCalled()
    await settleChat(() => subscriptions()[1][1].onToken?.("The background result is ready."))
    await advance(20)
    expect(chat.streaming).toBe("The background result is ready.")
    expect(chat.sendFailure).toBeNull()
  })

  it("retains a suspended question and retries an unavailable suspension history", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const { chat, controller } = await start()
    read().mockResolvedValue(detail({ last_run_status: "suspended", has_pending_question: true }))
    await advance(10_000)
    expect(controller.signal.aborted).toBe(false)
    expect(chat.sending).toBe(true)
    suspendForChild()
    history().mockRejectedValue(new Error("offline"))
    await advance(7_000)
    expect(controller.signal.aborted).toBe(false)
    expect(chat.sendFailure).toBeNull()
    history().mockResolvedValue(undefined)
    await advance(5_000)
    expect(controller.signal.aborted).toBe(true)
    expect(chat.sending).toBe(false)
    expect(chat.sendFailure).toBeNull()
  })

  it.each(["pending", "unavailable"] as const)("confirms canonical question absence before settling a suspension (%s)", async (answer) => {
    const { chat, controller } = await start()
    suspendForChild()
    const pending = vi.mocked(agentClient.getPendingQuestion)
    if (answer === "pending") pending.mockResolvedValue(question)
    else pending.mockRejectedValue(new Error("offline"))
    await advance(7_000)
    expect(controller.signal.aborted).toBe(false)
    expect(chat.sending).toBe(true)
    expect(chat.sendFailure).toBeNull()
    if (answer === "pending") expect(chat.pendingQuestion).toEqual(question)
    else expect(chat.questionUnavailable).toBe(true)
    pending.mockResolvedValue(absent)
    await advance(5_000)
    expect(controller.signal.aborted).toBe(true)
    expect(chat.sending).toBe(false)
    expect(chat.sendFailure).toBeNull()
  })

  it("preserves a running successor admitted while history is being read", async () => {
    const { chat, controller } = await start()
    history().mockImplementation(async () => publish({ isRunning: true }))
    await advance(7_000)
    expect(controller.signal.aborted).toBe(false)
    expect(chat.sending).toBe(true)
    expect(chat.sendFailure).toBeNull()
  })

  it.each(["queued", "accepted"])("waits for the exact %s input despite an older terminal and a newer user's answer", async (status) => {
    const oldAnswer = { id: "old-answer", role: "assistant", type: "text", content: "Earlier reply", createdAt: at } as const
    const input = { id: "new-user", role: "user", content: "inspect the worktree", createdAt: at } as const
    publish({ isRunning: false, lastRunStatus: "completed", messages: [oldAnswer] })
    vi.mocked(agentClient.sendMessage).mockResolvedValueOnce({ session_id: id, status, message_id: input.id })
    const chat = await submit()
    expect(subscriptions()).toHaveLength(0)
    await settleChat(() => publish({ messages: [oldAnswer, input,
      { ...oldAnswer, id: "comment", phase: "commentary" }, { ...input, id: "other-user" }, { ...oldAnswer, id: "other-answer" },
    ] }))
    await advance(12_000)
    expect(chat.sending).toBe(true)
    expect(chat.sendFailure).toBeNull()
    const answer = { ...oldAnswer, id: "new-answer", content: "This input's reply", phase: "final_answer" as const }
    await settleChat(() => publish({ messages: [oldAnswer, input, answer] }))
    expect(chat.sending).toBe(false)
    expect(chat.messages.filter((message) => message.id === answer.id)).toHaveLength(1)
    expect(agentClient.sendMessage).toHaveBeenCalledTimes(1)
    expect(agentClient.execute).not.toHaveBeenCalled()
  })

  it.each([
    { receipt: "queued", terminal: "error" },
    { receipt: "accepted", terminal: "cancelled" },
  ])("settles $receipt input when its background run reaches $terminal without an answer", async ({ receipt, terminal }) => {
    publish({ isRunning: false })
    const messageId = "queued-user"
    vi.mocked(agentClient.sendMessage).mockResolvedValueOnce({ session_id: id, status: receipt, message_id: messageId })
    const chat = await submit()
    const cursor = vi.mocked(agentClient.getHistory)
    read().mockResolvedValue(detail({ activity: "terminal", last_run_status: "error", last_run_error: "Previous run failed" }))
    await advance(5_000)
    expect(chat.sending).toBe(true)
    expect(chat.sendFailure).toBeNull()

    cursor.mockResolvedValue({ session_id: id, cursor_found: true, is_delta: true, truncated: false, messages: [] })
    read().mockResolvedValue(detail({ activity: "terminal", last_run_status: terminal, last_run_error: "Background model failed" }))
    const before = history().mock.calls.length
    await advance(10_000)
    expect(chat.sending).toBe(false)
    if (terminal === "error") expect(chat.sendFailure).toMatchObject({
      kind: "generation-failed", sessionId: id, message: "Background model failed",
    })
    else expect(chat.sendFailure).toBeNull()
    expect(cursor.mock.calls.every(([, query]) => typeof query === "object" && query.requireCursor === messageId)).toBe(true)
    expect(history()).toHaveBeenCalledTimes(before + 1)
    const calls = cursor.mock.calls.length
    await advance(30_000)
    expect(cursor).toHaveBeenCalledTimes(calls)
    expect(subscriptions()).toHaveLength(0)
    expect(agentClient.sendMessage).toHaveBeenCalledTimes(1)
  })

  it("leaves the queued input pending when the terminal status may belong to a newer input", async () => {
    publish({ isRunning: false })
    vi.mocked(agentClient.sendMessage).mockResolvedValueOnce({ session_id: id, status: "queued", message_id: "queued-user" })
    const chat = await submit()
    const delta = { session_id: id, cursor_found: true, is_delta: true, truncated: false, messages: [] }
    const cursor = vi.mocked(agentClient.getHistory)
    cursor.mockResolvedValueOnce(delta).mockResolvedValueOnce({ ...delta,
      messages: [{ id: "later-user", role: "user", content: "Another input", created_at: at }],
    })
    read().mockResolvedValue(detail({ activity: "terminal", last_run_status: "error", last_run_error: "Different input failed" }))
    await advance(5_000)
    expect(cursor).toHaveBeenCalledTimes(2)
    expect(chat.sending).toBe(true)
    expect(chat.sendFailure).toBeNull()
    expect(agentClient.sendMessage).toHaveBeenCalledTimes(1)
  })

  it("recovers a queued input after a missed feed change and releases its fallback reader", async () => {
    publish({ isRunning: false })
    vi.mocked(agentClient.sendMessage).mockResolvedValueOnce({ session_id: id, status: "queued", message_id: "queued-user" })
    const chat = await submit()
    // The missing cursor has a compact 200 response. It must not trigger a full-page read or clear the pending bubble.
    const baseline = history().mock.calls.length
    await advance(5_000)
    expect(history()).toHaveBeenCalledTimes(baseline)
    expect(chat.sending).toBe(true)
    vi.mocked(agentClient.getHistory).mockResolvedValueOnce({ session_id: id, cursor_found: true, is_delta: true, truncated: false,
      messages: [{ id: "queued-answer", role: "assistant", content: "Recovered answer", created_at: at }] })
    history().mockImplementationOnce(async () => publish({ messages: [
      { id: "queued-user", role: "user", content: "inspect the worktree", createdAt: at },
      { id: "queued-answer", role: "assistant", type: "text", content: "Recovered answer", createdAt: at },
    ] }))
    await advance(10_000)
    expect(chat.sending).toBe(false)
    expect(history()).toHaveBeenCalledTimes(baseline + 1)
    const count = history().mock.calls.length
    await advance(30_000)
    expect(history()).toHaveBeenCalledTimes(count)
    expect(agentClient.execute).not.toHaveBeenCalled()
  })

  it("keeps a queued input pending when a background wait notice is marked final", async () => {
    publish({ isRunning: false })
    vi.mocked(agentClient.sendMessage).mockResolvedValueOnce({ session_id: id, status: "queued", message_id: "queued-user" })
    const chat = await submit()
    const notice = {
      id: "waiting", content: "Moved command `test` to background monitoring.",
      phase: "final_answer" as const,
      metadata: { runtime_kind: "background_exec_wait", exec_session_id: "test" },
    }
    const user = { id: "queued-user", role: "user" as const, content: "inspect the worktree", createdAt: at }
    await settleChat(() => publish({ messages: [user,
      { ...notice, role: "assistant", type: "text", createdAt: at },
    ] }))
    expect(chat.sending).toBe(true)

    vi.mocked(agentClient.getHistory).mockResolvedValueOnce({ session_id: id, cursor_found: true, is_delta: true, truncated: false,
      messages: [{ ...notice, role: "assistant", created_at: at }] })
    await advance(5_000)
    expect(chat.sending).toBe(true)

    await settleChat(() => publish({ messages: [user,
      { id: "answer", role: "assistant", type: "text", phase: "final_answer", content: "The test passed.", createdAt: at },
    ] }))
    expect(chat.sending).toBe(false)
  })

  it("recovers an image-only queued reply from the submitted cursor", async () => {
    publish({ isRunning: false })
    vi.mocked(agentClient.sendMessage).mockResolvedValueOnce({ session_id: id, status: "queued", message_id: "queued-user" })
    const chat = await submit()
    const baseline = history().mock.calls.length
    const url = "https://example.invalid/answer.png"
    const readCursor = vi.mocked(agentClient.getHistory)
    readCursor.mockResolvedValueOnce({ session_id: id, cursor_found: true, is_delta: true, truncated: false, messages: [
      { id: "queued-image", role: "assistant", phase: "final_answer", content: "", created_at: at,
        content_parts: [{ type: "image_url", image_url: { url } }] },
    ] })
    await advance(5_000)
    expect(chat.sending).toBe(false)
    expect(history()).toHaveBeenCalledTimes(baseline + 1)
    expect(readCursor.mock.calls[0]?.slice(0, 2)).toEqual([id, { requireCursor: "queued-user" }])
  })

  it("uses the submitted cursor when a long queued tool turn has paged out its input", async () => {
    publish({ isRunning: false, historyWindow: { startIndex: 205, beforeMessageId: "page-start", messageIds: ["latest"] },
      messages: [{ id: "latest", role: "assistant", type: "text", content: "A later turn", createdAt: at }] })
    vi.mocked(agentClient.sendMessage).mockResolvedValueOnce({ session_id: id, status: "queued", message_id: "paged-user" })
    const cursor = vi.mocked(agentClient.getHistory).mockResolvedValueOnce({ session_id: id, is_delta: false, truncated: true,
      messages: [{ id: "unrelated", role: "assistant", content: "Different answer", created_at: at }] })
      .mockResolvedValueOnce({ session_id: id, is_delta: true, truncated: false,
        messages: [{ id: "paged-answer", role: "assistant", content: "Answer for the cursor", created_at: at }] })
    const chat = await submit()
    await advance(5_000)
    expect(chat.sending).toBe(true)
    await advance(10_000)
    expect(chat.sending).toBe(false)
    expect(cursor.mock.calls.map(([target, since]) => [target, since])).toEqual([[id, { requireCursor: "paged-user" }], [id, { requireCursor: "paged-user" }]])
    expect(agentClient.execute).not.toHaveBeenCalled()
  })

  it.each(["permission", "clarification"] as const)("handles the queued input's %s and rejects a stale question without completing its turn", async (kind) => {
    publish({ isRunning: false, lastRunStatus: "completed" })
    vi.mocked(agentClient.sendMessage).mockResolvedValueOnce({ session_id: id, status: "queued", message_id: "queued-user" })
    const chat = await submit()
    const pending = vi.mocked(agentClient.getPendingQuestion)
    const old = { ...question, tool_call_id: "old-call" }
    pending.mockResolvedValue(old)
    await settleChat(() => appStore.getState().setPendingQuestion(id, { question: old.question,
      options: old.options, allowCustom: true, toolCallId: old.tool_call_id }))
    expect(chat.pendingQuestion?.tool_call_id).toBe("old-call")
    const obsoleteAction = chat.answerQuestion
    // This can also occur with a missing feed update while the question remains open in another split pane.
    pending.mockResolvedValue(absent)
    await settleChat(() => appStore.getState().clearPendingQuestion(id))
    expect(chat.sending).toBe(true)
    const callId = "queued-call"
    const typed = kind === "permission" ? { ...question, interaction_kind: "permission" as const,
      tool_call_id: callId, permission_request: { session_id: id, request_id: callId, request_generation: "queued-generation",
        policy_revision: 4, tool_name: "shell", permission_type: "execute_command", resource: "build",
        operation_summary: "Run the build", allowed_decisions: ["allow_once" as const] } } : { ...question, tool_call_id: callId }
    pending.mockResolvedValue(typed)
    await advance(5_000)
    expect(chat.pendingQuestion?.tool_call_id).toBe(callId)
    const permission = vi.spyOn(agentClient, "submitPermissionDecision").mockResolvedValue({ replayed: false,
      autoResumeStatus: "already_running", continuationConfirmed: true })
    const response = vi.spyOn(apiClient, "post").mockResolvedValue({ success: true, auto_resume_status: "already_running" })
    await settleChat(() => obsoleteAction("main"))
    expect(permission).not.toHaveBeenCalled()
    expect(response).not.toHaveBeenCalled()
    pending.mockResolvedValue(absent)
    await settleChat(() => chat.answerQuestion(kind === "permission" ? "allow_once" : "main"))
    if (kind === "permission") expect(permission).toHaveBeenCalledExactlyOnceWith(id, { request_id: callId,
      request_generation: "queued-generation", expected_policy_revision: 4, decision: "allow_once" })
    else expect(response).toHaveBeenCalledExactlyOnceWith(`respond/${id}`, { response: "main", expected_tool_call_id: callId })
    expect(chat.pendingQuestion).toBeNull()
    expect(chat.sending).toBe(true)
    await settleChat(() => publish({ messages: [
      { id: "queued-user", role: "user", content: "inspect the worktree", createdAt: at },
      { id: "queued-answer", role: "assistant", type: "text", content: "Finished after the decision", createdAt: at },
    ] }))
    expect(chat.sending).toBe(false)
    expect(subscriptions()).toHaveLength(0)
    expect(agentClient.sendMessage).toHaveBeenCalledTimes(1)
    expect(agentClient.execute).not.toHaveBeenCalled()
  })

  it("recovers a completed Actor answer published before the subscription attaches", async () => {
    vi.mocked(agentClient.sendMessage).mockResolvedValueOnce({ session_id: id, status: "completed",
      run_id: "fast-run", message_id: "fast-user" })
    history().mockImplementation(async () => publish({ messages: [
      { id: "fast-user", role: "user", content: "inspect the worktree", createdAt: at },
      { id: "fast-assistant", role: "assistant", type: "text", content: "Already finished", createdAt: at },
    ] }))
    const { chat, controller } = await start()
    await advance(0)
    expect(controller.signal.aborted).toBe(true)
    expect(chat.sending).toBe(false)
    expect(chat.sendFailure).toBeNull()
    expect(chat.messages.filter((message) => message.id === "fast-assistant")).toHaveLength(1)
    expect(agentClient.execute).not.toHaveBeenCalled()
  })

  it("settles a successfully persisted reply without a false interruption", async () => {
    const { chat, controller, handlers } = await start()
    const response = "durable final reply"
    await settleChat(() => handlers.onToken?.(response))
    history().mockImplementation(async () => publish({ messages: [
      { id: "final-message", role: "assistant", type: "text", content: response, createdAt: at },
    ] }))
    await advance(7_000)
    expect(controller.signal.aborted).toBe(true)
    expect(chat.sending).toBe(false)
    expect(chat.sendFailure).toBeNull()
    expect(chat.streaming).toBeNull()
  })

  it("ignores a status response after the owning pane has unmounted", async () => {
    const { controller } = await start()
    const status = deferred<GetSessionResponse>()
    read().mockReturnValueOnce(status.promise)
    await advance(5_000)
    unmount()
    await settleChat(() => status.resolve(detail()))
    expect(controller.signal.aborted).toBe(true)
    expect(refresh()).not.toHaveBeenCalled()
    await advance(10_000)
    expect(read()).toHaveBeenCalledTimes(1)
  })

  it("closes on Complete and ignores an idle status response still in flight", async () => {
    const { chat, controller, handlers } = await start()
    const status = deferred<GetSessionResponse>()
    read().mockReturnValueOnce(status.promise)
    await advance(5_000)
    await settleChat(() => handlers.onComplete?.(undefined))
    const count = history().mock.calls.length
    await settleChat(() => status.resolve(detail()))
    await advance(10_000)
    expect(read()).toHaveBeenCalledTimes(1)
    expect(history()).toHaveBeenCalledTimes(count)
    expect(refresh()).not.toHaveBeenCalled()
    expect(chat.sendFailure).toBeNull()
    expect(chat.sending).toBe(false)
    expect(controller.signal.aborted).toBe(true)
    expect(agentClient.stopGeneration).not.toHaveBeenCalled()
  })
})
