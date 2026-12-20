import { messageOccurrenceKey, type Message } from "@shared/types/chatMessages"
import { createContext } from "solid-js"

export type ComparisonView = {
  chart: boolean
  selected: number
  sort: { index: number; descending: boolean }
}

type Transcript = {
  currentSessionId?: string | null
  messages: readonly Message[]
}

/** One viewport, one handoff from the streaming row to its replacement in history.
 * Require the same preceding message and unchanged fence. Never restore by content alone.
 */
export function createComparisonHandoff(transcript: () => Transcript) {
  const pending = new Map<string, ComparisonView>()
  return (messageId: string, streaming: boolean, line: number, source: string) => {
    if (!streaming && pending.size === 0) return
    const { currentSessionId, messages } = transcript()
    if (!currentSessionId) return
    const index = streaming ? messages.length : messages.findLastIndex(message => messageOccurrenceKey(message) === messageId)
    const previous = messages[index - 1]
    if (!previous) return
    const key = JSON.stringify([currentSessionId, messageOccurrenceKey(previous), line, source])
    if (streaming) return {
      save(view: ComparisonView) {
        pending.set(key, view)
        if (pending.size > 8) pending.delete(pending.keys().next().value!)
      },
    }
    const initial = pending.get(key)
    pending.delete(key)
    return { initial }
  }
}

export const ComparisonHandoff = createContext<ReturnType<typeof createComparisonHandoff> | null>(null)
