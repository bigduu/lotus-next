import { Storage } from "nsh"
import { createRuntimeEndpointSet } from "../../src/runtime/runtimeConfig"

// An opt-in address book entry is not a session. No authentication method,
// credential, URL path or query is stored, and startup never contacts this host.
const key = "lotus.connection.origin.v1"
export function rememberedOrigin(raw: string | null) {
  if (!raw) return ""
  try {
    const { origin } = createRuntimeEndpointSet(raw)
    const url = new URL(origin)
    return raw === origin && (url.protocol === "https:" || ["127.0.0.1", "localhost"].includes(url.hostname))
      ? origin
      : ""
  } catch {
    return ""
  }
}

let writes = Promise.resolve()
export async function readSavedOrigin() {
  await writes
  return rememberedOrigin(await Storage.getItem(key).catch(() => null))
}
export function saveVerifiedOrigin(requested: string, connected: string, remember: boolean) {
  if (!connected || !rememberedOrigin(connected)) return Promise.resolve()
  try {
    if (createRuntimeEndpointSet(requested).origin !== connected) return Promise.resolve()
  } catch {
    return Promise.resolve()
  }
  return saveOrigin(remember ? connected : "", connected)
}

export function saveOrigin(value: string, expected?: string) {
  const origin = rememberedOrigin(value)
  const job = writes.then(async () => {
    // Opting out on a different host must not discard a previous shortcut.
    if (!origin && expected && (await Storage.getItem(key)) !== expected) return
    if (!origin) await Storage.removeItem(key)
    else await Storage.setItem(key, origin)
  })
  writes = job.catch(() => {})
  return job
}
