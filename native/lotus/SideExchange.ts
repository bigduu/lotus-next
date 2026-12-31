import type { SideChatTurn, SideChatSource, SideChatTurnRequest } from "../../src/services/chat/sideChatProtocol"
import type { SideReference } from "./SideReference"
import { requireRecord } from "./WorkbenchParts"

export function verifySource(s: SideChatSource) {
  const chat = s?.side_chat
  const ids = new Set<string>()
  requireRecord(
    typeof s?.source_generation === "string" && !!s.source_generation &&
      (chat === null || (typeof chat?.id === "string" && !!chat.id &&
        Array.isArray(chat.turns) && chat.turns.every(t => {
          if (!t || typeof t.id !== "string" || !t.id || ids.has(t.id)) return false
          ids.add(t.id)
          return typeof t.message === "string" && typeof t.answer === "string" && typeof t.status === "string" &&
            (t.quote == null || (typeof t.quote.text === "string" && typeof t.quote.message_id === "string"))
        }))),
  )
  return s
}

export function unchanged(a: SideChatTurn, b: SideChatTurn | undefined) {
  return b && a.status === b.status && a.message === b.message && a.answer === b.answer &&
    a.quote?.message_id === b.quote?.message_id && a.quote?.text === b.quote?.text
}

export type SideIntent = {
  signature: string
  request: SideChatTurnRequest
  quote?: SideReference
  retry?: SideChatTurn
}

// An explicit retry addresses the failed tail. Sending its question again
// would create a second turn and could consume an unrelated input draft.
export function sideRequest(s: SideChatSource, question: string, quote?: SideReference, retry?: SideChatTurn) {
  return {
    source_generation: s.source_generation,
    expected_chat_id: s.side_chat?.id ?? null,
    previous_turn_id: s.side_chat?.turns.at(-1)?.id ?? null,
    message: retry ? undefined : question,
    quote: !retry && quote ? { message_id: quote.message_id, text: quote.text } : undefined,
  }
}

export function matchesReceipt(turn: SideChatTurn, sent: SideIntent) {
  const quote = sent.retry ? sent.retry.quote : sent.quote
  return turn.id === sent.request.id &&
    (turn.previous_turn_id === undefined || turn.previous_turn_id === sent.request.previous_turn_id) &&
    (turn.retry === undefined || turn.retry === !!sent.retry) &&
    turn.message === (sent.retry?.message ?? sent.request.message) &&
    turn.quote?.message_id === quote?.message_id && turn.quote?.text === quote?.text
}

export function canRetry(turn: SideChatTurn | undefined) {
  return turn?.status === "failed" || turn?.status === "stopped" || turn?.status === "interrupted"
}
