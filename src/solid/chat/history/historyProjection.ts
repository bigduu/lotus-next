import { runtimeNoticeFromMetadata } from "@/lib/chat/runtimeNotices"
import { validBackgroundCommandIdentity } from "@services/chat/backgroundCommand"
import { isCompletedAnswerHandoff } from "@/lib/completedAnswerHandoff"
import { messageOccurrenceKey, type AssistantTextMessage, type Message, type UserMessage } from "@shared/types/chatMessages"

import type { createUiText } from "../../shell/uiText"
import type { LiveSegment } from "../createChat"

type Text = ReturnType<typeof createUiText>

function liveToolMessages(seg: Extract<LiveSegment, { kind: "tools" }>, text: Text): Message[] {
  const out: Message[] = []
  for (const c of seg.calls) {
    out.push({
      id: `live-call-${c.toolCallId}`,
      role: "assistant",
      type: "tool_call",
      toolCalls: [{ toolCallId: c.toolCallId, toolName: c.toolName, parameters: c.args ?? {} }],
      createdAt: "",
    })
    if (c.output || c.images?.length || c.status !== "running") {
      out.push({
        id: `live-res-${c.toolCallId}`,
        role: "assistant",
        type: "tool_result",
        toolCallId: c.toolCallId,
        toolName: c.toolName,
        isError: c.status === "error",
        result: { tool_name: c.toolName, display_preference: "Default", result: c.status === "error" ? c.error || c.output : c.output },
        images: c.images?.map((image, index) => ({
          id: `${c.toolCallId}-image-${index}`,
          base64: image.data,
          type: image.mime_type,
          name: text("tool_image_7b8fcc11", { v0: index + 1 }),
          size: 0,
        })),
        createdAt: "",
      })
    }
  }
  return out
}

export function messageText(m: Message): string {
  if ("content" in m && typeof (m as { content?: unknown }).content === "string") {
    return (m as { content: string }).content
  }
  if ("displayText" in m && typeof (m as { displayText?: unknown }).displayText === "string") {
    return (m as { displayText: string }).displayText
  }
  return ""
}

export function messageRuntimeNotice(m: Message, text = messageText(m)) {
  if (m.role !== "assistant") return null
  return runtimeNoticeFromMetadata("metadata" in m ? m.metadata : undefined, text)
}

function isToolMessage(m: Message): boolean {
  const t = (m as { type?: string }).type
  return t === "tool_call" || t === "tool_result"
}

function messageReasoning(m: Message): string {
  const r = (m as { metadata?: { reasoning?: unknown } }).metadata?.reasoning
  return typeof r === "string" ? r : ""
}

export type ProcessPart =
  | { kind: "reasoning"; text: string; createdAt?: string; deferred?: AssistantTextMessage["deferredReasoning"] }
  | { kind: "tools"; items: Message[]; runningCallIds?: ReadonlySet<string> }
export type ProcessItem = {
  kind: "process"
  key: string
  parts: ProcessPart[]
  active?: boolean
  thinking?: boolean
  status?: string | null
}
/** A finished turn's folded middle: processes and intermediate bodies hide
 *  behind one divider so only the final conclusion stays in reading flow. */
export type TurnCollapseItem = {
  kind: "collapsedTurn"
  key: string
  items: RenderItem[]
  lastIndex: number
  toolCalls: number
  durationMs?: number
  totalTokens?: number
}
export type RenderItem = {
  kind: "msg"
  m: Message
  streaming?: boolean
  totalTokens?: number
  durationMs?: number
  /** Only the recorded answer owns shortcuts to its folded activity. */
  resultSources?: Message[][]
} | ProcessItem
export type DisplayItem = RenderItem | TurnCollapseItem

function appendProcessPart(items: RenderItem[], key: string, part: ProcessPart): ProcessItem {
  const previous = items.at(-1)
  const process = previous?.kind === "process"
    ? previous
    : { kind: "process" as const, key: `activity-${key}`, parts: [] }
  if (process !== previous) items.push(process)
  const lastPart = process.parts.at(-1)
  if (lastPart?.kind === "tools" && part.kind === "tools") {
    lastPart.items.push(...part.items)
    if (part.runningCallIds) lastPart.runningCallIds = new Set([
      ...(lastPart.runningCallIds ?? []), ...part.runningCallIds,
    ])
  } else process.parts.push(part)
  return process
}

// Only visible messages interrupt an activity. Reasoning attached to a body
// belongs to the activity immediately before that body, just as it does live.
export function buildRenderItems(messages: readonly Message[]): RenderItem[] {
  const out: RenderItem[] = []
  for (const m of messages) {
    if (m.role === "system") continue
    if (isToolMessage(m)) {
      appendProcessPart(out, messageOccurrenceKey(m), { kind: "tools", items: [m] })
    } else {
      const reasoning = m.role === "assistant" ? messageReasoning(m) : ""
      const deferred = m.role === "assistant" && m.type === "text" ? m.deferredReasoning : undefined
      if (deferred || reasoning.trim()) appendProcessPart(out, messageOccurrenceKey(m), {
        kind: "reasoning", text: reasoning, createdAt: m.createdAt, ...(deferred ? { deferred } : {}),
      })
      const images = (m as { images?: unknown[] }).images
      if (messageText(m).trim() || images?.length) out.push({ kind: "msg", m })
    }
  }
  return out
}

export function liveInterjectionMessage(
  segment: Extract<LiveSegment, { kind: "interjection" }>,
  queued?: UserMessage,
): UserMessage | undefined {
  const message = segment.message && queued?.images?.length
    ? { ...segment.message, images: queued.images }
    : segment.message ?? queued
  return message && (message.content.trim() || message.images?.length) ? message : undefined
}

export function buildLiveItems(
  segments: readonly LiveSegment[],
  answer: string | null,
  reasoning: string | null,
  active: boolean,
  status: string | null,
  text: Text,
  queued?: ReadonlyMap<string, UserMessage>,
  compacting = false,
): RenderItem[] {
  const out: RenderItem[] = []
  let bodyIndex = 0
  const appendText = (body: string, thought: string | null, streaming = false) => {
    if (thought?.trim()) appendProcessPart(out, `live-${bodyIndex}`, { kind: "reasoning", text: thought })
    if (!body.trim()) return
    out.push({ kind: "msg", streaming, m: {
      id: `live-body-${bodyIndex++}`, role: "assistant", type: "text", content: body, createdAt: "",
    } })
  }
  for (const segment of segments) {
    if (segment.kind === "interjection") {
      const message = liveInterjectionMessage(segment, queued?.get(segment.messageId))
      if (message) out.push({ kind: "msg", m: message })
    } else if (segment.kind === "text") appendText(segment.text, segment.reasoning)
    else if (segment.calls.length) appendProcessPart(out, `live-${bodyIndex}`, {
      kind: "tools", items: liveToolMessages(segment, text),
      runningCallIds: new Set(segment.calls.filter((call) => call.status === "running" && !call.executionFinished).map((call) => call.toolCallId)),
    })
  }
  appendText(answer ?? "", reasoning, active)
  if (active && (!answer?.trim() || status)) {
    const last = out.at(-1)
    // Foreground compaction has its own accessible status in the composer.
    // Keep real activity and streamed text, but do not invent a thinking row.
    if (compacting && !status && last?.kind !== "process") return out
    // Admission displays Thinking without an empty disclosure; real records
    // turn this same stable row into an inspectable process.
    const process: ProcessItem = last?.kind === "process" ? last : {
      kind: "process", key: `activity-live-${bodyIndex}`, parts: [],
    }
    if (process !== last) out.push(process)
    process.active = true
    const running = process.parts.some((part) => part.kind === "tools" && part.runningCallIds?.size)
    process.thinking = !compacting && !answer?.trim() && !running && !status?.trim()
    process.status = status
  }
  return out
}

export function itemTimestamp(item: RenderItem, edge: "first" | "last" = "first"): number | null {
  const timestamps = item.kind === "msg" ? [item.m.createdAt] : item.parts.flatMap((part) =>
    part.kind === "tools" ? part.items.map((message) => message.createdAt) : [part.createdAt],
  )
  const ordered = edge === "first" ? timestamps : [...timestamps].reverse()
  for (const value of ordered) {
    const timestamp = Date.parse(String(value || ""))
    if (Number.isFinite(timestamp)) return timestamp
  }
  return null
}

export function formatElapsedDuration(durationMs: number, text: Text): string | null {
  if (!Number.isFinite(durationMs) || durationMs <= 0) return null
  const totalSeconds = Math.max(1, Math.round(durationMs / 1000))
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  if (hours > 0) return text("h_69c6dc51", { v0: hours, v1: minutes > 0 ? text("m_977a465a", { v0: minutes, v1: "" }) : "" })
  if (minutes > 0) return text("m_977a465a", { v0: minutes, v1: seconds > 0 ? text("s_6366b823", { v0: seconds }) : "" })
  return text("s_6366b823", { v0: seconds })
}

function isFinalAssistantResponse(item: RenderItem | undefined): item is Extract<RenderItem, { kind: "msg" }> {
  if (item?.kind !== "msg" || item.m.role !== "assistant") return false
  if (item.m.type === "text" && item.m.phase === "commentary") return false
  const images = (item.m as { images?: unknown[] }).images
  return Boolean(messageText(item.m).trim() || images?.length)
}

function isRecordedFinal(item: DisplayItem | undefined): item is { kind: "msg"; m: AssistantTextMessage & { phase: "final_answer" } } {
  return item?.kind === "msg" && item.m.role === "assistant" && item.m.type === "text"
    && item.m.phase === "final_answer"
}

function elapsedBetween(start: number | null, end: number | null): number | undefined {
  return start !== null && end !== null && end > start ? end - start : undefined
}

/** Fold a completed turn's middle behind one divider. Runs only for turns whose
 *  final summary is already on the record (a later item exists or the run is not
 *  live), so the streaming loop keeps every intermediate visible as it happens. */
export function buildDisplayItems(
  items: RenderItem[],
  collapseLastTurn: boolean,
): DisplayItem[] {
  const replacements = new Map<number, DisplayItem>()
  const keptNotices = new Map<number, RenderItem[]>()
  let boundary = 0
  let userSentAt: number | null = null
  for (let index = 0; index <= items.length; index += 1) {
    const next = items[index]
    const nextIsUser = next?.kind === "msg" && next.m.role === "user"
    const summary = index - 1
    const conclusion = items[summary]
    // Background wait notices can carry a final phase in persisted history.
    const runtimeNotice = conclusion?.kind === "msg" && messageRuntimeNotice(conclusion.m)
    const recorded = !runtimeNotice && isRecordedFinal(conclusion)
    if (next && !nextIsUser && !recorded) continue

    const startedAt = userSentAt
    if (nextIsUser) userSentAt = itemTimestamp(next)
    else if (recorded) userSentAt = null
    const first = boundary + 1
    boundary = nextIsUser ? index : summary
    // A committed answer closes its own reply even if an internal wake
    // started another reply without adding a visible user message.
    if (runtimeNotice || !isFinalAssistantResponse(conclusion)) continue
    if (!next && !collapseLastTurn && !recorded) continue
    const message = conclusion.m
    const stats = recorded ? conclusion.m.turnStats : undefined
    const finishedAt = stats?.completedAt ? Date.parse(stats.completedAt)
      : isCompletedAnswerHandoff(message) ? null : itemTimestamp(conclusion)
    const durationMs = elapsedBetween(startedAt, finishedAt)
    if (durationMs !== undefined) replacements.set(summary, { ...conclusion, durationMs })
    const middle = items.slice(first, summary)
    if (!middle.some((item) => item.kind === "process")) {
      if (stats?.totalTokens !== undefined) {
        replacements.set(summary, { ...conclusion, totalTokens: stats.totalTokens, durationMs })
      }
      continue
    }
    const commands = middle.filter((item) => {
      const notice = item.kind === "msg" ? messageRuntimeNotice(item.m) : null
      return notice && validBackgroundCommandIdentity(notice.execSessionId, notice.runId)
    })
    if (commands.length) keptNotices.set(first, commands)
    const folded = middle.filter((item) => !commands.includes(item))
    const resultSources = folded.flatMap(item => item.kind !== "process" ? [] :
      item.parts.flatMap(part => part.kind === "tools" ? [part.items] : []))
    if (resultSources.length) replacements.set(summary, { ...conclusion, resultSources, durationMs })
    replacements.set(first, {
      kind: "collapsedTurn",
      key: `collapsed-turn-${messageOccurrenceKey(conclusion.m)}`,
      items: folded,
      lastIndex: summary - 1,
      toolCalls: toolCallCount(folded),
      durationMs,
      totalTokens: stats?.totalTokens,
    })
  }
  if (!replacements.size) return items
  const out: DisplayItem[] = []
  for (let index = 0; index < items.length; index += 1) {
    const item = replacements.get(index) ?? items[index]
    out.push(item)
    if (item.kind === "collapsedTurn") {
      out.push(...(keptNotices.get(index) ?? []))
      index = item.lastIndex
    }
  }
  return out
}

export function toolCallCount(items: RenderItem[]): number {
  const ids = new Set<string>()
  for (const item of items) {
    if (item.kind !== "process") continue
    for (const message of item.parts.flatMap((part) => part.kind === "tools" ? part.items : [])) {
      for (const call of (message as { toolCalls?: { toolCallId?: string }[] }).toolCalls ?? []) {
        if (call.toolCallId) ids.add(call.toolCallId)
      }
    }
  }
  return ids.size
}

export function renderItemKey(item: DisplayItem): string {
  if (item.kind === "msg") return `message-${messageOccurrenceKey(item.m)}`
  return item.key
}

export interface MessageHistoryEntry {
  key: string
  item: DisplayItem
}

export const buildHistoryEntries = (items: DisplayItem[]): MessageHistoryEntry[] =>
  items.map((item) => ({ key: renderItemKey(item), item }))

export function sideChatSourceText(message: Message): string {
  if (message.role === "system" || isToolMessage(message) || isCompletedAnswerHandoff(message) || messageRuntimeNotice(message)) return ""
  return messageText(message).trim()
}

/** Actions belong to stored user rows and standalone final assistant replies. */
export function collectMessageActions(entries: readonly MessageHistoryEntry[], includeTrailing: boolean) {
  const targets = new Map<string, Message>()
  let candidate: MessageHistoryEntry | undefined
  const add = (entry: MessageHistoryEntry | undefined) => {
    if (!entry || entry.item.kind !== "msg") return
    const { m: message } = entry.item
    if (message.role === "system" || isToolMessage(message) || isCompletedAnswerHandoff(message) || messageRuntimeNotice(message)) return
    const images = "images" in message ? message.images : undefined
    if (messageText(message).trim() || images?.length) targets.set(entry.key, message)
  }
  for (const entry of entries) {
    const { item } = entry
    if (item.kind !== "msg") continue
    if (item.m.role === "user") {
      add(candidate)
      add(entry)
      candidate = undefined
    } else if (isRecordedFinal(item)) {
      add(entry)
      candidate = undefined
    } else if (isFinalAssistantResponse(item)) {
      candidate = entry
    }
  }
  if (includeTrailing) add(candidate)
  return targets
}

/** A multi-answer turn has no single supported regenerate target. */
export function findRegenerationKey(entries: readonly MessageHistoryEntry[]): string | null {
  const tail = entries.at(-1)
  if (!tail || tail.item.kind !== "msg" || !isFinalAssistantResponse(tail.item) || messageRuntimeNotice(tail.item.m)
    || isCompletedAnswerHandoff(tail.item.m)) return null
  for (let index = entries.length - 2; index >= 0; index--) {
    const item = entries[index].item
    if (item.kind === "msg" && item.m.role === "user") return tail.key
    if (isRecordedFinal(item)) return null
  }
  return null
}

export function collectSideChatSourceKeys(entries: readonly MessageHistoryEntry[], includeTrailing: boolean): Set<string> {
  const keys = new Set<string>()
  for (const [key, message] of collectMessageActions(entries, includeTrailing)) {
    if (sideChatSourceText(message)) keys.add(key)
  }
  return keys
}

/** Stored messages can be folded into another virtual entry. */
export function findHistoryMessageEntry(
  entries: readonly MessageHistoryEntry[], id: string, requireQuoteSource: boolean,
): { entry: MessageHistoryEntry; rowId: string } | undefined {
  const matches = (item: RenderItem): item is Extract<RenderItem, { kind: "msg" }> => {
    if (item.kind !== "msg") return false
    const message = item.m
    if (requireQuoteSource) return message.id === id && Boolean(sideChatSourceText(message))
    if (isToolMessage(message)) return false
    // An assistant response with tool calls renders its text under a separate
    // row ID. Search matches still use the original Host message ID.
    return message.id === id || (message.role === "assistant" && message.type === "text"
      && message.metadata?.backendMessageId === id)
  }
  for (const entry of entries) {
    const items = entry.item.kind === "collapsedTurn" ? entry.item.items : [entry.item]
    const match = items.find(matches)
    if (match) return { entry, rowId: match.m.id }
  }
}
