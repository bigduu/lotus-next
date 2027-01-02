import { localize as l, text as tr } from "./preferences"
import { exceedsChatLimit } from "../../src/lib/chatImagePolicy"
import { localRequest, localReceipt, isLocalTextChatId } from "./LocalChat"
import { streamSocket, type StreamSocket } from "./Transport"
import type { Attachment } from "./attachments"
import { blankActivity, projectActivity } from "./ChatActivity"
import { createRuntimeEndpointSet } from "../../src/runtime/runtimeConfig"
import {
  isRecord,
  messageControlFromFrame,
  messageEventFromFrame,
  type MessageChannelEvent,
  type MessageChannelControl,
  type ServerFrame,
} from "./messageProjection"
import type { OrdinaryEffort, PickerModelRef } from "./modelEffort"
import { BambooResponseError, request, sendRequest, sessionURL, type Connection, type PermissionMode, type SessionSnapshot } from "./BambooSession"

export interface SessionItem {
  id: string
  kind?: string
  parent_session_id?: string | null
  root_session_id?: string
  title: string
  project_id?: string | null
  created_by_schedule_id?: string | null
  schedule_run_id?: string | null
  workspace_path?: string | null
  pinned?: boolean
  is_running?: boolean
  message_count?: number
  activity?: string
  last_activity_at?: string
  updated_at?: string
  last_run_status?: string
  has_pending_question?: boolean
  plan_mode?: { status?: string } | null
  running_child_count?: number
  root_mode_birth_token?: string
  thinking_mode?: string
  chat_transport?: string
  created_at?: string
}
export interface SendOptions {
  expectedRootMode?: SessionSnapshot["expectedRootMode"]
  reference?: { work_id: string; id: string }
  localText?: boolean
  model?: PickerModelRef
  effort: OrdinaryEffort
  ultra: boolean
  permission: PermissionMode
  inheritPermission?: boolean
  images?: Attachment[]
  projectId?: string
  workspacePath?: string
  skillIds?: string[]
  prompt?: string
}
export interface TaskItem {
  id: string
  description: string
  status: "pending" | "in_progress" | "completed" | "blocked"
  parent_id?: string | null
  depends_on: string[]
  notes: string
}

export function backendOrigin(address: string, remote = false) {
  const origin = createRuntimeEndpointSet(address).origin
  const local = ["127.0.0.1", "localhost"].includes(new URL(origin).hostname)
  if (!local && !remote)
    throw new Error(
      l(
        "请输入本机 Bamboo 的服务地址",
        "Enter a local Bamboo server address.",
        "請輸入本機 Bamboo 服務位址。",
        "この端末の Bamboo サーバーのアドレスを入力してください。",
        "Saisissez l’adresse du serveur Bamboo local.",
        "स्थानीय Bamboo सर्वर का पता डालें।",
      ),
    )
  if (!local && !origin.startsWith("https://"))
    throw new Error(
      l(
        "远程 Bamboo 必须使用 HTTPS",
        "Remote Bamboo servers require HTTPS.",
        "遠端 Bamboo 必須使用 HTTPS。",
        "リモートの Bamboo には HTTPS が必要です。",
        "Les serveurs Bamboo distants nécessitent HTTPS.",
        "दूरस्थ Bamboo सर्वर के लिए HTTPS ज़रूरी है।",
      ),
    )
  return origin
}
export async function sessions(
  base: string,
  offset = 0,
): Promise<{ items: SessionItem[]; total: number; supportsStateFirst: boolean; features: string[] }> {
  const response = await request(base + "/api/v1/sessions?kind=root&limit=60&offset=" + offset)
  const value = await response.json()
  if (!Array.isArray(value.sessions) || !Number.isSafeInteger(value.total))
    throw new Error(
      l(
        "无法读取会话列表",
        "Unable to load sessions.",
        "無法讀取工作階段清單。",
        "セッション一覧を取得できません。",
        "Impossible de charger les sessions.",
        "सत्र लोड नहीं हो सके।",
      ),
    )
  return {
    items: value.sessions.filter((item: SessionItem) => typeof item.id === "string" && item.id),
    total: value.total,
    features: Array.isArray(value.features) ? value.features.filter((x: unknown) => typeof x === "string") : [],
    supportsStateFirst: Array.isArray(value.features) && value.features.includes("context_state_first"),
  }
}
export async function defaults(base: string): Promise<{ model?: PickerModelRef; permission: PermissionMode }> {
  const value = await (await request(base + "/api/v1/execute/defaults")).json()
  const mode = value.default_session_permission_mode
  const model =
    typeof value.model === "string" && typeof value.provider === "string"
      ? { model: value.model, provider: value.provider }
      : undefined
  return { model, permission: mode === "auto" || mode === "bypass" ? mode : "default" }
}
export { readHistory as history } from "./ConversationHistory"
export async function tasks(target: Connection): Promise<TaskItem[]> {
  const result = await (await request(target.base + "/api/v1/task/" + encodeURIComponent(target.session))).json()
  if (result.session_id !== target.session || !Array.isArray(result.items))
    throw new Error(
      l(
        "无法确认会话待办",
        "Could not verify the session tasks.",
        "無法確認工作階段待辦。",
        "セッションのタスクを確認できません。",
        "Impossible de vérifier les tâches de la session.",
        "सत्र के कार्यों की पुष्टि नहीं हुई।",
      ),
    )
  const seen = new Set<string>()
  return result.items.map((item: TaskItem) => {
    if (
      !item ||
      typeof item.id !== "string" ||
      !item.id ||
      seen.has(item.id) ||
      typeof item.description !== "string" ||
      !["pending", "in_progress", "completed", "blocked"].includes(item.status) ||
      (item.notes != null && typeof item.notes !== "string") ||
      (item.parent_id != null && typeof item.parent_id !== "string") ||
      (item.depends_on != null &&
        (!Array.isArray(item.depends_on) || item.depends_on.some((id) => typeof id !== "string")))
    )
      throw Error(
        l(
          "无效的会话待办",
          "Invalid session task.",
          "工作階段待辦無效。",
          "無効なセッションタスクです。",
          "Tâche de session non valide.",
          "सत्र का कार्य अमान्य है।",
        ),
      )
    seen.add(item.id)
    return {
      id: item.id,
      description: item.description,
      status: item.status,
      parent_id: item.parent_id,
      depends_on: item.depends_on ?? [],
      notes: typeof item.notes === "string" ? item.notes : "",
    }
  })
}
export function chatRequest(
  session: string | undefined,
  message: string,
  id: string,
  options: SendOptions,
) {
  const profile = session
    ? {}
    : {
        model: options.model?.model,
        provider: options.model?.provider,
        model_ref: options.model ? { provider: options.model.provider, model: options.model.model } : undefined,
        permission_mode: options.inheritPermission ? undefined : options.permission,
        reasoning_effort: options.effort === "auto" ? undefined : options.effort,
        workspace_path: options.workspacePath || undefined,
        project_id: options.projectId || undefined,
        root_orchestration_only: options.ultra,
        thinking_mode: options.ultra ? "ultra" : "standard",
      }
  return {
    session_id: session,
    expected_root_mode: session ? options.expectedRootMode : undefined,
    message,
    message_id: id,
    ...(session && options.reference
      ? { thread_id: options.reference.work_id, in_reply_to: options.reference.id, correlation_id: id }
      : {}),
    ...profile,
    selected_skill_ids: options.skillIds?.length ? options.skillIds : undefined,
    system_prompt: options.prompt || undefined,
    images: options.images?.length
      ? options.images.map(({ base64, name, type, size }) => ({ base64, name, type, size }))
      : undefined,
  }
}
function chatPayload(session: string | undefined, message: string, id: string, options: SendOptions) {
  const body = chatRequest(session, message, id, options)
  if (exceedsChatLimit(body)) throw Error(tr("image_request_rejected"))
  return JSON.stringify(body)
}
export async function recoverFirst(base: string, message: string, id: string, options: SendOptions) {
  const response = await request(base + "/api/v1/chat/recover", {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": id },
    body: chatPayload(undefined, message, id, options),
  })
  const result = await response.json()
  if (result?.status === "committed" && result.message_id === id &&
    typeof result.session_id === "string" && result.session_id.trim())
    return { state: "committed" as const, session: result.session_id as string }
  if (result?.status === "not_admitted" ||
    (result?.status === "rejected" && typeof result.error?.message === "string" && result.error.message.trim()))
    return { state: "rejected" as const }
  return { state: "unknown" as const }
}
// Only the structured text-only refusal proves that this attempt did not
// admit the images. A generic 400 or a lost receipt remains unconfirmed.
export class TextOnlyPhotoError extends BambooResponseError {}

export async function submit(
  base: string,
  session: string | undefined,
  message: string,
  id: string,
  options: SendOptions,
) {
  const ref = { base, session: session ?? "" }
  const response = await sendRequest(
    base + "/api/v1/chat",
    options.localText
      ? localRequest(ref, message, id, options)
      : {
          method: "POST",
          headers: { "Content-Type": "application/json", "Idempotency-Key": id },
          body: chatPayload(session, message, id, options),
        },
  )
  if (!response.ok) {
    if (response.status === 400 && session && options.images?.length && !options.reference) {
      const failure = await response.json().catch(() => undefined)
      if (failure?.error?.code === "local_chat_unsupported_input") throw new TextOnlyPhotoError(400)
    }
    throw new BambooResponseError(response.status)
  }
  const receipt = await response.json()
  if (
    options.reference &&
    (!session ||
      receipt?.session_id !== session ||
      receipt?.message_id !== id ||
      !Number.isSafeInteger(receipt.ingress_seq) ||
      receipt.ingress_seq < 1)
  )
    throw Error(
      l(
        "工单回复尚未确认，请核对会话后使用同一草稿重试",
        "The work item reply is unconfirmed. Check the session and retry with the same draft.",
        "尚未確認工單回覆，請核對工作階段後使用同一份草稿重試。",
        "チケットへの返信を確認できません。セッションを確認し、同じ下書きで再試行してください。",
        "La réponse au ticket reste à confirmer. Vérifiez la session et réessayez avec le même brouillon.",
        "वर्क आइटम के जवाब की पुष्टि नहीं हुई। सत्र जाँचें और उसी ड्राफ़्ट के साथ फिर कोशिश करें।",
      ),
    )
  if (
    options.localText &&
    (session ||
      receipt?.status === "local_started" ||
      (typeof receipt?.session_id === "string" && isLocalTextChatId(receipt.session_id)))
  ) {
    return localReceipt(ref, id, receipt)
  }
  if (
    typeof receipt.session_id !== "string" ||
    !receipt.session_id ||
    (session && receipt.session_id !== session) ||
    (receipt.message_id != null && receipt.message_id !== id) ||
    !["started", "already_running", "completed", "accepted", "queued", "start_failed"].includes(receipt.status)
  ) {
    throw new Error(
      l(
        "无法确认消息归属",
        "Could not verify the message’s session.",
        "無法確認訊息所屬的工作階段。",
        "メッセージの所属先を確認できません。",
        "Impossible de vérifier la session du message.",
        "संदेश के सत्र की पुष्टि नहीं हुई।",
      ),
    )
  }
  return {
    local: false,
    session: receipt.session_id as string,
    messageId: receipt.message_id as string | undefined,
    failed: receipt.status === "start_failed",
    run: typeof receipt.run_id === "string" ? receipt.run_id : null,
  }
}
export async function compact(ref: Connection) {
  const receipt = await (await request(sessionURL(ref) + "/compact", { method: "POST" }, 330000)).json()
  if (receipt?.session_id === ref.session) {
    if (receipt.status === "unchanged") return "当前上下文无需压缩"
    if (
      receipt.status === "compacted" &&
      [receipt.usage_before_percent, receipt.usage_after_percent, receipt.token_usage?.total_tokens].every(
        (v) => Number.isFinite(v) && v >= 0,
      )
    )
      return "上下文已压缩  ·  " + receipt.usage_before_percent + "% → " + receipt.usage_after_percent + "%"
  }
  throw Error("无法确认压缩结果，请查看压缩记录")
}
export async function activeRun(target: Connection): Promise<string | null> {
  const result = await (await request(target.base + "/api/v1/runs/active")).json()
  return result.sessions?.find((s: { session_id: string }) => s.session_id === target.session)?.run_id ?? null
}
export async function stop(target: Connection, run: string) {
  const result = await (
    await request(sessionURL(target) + "/runs/stop", { method: "POST", headers: { "Bamboo-Run-Id": run } })
  ).json()
  if (!result.success || result.session_id !== target.session || result.run_id !== run)
    throw new Error(
      l(
        "服务尚未确认停止",
        "The server has not confirmed the stop request.",
        "服務尚未確認停止。",
        "サーバーから停止の確認がありません。",
        "Le serveur n’a pas confirmé l’arrêt.",
        "सर्वर ने रुकने की पुष्टि नहीं की है।",
      ),
    )
}

interface StreamHandlers {
  event(value: MessageChannelEvent): void
  control(value: MessageChannelControl): void
  status(ready: boolean, notice: string): void
  resync(): void
}

/** One subscription belongs to one selected session. A reconnect starts with a fresh projection snapshot. */
export function watchMessages(target: Connection, handlers: StreamHandlers, includeActivity = true) {
  const agentChannel = "agent." + target.session
  let activity = blankActivity(),
    subscribed = false,
    hello = false
  function resumeActivity() {
    if (includeActivity && socket && hello && !disposed && !subscribed) {
      socket.send(JSON.stringify({ type: "subscribe", ch: agentChannel }))
      subscribed = true
    }
  }
  const channel = "message." + target.session
  const url = createRuntimeEndpointSet(target.base).v2Stream
  let socket: StreamSocket | undefined,
    disposed = false,
    connectedBefore = false,
    attempts = 0
  let retry: ReturnType<typeof setTimeout> | undefined, watchdog: ReturnType<typeof setTimeout> | undefined
  let heartbeat: ReturnType<typeof setInterval> | undefined
  const arm = (ws: StreamSocket, delay: number) => {
    clearTimeout(watchdog)
    watchdog = setTimeout(() => {
      if (socket === ws) ws.close()
    }, delay)
  }
  const reconnect = () => {
    if (disposed) return
    handlers.status(false, tr("connection_lost_reconnecting_7ea3f97f"))
    retry = setTimeout(connect, Math.min(8000, 400 * 2 ** Math.min(attempts++, 5)))
  }
  function connect() {
    let ws: StreamSocket
    try {
      ws = streamSocket(target.base, url)
    } catch {
      reconnect()
      return
    }
    socket = ws
    subscribed = false
    hello = false
    let welcomed = false,
      ready = false
    arm(ws, 8000)
    ws.onopen = () => {
      if (socket === ws) ws.send(JSON.stringify({ type: "hello" }))
    }
    ws.onmessage = ({ data }) => {
      if (disposed || socket !== ws || typeof data !== "string") return
      let frame: ServerFrame
      try {
        const raw = JSON.parse(data)
        if (!isRecord(raw)) return
        frame = raw
      } catch {
        return
      }
      if (!welcomed) {
        if (frame.type !== "welcome" || Object.keys(frame).length !== 1) return
        welcomed = true
        ws.send(JSON.stringify({ type: "subscribe", ch: channel }))
        hello = true
        resumeActivity()
        return
      }
      if (includeActivity && frame.ch === agentChannel) {
        const next = projectActivity(target.session, activity, frame)
        if (next !== activity) {
          const changed = next.revision !== activity.revision
          activity = next
          handlers.event({ type: "activity", activity })
          if (changed && ready && frame.control?.type !== "terminal") handlers.resync()
        }
        if (frame.control?.type === "terminal") subscribed = false
        if (ready) arm(ws, 45000)
        return
      }
      if (frame.ch !== channel) {
        if (ready && (frame.control?.type === "keepalive" || frame.type === "pong")) arm(ws, 45000)
        return
      }
      const event = messageEventFromFrame(frame)
      if (event) {
        if (!ready && event.type !== "snapshot") return
        if (event.type === "started") resumeActivity()
        handlers.event(event)
        if (!ready) {
          ready = true
          attempts = 0
          heartbeat = setInterval(() => {
            if (socket === ws) ws.send(JSON.stringify({ type: "ping" }))
          }, 15000)
          handlers.status(true, "")
          if (connectedBefore) handlers.resync()
          connectedBefore = true
        }
        arm(ws, 45000)
      } else {
        const control = messageControlFromFrame(frame)
        if (ready && control) {
          handlers.control(control)
          if (control.type === "gap") ws.close()
          else arm(ws, 45000)
        }
      }
    }
    ws.onerror = () => {
      if (socket === ws) ws.close()
    }
    ws.onclose = () => {
      if (socket === ws && !disposed) {
        clearTimeout(watchdog)
        clearInterval(heartbeat)
        if (activity.run || activity.approvalRevision || activity.tools.length || activity.reasoning) {
          activity = blankActivity(activity.revision + 1)
          handlers.event({ type: "activity", activity })
        }
        socket = undefined
        reconnect()
      }
    }
  }
  connect()
  return Object.assign(
    () => {
      disposed = true
      clearTimeout(retry)
      clearTimeout(watchdog)
      clearInterval(heartbeat)
      const old = socket
      socket = undefined
      old?.close()
    },
    { resumeActivity },
  )
}
