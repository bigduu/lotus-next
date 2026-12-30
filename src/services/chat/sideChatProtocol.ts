export const SIDE_CHAT_FEATURE = "session_side_chat"
export const SIDE_CHAT_MAX_QUESTION_BYTES = 4096

export type SideChatQuote = { message_id: string; text: string }
export type SideChatTurn = {
  id: string
  previous_turn_id?: string | null
  retry?: boolean
  message: string
  quote: SideChatQuote | null
  status: "running" | "completed" | "stopped" | "failed" | "interrupted"
  answer: string
}
export type SideChatSnapshot = {
  id: string
  model: { provider: string; model: string }
  turns: SideChatTurn[]
  preview: string
}

export type SideChatSource = { source_generation: string; side_chat: SideChatSnapshot | null }

export type SideChatTurnRequest = {
  id: string
  source_generation: string
  expected_chat_id: string | null
  previous_turn_id: string | null
  message?: string
  quote?: SideChatQuote
}

const encoder = new TextEncoder()

export const sideChatQuestionFits = (text: string): boolean => encoder.encode(text).length <= SIDE_CHAT_MAX_QUESTION_BYTES
