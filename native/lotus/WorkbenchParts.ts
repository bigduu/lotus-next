import { sameAuthorization } from "./Transport"
import { panelMessage } from "./WorkbenchLabels"
import { localize as l } from "./preferences"
import { cleanup, signal } from "nsh"
import { BambooResponseError, request, sessionURL, type Connection } from "./BambooSession"
import type { Conversation } from "./conversation"

export class PanelError extends Error {
  constructor(readonly translate: () => string) {
    super(translate())
  }
}

export function jsonBody(value: unknown, method = "POST"): RequestInit {
  return { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(value) }
}
export function safeId(value: string) {
  if (!value || value === "." || value === ".." || Array.from(value).some((c) => c.charCodeAt(0) < 32))
    throw new PanelError(() =>
      l(
        "无效的标识符",
        "Invalid identifier",
        "無效的識別碼",
        "無効な識別子です",
        "Identifiant non valide",
        "अमान्य पहचानकर्ता",
      ),
    )
  return encodeURIComponent(value)
}
export function requireRecord(condition: unknown): asserts condition {
  if (!condition)
    throw new PanelError(() =>
      l(
        "无法确认 Bamboo 返回的数据，请刷新",
        "Unable to verify the response from Bamboo. Refresh and try again.",
        "無法確認 Bamboo 傳回的資料，請重新整理。",
        "Bamboo の応答を確認できません。更新してください。",
        "Réponse de Bamboo non vérifiée. Actualisez la page.",
        "Bamboo से मिले डेटा की पुष्टि नहीं हुई। रीफ़्रेश करें।",
      ),
    )
}
export function withPanel(chat: Conversation) {
  // Each panel is remounted when its connection or selected session changes.
  const ref: Connection = { base: chat.base(), session: chat.selected() }
  const account = sameAuthorization(ref.base)
  const alive = () => !disposed && chat.base() === ref.base && chat.selected() === ref.session &&
    account() && chat.sessionAccess?.() !== false
  let disposed = false
  const controller = new AbortController()
  const error = panelMessage(),
    pending = signal(false)
  cleanup(() => {
    disposed = true
    controller.abort()
  })
  const root = ref.base + "/api/v1/"
  const url = sessionURL(ref)
  function ensureActive() {
    if (!alive())
      throw new PanelError(() =>
        l(
          "已离开当前会话",
          "You left this session.",
          "已離開此工作階段",
          "セッションを退出しました。",
          "Vous avez quitté cette session.",
          "आप इस सत्र से बाहर आ गए हैं।",
        ),
      )
  }
  async function send(path: string, init?: RequestInit, timeoutMs = 15000) {
    ensureActive()
    const deadline = AbortSignal.timeout(timeoutMs)
    const result = await request(path, {
      ...init,
      signal: AbortSignal.any([controller.signal, deadline, ...(init?.signal ? [init.signal] : [])]),
    }).catch((error) => {
      if (deadline.aborted && alive())
        throw new PanelError(() =>
          l(
            "请求超时，请刷新并确认当前状态。",
            "The request timed out. Refresh to check the current state.",
            "請求逾時，請重新整理並確認目前的狀態。",
            "リクエストがタイムアウトしました。更新して現在の状態を確認してください。",
            "Le délai a expiré. Actualisez la page pour vérifier l’état actuel.",
            "अनुरोध का समय समाप्त हो गया। मौजूदा स्थिति जाँचने के लिए रीफ़्रेश करें।",
          ),
        )
      throw error
    })
    ensureActive()
    return result
  }
  async function read<T>(path: string, init?: RequestInit, timeoutMs?: number): Promise<T> {
    const result = await send(path, init, timeoutMs)
    if (result.status === 204) return undefined as T
    try {
      return await result.json()
    } catch {
      // A parser error can include bytes from an untrusted response.
      requireRecord(false)
    }
  }
  async function run(work: () => Promise<void>) {
    if (!alive() || pending()) return
    error.set("")
    pending.set(true)
    try {
      await work()
    } catch (e) {
      if (alive())
        error.set(
          e instanceof PanelError
            ? e.translate
            : e instanceof BambooResponseError
              ? () => e.translate()
              : e instanceof Error
                ? e.message
                : () =>
                    l(
                      "无法读取服务信息",
                      "Cannot read service information.",
                      "無法讀取服務資訊",
                      "サービス情報を取得できません。",
                      "Informations sur le service indisponibles.",
                      "सेवा की जानकारी उपलब्ध नहीं है।",
                    ),
        )
    } finally {
      if (alive()) pending.set(false)
    }
  }
  return { ref, root, url, read, send, run, alive, pending, error }
}
