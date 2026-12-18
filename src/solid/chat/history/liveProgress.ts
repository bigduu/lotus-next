import type { AssistantTextMessage, Message } from "@shared/types/chat"
import type { LiveSegment } from "../createChat"

export function indexCommittedProgress(messages: readonly Message[]) {
  const textByToolCallId = new Map<string, AssistantTextMessage>()
  const completedToolCallIds = new Set<string>()
  for (const [index, message] of messages.entries()) {
    if (message.role !== "assistant") continue
    if (message.type === "tool_result") completedToolCallIds.add(message.toolCallId)
    if (message.type !== "tool_call") continue

    // History maps a single Bamboo assistant message to adjacent text and tool rows.
    const text = messages[index - 1]
    if (text?.role !== "assistant" || text.type !== "text" || text.metadata?.backendMessageId !== message.id) continue
    for (const call of message.toolCalls) textByToolCallId.set(call.toolCallId, text)
  }
  return { textByToolCallId, completedToolCallIds }
}

const normalizeText = (text: string | null | undefined) => (text ?? "").replace(/\r\n?/g, "\n").trim()

export function projectUncommittedProgress(
  segments: LiveSegment[],
  committed: ReturnType<typeof indexCommittedProgress>,
): LiveSegment[] {
  let changed = false
  const remaining = segments.flatMap<LiveSegment>((segment, index) => {
    if (segment.kind === "text") {
      // A ToolStart freezes its preceding text and reasoning. The matching
      // call ties that occurrence to history even when subsequent text repeats.
      const following = segments[index + 1]
      const firstCall = following?.kind === "tools" ? following.calls[0] : undefined
      const saved = firstCall && committed.textByToolCallId.get(firstCall.toolCallId)
      if (saved && normalizeText(saved.content) === normalizeText(segment.text)
          && (saved.deferredReasoning || normalizeText(saved.metadata?.reasoning) === normalizeText(segment.reasoning))) {
        changed = true
        return []
      }
    }
    if (segment.kind !== "tools") return [segment]
    const calls = segment.calls.filter((call) => !committed.completedToolCallIds.has(call.toolCallId))
    if (calls.length === segment.calls.length) return [segment]
    changed = true
    return calls.length ? [{ ...segment, calls }] : []
  })
  return changed ? remaining : segments
}
