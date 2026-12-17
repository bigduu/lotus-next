import { createRoot, createSignal, flush } from "solid-js"
import { expect, it, vi } from "vitest"
import { uiText } from "@shared/i18n/text"
import { appStore } from "@shared/store/appStore/state"
import type { AssistantTextMessage, UserMessage } from "@shared/types/chatMessages"
import type { createChat } from "../createChat"
import { buildHistoryEntries, buildRenderItems } from "../history/historyProjection"
import { createMessageActions } from "./createMessageActions"

it("clears fork progress after a callback rejects and retains the failure details", async () => {
  const origin = "notification-fork-origin"
  const message: UserMessage = { id: "notification-fork-message", role: "user", content: "Fork this draft", createdAt: "2026-11-23T00:00:00Z" }
  const [entry] = buildHistoryEntries(buildRenderItems([message]))
  const previous = appStore.getState().currentSessionId
  const onNotice = vi.fn()
  const onForking = vi.fn()
  type Chat = ReturnType<typeof createChat>
  let reject!: (reason: Error) => void
  const pending = new Promise<Awaited<ReturnType<Chat["fork"]>>>((_resolve, fail) => { reject = fail })
  const fork = vi.fn(() => pending)
  const ports: Partial<Chat> = {
    currentSessionId: origin, messages: [message], fork,
    executionCompatibility: { blocked: false, observed: true, loading: false, legacy: false, readError: false,
      report: null, refresh: async () => {} },
  }
  appStore.setState({ currentSessionId: origin })
  const { dispose, controller } = createRoot((cleanup) => {
    const controller = createMessageActions({
      chat: ports as Chat, entries: () => [entry], viewport: () => null, rootAuthority: () => undefined,
      onNotice: () => onNotice, onForking: () => onForking,
    })
    return { dispose: cleanup, controller }
  })
  try {
    flush()
    controller.fork(controller.target(entry.key)!)
    expect(fork).toHaveBeenCalledExactlyOnceWith(message.id, expect.objectContaining({ isOriginCurrent: expect.any(Function) }))
    expect(onForking.mock.calls).toEqual([[true]])
    reject(new Error("fork unavailable"))
    await pending.catch(() => undefined)
    flush()
    expect(onForking.mock.calls).toEqual([[true], [false]])
    expect(onNotice).toHaveBeenCalledExactlyOnceWith({
      text: uiText("operation_failed_0c3b4cf7"), error: true, details: "fork unavailable",
    })
  } finally {
    dispose()
    appStore.setState({ currentSessionId: previous })
  }
})

it("does not fork a projected assistant text row with a different stored message ID", () => {
  const origin = "tool-text-fork-origin"
  const projected: AssistantTextMessage = {
    id: "stored-tool-request_text", role: "assistant", type: "text", phase: "final_answer",
    content: "Text before a tool", createdAt: "2026-11-23T00:00:00Z",
    metadata: { backendMessageId: "stored-tool-request" },
  }
  const [entry] = buildHistoryEntries(buildRenderItems([projected]))
  const previous = appStore.getState().currentSessionId
  const fork = vi.fn()
  type Chat = ReturnType<typeof createChat>
  const ports: Partial<Chat> = {
    currentSessionId: origin, messages: [projected], fork,
    executionCompatibility: { blocked: false, observed: true, loading: false, legacy: false, readError: false,
      report: null, refresh: async () => {} },
  }
  appStore.setState({ currentSessionId: origin })
  const { dispose, controller } = createRoot((cleanup) => ({
    dispose: cleanup,
    controller: createMessageActions({
      chat: ports as Chat, entries: () => [entry], viewport: () => null, rootAuthority: () => undefined,
      onNotice: () => undefined, onForking: () => undefined,
    }),
  }))
  try {
    flush()
    const target = controller.target(entry.key)!
    expect(controller.allows("delete", target)).toBe(true)
    expect(controller.allows("fork", target)).toBe(false)
    controller.fork(target)
    expect(fork).not.toHaveBeenCalled()
  } finally {
    dispose()
    appStore.setState({ currentSessionId: previous })
  }
})

it("requires the same message and session at deletion confirmation", async () => {
  const origin = "message-delete-origin"
  const message: UserMessage = { id: "selected-message", role: "user", content: "Original message", createdAt: "2026-11-23T00:00:00Z" }
  const [messages, setMessages] = createSignal([message])
  const [session, setSession] = createSignal(origin)
  const entries = () => buildHistoryEntries(buildRenderItems(messages()))
  const previous = appStore.getState().currentSessionId
  const deleteMessage = vi.fn(async () => true)
  type Chat = ReturnType<typeof createChat>
  const ports: Partial<Chat> = {
    get currentSessionId() { return session() },
    get messages() { return messages() },
    deleteMessage,
    executionCompatibility: { blocked: false, observed: true, loading: false, legacy: false, readError: false,
      report: null, refresh: async () => {} },
  }
  appStore.setState({ currentSessionId: origin })
  const { dispose, controller } = createRoot((cleanup) => ({
    dispose: cleanup,
    controller: createMessageActions({
      chat: ports as Chat, entries, viewport: () => null, rootAuthority: () => undefined,
      onNotice: () => undefined, onForking: () => undefined,
    }),
  }))
  try {
    flush()
    const target = () => controller.target(entries()[0].key)!
    controller.beginDelete(target())
    flush()
    expect(controller.deleteConfirmation?.target.text).toBe("Original message")
    expect(deleteMessage).not.toHaveBeenCalled()
    setMessages([{ ...message, content: "Edited message" }])
    flush()
    await controller.confirmDelete()
    expect(deleteMessage).not.toHaveBeenCalled()
    controller.cancelDelete()
    flush()

    controller.beginDelete(target())
    flush()
    expect(controller.deleteConfirmation?.target.text).toBe("Edited message")
    const destination = "message-delete-destination"
    appStore.setState({ currentSessionId: destination })
    setSession(destination)
    flush()
    expect(controller.deleteConfirmation).toBeNull()
    await controller.confirmDelete()
    expect(deleteMessage).not.toHaveBeenCalled()
  } finally {
    dispose()
    appStore.setState({ currentSessionId: previous })
  }
})

it("binds answer retry to its stored message ID and fences a late acknowledgement after navigation", async () => {
  const origin = "answer-feedback-origin"
  const message: AssistantTextMessage = {
    id: "feedback-original_text", role: "assistant", type: "text", phase: "final_answer",
    content: "Original answer body", createdAt: "2026-12-06T00:00:00Z",
    metadata: { backendMessageId: "feedback-original" },
  }
  const [entry] = buildHistoryEntries(buildRenderItems([message]))
  const previous = appStore.getState().currentSessionId
  type Chat = ReturnType<typeof createChat>
  type Submission = Awaited<ReturnType<Chat["send"]>>
  let acknowledge!: (value: Submission) => void
  const response = new Promise<Submission>((resolve) => { acknowledge = resolve })
  const send = vi.fn<Chat["send"]>(() => response)
  const accepted = vi.fn()
  const ports: Partial<Chat> = {
    currentSessionId: origin, currentChat: { id: origin } as NonNullable<Chat["currentChat"]>,
    messages: [message], send,
    executionCompatibility: { blocked: false, observed: true, loading: false, legacy: false, readError: false,
      report: null, refresh: async () => {} },
  }
  appStore.setState({ currentSessionId: origin })
  const { dispose, controller } = createRoot((cleanup) => ({
    dispose: cleanup,
    controller: createMessageActions({
      chat: ports as Chat, entries: () => [entry], viewport: () => null, rootAuthority: () => undefined,
      onNotice: () => undefined, onForking: () => undefined,
      canRetryAnswer: () => true, onAnswerRetryAccepted: accepted,
    }),
  }))
  try {
    flush()
    controller.beginAnswerRetry(controller.target(entry.key)!)
    flush()
    expect(controller.answerRetry?.sourceId).toBe("feedback-original")
    controller.submitAnswerRetry()
    expect(send).toHaveBeenCalledTimes(1)
    const [prompt, options] = send.mock.calls[0]
    expect(prompt).toContain(uiText("answer_retry_source_id", { id: "feedback-original" }))
    expect(prompt).not.toContain(message.id)
    expect(options?.isOriginCurrent?.()).toBe(true)

    appStore.setState({ currentSessionId: "answer-feedback-other" })
    expect(options?.isOriginCurrent?.()).toBe(false)
    expect(controller.answerRetry).toBeNull()
    controller.submitAnswerRetry()
    acknowledge({ kind: "accepted", operationId: 1, sessionId: origin, navigated: false })
    await response
    flush()
    expect(send).toHaveBeenCalledTimes(1)
    expect(accepted).not.toHaveBeenCalled()
  } finally {
    dispose()
    appStore.setState({ currentSessionId: previous })
  }
})

it("binds checkpoint confirmation to the saved message, conversation lifetime and idle state", async () => {
  const { apiClient } = await import("@services/api")
  const sessionId = "checkpoint-session"
  const message: AssistantTextMessage = {
    id: "saved-id_text", role: "assistant", type: "text", phase: "final_answer",
    content: "retained", createdAt: "2026-11-23T00:00:00Z", metadata: { backendMessageId: "saved-id" },
  }
  const previous = appStore.getState().currentSessionId
  const [entry] = buildHistoryEntries(buildRenderItems([message]))
  const [running, setRunning] = createSignal(false)
  const [lifetime, setLifetime] = createSignal(message.createdAt)
  const restoreCheckpoint = vi.fn(async () => true)
  const post = vi.spyOn(apiClient, "postOnce").mockResolvedValue({
    session_id: sessionId, target_message_id: "saved-id", preview_token: "a".repeat(64),
    messages_removed: 1, later_messages: [], files: [],
  })
  type Chat = ReturnType<typeof createChat>
  const ports: Partial<Chat> = {
    currentSessionId: sessionId, messages: [message], restoreCheckpoint,
    get currentChat() { return { id: sessionId, createdAtExact: lifetime(), isRunning: running() } as Chat["currentChat"] },
    executionCompatibility: { blocked: false, observed: true, loading: false, legacy: false, readError: false,
      report: null, refresh: async () => {} },
  }
  appStore.setState({ currentSessionId: sessionId })
  const { dispose, controller } = createRoot((cleanup) => ({
    dispose: cleanup,
    controller: createMessageActions({
      chat: ports as Chat, entries: () => [entry], viewport: () => null, rootAuthority: () => undefined,
      onNotice: () => undefined, onForking: () => undefined,
    }),
  }))
  try {
    flush()
    const target = controller.target(entry.key)!
    await controller.beginCheckpoint(target)
    flush()
    expect(post).toHaveBeenCalledExactlyOnceWith("sessions/checkpoint-session/checkpoint/preview", { target_message_id: "saved-id" }, { redirect: "error" })
    expect(controller.checkpointAllowed()).toBe(true)
    setRunning(true)
    flush()
    await controller.confirmCheckpoint()
    expect(restoreCheckpoint).not.toHaveBeenCalled()
    setRunning(false)
    setLifetime("2026-11-24T00:00:00Z")
    flush()
    expect(controller.checkpoint).toBeNull()
    await controller.confirmCheckpoint()
    expect(restoreCheckpoint).not.toHaveBeenCalled()
  } finally {
    post.mockRestore()
    dispose()
    appStore.setState({ currentSessionId: previous })
  }
})
