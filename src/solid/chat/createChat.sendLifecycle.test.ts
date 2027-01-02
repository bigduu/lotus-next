import { createEffect, createRoot, createSignal } from "solid-js"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { apiClient } from "@services/api"
import { ApiError, NetworkRequestError } from "@services/api/errors"
import { agentClient, type AgentEventHandlers, type ChatResponse, type ExecuteResponse, type SessionSummary } from "@services/chat/AgentService"
import { clearSessionCompatibilityObservations } from "@services/chat/sessionExecutionCompatibility"
import { appStore } from "@shared/store/appStore/state"
import { providerStore } from "@shared/store/appStore/slices/providerState"
import type { ChatItem, Message, UserMessage } from "@shared/types/chatMessages"
import { getUsedModels } from "@shared/utils/usedModels"
import { resetCompletedAnswerHandoffsForTest } from "@/lib/completedAnswerHandoffRegistry"
import { createChat } from "./createChat"
import { settleChat } from "./chatInteractionTestHarness"

vi.mock("@shared/store/appStore/state", async (original) => ({
  ...await original<typeof import("@shared/store/appStore/state")>(),
  initializeStore: vi.fn(async () => {}),
}))

const model = "test-model"
const modelRef = { provider: "test-provider", model }
const timestamp = "2026-10-06T10:00:00Z"
const image = {
  base64: "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
  name: "lifecycle.gif", size: 42, type: "image/gif",
}
const scopes: Array<() => void> = []

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}

function acknowledge(sessionId: string, messageId?: string): ChatResponse {
  return { session_id: sessionId, message_id: messageId, status: "started" }
}

function session(id: string, messages: Message[] = []): ChatItem {
  return {
    id, messages, title: id, createdAt: 1,
    config: { systemPromptId: "", baseSystemPrompt: "", lastUsedEnhancedPrompt: null, model },
  }
}

function user(id: string, content: string): UserMessage {
  return { id, role: "user", content, createdAt: timestamp }
}

function publishMessages(id: string, messages: Message[], running?: boolean) {
  appStore.setState((state) => ({
    chats: state.chats.map((item) => item.id === id ? { ...item, messages, isRunning: running ?? item.isRunning } : item),
  }))
}

type Chat = ReturnType<typeof createChat>
type PendingSnapshot = { pending: string | null; messages: Chat["messages"] }

async function mount(bound?: string | null, options: {
  onSessionCreated?: (id: string) => void
  onProjection?: (snapshot: PendingSnapshot) => void
} = {}) {
  const pane = createRoot((dispose) => {
    const [id, rebind] = createSignal(bound ?? null)
    const chat = createChat(bound === undefined ? undefined : id, options.onSessionCreated)
    const track = options.onProjection
    if (track) createEffect(() => ({ pending: chat.pendingUserText, messages: chat.messages }), (snapshot) => { track(snapshot) })
    scopes.push(dispose)
    return { chat, rebind }
  })
  await settleChat()
  return pane
}

beforeEach(() => {
  resetCompletedAnswerHandoffsForTest()
  clearSessionCompatibilityObservations()
  appStore.setState({ ...appStore.getInitialState(), selectedModel: modelRef,
    loadSubagentSessions: vi.fn(async () => {}),
    loadChatHistory: vi.fn(async () => {}),
    refreshChatsNow: vi.fn(async () => {}),
  }, true)
  providerStore.setState({ ...providerStore.getInitialState(), providerSnapshot: {
    default_provider_instance_id: modelRef.provider,
    instances: [{ id: modelRef.provider, type: "openai", label: "Test", enabled: true, config: { runtime_models: [model] } }],
    defaults: { chat: modelRef },
  } }, true)
  vi.spyOn(apiClient, "get").mockImplementation(async (path) => {
    if (path === "execute/defaults") return { model: null, system_prompt: "", base_system_prompt: "" }
    throw new Error(`Unexpected fixture GET ${path}`)
  })
  vi.spyOn(agentClient, "sendMessage").mockRejectedValue(new Error("No chat acknowledgement fixture"))
  vi.spyOn(agentClient, "execute").mockImplementation(async (sessionId) =>
    ({ session_id: sessionId, status: "started", run_id: "synthetic-run", events_url: "/v2/stream" }))
  vi.spyOn(agentClient, "subscribeToEvents").mockImplementation((_id, _handlers, controller) =>
    new Promise<void>((resolve) => controller?.signal.addEventListener("abort", () => resolve(), { once: true })))
  vi.spyOn(agentClient, "stopGeneration").mockResolvedValue(undefined)
  vi.spyOn(agentClient, "truncateSessionMessages").mockRejectedValue(new Error("No truncate permitted in send fixtures"))
  vi.spyOn(agentClient, "getPendingQuestion").mockResolvedValue({ has_pending_question: false })
  vi.spyOn(agentClient, "getRunningSessions").mockResolvedValue({ sessions: [] })
  vi.spyOn(agentClient, "getSession").mockRejectedValue(new Error("No session detail fixture"))
})

afterEach(async () => {
  for (const dispose of scopes.splice(0)) dispose()
  await settleChat()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe("createChat single-request acknowledgement", () => {
  it("subscribes to a started local chat without executing it and replaces a replayed preview", async () => {
    const messageId = "d89dcc9f-f5c2-4ede-9eaa-9129e5e607db"
    const sessionId = `local-chat-${messageId}`
    let handlers: AgentEventHandlers | undefined
    vi.mocked(agentClient.sendMessage).mockResolvedValueOnce({
      session_id: sessionId, message_id: messageId, status: "local_started",
    })
    vi.mocked(agentClient.subscribeToEvents).mockImplementationOnce(async (_id, callbacks, controller) => {
      handlers = callbacks
      await new Promise<void>((resolve) => controller?.signal.addEventListener("abort", () => resolve(), { once: true }))
    })
    const { chat } = await mount()
    await settleChat(async () => {
      await expect(chat.send("start local", { thinkingMode: "standard", liveBootstrapResume: true })).resolves.toMatchObject({
        kind: "accepted", sessionId,
      })
    })
    expect(vi.mocked(agentClient.sendMessage).mock.calls[0][0]).toMatchObject({
      localMessageId: expect.any(String), execution: { live_bootstrap_resume: true },
    })
    expect(agentClient.execute).not.toHaveBeenCalled()
    expect(agentClient.subscribeToEvents).toHaveBeenCalledExactlyOnceWith(sessionId, expect.any(Object), expect.any(AbortController))
    await settleChat(async () => {
      handlers?.onToken?.("first")
      handlers?.onLocalChatSnapshot?.("first replay", "thought")
      handlers?.onToken?.(" tail")
    })
    await vi.waitFor(() => expect(chat.streaming).toBe("first replay tail"))
    expect(chat.streamingReasoning).toBe("thought")
  })

  it("never applies a successor snapshot to the turn acknowledged by this pane", async () => {
    const messageId = "d89dcc9f-f5c2-4ede-9eaa-9129e5e607db"
    const sessionId = `local-chat-${messageId}`
    let handlers: AgentEventHandlers | undefined
    vi.mocked(agentClient.sendMessage).mockResolvedValueOnce({
      session_id: sessionId, message_id: messageId, status: "local_started",
    })
    vi.mocked(agentClient.subscribeToEvents).mockImplementationOnce(async (_id, callbacks, controller) => {
      handlers = callbacks
      await new Promise<void>((resolve) => controller?.signal.addEventListener("abort", () => resolve(), { once: true }))
    })
    const { chat } = await mount()
    await settleChat(() => chat.send("First question", { thinkingMode: "standard" }))
    await settleChat(() => {
      handlers?.onExecutionStarted?.("9e8a582e-9f57-494b-9134-aef970a0e542")
      handlers?.onLocalChatSnapshot?.("Answer to the next question", "")
    })
    await vi.waitFor(() => expect(chat.sending).toBe(false))
    expect(chat.streaming).toBeNull()
    expect(appStore.getState().loadChatHistory).toHaveBeenCalledWith(sessionId, {
      mode: "monotonic", throwOnError: true,
    })
    expect(agentClient.execute).not.toHaveBeenCalled()
  })

  it("reattaches a passive local chat to the next run while its status stays running", async () => {
    const first = "d89dcc9f-f5c2-4ede-9eaa-9129e5e607db"
    const sessionId = `local-chat-${first}`
    appStore.setState({
      currentSessionId: sessionId,
      chats: [{ ...session(sessionId), kind: "root", isRunning: true, localTextChat: true }],
    })
    appStore.getState().markForceSubscribe(sessionId)
    let handlers: AgentEventHandlers | undefined
    vi.mocked(agentClient.subscribeToEvents).mockImplementationOnce(async (_id, callbacks, controller) => {
      handlers = callbacks
      await new Promise<void>((resolve) => controller?.signal.addEventListener("abort", () => resolve(), { once: true }))
    })
    const { chat } = await mount()
    await settleChat(() => {
      handlers?.onExecutionStarted?.(first)
      handlers?.onLocalChatSnapshot?.("Previous preview", "")
    })
    await vi.waitFor(() => expect(chat.streaming).toBe("Previous preview"))
    await settleChat(() => {
      handlers?.onExecutionStarted?.("9e8a582e-9f57-494b-9134-aef970a0e542")
      handlers?.onLocalChatSnapshot?.("Successor preview", "")
    })
    await vi.waitFor(() => expect(chat.streaming).toBe("Successor preview"))
    expect(agentClient.subscribeToEvents).toHaveBeenCalledTimes(1)
    expect(agentClient.execute).not.toHaveBeenCalled()
  })

  it("closes a local turn once history is visible without waiting for a disk receipt", async () => {
    const messageId = "d89dcc9f-f5c2-4ede-9eaa-9129e5e607db"
    const id = `local-chat-${messageId}`
    const input = user(messageId, "start local")
    const answer: Message = { id: "answer", role: "assistant", type: "text", phase: "final_answer",
      content: "A complete reply", createdAt: timestamp }
    const running: SessionSummary = {
      id, kind: "root", root_session_id: id, spawn_depth: 0, title: id, title_version: 0, pinned: false,
      model, created_at: timestamp, updated_at: timestamp, last_activity_at: timestamp,
      message_count: 1, has_attachments: false, is_running: true, activity: "running",
    }
    let handlers: AgentEventHandlers | undefined
    vi.mocked(agentClient.sendMessage).mockResolvedValueOnce({ session_id: id, message_id: messageId, status: "local_started" })
    vi.mocked(agentClient.subscribeToEvents).mockImplementationOnce(async (_id, callbacks, controller) => {
      handlers = callbacks
      await new Promise<void>((resolve) => controller?.signal.addEventListener("abort", () => resolve(), { once: true }))
    })
    const { chat } = await mount()
    await settleChat(async () => {
      await expect(chat.send(input.content, { thinkingMode: "standard" })).resolves.toMatchObject({ kind: "accepted" })
    })
    await settleChat(() => {
      appStore.setState({ chats: [{ ...session(id, [input]), kind: "root", isRunning: true }] })
      appStore.getState().applySessionSummary(id, running)
    })
    vi.mocked(agentClient.getSession).mockResolvedValue({ session: {
      ...running, message_count: 2, is_running: false, activity: "idle", last_run_status: "completed",
    } })
    vi.mocked(appStore.getState().loadChatHistory).mockImplementationOnce(async () => publishMessages(id, [input, answer]))
    await settleChat(() => {
      handlers?.onLocalChatSnapshot?.(answer.content, "")
      handlers?.onComplete?.(undefined)
    })
    await vi.waitFor(() => expect(chat).toMatchObject({ sending: false, streaming: null }))
    expect(chat.messages).toEqual([input, answer])
    expect(appStore.getState().executionBySession[id]?.phase).toBe("completed")
    expect(agentClient.subscribeToEvents).toHaveBeenCalledTimes(1)
  })

  it("keeps the live retry opt-in when a negotiated local submission falls back to an Actor", async () => {
    const id = "remote-actor"
    vi.mocked(agentClient.sendMessage).mockResolvedValueOnce({ session_id: id, message_id: "stored-user",
      status: "already_running", run_id: "remote-run" })
    const { chat } = await mount(null)
    await settleChat(async () => {
      expect((await chat.send("first message", { liveBootstrapResume: true })).kind).toBe("accepted")
    })
    const sent = vi.mocked(agentClient.sendMessage).mock.calls[0][0]
    expect(sent.localMessageId).toBeTruthy()
    expect(sent.execution).toEqual({ live_bootstrap_resume: true })
    expect(agentClient.subscribeToEvents).toHaveBeenCalledExactlyOnceWith(id, expect.any(Object), expect.any(AbortController))
    expect(agentClient.execute).not.toHaveBeenCalled()
  })

  it.each([true, false])("reuses the Actor request key after a lost receipt (native randomUUID=%s)", async (nativeUuid) => {
    if (!nativeUuid) vi.stubGlobal("crypto", { getRandomValues: crypto.getRandomValues.bind(crypto) })
    const id = "actor-lost-receipt"
    appStore.setState({ chats: [session(id)] })
    const sendMessage = vi.mocked(agentClient.sendMessage)
    sendMessage.mockRejectedValueOnce(new Error("response lost"))
      .mockResolvedValueOnce({ session_id: id, message_id: "saved-input", status: "accepted" })
    const { chat } = await mount(id)
    await settleChat(async () => { expect((await chat.send("same input")).kind).toBe("unconfirmed") })
    await settleChat(async () => { expect((await chat.send("same input")).kind).toBe("accepted") })
    const [original, replay] = sendMessage.mock.calls.map(([request]) => request)
    expect(original.idempotencyKey).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(replay).toEqual(original)
    expect(replay.execution).toMatchObject({ model })
    expect(agentClient.subscribeToEvents).not.toHaveBeenCalled()
    expect(chat.sending).toBe(true)
    await settleChat(() => publishMessages(id, [user("saved-input", "same input"),
      { id: "saved-reply", role: "assistant", type: "text", content: "Recovered reply", createdAt: timestamp }]))
    expect(chat.sending).toBe(false)
    expect(agentClient.execute).not.toHaveBeenCalled()
  })

  it("resumes a saved Actor input after startup failure without resubmitting or truncating", async () => {
    const id = "actor-start-failure"
    appStore.setState({ chats: [session(id)] })
    vi.mocked(agentClient.sendMessage).mockResolvedValueOnce({ session_id: id, message_id: "saved-once",
      status: "start_failed", start_error: { http_status: 503, message: "Provider unavailable" } })
    vi.mocked(agentClient.subscribeToEvents).mockImplementationOnce(async (_id, handlers) => { handlers.onComplete?.(undefined) })
    const { chat } = await mount(id)
    await settleChat(async () => { expect((await chat.send("saved instruction")).kind).toBe("accepted") })
    expect(chat.pendingUserText).toBe("saved instruction")
    expect(chat.sendFailure).toMatchObject({ kind: "generation-failed", message: "Provider unavailable" })
    expect(agentClient.execute).not.toHaveBeenCalled()
    await settleChat(() => chat.retry())
    expect(agentClient.execute).toHaveBeenCalledTimes(1)
    expect(agentClient.sendMessage).toHaveBeenCalledTimes(1)
    expect(agentClient.truncateSessionMessages).not.toHaveBeenCalled()
  })

  it("synchronously fences duplicate sends while the first POST is pending", async () => {
    const receipt = deferred<ChatResponse>()
    vi.mocked(agentClient.sendMessage).mockReturnValueOnce(receipt.promise)
    const { chat } = await mount(null)
    const first = chat.send("only once")
    const second = chat.send("only once")
    await expect(second).resolves.toEqual({ kind: "busy" })
    expect(agentClient.sendMessage).toHaveBeenCalledTimes(1)
    expect(agentClient.execute).not.toHaveBeenCalled()
    await settleChat(async () => {
      receipt.resolve(acknowledge("session-one"))
      await expect(first).resolves.toMatchObject({ kind: "accepted", sessionId: "session-one" })
    })
    expect(agentClient.sendMessage).toHaveBeenCalledTimes(1)
    expect(agentClient.execute).not.toHaveBeenCalled()
  })

  it("routes a main-pane new session through the global session store", async () => {
    const target = "main-session"
    vi.mocked(agentClient.sendMessage).mockResolvedValueOnce(acknowledge(target))
    const select = vi.spyOn(appStore.getState(), "selectSession")
    const { chat } = await mount()
    await settleChat(async () => {
      await expect(chat.send("start in the main pane")).resolves.toMatchObject({ kind: "accepted", sessionId: target, navigated: true })
    })
    expect(select).toHaveBeenCalledExactlyOnceWith(target)
    expect(appStore.getState().currentSessionId).toBe(target)
    expect(agentClient.execute).not.toHaveBeenCalled()
    expect(agentClient.subscribeToEvents).toHaveBeenCalledExactlyOnceWith(target, expect.any(Object), expect.any(AbortController))
  })

  it("blocks a delayed first send whose preparation origin was already invalidated", async () => {
    const { chat } = await mount()
    await expect(chat.send("stale prepared draft", { isOriginCurrent: () => false })).resolves.toEqual({ kind: "blocked" })
    expect(agentClient.sendMessage).not.toHaveBeenCalled()
    expect(agentClient.execute).not.toHaveBeenCalled()
  })

  it("does not navigate a prepared send ACK after null-to-null new-chat intent", async () => {
    const receipt = deferred<ChatResponse>()
    vi.mocked(agentClient.sendMessage).mockReturnValueOnce(receipt.promise)
    const select = vi.spyOn(appStore.getState(), "selectSession")
    const { chat } = await mount()
    let version = 0
    const initialVersion = version
    const pending = chat.send("prepared original draft", { isOriginCurrent: () => version === initialVersion })
    await settleChat(() => { version++; chat.newChat() })
    select.mockClear()
    const target = "late-prepared-session"
    await settleChat(async () => {
      receipt.resolve(acknowledge(target))
      await expect(pending).resolves.toMatchObject({ kind: "accepted", navigated: false, sessionId: target })
    })
    expect(select).not.toHaveBeenCalled()
    expect(agentClient.subscribeToEvents).not.toHaveBeenCalled()
    expect(agentClient.execute).not.toHaveBeenCalled()
    expect(appStore.getState().currentSessionId).toBeNull()
  })

  it("finishes an acknowledged send without navigating a bound pane that already moved", async () => {
    const receipt = deferred<ChatResponse>()
    const onSessionCreated = vi.fn()
    vi.mocked(agentClient.sendMessage).mockReturnValueOnce(receipt.promise)
    const { chat, rebind } = await mount(null, { onSessionCreated })
    const pending = chat.send("slow acknowledgement")
    await settleChat(() => rebind("different-session"))
    const target = "late-session"
    await settleChat(async () => {
      receipt.resolve(acknowledge(target))
      await expect(pending).resolves.toMatchObject({ kind: "accepted", navigated: false, sessionId: target })
    })
    expect(onSessionCreated).not.toHaveBeenCalled()
    expect(agentClient.subscribeToEvents).not.toHaveBeenCalled()
    expect(agentClient.execute).not.toHaveBeenCalled()
    expect(chat.currentSessionId).toBe("different-session")
    expect(chat.sending).toBe(false)
    expect(chat.submissionPending).toBe(false)
    expect(chat.streaming).toBeNull()
  })

  it("keeps the original receipt unknown when the same request later hits a size limit", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const send = vi.mocked(agentClient.sendMessage)
      .mockRejectedValueOnce(new NetworkRequestError())
      .mockRejectedValueOnce(new ApiError("Too large", 413, "Failed", ""))
    const { chat } = await mount(null)
    await settleChat(async () => {
      for (let attempt = 0; attempt < 2; attempt++)
        expect((await chat.send("review", { images: [image] })).kind).toBe("unconfirmed")
    })
    expect(send.mock.calls[1][0].idempotencyKey).toBeTruthy()
    expect(send.mock.calls[1][0].idempotencyKey).toBe(send.mock.calls[0][0].idempotencyKey)
    expect(chat.sendFailure?.kind).toBe("submission-unconfirmed")
  })

  it.each([
    [413, "image_request_too_large", "blocked"],
    [400, "local_chat_unsupported_input", "blocked"],
    [400, "other_error", "unconfirmed"],
    [409, "local_chat_unsupported_input", "unconfirmed"],
  ] as const)("identifies image rejection by HTTP %i and %s", async (status, code, kind) => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    vi.mocked(agentClient.sendMessage).mockRejectedValueOnce(
      new ApiError("Unsupported input", status, "Failed", JSON.stringify({ error: { code } })),
    )
    const { chat } = await mount("existing-session")
    await settleChat(async () => {
      const result = await chat.send("review", { images: [image] })
      expect(result.kind).toBe(kind)
      if (kind === "blocked") expect(result).toMatchObject({ reason: code })
    })
    expect(Boolean(chat.sendFailure)).toBe(kind === "unconfirmed")
    expect(chat.submissionPending).toBe(false)
    expect(agentClient.sendMessage).toHaveBeenCalledTimes(1)
  })

  it.each([
    ["new-session POST rejection", null, "reject", "no ack"],
    ["empty acknowledgement", null, "empty", "The chat submission response did not acknowledge the expected session."],
    ["existing-session POST rejection", "existing-session", "reject", "no ack"],
  ] as const)("keeps %s unconfirmed without rerunning a previous turn", async (_case, id, mode, message) => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    if (mode === "reject") vi.mocked(agentClient.sendMessage).mockRejectedValueOnce(new Error("no ack"))
    else vi.mocked(agentClient.sendMessage).mockResolvedValueOnce(acknowledge("   "))
    const { chat } = await mount(id)
    await settleChat(async () => {
      await expect(chat.send("do not lose this")).resolves.toEqual({ kind: "unconfirmed", operationId: 1 })
    })
    expect(chat.sendFailure).toEqual({ kind: "submission-unconfirmed", operationId: 1, sessionId: id, message })
    expect(agentClient.sendMessage).toHaveBeenCalledTimes(1)
    const [{ localMessageId, ...request }] = vi.mocked(agentClient.sendMessage).mock.calls[0]
    expect(request).toMatchObject({ message: "do not lose this", session_id: id ?? undefined })
    if (id) expect(localMessageId).toBeUndefined()
    else expect(localMessageId).toMatch(/^[0-9a-f-]{36}$/)
    expect(chat.submissionPending).toBe(false)
    expect(chat.sending).toBe(false)
    await settleChat(() => chat.retry())
    expect(agentClient.sendMessage).toHaveBeenCalledTimes(1)
    expect(agentClient.execute).not.toHaveBeenCalled()
    expect(agentClient.subscribeToEvents).not.toHaveBeenCalled()
    expect(agentClient.truncateSessionMessages).not.toHaveBeenCalled()
    expect(appStore.getState().refreshChatsNow).not.toHaveBeenCalled()
    expect(appStore.getState().loadChatHistory).not.toHaveBeenCalled()
    expect(getUsedModels()).toEqual([])
  })
})

describe("createChat pending user reconciliation", () => {
  it.each(["main", "bound"] as const)("keeps the %s pane's user bubble until the exact ACK appears in history", async (mode) => {
    const id = "delayed-user-history"
    const text = "repeat the same request"
    const oldUser = user("old-user", text)
    const oldAssistant = { id: "old-reply", role: "assistant", type: "text", content: "previous response", createdAt: timestamp } as const
    appStore.setState({ chats: [session(id, [oldUser, oldAssistant])], currentSessionId: id })
    const initialHistory = deferred<void>()
    vi.mocked(appStore.getState().loadChatHistory).mockReturnValueOnce(initialHistory.promise)
    vi.mocked(agentClient.sendMessage).mockResolvedValueOnce(acknowledge(id, "acknowledged-user"))
    const renders: PendingSnapshot[] = []
    const { chat } = await mount(mode === "main" ? undefined : id, { onProjection: (value) => renders.push(value) })
    const expectPending = () => {
      expect(chat.pendingUserText).toBe(text)
      expect(chat.pendingUserImages).toEqual([expect.objectContaining({ name: image.name })])
    }
    await settleChat(() => chat.send(text, { images: [image] }))
    expectPending()
    await settleChat(() => initialHistory.resolve())
    expectPending()
    await settleChat(() => publishMessages(id, [oldUser, oldAssistant], true))
    expectPending()

    const currentAnswer = "reply before user history"
    const handlers = vi.mocked(agentClient.subscribeToEvents).mock.calls[0][1]
    await settleChat(async () => {
      handlers.onToken?.(currentAnswer)
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    })
    expect(chat.streaming).toBe(currentAnswer)
    expectPending()
    const currentAssistant = { ...oldAssistant, id: "current-reply", content: currentAnswer }
    await settleChat(() => publishMessages(id, [oldUser, oldAssistant, currentAssistant]))
    expectPending()
    renders.length = 0
    await settleChat(() => publishMessages(id, [oldUser, oldAssistant, user("acknowledged-user", text), currentAssistant]))
    expect(chat.pendingUserText).toBeNull()
    expect(chat.pendingUserImages).toHaveLength(0)
    expect(renders.length).toBeGreaterThan(0)
    expect(renders.every((value) => value.pending === null && value.messages.filter((message) => message.role === "user").length === 2)).toBe(true)
    expect(appStore.getState().loadChatHistory).toHaveBeenLastCalledWith(id, { mode: "monotonic" })
  })

  it("matches a new user ID when the ACK has no message ID, even with identical text", async () => {
    const id = "legacy-acknowledgement"
    const text = "same text"
    const oldUser = user("old-user", text)
    appStore.setState({ chats: [session(id, [oldUser])] })
    vi.mocked(agentClient.sendMessage).mockResolvedValueOnce(acknowledge(id))
    const { chat } = await mount(id)
    await settleChat(() => chat.send(text))
    expect(chat.pendingUserText).toBe(text)
    await settleChat(() => publishMessages(id, [oldUser, user("unrelated-user", "other request")]))
    expect(chat.pendingUserText).toBe(text)
    await settleChat(() => publishMessages(id, [oldUser, user("new-user", text)]))
    expect(chat.pendingUserText).toBeNull()
  })

  it("does not let an earlier history request retire a later send of the same text", async () => {
    const id = "repeated-operations"
    const text = "again"
    const firstHistory = deferred<void>()
    const secondHistory = deferred<void>()
    const firstSubscription = deferred<void>()
    const firstUser = user("first-user", text)
    appStore.setState({ chats: [session(id)] })
    vi.mocked(agentClient.sendMessage)
      .mockResolvedValueOnce(acknowledge(id, firstUser.id))
      .mockResolvedValueOnce(acknowledge(id, "second-user"))
    vi.mocked(appStore.getState().loadChatHistory)
      .mockReturnValueOnce(firstHistory.promise).mockResolvedValueOnce(undefined)
      .mockReturnValueOnce(secondHistory.promise)
    vi.mocked(agentClient.subscribeToEvents).mockReturnValueOnce(firstSubscription.promise)
    const { chat } = await mount(id)
    await settleChat(() => chat.send(text))
    await settleChat(() => publishMessages(id, [firstUser]))
    expect(chat.pendingUserText).toBeNull()
    const firstStream = vi.mocked(agentClient.subscribeToEvents).mock.calls[0][1]
    await settleChat(() => {
      firstStream.onComplete?.(undefined)
      firstSubscription.resolve()
    })
    expect(chat.sending).toBe(false)
    await settleChat(() => chat.send(text))
    expect(chat.pendingUserText).toBe(text)
    await settleChat(() => {
      firstHistory.resolve()
      secondHistory.resolve()
    })
    expect(chat.pendingUserText).toBe(text)
    await settleChat(() => publishMessages(id, [firstUser, user("second-user", text)]))
    expect(chat.pendingUserText).toBeNull()
    expect(chat.messages.filter((message) => message.role === "user")).toHaveLength(2)
  })

  it.each(["complete", "error", "cancelled"] as const)("retains the user bubble when %s history omits the ACK", async (terminal) => {
    const id = "stale-terminal-user-history"
    const text = "accepted user message"
    const initialHistory = deferred<void>()
    const terminalHistory = deferred<void>()
    const subscription = deferred<void>()
    let handlers!: AgentEventHandlers
    appStore.setState({ chats: [session(id)] })
    vi.mocked(agentClient.sendMessage).mockResolvedValueOnce(acknowledge(id, "accepted-user"))
    vi.mocked(appStore.getState().loadChatHistory).mockReturnValueOnce(initialHistory.promise).mockReturnValueOnce(terminalHistory.promise)
    vi.mocked(agentClient.subscribeToEvents).mockImplementationOnce((_id, callbacks) => {
      handlers = callbacks
      return subscription.promise
    })
    const { chat } = await mount(id)
    await settleChat(() => chat.send(text, { images: [image] }))
    await settleChat(() => {
      if (terminal === "complete") handlers.onComplete?.(undefined)
      else if (terminal === "error") handlers.onError?.("generation failed")
      else handlers.onCancelled?.()
      subscription.resolve()
      terminalHistory.resolve()
    })
    expect(chat.sending).toBe(false)
    expect(chat.pendingUserText).toBe(text)
    expect(chat.pendingUserImages[0]?.name).toBe(image.name)
    await settleChat(() => publishMessages(id, [user("accepted-user", text)]))
    expect(chat.pendingUserText).toBeNull()
    expect(chat.pendingUserImages).toHaveLength(0)
    await settleChat(() => initialHistory.resolve())
    expect(chat.pendingUserText).toBeNull()
    expect(chat.pendingUserImages).toHaveLength(0)
  })
})

describe("createChat interrupted continuation", () => {
  const id = "interrupted-session"
  const messages: Message[] = [
    user("interrupted-user", "Use the existing conversation"),
    { id: "partial-answer", role: "assistant", type: "text", content: "Saved partial answer", createdAt: timestamp },
  ]

  function interruptedSession(detail: Partial<SessionSummary> = {}, chat: Partial<ChatItem> = {}) {
    appStore.setState({ chats: [{ ...session(id, messages), kind: "root", lastRunStatus: "cancelled",
      isRunning: false, messageCount: messages.length, ...chat }] })
    vi.mocked(agentClient.getSession).mockResolvedValue({ session: {
      id, kind: "root", root_session_id: id, spawn_depth: 0, title: id, title_version: 0, pinned: false,
      model, created_at: timestamp, updated_at: timestamp, last_activity_at: timestamp,
      message_count: messages.length, has_attachments: false, is_running: false, has_pending_question: false,
      last_run_status: "cancelled", resume_interrupted: true, ...detail,
    } })
    return vi.spyOn(apiClient, "postOnce").mockResolvedValue({
      session_id: id, status: "started", run_id: "resume-run", events_url: "/v2/stream",
    })
  }

  it.each(["cancelled", "running"])("continues saved %s history through one exact execution without sending or truncating", async (status) => {
    const continueExecution = interruptedSession({ last_run_status: status }, { lastRunStatus: status })
    const { chat } = await mount(id)
    await vi.waitFor(() => expect(chat.canResumeInterrupted).toBe(true))
    const continuation = chat.resumeInterrupted()
    await expect(chat.resumeInterrupted()).resolves.toBe(false)
    await settleChat()
    expect(continueExecution).toHaveBeenCalledExactlyOnceWith("chat", { action: "resume", session_id: id, execution: { resume_interrupted: true } })
    expect(agentClient.sendMessage).not.toHaveBeenCalled()
    expect(agentClient.truncateSessionMessages).not.toHaveBeenCalled()
    expect(chat.pendingUserText).toBeNull()
    expect(chat.messages).toEqual(messages)

    await settleChat(() => vi.mocked(agentClient.subscribeToEvents).mock.calls[0][1].onComplete?.(undefined))
    await expect(continuation).resolves.toBe(true)
  })

  it("attaches the stream only after the interrupted execute is acknowledged", async () => {
    const receipt = deferred<ExecuteResponse>()
    const continueExecution = interruptedSession().mockReturnValueOnce(receipt.promise)
    const { chat } = await mount(id)
    await vi.waitFor(() => expect(chat.canResumeInterrupted).toBe(true))

    const continuation = chat.resumeInterrupted()
    await settleChat()
    expect(continueExecution).toHaveBeenCalledOnce()
    expect(agentClient.subscribeToEvents).not.toHaveBeenCalled()

    await settleChat(() => receipt.resolve({
      session_id: id, status: "started", run_id: "resume-run", events_url: "/v2/stream",
    }))
    const subscriptions = vi.mocked(agentClient.subscribeToEvents).mock.calls
    expect(subscriptions).toHaveLength(1)
    expect(subscriptions[0][0]).toBe(id)
    await settleChat(() => subscriptions[0][1].onComplete?.(undefined))
    await expect(continuation).resolves.toBe(true)
  })

  it.each([
    { reason: "the server did not authorize a resume", detail: { resume_interrupted: false }, chat: {} },
    { reason: "the server has no resume support", detail: { resume_interrupted: undefined }, chat: {} },
    { reason: "the session is running", detail: {}, chat: { isRunning: true } },
  ])("refuses to continue when $reason", async ({ detail, chat: override }) => {
    const continueExecution = interruptedSession(detail, override)
    const { chat } = await mount(id)
    expect(chat.canResumeInterrupted).toBe(false)
    await expect(chat.resumeInterrupted()).resolves.toBe(false)
    expect(continueExecution).not.toHaveBeenCalled()
  })

  it("does not resume while a clarification is waiting for an answer", async () => {
    const continueExecution = interruptedSession()
    vi.mocked(agentClient.getPendingQuestion).mockResolvedValue({
      has_pending_question: true, interaction_kind: "clarification", permission_request: null,
      question: "Which branch?", options: ["main"], allow_custom: true, tool_call_id: "question/one",
    })
    const { chat } = await mount(id)
    await vi.waitFor(() => expect(chat.pendingQuestion?.tool_call_id).toBe("question/one"))
    expect(chat.canResumeInterrupted).toBe(false)
    await expect(chat.resumeInterrupted()).resolves.toBe(false)
    expect(continueExecution).not.toHaveBeenCalled()
  })
})

const historyReads = () => vi.mocked(appStore.getState().loadChatHistory)
const uploadFixture = (name: string) => ({ ...image, name })

function hydrateUserImageTurn(sessionId: string, content: string, id: string) {
  const chat = appStore.getState().chats.find((item) => item.id === sessionId)!
  publishMessages(sessionId, [...chat.messages, user(id, content)])
}

describe("Solid image attachment visibility", () => {
  it.each([
    { known: "neither", lateSecondAck: false }, { known: "first", lateSecondAck: false }, { known: "second", lateSecondAck: false },
    { known: "neither", lateSecondAck: true }, { known: "first", lateSecondAck: true }, { known: "second", lateSecondAck: true },
  ])("uses distinct canonical messages for consecutive legacy image-only ACKs (%j)", async ({ known, lateSecondAck }) => {
    const sid = "legacy-image-queue", history = deferred<void>()
    const secondAck = deferred<ChatResponse>()
    const image = uploadFixture("first.gif")
    appStore.setState({ chats: [session(sid)] })
    vi.mocked(agentClient.sendMessage).mockResolvedValueOnce(acknowledge(sid, known === "first" ? "first-legacy-user" : undefined))
      .mockReturnValueOnce(secondAck.promise)
    historyReads().mockImplementation((_id: string, options?: { mode?: string; waitForAssistant?: boolean }) =>
      options?.mode === "monotonic" && !options.waitForAssistant ? history.promise : Promise.resolve())
    vi.mocked(agentClient.subscribeToEvents).mockImplementation(async (_sid, handlers) => { handlers.onComplete?.(undefined) })
    const pane = await mount(sid)
    await settleChat(async () => { await pane.chat.send("", { images: [image] }) })
    const sending = pane.chat.send("", { images: [{ ...image, name: "second.gif" }] })
    const acknowledgeSecond = () => settleChat(async () => {
      secondAck.resolve(acknowledge(sid, known === "second" ? "second-legacy-user" : undefined))
      expect((await sending).kind).toBe("accepted")
    })
    if (!lateSecondAck) await acknowledgeSecond()
    expect(pane.chat.pendingUserMessages).toHaveLength(lateSecondAck ? 1 : 2)
    // Reserve a known ID before fallback matching. A pre-ACK canonical snapshot
    // uses chronological order because old replies cannot identify message IDs.
    const firstCanonical = !lateSecondAck && known === "second" ? "second" : "first"
    hydrateUserImageTurn(sid, "", `${firstCanonical}-legacy-user`)
    await settleChat()
    if (lateSecondAck) await acknowledgeSecond()
    const remaining = firstCanonical === "first" ? "second" : "first"
    expect(pane.chat.pendingUserMessages).toHaveLength(1)
    expect(pane.chat.pendingUserMessages[0].images[0].name).toBe(`${remaining}.gif`)
    await settleChat(() => history.resolve())
    expect(pane.chat.pendingUserMessages).toHaveLength(1)
    hydrateUserImageTurn(sid, "", `${remaining}-legacy-user`)
    await settleChat()
    expect(pane.chat.pendingUserMessages).toHaveLength(0)
    expect(vi.mocked(agentClient.sendMessage)).toHaveBeenCalledTimes(2); expect(agentClient.execute).not.toHaveBeenCalled()
  })
  it("does not replay an unconfirmed image POST after an older legacy ACK becomes canonical", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const sid = "unconfirmed-legacy-image", secondAck = deferred<ChatResponse>()
    const image = uploadFixture("first.gif")
    appStore.setState({ chats: [session(sid)] })
    vi.mocked(agentClient.sendMessage).mockResolvedValueOnce(acknowledge(sid)).mockReturnValueOnce(secondAck.promise)
      .mockResolvedValueOnce(acknowledge(sid))
    vi.mocked(agentClient.subscribeToEvents).mockImplementation(async (_sid, handlers) => { handlers.onComplete?.(undefined) })
    const pane = await mount(sid)
    await settleChat(async () => { await pane.chat.send("", { images: [image] }) })
    const sending = pane.chat.send("", { images: [{ ...image, name: "second.gif" }] })
    hydrateUserImageTurn(sid, "", "first-user")
    await settleChat()
    await settleChat(async () => { secondAck.reject(new NetworkRequestError()); expect((await sending).kind).toBe("unconfirmed") })
    expect(pane.chat.pendingUserMessages).toHaveLength(0)
    expect(vi.mocked(agentClient.sendMessage)).toHaveBeenCalledTimes(2); expect(agentClient.execute).not.toHaveBeenCalled()
    await settleChat(async () => { await pane.chat.send("", { images: [{ ...image, name: "second.gif" }] }) })
    expect(pane.chat.pendingUserMessages).toHaveLength(1)
    expect(pane.chat.pendingUserImages[0]?.name).toBe("second.gif")
    hydrateUserImageTurn(sid, "", "explicit-retry-user")
    await settleChat()
    expect(pane.chat.pendingUserMessages).toHaveLength(0)
    expect(vi.mocked(agentClient.sendMessage)).toHaveBeenCalledTimes(3); expect(agentClient.execute).not.toHaveBeenCalled()
  })
  it.each([
    { newSession: false, caption: "" }, { newSession: false, caption: "late caption" },
    { newSession: true, caption: "" }, { newSession: true, caption: "late caption" },
  ])("retains a late image ACK after navigating away before POST resolves (%j)", async ({ newSession, caption }) => {
    const a = "late-image-ack", b = "viewed-while-posting", acknowledgement = deferred<ChatResponse>()
    const image = uploadFixture("late.gif")
    appStore.setState({ chats: [session(a), session(b)] })
    vi.mocked(agentClient.sendMessage).mockReturnValueOnce(acknowledgement.promise)
    const created = vi.fn()
    const select = vi.spyOn(appStore.getState(), "selectSession")
    const pane = await mount(newSession ? null : a, { onSessionCreated: created })
    const sending = pane.chat.send(caption, { images: [image] })
    await settleChat(() => pane.rebind(b))
    await settleChat(async () => { expect(await pane.chat.send("B waits for A's ACK", { images: [image] })).toEqual({ kind: "busy" }) })
    expect(vi.mocked(agentClient.sendMessage)).toHaveBeenCalledTimes(1)
    await settleChat(async () => {
      acknowledgement.resolve(acknowledge(a, "late-exact-ack"))
      expect(await sending).toMatchObject({ kind: "accepted", sessionId: a, navigated: false })
    })
    expect(pane.chat.currentSessionId).toBe(b)
    expect(pane.chat.pendingUserMessages).toHaveLength(0)
    expect(created).not.toHaveBeenCalled(); expect(select).not.toHaveBeenCalled()
    expect(vi.mocked(agentClient.subscribeToEvents)).not.toHaveBeenCalled()
    expect(agentClient.execute).not.toHaveBeenCalled()
    expect(vi.mocked(agentClient.sendMessage).mock.calls[0][0].session_id).toBe(newSession ? undefined : a)
    await settleChat(() => pane.rebind(a))
    expect(pane.chat.pendingUserMessages).toHaveLength(1)
    expect(pane.chat.pendingUserMessages[0]).toMatchObject({ text: caption, images: [{ name: "late.gif" }] })
    hydrateUserImageTurn(a, caption, "late-exact-ack")
    await settleChat(() => pane.rebind(a))
    expect(pane.chat.pendingUserMessages).toHaveLength(0)
    expect(vi.mocked(agentClient.sendMessage)).toHaveBeenCalledTimes(1); expect(agentClient.execute).not.toHaveBeenCalled()
  })
  it.each([
    { nextImage: false, firstHydrated: 1 }, { nextImage: true, firstHydrated: 1 },
    { nextImage: false, firstHydrated: 2 }, { nextImage: true, firstHydrated: 2 },
  ])("retains consecutive image ACKs in one session until each is canonical (%j)", async ({ nextImage, firstHydrated }) => {
    const sid = "consecutive-image-session", history = deferred<void>()
    const image = uploadFixture("first.gif")
    appStore.setState({ chats: [session(sid)] })
    vi.mocked(agentClient.sendMessage).mockResolvedValueOnce(acknowledge(sid, "ack-1"))
      .mockResolvedValueOnce(acknowledge(sid, "ack-2"))
    historyReads().mockImplementation((_id: string, options?: { mode?: string; waitForAssistant?: boolean }) =>
      options?.mode === "monotonic" && !options.waitForAssistant ? history.promise : Promise.resolve())
    vi.mocked(agentClient.subscribeToEvents).mockImplementation(async (_sid, handlers) => { handlers.onComplete?.(undefined) })
    const pane = await mount(sid)
    await settleChat(async () => { await pane.chat.send("first caption", { images: [image] }) })
    expect(pane.chat.sending).toBe(false)
    await settleChat(async () => { await pane.chat.send("second caption", { images: nextImage ? [{ ...image, name: "second.gif" }] : [] }) })
    expect(pane.chat.pendingUserMessages.flatMap((item) => item.images.map((entry) => entry.name))).toEqual(nextImage ? ["first.gif", "second.gif"] : ["first.gif"])
    expect(pane.chat.pendingUserMessages.map((item) => item.text)).toEqual(["first caption", "second caption"])
    await settleChat(async () => {
      hydrateUserImageTurn(sid, firstHydrated === 1 ? "first caption" : "second caption", `ack-${firstHydrated}`)
      history.resolve()
    })
    await settleChat()
    expect(pane.chat.pendingUserMessages.map((item) => item.text)).toEqual([firstHydrated === 1 ? "second caption" : "first caption"])
    hydrateUserImageTurn(sid, firstHydrated === 1 ? "second caption" : "first caption", `ack-${firstHydrated === 1 ? 2 : 1}`)
    await settleChat()
    expect(pane.chat.pendingUserMessages).toHaveLength(0)
    expect(vi.mocked(agentClient.sendMessage)).toHaveBeenCalledTimes(2); expect(agentClient.execute).not.toHaveBeenCalled()
  })
  it.each([false, true])("keeps A's delayed image after B sends (B image=%s), retiring each exact acknowledgement independently", async (bHasImage) => {
    const a = "image-a", b = "image-b", firstRead = deferred<void>()
    const image = uploadFixture("A.gif")
    appStore.setState({ chats: [session(a), session(b)] })
    vi.mocked(agentClient.sendMessage).mockResolvedValueOnce(acknowledge(a, "ack-a"))
      .mockResolvedValueOnce(acknowledge(b, "ack-b"))
    // Delay only ACK hydration; the completed run's separate canonical read
    // resolves with old history so another session can submit normally.
    historyReads().mockImplementation((id: string, options?: { mode?: string; waitForAssistant?: boolean }) =>
      id === a && options?.mode === "monotonic" && !options.waitForAssistant ? firstRead.promise : Promise.resolve())
    vi.mocked(agentClient.subscribeToEvents).mockImplementation(async (_sid, handlers) => { handlers.onComplete?.(undefined) })
    const pane = await mount(a)
    await settleChat(async () => { await pane.chat.send("A caption", { images: [image] }) })
    expect(pane.chat.sending).toBe(false)
    expect(pane.chat.pendingUserImages[0]?.name).toBe("A.gif")

    await settleChat(() => pane.rebind(b))
    expect(pane.chat.pendingUserImages).toHaveLength(0)
    await settleChat(async () => { await pane.chat.send("B caption", { images: bHasImage ? [{ ...image, name: "B.gif" }] : [] }) })
    expect(pane.chat.pendingUserText).toBe("B caption")
    expect(pane.chat.pendingUserImages).toHaveLength(bHasImage ? 1 : 0)

    await settleChat(() => pane.rebind(a))
    expect(pane.chat.pendingUserText).toBe("A caption")
    expect(pane.chat.pendingUserImages[0]?.name).toBe("A.gif")
    await settleChat(async () => {
      hydrateUserImageTurn(a, "A caption", "ack-a")
      firstRead.resolve()
    })
    expect(pane.chat.pendingUserImages).toHaveLength(0)
    await settleChat(() => pane.rebind(b))
    expect(pane.chat.pendingUserText).toBe("B caption")
    expect(pane.chat.pendingUserImages[0]?.name).toBe(bHasImage ? "B.gif" : undefined)
    await settleChat(() => hydrateUserImageTurn(b, "B caption", "ack-b"))
    expect(pane.chat.pendingUserText).toBeNull()
    expect(pane.chat.pendingUserImages).toHaveLength(0)
    expect(vi.mocked(agentClient.sendMessage)).toHaveBeenCalledTimes(2)
    expect(agentClient.execute).not.toHaveBeenCalled()
  })
  it.each(["", "caption with image"])("retains acknowledged pending image metadata until exact history hydration (%s)", async (text) => {
    const sid = "image-pending-session", history = deferred<void>()
    const image = uploadFixture("fixture.gif")
    appStore.setState({ chats: [session(sid)] })
    vi.mocked(agentClient.sendMessage).mockResolvedValueOnce(acknowledge(sid, "accepted-image"))
    historyReads().mockReturnValueOnce(history.promise)
    const pane = await mount(sid)
    await settleChat(async () => { await pane.chat.send(text, { images: [image] }) })
    expect(vi.mocked(agentClient.sendMessage).mock.calls[0][0].images).toEqual([image])
    expect(pane.chat.pendingUserText).toBe(text)
    expect(pane.chat.pendingUserImages).toHaveLength(1)
    expect(pane.chat.pendingUserImages[0]).toMatchObject({ name: "fixture.gif", size: 42, type: "image/gif", url: `data:image/gif;base64,${image.base64}` })
    await settleChat(() => pane.rebind("other-session"))
    expect(pane.chat.pendingUserImages).toHaveLength(0)
    await settleChat(() => pane.rebind(sid))
    expect(pane.chat.pendingUserImages).toHaveLength(1)
    await settleChat(async () => {
      publishMessages(sid, [{ id: "accepted-image", role: "user", content: text,
        images: [{ id: "persisted-image", url: "http://localhost:9563/api/v1/sessions/image-pending-session/attachments/image-1", name: "fixture.gif", type: "image/gif", size: 42 }], createdAt: "2026-10-19T00:00:00Z" }])
      history.resolve()
    })
    expect(pane.chat.pendingUserText).toBeNull()
    expect(pane.chat.pendingUserImages).toHaveLength(0)
  })
})

describe("quick task creation and first message", () => {
  const details = (id: string, category: string | null) => ({
    id, root_session_id: id, kind: "root", project_id: id, category, root_mode_birth_token: "a".repeat(64),
    root_mode_transition_epoch: 0, root_orchestration_only: false, thinking_mode: "standard",
  } as SessionSummary)

  it.each(["/goal status", "/loop stop"])("keeps a Team precondition out of Quick controls (%s)", async (message) => {
    const session = { ...details("a", "*"), root_tool_authority_revision: 1, root_orchestration_prompt: false }
    vi.spyOn(agentClient, "createSession").mockResolvedValue({ session })
    vi.mocked(agentClient.getSession).mockResolvedValue({ session })
    vi.mocked(agentClient.sendMessage).mockResolvedValue(acknowledge("a"))
    const { chat } = await mount(null)
    await settleChat(async () => {
      await chat.send(message, { projectId: "a", quickTask: { kind: "fixed", category: "*" }, team: { enabled: true } })
    })
    const request = vi.mocked(agentClient.sendMessage).mock.calls[0][0]
    expect(request.expected_root_mode).toBeUndefined()
    expect(request.root_orchestration_prompt).toBeUndefined()
  })

  it.each([true, false])("binds Team to the freshly created Quick Root proof (%s)", async (supported) => {
    const session = { ...details("a", "*"), root_tool_authority_revision: 2,
      root_orchestration_prompt: supported ? false : undefined }
    const create = vi.spyOn(agentClient, "createSession").mockResolvedValue({ session })
    vi.mocked(agentClient.getSession).mockResolvedValue({ session })
    vi.mocked(agentClient.sendMessage).mockResolvedValue(acknowledge("a"))
    const { chat } = await mount(null)
    await settleChat(async () => {
      const result = await chat.send("task", {
        projectId: "a", quickTask: { kind: "fixed", category: "*" }, reasoningSelection: "low",
        thinkingMode: "standard", team: { enabled: true },
      })
      expect(result.kind).toBe(supported ? "accepted" : "blocked")
    })
    expect(create.mock.calls[0][0].reasoning_effort).toBe("low")
    if (!supported) return expect(agentClient.sendMessage).not.toHaveBeenCalled()
    const request = vi.mocked(agentClient.sendMessage).mock.calls[0][0]
    expect(request).toMatchObject({
      session_id: "a", root_orchestration_prompt: true, execution: { reasoning_effort: "low" },
      expected_root_mode: { birth_token: "a".repeat(64), epoch: 0, tool_authority_revision: 2, root_orchestration_prompt: false },
    })
    expect(request.thinking_mode).toBeUndefined()
    expect(request.root_orchestration_only).toBeUndefined()
  })

  it("keeps separate snapshots when the main pane navigates during creation and a bound pane sends", async () => {
    const first = deferred<{ session: SessionSummary }>()
    const a = details("a", "*")
    const b = details("b", null)
    const create = vi.spyOn(agentClient, "createSession").mockReturnValueOnce(first.promise).mockResolvedValueOnce({ session: b })
    vi.mocked(agentClient.getSession).mockImplementation(async (id) => ({ session: id === "a" ? a : b }))
    vi.mocked(agentClient.sendMessage).mockImplementation(async (req) => acknowledge(req.session_id!))
    const main = await mount()
    const onSessionCreated = vi.fn()
    const pane = await mount(null, { onSessionCreated })
    const pending = main.chat.send("  task a  ", { projectId: "a", quickTask: { kind: "fixed", category: "*" } })
    await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(1))
    await settleChat(() => { appStore.setState({ currentSessionId: "another" }) })
    await settleChat(async () => {
      await expect(pane.chat.send("task b", { projectId: "b", quickTask: { kind: "fixed", category: null } }))
        .resolves.toMatchObject({ kind: "accepted", sessionId: "b" })
      first.resolve({ session: a })
      await expect(pending).resolves.toMatchObject({ kind: "accepted", sessionId: "a", navigated: false })
    })
    expect(onSessionCreated).toHaveBeenCalledExactlyOnceWith("b")
    expect(appStore.getState().currentSessionId).toBe("another")
    expect(create.mock.calls[0][1]).not.toBe(create.mock.calls[1][1])
    expect(vi.mocked(agentClient.sendMessage).mock.calls.map(([req]) => [req.session_id, req.message]))
      .toEqual([["b", "task b"], ["a", "  task a  "]])
  })

  it.each([true, false])("recovers Ultra mode before the first message and rechecks current authority (%s)", async (current) => {
    const session = details("a", "*")
    vi.spyOn(agentClient, "createSession").mockResolvedValue({ session })
    vi.mocked(agentClient.getSession).mockResolvedValueOnce({ session }).mockResolvedValue({ session: {
      ...session, thinking_mode: current ? "ultra" : "standard", root_orchestration_only: current,
      root_mode_transition_epoch: current ? 1 : 2,
    } })
    const change = vi.spyOn(agentClient, "selectRootMode").mockRejectedValue(new NetworkRequestError())
    const recover = vi.spyOn(agentClient, "recoverRootMode").mockImplementation(async (_id, operation) => ({
      operation_id: operation.operationId, status: "committed", expected_epoch: 0, resulting_epoch: 1,
      enabled_at_completion: true, thinking_mode_at_completion: "ultra", root_tool_authority_revision: 1,
    }))
    vi.mocked(agentClient.sendMessage).mockResolvedValue(acknowledge("a"))
    const { chat } = await mount(null)
    await settleChat(async () => {
      const result = await chat.send("task", { projectId: "a", quickTask: { kind: "fixed", category: "*" }, thinkingMode: "ultra" })
      expect(result.kind).toBe(current ? "accepted" : "blocked")
    })
    expect(change).toHaveBeenCalledExactlyOnceWith("a", expect.objectContaining({ enabled: true, expectedEpoch: 0 }))
    expect(recover.mock.calls).toEqual(change.mock.calls)
    expect(agentClient.sendMessage).toHaveBeenCalledTimes(current ? 1 : 0)
  })

  it("offers the confirmed Root after another client moved it without sending to the new owner", async () => {
    const session = { ...details("a", "moved"), project_id: "b" }
    const create = vi.spyOn(agentClient, "createSession").mockRejectedValue(new NetworkRequestError())
    vi.spyOn(apiClient, "getOnce").mockResolvedValue({ status: "succeeded", session })
    const { chat } = await mount()
    await settleChat(async () => {
      const result = await chat.send("draft", { projectId: "a", quickTask: { kind: "fixed", category: "*" } })
      expect(result.kind).toBe("blocked")
    })
    expect(chat.quickFeedback?.created).toBe(true)
    expect(chat.takeCreatedTask()).toEqual({ id: "a", project: "b" })
    expect(agentClient.sendMessage).not.toHaveBeenCalled()
    expect(create).toHaveBeenCalledTimes(1)
  })

  it("rechecks the same Quick task before submitting edited images after a definite size rejection", async () => {
    const session = details("a", "*")
    const create = vi.spyOn(agentClient, "createSession").mockResolvedValue({ session })
    const lookup = vi.spyOn(apiClient, "getOnce").mockResolvedValue({ status: "succeeded", session })
    vi.mocked(agentClient.getSession).mockResolvedValue({ session })
    const send = vi.mocked(agentClient.sendMessage)
      .mockRejectedValueOnce(new ApiError("Too large", 413, "Failed", ""))
      .mockResolvedValueOnce(acknowledge("a"))
    const { chat } = await mount(null)
    const options = { projectId: "a", quickTask: { kind: "fixed", category: "*" } } as const
    await settleChat(async () => {
      await expect(chat.send("task", { ...options, images: [image] })).resolves.toMatchObject({ reason: "image_request_too_large" })
      await expect(chat.send("edit", { ...options, projectId: "b" })).resolves.toMatchObject({ kind: "blocked" })
      await expect(chat.send("edit", { ...options, images: [{ ...image, name: "copy.gif" }] })).resolves.toMatchObject({ kind: "accepted" })
    })
    expect(create).toHaveBeenCalledTimes(1)
    expect(lookup).toHaveBeenCalledTimes(2)
    expect(send).toHaveBeenCalledTimes(2)
    expect(send.mock.calls[1][0]).toMatchObject({ session_id: "a", message: "edit", images: [{ name: "copy.gif" }] })
    expect(send.mock.calls[1][0].idempotencyKey).not.toBe(send.mock.calls[0][0].idempotencyKey)
  })

  it("refreshes the Quick proof and message key after an explicit Root mode conflict", async () => {
    const session = { ...details("a", "*"), root_tool_authority_revision: 1, root_orchestration_prompt: false }
    const create = vi.spyOn(agentClient, "createSession").mockResolvedValue({ session })
    vi.spyOn(apiClient, "getOnce").mockResolvedValue({ status: "succeeded", session })
    vi.mocked(agentClient.getSession).mockResolvedValue({ session })
    const send = vi.mocked(agentClient.sendMessage)
      .mockRejectedValueOnce(new ApiError("Conflict", 409, "Conflict", JSON.stringify({ error: { code: "root_chat_mode_conflict" } })))
      .mockResolvedValueOnce(acknowledge("a"))
    const { chat } = await mount(null)
    const options = { projectId: "a", quickTask: { kind: "fixed", category: "*" }, team: { enabled: true } } as const
    await settleChat(async () => {
      await expect(chat.send("task", options)).resolves.toMatchObject({ rejectionCode: "root_chat_mode_conflict" })
      session.root_tool_authority_revision = 2
      session.root_orchestration_prompt = true
      await expect(chat.send("task", options)).resolves.toMatchObject({ kind: "accepted", sessionId: "a" })
    })
    expect(create).toHaveBeenCalledTimes(1)
    const [[first], [retry]] = send.mock.calls
    expect(first).toMatchObject({ session_id: "a", expected_root_mode: { tool_authority_revision: 1, root_orchestration_prompt: false } })
    expect(retry).toMatchObject({ session_id: "a", expected_root_mode: { tool_authority_revision: 2, root_orchestration_prompt: true } })
    expect(retry.idempotencyKey).not.toBe(first.idempotencyKey)
  })

  it.each([true, false])("retries the exact Quick message after a lost response (Team %s)", async (team) => {
    const session = { ...details("a", "*"), root_tool_authority_revision: 1, root_orchestration_prompt: false }
    const create = vi.spyOn(agentClient, "createSession").mockResolvedValue({ session })
    vi.spyOn(apiClient, "getOnce").mockResolvedValue({ status: "succeeded", session })
    vi.mocked(agentClient.getSession).mockResolvedValue({ session })
    vi.mocked(agentClient.sendMessage).mockRejectedValueOnce(new NetworkRequestError()).mockResolvedValueOnce(acknowledge("a"))
    const { chat } = await mount(null)
    const options = { projectId: "a", quickTask: { kind: "fixed", category: "*" } } as const
    const send = (value: string) => chat.send(value, { ...options, images: [image], ...(team && { team: { enabled: true } }) })
    await settleChat(async () => {
      await expect(send("task")).resolves.toMatchObject({ kind: "unconfirmed" })
      session.root_orchestration_prompt = team
      await expect(send("different")).resolves.toMatchObject({ kind: "blocked" })
      await expect(send("task")).resolves.toMatchObject({ kind: "accepted" })
    })
    expect(create).toHaveBeenCalledTimes(1)
    const calls = vi.mocked(agentClient.sendMessage).mock.calls
    expect(calls).toHaveLength(2)
    expect(calls[0]).toEqual(calls[1])
    expect(calls[0][0].session_id).toBe("a")
    expect(calls[0][0].idempotencyKey).not.toBe(create.mock.calls[0][1])
  })
})
