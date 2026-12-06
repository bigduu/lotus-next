import { getBackendStorageScope } from "@services/api"
import { agentClient, type ChatResponse, type SessionSummary } from "@services/chat/AgentService"
import { mapHistoryMessagesToUi } from "@shared/store/appStore/slices/chatSessionSlice/messageMapping"
import { appStore } from "@shared/store/appStore/state"
import type { ChatItem } from "@shared/types/chatMessages"
import { runtimeNoticeFromMetadata } from "@/lib/chat/runtimeNotices"

export function queuedInputId(receipt?: ChatResponse): string | undefined {
  if (!receipt || receipt.run_id || (receipt.status !== "queued" && receipt.status !== "accepted")) return undefined
  return typeof receipt.message_id === "string" ? receipt.message_id.trim() || undefined : undefined
}

export function hasSubmittedReply(messages: ChatItem["messages"], messageId: string): boolean {
  const user = messages.findLastIndex((message) => message.id === messageId && message.role === "user")
  return user >= 0 && hasFinalAnswerBeforeNextInput(messages, user + 1)
}

function hasFinalAnswerBeforeNextInput(messages: ChatItem["messages"], start: number): boolean {
  for (let index = start; index < messages.length; index++) {
    const message = messages[index]
    if (message.role === "user") break
    if (message.role !== "assistant" || message.type !== "text" || message.phase === "commentary") continue
    if (runtimeNoticeFromMetadata(message.metadata, message.content)) continue
    if (message.content.trim() || message.images?.length) return true
  }
  return false
}

type QueuedOutcome =
  | { kind: "completed" }
  | { kind: "failed" | "cancelled"; session: SessionSummary }

/** The account feed normally supplies the answer. Recover a missed update while this pane still owns the receipt. */
export function waitForQueuedOutcome(sessionId: string, messageId: string, signal: AbortSignal, recoverInteraction: () => Promise<void>): Promise<QueuedOutcome | null> {
  const backend = getBackendStorageScope()
  const binding = appStore.getState().managedHistoryBindings[sessionId]
  const current = () => !signal.aborted && getBackendStorageScope() === backend
    && appStore.getState().managedHistoryBindings[sessionId] === binding
  const messages = (state: ReturnType<typeof appStore.getState>) => state.chats.find((chat) => chat.id === sessionId)?.messages
  const present = (value: ReturnType<typeof messages>) => value !== undefined && hasSubmittedReply(value, messageId)
  if (!current()) return Promise.resolve(null)
  if (present(messages(appStore.getState()))) return Promise.resolve({ kind: "completed" })

  const readCursor = async () => {
    if (!current() || binding && binding.status !== "active") return null
    // An input can still be in the inbox. A missing cursor cannot establish
    // its outcome, including when the previous run has already ended.
    const history = binding
      ? (await (await import("@services/supervisorScope/managedSessions")).readBoundHistoryRefreshingMetadata(
          binding.selection, current, { sinceMessageId: messageId, requireCursor: true, signal })).history
      : await agentClient.getHistory(sessionId, { requireCursor: messageId }, signal)
    if (!current() || history.session_id !== sessionId || history.cursor_found === false
        || history.is_delta !== true || history.truncated !== false) return null
    return {
      answered: hasFinalAnswerBeforeNextInput(mapHistoryMessagesToUi(sessionId, history.messages), 0),
      latestInput: !history.messages.some((message) => message.role === "user"),
    }
  }

  const readOutcome = async (): Promise<QueuedOutcome | null> => {
    const before = await readCursor()
    if (before?.answered) return { kind: "completed" }
    if (!before?.latestInput || !current()) return null
    const { session } = await agentClient.getSession(sessionId)
    if (!current() || session.id !== sessionId || session.is_running !== false
        || session.activity !== "terminal" || session.has_pending_question
        || binding && session.created_at !== binding.selection.target.created_at) return null
    const status = session.last_run_status
    if (status !== "cancelled" && status !== "error" && status !== "failed" && status !== "timeout") return null

    // Recheck after reading the terminal status so a successor's failure
    // cannot settle this input. Keep the history read on the same binding.
    const after = await readCursor()
    if (after?.answered) return { kind: "completed" }
    return after?.latestInput ? { kind: status === "cancelled" ? "cancelled" : "failed", session } : null
  }

  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout>
    let done = false
    const finish = (outcome: QueuedOutcome | null) => {
      if (done) return
      done = true
      clearTimeout(timer)
      unsubscribe()
      signal.removeEventListener("abort", abort)
      resolve(outcome)
    }
    const abort = () => finish(null)
    const unsubscribe = appStore.subscribe(messages, (value) => {
      if (current() && present(value)) finish({ kind: "completed" })
    })
    signal.addEventListener("abort", abort, { once: true })
    let delay = 5_000
    const recover = async () => {
      try {
        const [outcome] = await Promise.all([readOutcome(), recoverInteraction()])
        if (outcome && !done && current()) {
          if (outcome.kind === "completed") {
            // Publish the actual reply when the account feed missed it.
            await appStore.getState().loadChatHistory(sessionId, { mode: "monotonic", throwOnError: true, signal })
          }
          if (current()) finish(outcome)
        }
      } catch { /* The feed or a later read can still resolve this input. */ }
      if (done) return
      if (!current()) { finish(null); return }
      delay = Math.min(delay * 2, 30_000)
      timer = setTimeout(recover, delay)
    }
    timer = setTimeout(recover, delay)
  })
}
