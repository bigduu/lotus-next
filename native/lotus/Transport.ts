import { connect as openSocket, type WebSocketConnection } from "websocket"

export type SignIn = { remote: boolean; method: "password" | "device"; secret: string }
type AuthHeaders = Record<string, string>
// Never put a credential in NSH storage, a URL, a request log or an error.
// A different origin, including a new port on localhost, gets no credentials.
const sessions = new Map<string, AuthHeaders>()
export function signOut(origin: string) {
  sessions.delete(origin)
}

export function sendRequest(url: string, init?: RequestInit, timeoutMs = 10000) {
  const target = new URL(url)
  const auth = sessions.get(target.origin)
  const headers = new Headers(init?.headers)
  if (
    auth &&
    (target.pathname.startsWith("/api/v1/") ||
      target.pathname.startsWith("/v1/bamboo/") ||
      target.pathname.startsWith("/v2/"))
  )
    for (const [k, v] of Object.entries(auth)) headers.set(k, v)
  return fetch(url, {
    ...init,
    headers,
    redirect: "error",
    credentials: "omit",
    signal: init?.signal ?? AbortSignal.timeout(timeoutMs),
  })
}

async function inspect(origin: string, headers: AuthHeaders) {
  const result = await fetch(origin + "/api/v1/bootstrap", {
    credentials: "omit",
    redirect: "error",
    headers,
    signal: AbortSignal.timeout(9000),
  })
  const doc = result.ok ? await result.json() : null
  if (
    doc?.schema_version !== 1 ||
    doc?.api?.canonical_base_path !== "/api/v1" ||
    doc?.server?.product !== "bamboo" ||
    !doc.auth
  )
    throw Error("请确认 Bamboo 服务地址和版本")
  return doc.auth
}

export async function signIn(origin: string, options: SignIn) {
  const initial = await inspect(origin, {})
  let auth: AuthHeaders = {}
  if (options.secret) {
    if (initial.policy !== "credential_required") throw Error("服务未启用访问验证，请清空凭据后重试")
    if (options.method === "device") {
      if (initial.device_auth_enabled !== true || /[\x00-\x20\x7f]/.test(options.secret))
        throw Error("请检查设备令牌与服务配置")
      auth = { Authorization: "Bearer " + options.secret }
    } else {
      if (initial.password_enabled !== true || initial.verify_path !== "/api/v1/bamboo/access/verify")
        throw Error("该服务未启用密码验证")
      const r = await fetch(origin + "/api/v1/bamboo/access/verify", {
        method: "POST",
        credentials: "omit",
        redirect: "error",
        signal: AbortSignal.timeout(15000),
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: options.secret }),
      })
      const cookie = r.headers
        .getSetCookie()
        .map((v) => v.split(";")[0])
        .find((v) => /^bamboo_access_verified=[^\s;,]+$/.test(v))
      if (!r.ok || (await r.json())?.success !== true || !cookie) throw Error("Bamboo 未确认访问密码，请重新验证")
      auth = { Cookie: cookie }
    }
  }
  const verified = options.secret ? await inspect(origin, auth) : initial
  if (
    !(verified.policy === "credential_required" && verified.request_state === "authenticated") &&
    !(verified.request_state === "local_bypass" && !options.remote)
  )
    throw Error("请使用 Bamboo 访问密码或设备令牌登录")
  const previous = sessions.get(origin)
  sessions.set(origin, auth)
  return () => {
    if (sessions.get(origin) === auth) {
      if (previous) sessions.set(origin, previous)
      else sessions.delete(origin)
    }
  }
}

export type StreamSocket = {
  onopen: (() => void) | null
  onclose: (() => void) | null
  onerror: (() => void) | null
  onmessage: ((msg: { data: unknown }) => void) | null
  send: (data: string) => void
  close: () => void
}
export function streamSocket(origin: string, url: string): StreamSocket {
  const auth = sessions.get(origin)
  if (!auth || !Object.keys(auth).length) return new WebSocket(url) as unknown as StreamSocket
  if (url !== origin.replace(/^http/, "ws") + "/v2/stream") throw Error("连接地址不匹配")
  let conn: WebSocketConnection | undefined,
    closed = false
  const socket: StreamSocket = {
    onopen: null,
    onclose: null,
    onerror: null,
    onmessage: null,
    send(data) {
      if (!closed && conn) void conn.write(data).catch(() => socket.close())
    },
    close() {
      if (closed) return
      closed = true
      if (conn) void conn.close().catch(() => {})
      socket.onclose?.()
    },
  }
  void openSocket(url, { headers: auth })
    .then(async (channel) => {
      if (closed) {
        await channel.close()
        return
      }
      conn = channel
      socket.onopen?.()
      while (!closed) {
        const data = await channel.read()
        if (data === null) break
        if (!closed) socket.onmessage?.({ data })
      }
    })
    .catch(() => {
      if (!closed) socket.onerror?.()
    })
    .finally(() => socket.close())
  return socket
}
