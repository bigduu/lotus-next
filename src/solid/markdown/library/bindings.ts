import { createContext } from "solid-js"
import type { Message } from "@shared/types/chatMessages"

/** Injected only at the transcript row. A saved answer cannot select another answer's results. */
export interface ReplyEvidence {
  sources: Message[][]
  workspace?: string
  totalTokens?: number
  durationMs?: number
}
export const ReplySource = createContext<(() => ReplyEvidence) | null>(null)

/** A separate explicit binding for the currently streaming command output. */
export const LiveSource = createContext<(() => {
  sources: Message[][]
  runningCallIds: (ReadonlySet<string> | undefined)[]
  onStop?: () => void
}) | null>(null)
