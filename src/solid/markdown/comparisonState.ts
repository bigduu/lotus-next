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

export type ComposedValues = Readonly<Record<string, number>>
export type ComposedTransfer = { initial?: ComposedValues; save?(values: ComposedValues): void }

type Views = { jsx: string; comparison: ComparisonView; composed: ComposedValues }
type Pending = { scope: string; source: string; receiver?: string; views: Partial<Views> }

/** One viewport, one handoff from the streaming row to its replacement in history.
 * Require the same preceding message and unchanged fence. Never restore by content alone.
 */
export function createComparisonHandoff(transcript: () => Transcript) {
  const pending = new Map<string, Pending>()
  const scopeFor = (messageId: string, streaming = false) => {
    if (!streaming && pending.size === 0) return
    const { currentSessionId, messages } = transcript()
    if (!currentSessionId) return
    const index = streaming ? messages.length : messages.findLastIndex(message => messageOccurrenceKey(message) === messageId)
    const previous = messages[index - 1]
    if (!previous) return
    const scope = JSON.stringify([currentSessionId, messageOccurrenceKey(previous)])
    // The first saved row owns all of its fences, including those mounted later.
    if (!streaming) for (const entry of pending.values()) {
      if (entry.scope === scope) entry.receiver ??= messageId
    }
    return scope
  }

  function channel<K extends keyof Views>(kind: K) {
    return (messageId: string, streaming: boolean, line: number, source: string) => {
      const scope = scopeFor(messageId, streaming)
      if (!scope) return
      const key = scope + ":" + line
      const entry = pending.get(key)
      if (streaming) {
        if (entry && (entry.receiver || entry.source !== source)) pending.delete(key)
        return {
          save(view: Views[K]) {
            const views: Partial<Views> = {}
            views[kind] = view
            pending.set(key, { scope, source, views })
            if (pending.size > 8) pending.delete(pending.keys().next().value!)
          },
        }
      }
      if (entry?.receiver !== messageId) return
      pending.delete(key)
      return { initial: entry.source === source ? entry.views[kind] : undefined }
    }
  }

  return Object.assign(channel("comparison"), {
    claim: (messageId: string) => scopeFor(messageId),
    sessionId: () => transcript().currentSessionId,
    jsx: channel("jsx"),
    composed: channel("composed"),
  })
}

export const ComparisonHandoff = createContext<ReturnType<typeof createComparisonHandoff> | null>(null)
