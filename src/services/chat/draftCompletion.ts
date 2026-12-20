import type { ChatItem, Message } from "@shared/types/chat"
import { apiClient } from "@services/api"

const MAX_DRAFT_CHARS = 1600
const MAX_SESSIONS = 16

export type RequestDraftCompletion = (draft: string, signal: AbortSignal) => Promise<string | null>

// A view owns its debounce timer. The draft owns the request and its outcome,
// including an empty result or an explicit dismissal.
export function createDraftCompletion(request: RequestDraftCompletion) {
  let current: { draft: string; result: Promise<string | null>; controller?: AbortController } | undefined
  function clear() {
    current?.controller?.abort()
    current = undefined
  }

  function select(draft: string) {
    if (current && current.draft !== draft) clear()
    return current?.result
  }

  return {
    clear,
    select,
    predict(draft: string) {
      const existing = select(draft)
      if (existing) return existing
      const controller = new AbortController()
      const result = request(draft, controller.signal).then(
        suffix => controller.signal.aborted ? null : suffix, () => null,
      )
      current = { draft, result, controller }
      return result
    },
    dismiss(draft: string) {
      clear()
      current = { draft, result: Promise.resolve(null) }
    },
  }
}

export type DraftCompletion = ReturnType<typeof createDraftCompletion>

function recentDialogue(messages: readonly Message[]) {
  const turns: Array<{ id: string; role: "user" | "assistant"; text: string; compressed: boolean }> = []
  for (let i = messages.length - 1; i >= 0 && turns.length < 2; i--) {
    const message = messages[i]
    if (message.isError || message.isAuthError) continue
    if (message.role !== "user" && !(message.role === "assistant" && message.type === "text"
      && message.phase !== "commentary" && message.content.trim())) continue
    const text = "content" in message ? message.content : message.displayText
    turns.push({ id: message.id, role: message.role, text: text.slice(-4096), compressed: !!message.isCompressed })
  }
  return turns
}

const scripts = [
  /\p{Script=Latin}/u, /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u,
  /\p{Script=Hangul}/u, /\p{Script=Cyrillic}/u, /\p{Script=Arabic}/u,
]

// Mixed-language drafts, single identifiers and punctuation are inconclusive.
function writingSystem(text: string) {
  if (/^[\w./@+-]+$/u.test(text.trim())) return undefined
  const letters = Array.from(text).filter(char => /\p{L}/u.test(char))
  return letters.length < 2 ? undefined : scripts.find(pattern => letters.every(char => pattern.test(char)))
}

function validateSuffix(value: unknown, draft: string, turns: ReturnType<typeof recentDialogue>) {
  if (typeof value !== "string" || /[\p{Cc}\u2028\u2029]/u.test(value)) return null
  const suffix = value.trimEnd()
  const text = suffix.trimStart()
  if (!text || Array.from(suffix).length > 320 || (!draft && text.startsWith("/"))) return null
  if ((draft && text.startsWith(draft.trim())) || turns.some(turn => turn.text.trim() === text)) return null

  // Do not introduce a specific link or issue that wasn't in the local context.
  const references = (s: string) => s.match(/https?:\/\/[^\s<>()，。！？]+|#\d+\b/gu)?.map(ref => ref.replace(/[.,!?:;]+$/, ""))
  for (const ref of references(text) ?? []) {
    if (!references(draft)?.includes(ref) && !turns.some(turn => references(turn.text)?.includes(ref))) return null
  }
  const reference = draft || turns.find(turn => turn.role === "user")?.text || turns[0]?.text || ""
  const source = writingSystem(reference)
  const target = writingSystem(text)
  if (source && target && source !== target) return null
  return suffix
}

function completionFor(sessionId: string | null, turns: ReturnType<typeof recentDialogue>) {
  const assistantId = turns[0]?.role === "assistant" ? turns[0].id : undefined
  return createDraftCompletion(async (draft, signal) => {
    const trimmed = draft.trim()
    if (draft === "" ? !assistantId
      : trimmed.startsWith("/") || Array.from(trimmed).length < 2 || Array.from(draft).length > MAX_DRAFT_CHARS) return null

    const response = await apiClient.postOnce<{ suffix?: unknown }>("chat/draft-completion", {
      draft,
      session_id: sessionId ?? undefined,
      expected_assistant_message_id: draft === "" ? assistantId : undefined,
    }, { signal, logicalTimeoutMs: 7500 })
    return validateSuffix(response?.suffix, draft, turns)
  })
}

/** Keep at most one prediction per recent session, only while this composer is mounted. */
export function createDraftCompletions() {
  const sessions = new Map<string | null, { context: string; completion: DraftCompletion }>()
  function discard(id: string | null) {
    sessions.get(id)?.completion.clear()
    sessions.delete(id)
  }
  return {
    discard,
    forSession(sessionId: string | null, scope: string, messages: readonly Message[], session?: ChatItem | null) {
      const previous = sessions.get(sessionId)
      sessions.delete(sessionId)
      const turns = sessionId ? recentDialogue(messages) : []
      // Deleting an earlier turn or compacting history can change the provider
      // input without changing either of the visible dialogue turns.
      const cursor = session?.config.syncCursor
      const count = session?.historyWindow ? cursor?.messageCount ?? messages.length : messages.length
      const context = JSON.stringify([scope, count, cursor?.lastMessageId, session?.config.compressionEvents?.at(-1), turns])
      if (previous?.context === context) {
        sessions.set(sessionId, previous)
        return previous.completion
      }
      previous?.completion.clear()
      if (sessions.size >= MAX_SESSIONS) discard(sessions.keys().next().value!)
      const completion = completionFor(sessionId, turns)
      sessions.set(sessionId, { context, completion })
      return completion
    },
    clear() {
      for (const entry of sessions.values()) entry.completion.clear()
      sessions.clear()
    },
  }
}
