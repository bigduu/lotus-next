import { signal, Storage } from "nsh"
import { nativeProfileScope } from "./ProfileIdentity"
import { ensure, SettingError } from "./ProviderAPI"
import { localize as l, text } from "./preferences"

// Store only an opaque operation ID. Origins, provider details, keys and
// selections never go into the journal. Separate managed data directories
// remain separate even though the bundled listener always uses the same port.
function key(origin: string) {
  const profile = nativeProfileScope(origin)
  const scope = profile ? "profile:" + profile : "origin:" + origin
  return "lotus.pending-chat-default.v1." + crypto.createHash("sha256").update(scope).digest("hex")
}

const pending = signal<ReadonlySet<string>>(new Set())
const checking = new Set<string>()
const reads = new Map<string, object>()
const unavailable = () =>
  l(
    "无法保存待验证状态。请检查本机存储后再验证，默认模型未更改。",
    "Could not store verification progress. Check local storage and try again. The default was not changed.",
    "無法儲存待驗證狀態。請檢查本機儲存空間後再驗證，預設模型未變更。",
    "確認状況を保存できません。端末のストレージを確認してください。既定のモデルは変更されていません。",
    "Vérification non enregistrée. Vérifiez le stockage local. Le modèle par défaut reste inchangé.",
    "सत्यापन सहेजा नहीं जा सका। स्थानीय स्टोरेज जाँचें। डिफ़ॉल्ट मॉडल नहीं बदला गया।",
  )

function mark(id: string, value: boolean) {
  const next = new Set(pending())
  if (value) next.add(id)
  else next.delete(id)
  pending.set(next)
}

export function modelPending(base: string) {
  return !!base && pending().has(key(base))
}

export async function readVerification(base: string) {
  const id = key(base)
  if (checking.has(id)) return pending().has(id)
  const read = {}
  reads.set(id, read)
  const token = await Storage.getItem(id).catch(() => undefined)
  // A slow read must never supersede a newer write, confirmation or read.
  if (reads.get(id) === read) {
    reads.delete(id)
    if (id === key(base)) mark(id, token !== null)
  }
  if (token === undefined) throw new SettingError(unavailable())
  return pending().has(id)
}

export async function withVerification<T>(
  base: string,
  active: () => boolean,
  verify: (attempt: {
    pending: boolean
    check(): Promise<void>
    beforeWrite(): Promise<void>
  }) => Promise<T>,
) {
  const id = key(base)
  const unconfirmed = text("model_probe_unconfirmed")
  const current = () => active() && id === key(base)
  ensure(current() && !checking.has(id), unconfirmed)
  reads.delete(id)
  checking.add(id)
  try {
    let token = await Storage.getItem(id).catch(() => { throw new SettingError(unavailable()) })
    const check = async () => {
      const stored = await Storage.getItem(id).catch(() => undefined)
      ensure(current() && stored === token, unconfirmed)
    }
    if (token) mark(id, true)
    ensure(current(), unconfirmed)
    const confirmed = await verify({
      pending: !!token,
      check,
      async beforeWrite() {
        await check()
        token = crypto.randomUUID()
        await Storage.setItem(id, token).catch(() => { throw new SettingError(unavailable()) })
        mark(id, true)
        await check()
      },
    })
    await check()
    if (token) {
      await Storage.removeItem(id).catch(() => { throw new SettingError(unconfirmed) })
      token = null
      await check()
    }
    mark(id, false)
    return confirmed
  } finally {
    checking.delete(id)
  }
}
