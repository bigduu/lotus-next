import {
  readCompactionReceipt,
  readHistory,
  readSessionCompactionStatus,
  type SessionCompactionReceipt,
  type SessionCompactionStatus,
  type CompactionHistory,
  type HistoryChange,
} from "../../src/services/chat/compactionProtocol"
import { localize as l } from "./preferences"
import { decodeSession, matchesLifetime, SessionIdentityError } from "./BambooSession"
import { isRecord } from "./messageProjection"
import { sendRequest } from "./Transport"
import { checkOwner } from "./settingsCatalog"
import { ensure, safeId } from "./ProjectService"

export interface InspectorHost {
  selected(): string
  base(): string
  owner(): boolean
  features(): string[]
  busy(): boolean
  connecting(): boolean
  running(): boolean
  openWork?(ticketId?: string): void
  select?(sessionId: string): void
  info(): {
    projectId?: string
    created?: string
    birth?: string
    canSend: boolean
    waiting: boolean
    running: boolean
    usage?: {
      total: number
      limit: number
      system: number
      summary: number
      window: number
      thinking: number
      cached: number
    }
  } | null
  refreshCurrent(): void
}
export type RecoveryChoice = "watch" | "continue" | "compress_less" | "cancel"
export type HistoryAction = HistoryChange | { action: "review" | "stop-review" }
interface CacheCall {
  ended_at: string
  status: string
  transition: string
  first_changed_section: string | null
  reset: string | null
  policy_changed: boolean | null
  effort_changed: boolean | null
  input: number | null
  read: number | null
  creation: number | null
  write: number | null
  read_drop: number | null
}
interface CachePage {
  schema_version: number
  session_id: string
  enabled: boolean
  partial: boolean
  calls: CacheCall[]
}
const count = (value: number | null) => (value !== null && Number.isSafeInteger(value) && value >= 0 ? value : null)
function normalize(call: CacheCall) {
  ensure(["success", "error", "cancelled"].includes(call.status) && Number.isFinite(Date.parse(call.ended_at)))
  const input = count(call.input),
    read = count(call.read),
    creation = count(call.creation)
  const known = input !== null && read !== null && read <= input
  return {
    ...call,
    input,
    read: known ? read : null,
    creation: input !== null && creation !== null && creation > input - (known ? read : 0) ? null : creation,
    write: count(call.write),
    read_drop: known ? count(call.read_drop) : null,
  }
}
export function recoveryOptions(status: SessionCompactionStatus | null): RecoveryChoice[] {
  const active = status?.active
  if (!active || !safeId(active.id)) return []
  if (active.cancellable === true && active.phase !== "saving") return ["cancel"]
  const choices: RecoveryChoice[] = []
  if (active.recovery?.dispatch === "awaiting_choice") {
    if (active.recovery.can_continue) choices.push("continue")
    if (active.recovery.can_compress_less) choices.push("compress_less")
  } else if (active.can_watch_recovery === true) choices.push("watch")
  return choices
}
export function inspectorError(error: unknown, write = false) {
  switch (error instanceof Error ? error.message : "") {
    case "conflict":
      return l(
        "当前状态已变更，请刷新后再操作。",
        "State changed. Refresh before continuing.",
        "目前狀態已變更，請重新整理後再操作。",
        "状態が変わりました。更新してから操作してください。",
        "L’état a changé. Actualisez avant de poursuivre.",
        "स्थिति बदल गई है। आगे बढ़ने से पहले रीफ़्रेश करें।",
      )
    case "denied":
      return l(
        "此连接无权访问，请重新连接。",
        "Access denied. Reconnect to continue.",
        "此連線無存取權，請重新連線。",
        "アクセスできません。再接続してください。",
        "Accès refusé. Reconnectez-vous.",
        "ऐक्सेस नहीं है। फिर से कनेक्ट करें।",
      )
    case "unavailable":
      return l(
        "当前会话或 Bamboo 版本不支持此功能。",
        "This session or Bamboo version does not support this feature.",
        "目前工作階段或 Bamboo 版本不支援此功能。",
        "このセッションまたは Bamboo のバージョンでは利用できません。",
        "Fonction indisponible pour cette session ou cette version de Bamboo.",
        "यह सत्र या Bamboo संस्करण इस सुविधा का समर्थन नहीं करता।",
      )
    default:
      return write
        ? l(
            "未确认操作结果，请刷新核对。",
            "Result unconfirmed. Refresh to verify.",
            "結果未確認，請重新整理核對。",
            "結果を確認できません。更新して確認してください。",
            "Résultat non confirmé. Actualisez pour vérifier.",
            "परिणाम की पुष्टि नहीं हुई। रीफ़्रेश करके जाँचें।",
          )
        : l(
            "读取失败，请检查连接后刷新。",
            "Could not load. Check your connection and refresh.",
            "讀取失敗，請檢查連線後重新整理。",
            "読み込めません。接続を確認して更新してください。",
            "Échec du chargement. Vérifiez la connexion et actualisez.",
            "लोड नहीं हुआ। कनेक्शन जाँचें और रीफ़्रेश करें।",
          )
  }
}
const running = new Set<string>()
export function inspectorService(chat: InspectorHost, alive: () => boolean) {
  const base = chat.base(),
    id = chat.selected(),
    created = chat.info()?.created,
    birth = chat.info()?.birth,
    key = JSON.stringify([base, id, created, birth])
  const path = "sessions/" + encodeURIComponent(id),
    compact = path + "/compact"
  const valid = () =>
    alive() &&
    safeId(id) &&
    !!base &&
    chat.owner() &&
    !chat.connecting() &&
    chat.selected() === id &&
    chat.base() === base &&
    chat.info()?.birth === birth &&
    chat.info()?.created === created
  async function exchange(suffix: string, method = "GET", body?: unknown, timeout = 15000) {
    ensure(valid())
    const response = await sendRequest(
      base + "/api/v1/" + suffix,
      {
        method,
        ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
      },
      timeout,
    )
    ensure(valid())
    if ([401, 403].includes(response.status)) throw Error("denied")
    if ([409, 412].includes(response.status)) throw Error("conflict")
    if (response.status === 404) throw Error("unavailable")
    if (!response.ok) throw Error("request")
    return response
  }
  async function call<T>(suffix: string, method = "GET", body?: unknown, timeout = 15000): Promise<T> {
    const response = await exchange(suffix, method, body, timeout)
    const data: T = await response.json()
    ensure(valid())
    return data
  }
  const idle = () =>
    valid() &&
    !!created &&
    !chat.busy() &&
    !chat.running() &&
    chat.info()?.canSend === true &&
    !chat.info()?.waiting &&
    !chat.info()?.running
  async function verify(requireIdle = true) {
    ensure(valid() && created && !chat.busy() && (!requireIdle || idle()))
    if (!(await checkOwner(base))) throw Error("denied")
    // Both witnesses are session details. Compare the same decoded lifetime
    // even on older hosts which omit the token from both responses.
    const { snapshot, raw: s } = await decodeSession({ base, session: id }, await exchange(path)).catch(error => {
      if (error instanceof SessionIdentityError) throw Error("conflict")
      throw error
    })
    if (
      !isRecord(s) ||
      !matchesLifetime({ created, birth }, snapshot) ||
      (s.root_mode_birth_token != null && s.root_mode_birth_token !== snapshot.birth) ||
      s.kind !== "root" ||
      s.chat_transport === "local-jsonl" ||
      !valid() ||
      chat.busy()
    )
      throw Error("conflict")
    if (
      requireIdle &&
      (!idle() ||
        s.is_running !== false ||
        s.has_pending_question !== false ||
        s.has_pending_approval === true ||
        (s.running_child_count ?? 0) !== 0 ||
        (s.activity !== "idle" && s.activity !== "terminal"))
    )
      throw Error("conflict")
  }
  async function status() {
    ensure(chat.features().includes("session_compaction_status"))
    return readSessionCompactionStatus(await call(compact), id)
  }
  async function history() {
    ensure(chat.features().includes("session_compaction_history"))
    return readHistory(await call(compact + "/history"), id)
  }
  async function cache() {
    const page = await call<CachePage>(path + "/cache-diagnostics")
    ensure(
      page.schema_version === 1 &&
        page.session_id === id &&
        typeof page.enabled === "boolean" &&
        typeof page.partial === "boolean" &&
        Array.isArray(page.calls) &&
        page.calls.length <= 40,
    )
    return { ...page, calls: page.enabled ? page.calls.map(normalize) : [] }
  }
  async function manual() {
    ensure(!running.has(key))
    running.add(key)
    try {
      await verify()
      if ((await status()).active || !idle()) throw Error("conflict")
      return readCompactionReceipt(await call<SessionCompactionReceipt>(compact, "POST", undefined, 310000), id)
    } finally {
      running.delete(key)
    }
  }
  async function recover(attempt: string, action: RecoveryChoice) {
    await verify(false)
    const fresh = await status()
    if (fresh.active?.id !== attempt || !recoveryOptions(fresh).includes(action)) throw Error("conflict")
    const url = compact + "/" + encodeURIComponent(attempt)
    if (action === "cancel") {
      const receipt = await call<{ status: string }>(url + "/cancel", "POST")
      ensure(receipt.status === "cancelling")
    } else {
      const receipt = await call<{ status: string; scope: string }>(url + "/recovery", "POST", { action })
      ensure(receipt.status === "accepted" && receipt.scope === "this_turn")
    }
  }
  async function reviewRunning(attempt: string) {
    ensure(safeId(attempt))
    const result = await call<{ session_id: string; attempt: string; running: boolean }>(
      compact + "/review/" + encodeURIComponent(attempt),
    )
    ensure(result.session_id === id && result.attempt === attempt && typeof result.running === "boolean")
    return result.running
  }
  async function change(observed: CompactionHistory, request: HistoryAction) {
    ensure(observed.session_id === id && observed.revision && chat.features().includes("session_compaction_history"))
    await verify(request.action !== "stop-review")
    const revision = observed.revision,
      review = observed.model_review
    if (request.action === "review") {
      ensure(review && review.status !== "running" && review.ticket)
      const result = await call<{ session_id: string; revision: string; attempt: string }>(
        compact + "/review",
        "POST",
        { revision, ticket: review.ticket, previous: review.attempt },
      )
      ensure(
        result.session_id === id &&
          result.revision === revision &&
          safeId(result.attempt) &&
          result.attempt !== review.attempt,
      )
    } else if (request.action === "stop-review") {
      ensure(review?.status === "running" && safeId(review.attempt))
      const result = await call<{ session_id: string; attempt: string; status: string }>(
        compact + "/review/" + encodeURIComponent(review.attempt) + "/cancel",
        "POST",
      )
      ensure(result.session_id === id && result.attempt === review.attempt && result.status === "cancelled")
    } else {
      const action = request as HistoryChange
      ensure(observed.capabilities[action.action] === true)
      if (action.action === "edit")
        ensure(
          observed.current &&
            action.content.trim() &&
            action.content !== observed.current.content &&
            new TextEncoder().encode(action.content).length <= 65536,
        )
      if (action.action === "restore")
        ensure(observed.current && observed.versions.some((v) => v.version === action.version))
      if (action.action === "pin")
        ensure(
          observed.sources.some(
            (s) => s.id === action.source && s.role === "user" && s.can_pin && s.pinned !== action.pinned,
          ),
        )
      if (action.action === "rebuild")
        ensure(observed.events[0]?.first && observed.events[0].parts.some((part) => part.key === action.key))
      const result = await call<{ session_id: string; status: string }>(
        compact + "/history",
        "POST",
        { ...action, revision },
        310000,
      )
      ensure(result.session_id === id && result.status === (action.action === "rebuild" ? "compacted" : "updated"))
    }
  }
  return {
    call,
    verify,
    valid,
    idle,
    status,
    manual,
    pending: () => running.has(key),
    history,
    recover,
    reviewRunning,
    change,
    cache,
  }
}
export type InspectorClient = ReturnType<typeof inspectorService>
