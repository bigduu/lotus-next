import { localize as l } from "./preferences"
import type { BrowserBridge } from "./BrowserBridge"
import { computed, effect, signal } from "nsh"
import { nativeText } from "./locales/native"
import { connect as openSocket, type WebSocketConnection } from "websocket"

export type SignIn = { remote: boolean; method: "password" | "device"; secret: string }
type AuthHeaders = Record<string, string>
// Never put a credential in NSH storage, a URL, a request log or an error.
// A different origin, including a new port on localhost, gets no credentials.
const sessions = new Map<string, AuthHeaders>()
// Wake visible authorization guards on a login, rollback or engine revocation.
// Only the existing origin-specific identity comparison can admit a request.
const authorizationChanged = signal(0)
function setAuthorization(origin: string, auth?: AuthHeaders) {
  if (auth) sessions.set(origin, auth)
  else sessions.delete(origin)
  authorizationChanged.update(n => n + 1)
}
// An existing sign-in can belong to another pane. Do not infer that the
// local anonymous profile owns it from the absence of new credentials.
export function hasSignIn(origin: string) {
  return sessions.has(origin)
}
export function signOut(origin: string) {
  setAuthorization(origin)
}

// Only an owned, verified local engine may serve the reserved origin in a managed build.
// Abort old work on exit, including streams waiting to reconnect. Other hosts are independent.
export const managedOrigin = "http://127.0.0.1:49562"
let lease: AbortController | null | undefined
const tools = signal<BrowserBridge | null>(null)
// Hold an identity check for multi-step requests, never a copy of the credentials.
export function sameAuthorization(origin: string) {
  const account = sessions.get(origin), engine = origin === managedOrigin ? lease : undefined
  return () => account === sessions.get(origin) && (origin !== managedOrigin || (engine !== null && engine === lease))
}

// Subscribe only where the UI must invalidate an existing selection. A request
// checking its initial grant must never restart under a replacement account.
export function watchAuthorization(origin: string) {
  const current = sameAuthorization(origin)
  return () => {
    authorizationChanged()
    return current()
  }
}
// Capture an account only when the caller admits a connection. Observe
// replacements separately so a sign-in (or its rollback) can retire a
// visible visit but cannot grant access or trigger a second request.
export function connectionAuthorization(admitted: () => string | undefined) {
  const connection = computed(() => {
    const base = admitted()
    if (!base) return
    const same = sameAuthorization(base), retired = signal(false)
    return { watch: watchAuthorization(base), retired, current: () => !retired() && same() }
  })
  effect(() => {
    const grant = connection()
    if (grant && !grant.watch()) grant.retired.set(true)
  })
  return () => connection()?.current
}

export function browserAccess(origin: string) {
  return origin === managedOrigin ? tools() : null
}
export function browserEnabled(origin: string) {
  return !isBundledEngine(origin) || !!browserAccess(origin)
}
export function revokeEngine() {
  const previous = lease
  lease = null
  tools.set(null)
  signOut(managedOrigin)
  previous?.abort()
}
export function admitEngine(bridge?: BrowserBridge) {
  revokeEngine()
  const controller = new AbortController()
  lease = controller
  if (bridge)
    tools.set((session, page, command, locale, signal) => {
      if (lease !== controller) return Promise.resolve({ ok: false, code: "stale" })
      return bridge(session, page, command, locale, AbortSignal.any([signal, controller.signal]))
    })
}
export function isBundledEngine(origin: string) {
  return lease !== undefined && origin === managedOrigin
}
export function activeBundledEngine(origin: string) {
  return !!lease && origin === managedOrigin
}
function engineSignal(origin: string) {
  if (lease === undefined) return
  if (origin !== managedOrigin) {
    const url = new URL(origin)
    if (url.port === "49562" && /^(?:localhost\.?|127(?:\.\d+){3}|\[::1\])$/.test(url.hostname))
      throw Error(
        l(
          "请使用托管服务地址 127.0.0.1:49562",
          "Use the managed address 127.0.0.1:49562.",
          "請使用託管服務位址 127.0.0.1:49562。",
          "管理アドレス 127.0.0.1:49562 を使用してください。",
          "Utilisez l’adresse gérée 127.0.0.1:49562.",
          "प्रबंधित पता 127.0.0.1:49562 इस्तेमाल करें।",
        ),
      )
    return
  }
  if (lease === null)
    throw Error(
      l(
        "本地引擎尚未就绪",
        "The local engine is not ready.",
        "本機引擎尚未就緒。",
        "ローカルエンジンの準備ができていません。",
        "Le moteur local n’est pas prêt.",
        "स्थानीय इंजन अभी तैयार नहीं है।",
      ),
    )
  return lease?.signal
}
export function guardedFetch(url: string, init: RequestInit) {
  const epoch = engineSignal(new URL(url).origin)
  if (!epoch) return fetch(url, init)
  const signal = init.signal ? AbortSignal.any([epoch, init.signal]) : epoch
  return fetch(url, { ...init, signal }).then((response) => {
    epoch.throwIfAborted()
    return response
  })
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
  return guardedFetch(url, {
    ...init,
    headers,
    redirect: "error",
    credentials: "omit",
    signal: init?.signal ?? AbortSignal.timeout(timeoutMs),
  })
}

async function inspect(origin: string, headers: AuthHeaders) {
  const result = await guardedFetch(origin + "/api/v1/bootstrap", {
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
    throw Error(
      l(
        "请确认 Bamboo 服务地址和版本",
        "Check the Bamboo server address and version.",
        "請確認 Bamboo 服務位址與版本。",
        "Bamboo のアドレスとバージョンを確認してください。",
        "Vérifiez l’adresse et la version du serveur Bamboo.",
        "Bamboo सर्वर का पता और संस्करण जाँचें।",
      ),
    )
  return doc.auth
}

export async function signIn(origin: string, options: SignIn, current: () => boolean = () => true) {
  const initial = await inspect(origin, {})
  // A supervisor may rebind the same loopback origin while bootstrap is in
  // flight. Recheck the reviewed visit before each credential-bearing step.
  if (!current()) throw Error(nativeText("accessUnavailable"))
  let auth: AuthHeaders = {}
  if (options.remote && initial.policy === "open") throw Error(nativeText("remoteAuthRequired"))
  if (options.secret) {
    if (initial.policy !== "credential_required")
      throw Error(
        l(
          "服务未启用访问验证，请清空凭据后重试",
          "This server does not use authentication. Clear the credentials and retry.",
          "服務未啟用驗證，請清除憑證後重試。",
          "認証が無効です。認証情報を消去して再試行してください。",
          "Ce serveur ne demande pas d’authentification. Effacez les identifiants et réessayez.",
          "इस सर्वर पर प्रमाणीकरण बंद है। लॉगिन जानकारी हटाकर फिर कोशिश करें।",
        ),
      )
    if (options.method === "device") {
      if (initial.device_auth_enabled !== true || !/^[!-~]+$/.test(options.secret))
        throw Error(
          l(
            "请检查设备令牌与服务配置",
            "Check the device token and server settings.",
            "請檢查裝置權杖與服務設定。",
            "デバイストークンとサーバー設定を確認してください。",
            "Vérifiez le jeton de l’appareil et la configuration du serveur.",
            "डिवाइस टोकन और सर्वर सेटिंग जाँचें।",
          ),
        )
      auth = { Authorization: "Bearer " + options.secret }
    } else {
      if (initial.password_enabled !== true || initial.verify_path !== "/api/v1/bamboo/access/verify")
        throw Error(
          l(
            "该服务未启用密码验证",
            "Password authentication is disabled on this server.",
            "此服務未啟用密碼驗證。",
            "このサーバーではパスワード認証が無効です。",
            "L’authentification par mot de passe est désactivée sur ce serveur.",
            "इस सर्वर पर पासवर्ड प्रमाणीकरण बंद है।",
          ),
        )
      const r = await guardedFetch(origin + "/api/v1/bamboo/access/verify", {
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
      if (!r.ok || (await r.json())?.success !== true || !cookie)
        throw Error(
          l(
            "Bamboo 未确认访问密码，请重新验证",
            "Bamboo could not verify the password. Authenticate again.",
            "Bamboo 未確認存取密碼，請重新驗證。",
            "パスワードを確認できません。もう一度認証してください。",
            "Bamboo n’a pas pu vérifier le mot de passe. Authentifiez-vous à nouveau.",
            "Bamboo पासवर्ड की पुष्टि नहीं कर सका। फिर से प्रमाणीकरण करें।",
          ),
        )
      auth = { Cookie: cookie }
    }
  }
  if (!current()) throw Error(nativeText("accessUnavailable"))
  const verified = options.secret ? await inspect(origin, auth) : initial
  if (!current()) throw Error(nativeText("accessUnavailable"))
  if (
    !(verified.policy === "credential_required" && verified.request_state === "authenticated") &&
    !(verified.request_state === "local_bypass" && !options.remote)
  )
    throw Error(
      l(
        "请使用 Bamboo 访问密码或设备令牌登录",
        "Sign in with a Bamboo password or device token.",
        "請使用 Bamboo 存取密碼或裝置權杖登入。",
        "Bamboo パスワードまたはデバイストークンでログインしてください。",
        "Connectez-vous avec un mot de passe Bamboo ou un jeton d’appareil.",
        "Bamboo पासवर्ड या डिवाइस टोकन से साइन इन करें।",
      ),
    )
  const previous = sessions.get(origin)
  setAuthorization(origin, auth)
  return () => {
    if (sessions.get(origin) === auth) setAuthorization(origin, previous)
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
  if (url !== origin.replace(/^http/, "ws") + "/v2/stream")
    throw Error(
      l(
        "连接地址不匹配",
        "The connection address does not match.",
        "連線位址不符。",
        "接続先アドレスが一致しません。",
        "L’adresse de connexion ne correspond pas.",
        "कनेक्शन का पता मेल नहीं खाता।",
      ),
    )
  const epoch = engineSignal(origin)
  const auth = sessions.get(origin)
  if (!auth || !Object.keys(auth).length) {
    const socket = new WebSocket(url)
    if (epoch) {
      const stop = () => socket.close()
      epoch.addEventListener("abort", stop, { once: true })
      socket.addEventListener("close", () => epoch.removeEventListener("abort", stop), { once: true })
    }
    return socket as unknown as StreamSocket
  }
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
      epoch?.removeEventListener("abort", stop)
      if (conn) void conn.close().catch(() => {})
      socket.onclose?.()
    },
  }
  const stop = () => socket.close()
  epoch?.addEventListener("abort", stop, { once: true })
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
