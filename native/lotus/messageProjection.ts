// The native reader only consumes Bamboo's message projection. Keep tool and
// reasoning events out of the transcript, even on mixed-version servers.
interface Message {
  id: string
  content: string
  created_at: string
}
export interface TranscriptRow extends Message {
  role: "user" | "assistant"
}
interface History {
  messages: TranscriptRow[]
  truncated: boolean
}
type Terminal = "cancelled" | "complete" | "error"
export type MessageChannelEvent =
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
  return { messages: value.messages, truncated: value.truncated }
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
      messages: v.messages,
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
  return { ...state, history: page.messages, replay: current ? [] : state.replay, needsReconcile: !current }
}
const bytes = new TextEncoder()
const lengths = new WeakMap<Message, number>()
export function applyMessageChannelEvent(s: MessageTranscriptState, e: MessageChannelEvent): MessageTranscriptState {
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
  const rows = new Map(s.history.map((m) => [m.id, m]))
  for (const m of [...s.replay, ...s.live]) {
    const old = rows.get(m.id)
    if (!old || (old.role === "assistant" && m.content.startsWith(old.content)))
      rows.set(m.id, { ...m, role: "assistant" })
  }
  return [...rows.values()]
}
