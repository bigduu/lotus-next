import { hasUserInputEnvelope } from "../../src/lib/chat/userInputEnvelope"
import { runtimeNoticeFromMetadata } from "../../src/lib/chat/runtimeNotices"
import { BambooResponseError, request, sessionURL, type Connection } from "./BambooSession"
import {
  isRecord,
  parseMessageHistory,
  type History,
  type ToolActivity,
  type TranscriptRow,
  type Goal,
} from "./messageProjection"
const count = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0
const nonempty = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0
const check = (valid: unknown): void => {
  if (!valid) throw Error("历史格式与当前会话不匹配")
}
const pageLimit = 100

// Never auto-fetch remote URLs from a model, a tool, or pasted HTML.
export function attachment(target: Connection, id: string) {
  if (!/^[A-Za-z0-9_-][A-Za-z0-9._-]{0,255}$/.test(id)) return ""
  return sessionURL(target) + "/attachments/" + encodeURIComponent(id)
}
function images(target: Connection, parts: Record<string, unknown>[]) {
  const prefix = "bamboo-attachment://" + target.session + "/"
  return parts.flatMap((part) => {
    if (part.type !== "image_url" || !isRecord(part.image_url) || !nonempty(part.image_url.url)) return []
    const url = part.image_url.url.trim()
    if (url.startsWith(prefix)) return attachment(target, url.slice(prefix.length)) || []
    if (url.length < 12 * 1024 * 1024 && /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+=*$/i.test(url))
      return url
    return []
  })
}
// Never put browser controls, credential fields or full opaque payloads on a card.
export const sensitive =
  /(?:browser|webview|credential|passwor[d]|api[_-]?key|secret|private[_-]?key|authorization|access[_-]?token|cookie|bearer\s+|sk-[a-z0-9_-]{12,})/i
export function excerpt(value: string) {
  return value.length > 16000 ? value.slice(0, 16000) + "\n…（已截断）" : value
}
export function safeTool(call: Record<string, unknown>): ToolActivity {
  if (!nonempty(call.id) || !isRecord(call.function) || !nonempty(call.function.name)) throw Error("工具记录无效")
  const name = call.function.name
  const args = call.function.arguments
  const hidden = sensitive.test(name) || typeof args !== "string" || sensitive.test(args) || args.length > 64000
  return { id: call.id, name, hidden, ...(!hidden && args && args !== "{}" ? { arguments: excerpt(args) } : {}) }
}
function goal(data: Record<string, unknown>): Goal | undefined {
  const config = isRecord(data.gold_config) ? data.gold_config : null
  const state = isRecord(data.goal_state) ? data.goal_state : null
  const objective = config?.goal ?? config?.evaluation_prompt ?? state?.objective
  if (!nonempty(objective)) return
  const active = state?.objective === objective ? state : null
  const trail = active?.eval_history
  const last = Array.isArray(trail) ? trail[trail.length - 1] : undefined
  const saved = Object.fromEntries(
    Object.entries(config ?? {}).filter(([k]) =>
      [
        "enabled",
        "auto_answer_enabled",
        "auto_continue_enabled",
        "post_round_evaluation_enabled",
        "resume_after_restart",
        "model_name",
        "goal",
        "evaluation_prompt",
        "max_output_tokens",
        "max_auto_continuations",
        "min_auto_continue_confidence",
        "recovery",
      ].includes(k),
    ),
  )
  return {
    objective,
    config: saved,
    enabled: config ? config.enabled === true : !!active,
    status: nonempty(active?.status) ? active.status : "",
    continuations: count(active?.continuation_count) ? active.continuation_count : 0,
    createdAt: nonempty(active?.created_at) ? active.created_at : undefined,
    updatedAt: nonempty(active?.updated_at) ? active.updated_at : undefined,
    last: isRecord(last) && nonempty(last.next_action) ? excerpt(last.next_action) : undefined,
  }
}
export function parseConversationHistory(
  target: Connection,
  raw: unknown,
  visibleResult?: (call: ToolActivity, text: string, index: number) => void,
): History {
  if (!isRecord(raw) || raw.session_id !== target.session || !Array.isArray(raw.messages) || raw.is_delta === true)
    throw Error("无法核对会话历史")
  const ids: string[] = [],
    messages: TranscriptRow[] = []
  const calls = new Map<string, ToolActivity>()
  const start = raw.history_start_index ?? 0
  if (!count(start)) throw Error("历史起始位置无效")
  const refs = isRecord(raw.reasoning_refs) ? raw.reasoning_refs : {}
  for (const [i, m] of raw.messages.entries()) {
    if (!isRecord(m)) throw Error("历史消息无效")
    const messageID = nonempty(m.id) ? m.id : ""
    ids.push(messageID)
    if (
      m.role === "system" ||
      m.hidden_from_ui === true ||
      (isRecord(m.metadata) && m.metadata.hidden_from_ui === true)
    )
      continue
    const parts = Array.isArray(m.content_parts) ? m.content_parts.filter(isRecord) : []
    const text =
      typeof m.content === "string" && m.content.trim()
        ? m.content
        : parts.flatMap((p) => (p.type === "text" && nonempty(p.text) ? [p.text] : [])).join("\n\n")
    if (m.role === "tool") {
      const call = nonempty(m.tool_call_id) ? calls.get(m.tool_call_id) : undefined
      // A missing call cannot establish whether a result is private.
      if (!call || call.result !== undefined) continue
      call.failed = m.tool_success === false || (m.tool_success == null && /^\s*error:/i.test(text))
      call.hidden = call.hidden || sensitive.test(text) || (nonempty(m.tool_name) && sensitive.test(m.tool_name))
      if (call.hidden) {
        delete call.arguments
        call.result = ""
      } else {
        if (!call.failed) visibleResult?.(call, text, start + i)
        call.result = excerpt(text)
        if (call.result !== text) call.resultTruncated = true
        call.images = images(target, parts)
      }
      calls.delete(call.id)
      continue
    }
    if ((m.role !== "user" && m.role !== "assistant") || typeof m.created_at !== "string")
      throw Error("历史消息格式无效")
    const historyIndex = start + i
    const row: TranscriptRow = {
      role: m.role,
      id: messageID,
      content: text,
      created_at: m.created_at,
      historyIndex,
      images: images(target, parts),
    }
    if (m.role === "user" && (m.is_error === true || m.isError === true)) row.isError = true
    if (m.role === "user" && isRecord(m.metadata) && isRecord(m.metadata.session_message)) {
      const source = m.metadata.session_message
      row.submittedByUser = hasUserInputEnvelope(messageID, target.session, m.metadata)
      row.delivered =
        !row.submittedByUser &&
        (source.kind !== "user_input" || !isRecord(source.source) || source.source.type !== "user")
    }
    if (m.role === "assistant") {
      const notice = runtimeNoticeFromMetadata(isRecord(m.metadata) ? m.metadata : undefined, text)
      if (notice) row.runtimeNotice = notice
      if (
        m.phase === "final_answer" &&
        isRecord(m.metadata) &&
        isRecord(m.metadata.turn_stats) &&
        count(m.metadata.turn_stats.total_tokens) &&
        !notice &&
        (!Array.isArray(m.tool_calls) || m.tool_calls.length === 0)
      )
        row.totalTokens = m.metadata.turn_stats.total_tokens
      const ref = refs[historyIndex]
      if (nonempty(m.reasoning)) row.reasoning = m.reasoning
      else if (nonempty(ref) && ref.startsWith(historyIndex + ".") && /^\d+\.[a-zA-Z0-9_-]{43}$/.test(ref))
        row.reasoningRef = ref
      if (Array.isArray(m.tool_calls)) {
        const tools = m.tool_calls.filter(isRecord).map(safeTool)
        for (const call of tools) {
          if (calls.has(call.id)) throw Error("重复的工具调用标识")
          calls.set(call.id, call)
        }
        row.tools = tools
      }
    }
    if (text || row.runtimeNotice || row.tools?.length || row.images?.length || row.reasoning || row.reasoningRef)
      messages.push(row)
  }
  const page: History = { messages, truncated: raw.truncated === true, goal: goal(raw) }
  if (Object.hasOwn(raw, "next_before_message_id")) {
    const before = raw.next_before_message_id
    if (before !== null && !nonempty(before)) throw Error("历史游标无效")
    check(
      raw.is_delta === false &&
        count(raw.history_start_index) &&
        count(raw.total_message_count) &&
        raw.total_message_count >= start + ids.length,
    )
    check(before === null ? start === 0 : start > 0 && ids.length > 0)
    page.window = { start, ids, before }
    page.truncated = before !== null
  }
  return page
}

export async function readHistory(target: Connection, before?: string): Promise<History> {
  const path = target.base + "/api/v1/history/" + encodeURIComponent(target.session)
  const url = before ? path + "?limit=" + pageLimit + "&before_message_id=" + encodeURIComponent(before) : path
  let response: Response
  try {
    response = await request(
      url,
      {
        headers: {
          "Cache-Control": "no-cache",
          Prefer: "bamboo-reasoning=defer",
          Accept: before ? "application/json" : "application/json; bamboo-history-limit=" + pageLimit,
        },
      },
      15000,
    )
  } catch (error) {
    if (before || !(error instanceof BambooResponseError) || error.status !== 404) throw error
    const result = await request(sessionURL(target) + "/history?projection=messages")
    return parseMessageHistory(target.session, await result.json())
  }

  return parseConversationHistory(target, await response.json())
}

export async function loadReasoning(target: Connection, reference: string) {
  const result = await (
    await request(sessionURL(target) + "/history/reasoning/" + encodeURIComponent(reference))
  ).json()
  if (result?.reference !== reference || !nonempty(result.reasoning)) throw Error("无法核对思考记录")
  return result.reasoning
}
