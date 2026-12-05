import { agentClient, type ChatResponse } from "@services/chat/AgentService"
import { mapHistoryMessagesToUi } from "@shared/store/appStore/slices/chatSessionSlice/messageMapping"
import { appStore } from "@shared/store/appStore/state"
import type { ChatItem } from "@shared/types/chatMessages"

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
    if (message.role === "assistant" && message.type === "text" && message.phase !== "commentary" && message.content.trim()) return true
  }
  return false
}

// The cursor can be absent until the background owner admits this message to its transcript.
// A required cursor cannot fall back to a cold session snapshot.
async function readCursorReply(sessionId: string, messageId: string, signal: AbortSignal): Promise<boolean> {
  const binding = appStore.getState().managedHistoryBindings[sessionId]
  if (binding && binding.status !== "active") return false
  const current = () => !signal.aborted && appStore.getState().managedHistoryBindings[sessionId] === binding
  const history = binding
    ? (await (await import("@services/supervisorScope/managedSessions")).readBoundHistoryRefreshingMetadata(
        binding.selection, current, { sinceMessageId: messageId, requireCursor: true, signal })).history
    : await agentClient.getHistory(sessionId, { requireCursor: messageId }, signal)
  if (!current() || history.session_id !== sessionId || history.cursor_found === false || history.is_delta !== true || history.truncated !== false) return false
  return hasFinalAnswerBeforeNextInput(mapHistoryMessagesToUi(sessionId, history.messages), 0)
}

/** The account feed normally supplies the answer. Recover a missed update while this pane still owns the receipt. */
export function waitForQueuedReply(sessionId: string, messageId: string, signal: AbortSignal, recoverInteraction: () => Promise<void>): Promise<boolean> {
  const messages = (state: ReturnType<typeof appStore.getState>) => state.chats.find((chat) => chat.id === sessionId)?.messages
  const present = (current: ReturnType<typeof messages>) => current !== undefined && hasSubmittedReply(current, messageId)
  if (signal.aborted) return Promise.resolve(false)
  if (present(messages(appStore.getState()))) return Promise.resolve(true)
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout>
    let done = false
    const finish = (found: boolean) => {
      if (done) return
      done = true
      clearTimeout(timer)
      unsubscribe()
      signal.removeEventListener("abort", abort)
      resolve(found)
    }
    const abort = () => finish(false)
    const unsubscribe = appStore.subscribe(messages, (current) => { if (present(current)) finish(true) })
    signal.addEventListener("abort", abort, { once: true })
    let delay = 5_000
    const recover = async () => {
      try {
        const [found] = await Promise.all([readCursorReply(sessionId, messageId, signal), recoverInteraction()])
        if (found && !done) {
          // A missed feed update needs one normal hydration to publish the actual reply.
          await appStore.getState().loadChatHistory(sessionId, { mode: "monotonic", throwOnError: true, signal })
          finish(true)
        }
      }
      catch { /* The feed or a later read can still deliver this input's reply. */ }
      if (done) return
      delay = Math.min(delay * 2, 30_000)
      timer = setTimeout(recover, delay)
    }
    timer = setTimeout(recover, delay)
  })
}
