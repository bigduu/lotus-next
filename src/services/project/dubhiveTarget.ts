import type { DubhiveClient } from "./types"

// Open the paired Hub only. Do not send project handles to a default board.
export function dubhiveTarget(client: DubhiveClient | undefined): string {
  if (!client?.target_url) return ""
  try {
    const url = new URL(client.target_url)
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
    if (url.protocol !== "https:" && !(local && url.protocol === "http:")) return ""
    if (url.username || url.password || url.hash || url.pathname !== "/") return ""
    const id = url.searchParams.get("device") ?? ""
    if (!/^[a-f0-9-]{36}$/.test(id) || !/^[a-f0-9-]{36}$/.test(client.target_id)) return ""
    const target = url.origin + "/?project=" + client.target_id + "&view=devices&device=" + id
    return target === client.target_url ? target : ""
  } catch {
    return ""
  }
}

export function boardLaunch({ url, code }: { url: string; code: string }, caller: string, embedded: boolean) {
  const target = new URL(url)
  const parent = new URL(caller)
  if (target.origin !== url || target.protocol !== "http:" || !target.port || target.port === "0" ||
      target.hostname !== (embedded ? parent.hostname : "127.0.0.1") ||
      !["localhost", "127.0.0.1"].includes(target.hostname) || typeof code !== "string" ||
      !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(code) || target.origin === parent.origin) {
    throw Error("Invalid local board")
  }
  target.pathname = "/lotus-launch.html"
  if (embedded) target.searchParams.set("parent", parent.origin)
  target.hash = code
  return target
}
