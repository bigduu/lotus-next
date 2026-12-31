import { markdownText } from "../lotus-kit"
import type { TranscriptRow } from "./messageProjection"
import { sideChatQuote, type SideChatQuote } from "../../src/services/chat/sideChatProtocol"

// Duplicate ids and live rows do not identify a committed source. Preserve
// the selected occurrence and text when more pages are loaded or refreshed.
export type SideReference = SideChatQuote & {
  index: number
  original: string
  role: TranscriptRow["role"]
  clipped: boolean
}

export function sideOccurrence(row: TranscriptRow, ids?: readonly string[]) {
  return !!row.id && row.historyIndex !== undefined && (row.role === "user" || row.role === "assistant") &&
    !!ids && ids.indexOf(row.id) >= 0 && ids.indexOf(row.id) === ids.lastIndexOf(row.id)
}

export function isReferenceRow(saved: SideReference, row: TranscriptRow) {
  return row.id === saved.message_id && row.historyIndex === saved.index &&
    row.role === saved.role && row.content === saved.original
}

export function sideReference(row: TranscriptRow, ids?: readonly string[], selection?: string): SideReference | undefined {
  if (!sideOccurrence(row, ids) || row.historyIndex === undefined) return
  const text = (selection ?? row.content).trim()
  if (!text || (!row.content.includes(text) && (row.role !== "assistant" ||
    !markdownText(row.content, true).includes(text)))) return
  const quote = sideChatQuote(row.id, text)
  return { ...quote, index: row.historyIndex, role: row.role, original: row.content, clipped: text !== quote.text }
}

export function matchesReference(a: SideReference | undefined, b: SideReference | undefined) {
  return a?.index === b?.index && a?.message_id === b?.message_id && a?.text === b?.text && a?.role === b?.role && a?.original === b?.original
}
