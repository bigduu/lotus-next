import type { SideChatTurn, SideChatSource, SideChatTurnRequest, SideChatQuote } from "../../src/services/chat/sideChatProtocol"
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

export type SideIntent = {
  signature: string
  request: SideChatTurnRequest
  quote?: SideChatQuote
}

export function sideRequest(s: SideChatSource, question: string, quote?: SideChatQuote) {
  return {
    source_generation: s.source_generation,
    expected_chat_id: s.side_chat?.id ?? null,
    previous_turn_id: s.side_chat?.turns.at(-1)?.id ?? null,
    message: question,
    quote,
  }
}

export function matchesReceipt(turn: SideChatTurn, sent: SideIntent) {
  const quote = sent.quote
  return turn.id === sent.request.id &&
    (turn.previous_turn_id === undefined || turn.previous_turn_id === sent.request.previous_turn_id) &&
    (turn.retry === undefined || turn.retry === false) &&
    turn.message === sent.request.message &&
    turn.quote?.message_id === quote?.message_id && turn.quote?.text === quote?.text
}
