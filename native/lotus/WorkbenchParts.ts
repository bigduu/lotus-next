import { cleanup, signal } from "nsh"
import { request, sessionURL, type Connection } from "./BambooSession"
import type { Conversation } from "./conversation"

export function jsonBody(value: unknown, method = "POST"): RequestInit {
  return { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(value) }
}
export function safeId(value: string) {
  if (!value || value === "." || value === ".." || Array.from(value).some((c) => c.charCodeAt(0) < 32))
    throw Error("无效的标识符")
  return encodeURIComponent(value)
}
export function requireRecord(condition: unknown): asserts condition {
  if (!condition) throw Error("无法确认 Bamboo 返回的数据，请刷新")
}
export function withPanel(chat: Conversation) {
  // Each panel is remounted when its connection or selected session changes.
  const ref: Connection = { base: chat.base(), session: chat.selected() }
  const alive = () => !disposed && chat.base() === ref.base && chat.selected() === ref.session
  let disposed = false
  const controller = new AbortController()
  const error = signal(""),
    pending = signal(false)
  cleanup(() => {
    disposed = true
    controller.abort()
  })
  const root = ref.base + "/api/v1/"
  const url = sessionURL(ref)
  async function send(path: string, init?: RequestInit) {
    if (!alive()) throw Error("已离开当前会话")
    const result = await request(path, {
      ...init,
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000), ...(init?.signal ? [init.signal] : [])]),
    })
    if (!alive()) throw Error("已离开当前会话")
    return result
  }
  async function read<T>(path: string, init?: RequestInit): Promise<T> {
    const result = await send(path, init)
    return result.status === 204 ? (undefined as T) : result.json()
  }
  async function run(work: () => Promise<void>) {
    if (!alive() || pending()) return
    error.set("")
    pending.set(true)
    try {
      await work()
    } catch (e) {
      if (alive()) error.set(e instanceof Error ? e.message : "无法读取服务信息")
    } finally {
      if (alive()) pending.set(false)
    }
  }
  return { ref, root, url, read, send, run, alive, pending, error }
}
