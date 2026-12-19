import { createRuntimeEndpointSet } from "../../src/runtime/runtimeConfig"
import { streamSocket, type StreamSocket } from "./Transport"
import { isRecord } from "./messageProjection"
import type { SendOptions } from "./BambooChat"
import type { Connection } from "./BambooSession"

const prefix = "local-chat-"
export function isLocalTextChatId(session: string) {
  return session.startsWith(prefix) && uuid.test(session.slice(prefix.length))
}
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
export function loopback(origin: string) {
  try {
    const url = new URL(origin)
    return (
      url.origin === origin &&
      ["http:", "https:"].includes(url.protocol) &&
      ["127.0.0.1", "localhost"].includes(url.hostname)
    )
  } catch {
    return false
  }
}

// Local turns have their own deduplication header. Sending Idempotency-Key
// requests Actor admission instead, even when the text is otherwise eligible.
export function localRequest(target: Connection, message: string, id: string, opts: SendOptions): RequestInit {
  if (!loopback(target.base) || (target.session && !isLocalTextChatId(target.session)) || !uuid.test(id))
    throw Error("请连接本机 Bamboo 后再使用快速对话")
  if (
    !message.trim() ||
    message.trimStart().startsWith("/") ||
    opts.images?.length ||
    opts.skillIds?.length ||
    opts.projectId ||
    opts.workspacePath ||
    opts.prompt ||
    opts.ultra ||
    opts.permission !== "default" ||
    opts.inheritPermission
  )
    throw Error("快速对话仅支持纯文字和默认权限")
  if (!target.session && (!opts.model?.model.trim() || !opts.model.provider.trim())) throw Error("请先选择模型")
  return {
    method: "POST",
    headers: { "Content-Type": "application/json", "Bamboo-Chat-Mode": "local-jsonl", "Bamboo-Chat-Message-Id": id },
    body: JSON.stringify(
      target.session
        ? { session_id: target.session, message }
        : {
            message,
            // The server may negotiate a regular Actor for a new chat. Keep
            // the same input ID on that path as on the JSONL admission.
            message_id: id,
            model_ref: { model: opts.model!.model, provider: opts.model!.provider },
            permission_mode: "default",
            thinking_mode: "standard",
            root_orchestration_only: false,
            reasoning_effort: opts.effort === "auto" ? undefined : opts.effort,
          },
    ),
  }
}
export function localReceipt(target: Connection, id: string, value: unknown) {
  const session = target.session || prefix + id
  if (
    !isRecord(value) ||
    !uuid.test(id) ||
    !isLocalTextChatId(session) ||
    value.session_id !== session ||
    value.message_id !== id ||
    value.status !== "local_started"
  )
    throw Error("无法确认快速对话，请先核对会话列表")
  return { session, messageId: id, failed: false, run: id, local: true }
}

// Bamboo's agent channel replays exactly one turn. It sends a complete prefix
// before incremental tokens, and history owns the final answer's durable ID.
export function observeLocalTurn(
  target: Connection,
  expected: string | null,
  handlers: {
    started: (run: string) => void
    text: (value: { id: string; content: string; created_at: string }) => void
    end: (reason: "complete" | "cancelled" | "error" | "retry") => void
  },
) {
  let socket: StreamSocket | undefined,
    finished = false,
    welcome = false,
    snapshot = false,
    run = "",
    created = "",
    content = "",
    sequence = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  function close() {
    finished = true
    clearTimeout(timer)
    socket?.close()
  }
  function end(reason: Parameters<typeof handlers.end>[0] = "retry") {
    if (finished) return
    close()
    handlers.end(reason)
  }
  function arm() {
    clearTimeout(timer)
    timer = setTimeout(() => end(), 12000)
  }
  if (!loopback(target.base) || !isLocalTextChatId(target.session)) throw Error("快速对话仅支持本机")
  const ch = "agent." + target.session
  arm()
  try {
    const ws = (socket = streamSocket(target.base, createRuntimeEndpointSet(target.base).v2Stream))
    ws.onopen = () => {
      if (!finished) ws.send(JSON.stringify({ type: "hello" }))
    }
    ws.onmessage = ({ data }) => {
      if (finished || typeof data !== "string") return
      try {
        const frame = JSON.parse(data)
        if (!welcome) {
          if (frame?.type !== "welcome") return end()
          welcome = true
          ws.send(JSON.stringify({ type: "subscribe", ch }))
          return
        }
        if (frame?.ch !== ch) return
        if (!Number.isSafeInteger(frame.seq) || frame.seq <= sequence || (sequence && frame.seq !== sequence + 1))
          return end()
        sequence = frame.seq
        arm()
        if (frame.control) return end()
        const event = frame.event
        if (event?.type === "execution_started") {
          if (
            run ||
            event.session_id !== target.session ||
            typeof event.run_id !== "string" ||
            !uuid.test(event.run_id) ||
            (expected && expected !== event.run_id) ||
            typeof event.started_at !== "string"
          )
            return end()
          run = event.run_id
          created = event.started_at
          handlers.started(run)
          return
        }
        if (!run) return end()
        if (event?.type === "complete" || event?.type === "cancelled" || event?.type === "error") return end(event.type)
        if (event?.type === "local_chat_snapshot" && typeof event.content === "string") {
          content = event.content
          snapshot = true
        } else if (event?.type === "token" && snapshot && typeof event.content === "string") content += event.content
        else return
        if (content) handlers.text({ id: "local-reply-" + run, content, created_at: created })
      } catch {
        end()
      }
    }
    ws.onclose = ws.onerror = () => end()
  } catch {
    clearTimeout(timer)
    timer = setTimeout(() => end(), 100)
  }
  return close
}
