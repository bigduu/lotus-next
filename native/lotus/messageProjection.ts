import type { RuntimeNoticeInfo } from "../../src/lib/chat/runtimeNotices"
import type { Activity } from "./ChatActivity"
interface Message {
  id: string
  content: string
  created_at: string
}
export interface ToolActivity {
  id: string
  name: string
  arguments?: string
  hidden?: boolean
  result?: string
  resultTruncated?: boolean
  failed?: boolean
  images?: string[]
}
export interface TranscriptRow extends Message {
  role: "user" | "assistant"
  delivered?: boolean
  submittedByUser?: boolean
  isError?: boolean
  runtimeNotice?: RuntimeNoticeInfo
  totalTokens?: number
  historyIndex?: number
  images?: string[]
  reasoning?: string
  reasoningRef?: string
  tools?: ToolActivity[]
}
export interface Goal {
  config?: Record<string, unknown>
  objective: string
  status: string
  enabled: boolean
  continuations: number
  createdAt?: string
  updatedAt?: string
  last?: string
}
export interface HistoryWindow {
  start: number
  ids: string[]
  before: string | null
}
export interface History {
  window?: HistoryWindow
  goal?: Goal
  messages: TranscriptRow[]
  truncated: boolean
}
type Terminal = "cancelled" | "complete" | "error"
export type MessageChannelEvent =
  | { type: "activity"; activity: Activity }
  | { type: "snapshot"; messages: Message[]; version: number; terminal?: Terminal; history_committed: boolean }
  | { type: "started"; version: number; message_id: string; created_at: string }
  | { type: "delta"; version: number; message_id: string; created_at: string; content: string; offset: number }
  | { type: "discarded"; version: number; message_id: string }
export type MessageChannelControl =
  | { type: "terminal"; reason: Terminal }
  | { type: "gap"; skipped: number }
  | { type: "history_committed"; version: number }
export interface ServerFrame {
  ch?: string
  seq?: number
  type?: string
  event?: unknown
  control?: { type?: string }
}
export const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v)
const count = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0
const terminal = (t: unknown): t is Terminal => t === "complete" || t === "cancelled" || t === "error"
const message = (v: unknown): v is Message =>
  isRecord(v) &&
  typeof v.id === "string" &&
  v.id !== "" &&
  typeof v.content === "string" &&
  typeof v.created_at === "string"

export function parseMessageHistory(sid: string, value: unknown): History {
  if (
    !isRecord(value) ||
    value.session_id !== sid ||
    value.projection !== "messages" ||
    value.is_delta !== false ||
    !count(value.total_message_count) ||
    !Array.isArray(value.messages) ||
    typeof value.truncated !== "boolean" ||
    !value.messages.every((m) => isRecord(m) && (m.role === "user" || m.role === "assistant") && message(m)) ||
    new Set(value.messages.map((m) => m.id)).size !== value.messages.length
  ) {
    throw new Error("无法核对会话历史")
  }
  return {
    messages: value.messages.map(({ id, role, created_at, content }) => ({ id, role, created_at, content })),
    truncated: value.truncated,
  }
}

export function messageEventFromFrame(frame: ServerFrame): MessageChannelEvent | null {
  const v = frame.event
  if (!count(frame.seq) || !frame.seq || frame.control !== undefined || !isRecord(v) || !count(v.version)) return null
  const version = v.version
  if (v.type === "snapshot") {
    if (
      !Array.isArray(v.messages) ||
      !v.messages.every(message) ||
      typeof v.history_committed !== "boolean" ||
      (v.terminal !== undefined && !terminal(v.terminal))
    )
      return null
    return {
      type: "snapshot",
      version,
      messages: v.messages.map(({ id, created_at, content }) => ({ id, created_at, content })),
      terminal: v.terminal,
      history_committed: v.history_committed,
    }
  }
  if (typeof v.message_id !== "string" || !v.message_id) return null
  const message_id = v.message_id
  if (v.type === "discarded") return { type: v.type, version, message_id }
  if (typeof v.created_at !== "string") return null
  if (v.type === "started") return { type: v.type, version, message_id, created_at: v.created_at }
  if (v.type === "delta" && typeof v.content === "string" && count(v.offset)) {
    return { type: v.type, version, message_id, created_at: v.created_at, offset: v.offset, content: v.content }
  }
  return null
}
export function messageControlFromFrame(frame: ServerFrame): MessageChannelControl | null {
  const v: unknown = frame.control
  if (!count(frame.seq) || !frame.seq || frame.event !== undefined || !isRecord(v)) return null
  if (v.type === "terminal" && terminal(v.reason)) return { type: v.type, reason: v.reason }
  if (v.type === "gap" && count(v.skipped)) return { type: v.type, skipped: v.skipped }
  if (v.type === "history_committed" && count(v.version)) return { type: v.type, version: v.version }
  return null
}
export interface MessageTranscriptState {
  activity?: Activity
  window?: HistoryWindow
  goal?: Goal
  history: TranscriptRow[]
  live: Message[]
  replay: Message[]
  liveVersion: number | null
  terminal: Terminal | null
  reconcileRevision: number
  needsReconcile: boolean
}
export const emptyMessageTranscript = (): MessageTranscriptState => ({
  history: [],
  live: [],
  replay: [],
  liveVersion: null,
  terminal: null,
  reconcileRevision: 0,
  needsReconcile: false,
})
export function applyMessageHistory(
  state: MessageTranscriptState,
  page: History,
  revision: number,
): MessageTranscriptState {
  const current = revision === state.reconcileRevision
  let history = page.messages,
    window = page.window
  const previous = state.window
  if (previous && window && previous.start < window.start) {
    const offset = window.start - previous.start
    // Keep an expanded prefix only if the overlapping absolute positions agree.
    const shared = Math.min(previous.ids.length - offset, window.ids.length)
    if (shared > 0 && window.ids.slice(0, shared).every((id, i) => id === previous.ids[offset + i])) {
      history = [
        ...state.history.filter((r) => r.historyIndex !== undefined && r.historyIndex < window!.start),
        ...history,
      ]
      window = { ...previous, ids: [...previous.ids.slice(0, offset), ...window.ids] }
    }
  }
  return { ...state, history, window, goal: page.goal, replay: current ? [] : state.replay, needsReconcile: !current }
}

function previousWindow(newer: HistoryWindow | undefined, page: History, cursor: string) {
  const previous = page.window
  if (
    !newer ||
    !previous ||
    newer.before !== cursor ||
    !previous.ids.length ||
    previous.before === cursor ||
    previous.start + previous.ids.length !== newer.start
  )
    throw Error("历史已变化，请刷新后重新加载")
  return previous
}

// A lookup can span several pages. Publishing each intermediate prefix causes
// AppKit to scroll while laying out the new rows, cancelling the lookup itself.
// Validate each boundary before requesting the next page and publish once.
export async function readHistoryPrefix(
  newest: HistoryWindow,
  read: (cursor: string) => Promise<History>,
  more?: (window: HistoryWindow) => boolean,
): Promise<History> {
  let edge = newest
  const pages: History[] = []
  const seen = new Set<string>()
  while (edge.before) {
    const cursor = edge.before
    seen.add(cursor)
    const page = await read(cursor)
    edge = previousWindow(edge, page, cursor)
    if (edge.before && seen.has(edge.before)) throw Error("历史已变化，请刷新后重新加载")
    pages.push(page)
    if (!more?.(edge)) break
  }
  if (!pages.length) throw Error("历史已变化，请刷新后重新加载")
  if (pages.length === 1) return pages[0]
  pages.reverse()
  return {
    truncated: !!edge.before,
    window: { ...edge, ids: pages.flatMap(page => page.window!.ids) },
    messages: pages.flatMap(page => page.messages),
  }
}

export function prependHistory(state: MessageTranscriptState, page: History, cursor: string): MessageTranscriptState {
  const previous = previousWindow(state.window, page, cursor)
  return {
    ...state,
    window: { ...previous, ids: [...previous.ids, ...state.window!.ids] },
    history: [...page.messages, ...state.history],
  }
}
const bytes = new TextEncoder()
const lengths = new WeakMap<Message, number>()
export function applyMessageChannelEvent(s: MessageTranscriptState, e: MessageChannelEvent): MessageTranscriptState {
  if (e.type === "activity") return { ...s, activity: e.activity }
  if (e.type === "snapshot") {
    const next = { ...s, liveVersion: e.version, terminal: e.terminal ?? null }
    if (e.history_committed) return applyMessageChannelControl(next, { type: "history_committed", version: e.version })
    return { ...next, live: e.messages }
  }
  if (s.liveVersion !== null && e.version <= s.liveVersion) return s
  const next = { ...s, liveVersion: e.version }
  const id = e.message_id
  if (e.type === "discarded") {
    return {
      ...next,
      history: s.history.filter((m) => m.id !== id),
      replay: s.replay.filter((m) => m.id !== id),
      live: s.live.filter((m) => m.id !== id),
    }
  }
  const current = s.live.find((m) => m.id === id)
  if (e.type === "started" && current) return next
  const row = { id, content: current?.content ?? "", created_at: current?.created_at ?? e.created_at }
  // Offsets are UTF-8 byte counts. Never append across a gap or duplicate replay.
  if (e.type === "delta") {
    const offset = current ? (lengths.get(current) ?? bytes.encode(current.content).length) : 0
    if (offset !== e.offset) return { ...next, needsReconcile: true }
    row.content += e.content
    lengths.set(row, offset + bytes.encode(e.content).length)
  }
  return {
    ...next,
    terminal: null,
    needsReconcile: false,
    live: current ? s.live.map((m) => (m.id === id ? row : m)) : [...s.live, row],
  }
}
export function applyMessageChannelControl(
  s: MessageTranscriptState,
  c: MessageChannelControl,
): MessageTranscriptState {
  if (c.type === "terminal") return { ...s, terminal: c.reason }
  if (c.type === "gap") return { ...s, needsReconcile: true }
  // Keep the visible answer until a post-commit history read replaces it.
  return {
    ...s,
    replay: [...s.replay, ...s.live],
    live: [],
    liveVersion: Math.max(s.liveVersion ?? 0, c.version),
    reconcileRevision: s.reconcileRevision + 1,
  }
}
export function messageTranscriptToUi(s: MessageTranscriptState) {
  if (!s.replay.length && !s.live.length) return s.history
  const rows = s.history.slice()
  // Older records can reuse the same ID. Only overlay the most recent occurrence.
  const indices = new Map(rows.map((m, index) => [m.id, index]))
  for (const message of [...s.replay, ...s.live]) {
    const index = indices.get(message.id)
    if (index === undefined) {
      indices.set(message.id, rows.length)
      rows.push({ ...message, role: "assistant" })
    } else {
      const old = rows[index]
      if (old.role === "assistant" && message.content.startsWith(old.content))
        rows[index] = { ...old, content: message.content }
    }
  }
  return rows
}
