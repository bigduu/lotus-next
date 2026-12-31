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
export function sideChatQuote(messageId: string, text: string): SideChatQuote {
  const selected = text.trim()
  if (encoder.encode(selected).length <= SIDE_CHAT_MAX_QUESTION_BYTES) return { message_id: messageId, text: selected }
  let bytes = 0
  let length = 0
  for (const character of selected) {
    bytes += encoder.encode(character).length
    if (bytes > SIDE_CHAT_MAX_QUESTION_BYTES) break
    length += character.length
  }
  return { message_id: messageId, text: selected.slice(0, length) }
}

// Preserve the user's text verbatim and prefix every line of the answer.
// Treat carriage returns from other platforms as line breaks as well.
export function appendSideAnswer(draft: string, answer: string) {
  const quote = answer.split(/\r\n?|\n/).map(line => "> " + line).join("\n")
  return draft ? draft + "\n\n" + quote : quote
}
