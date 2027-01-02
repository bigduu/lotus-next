import { boardLaunch } from "../../src/services/project/dubhiveTarget"
import { projectClient } from "./ProjectService"
import { openUrl } from "nsh"
import { localize } from "./preferences"
import type { Conversation } from "./conversation"

export async function openDubhive(c: Conversation, remote?: string) {
  if (!c.owner() || remote === "") return
  const base = c.base()
  const current = () => c.base() === base && c.owner()
  try {
    let url = remote
    if (url === undefined) {
      const api = projectClient(base, current)
      await api.owner()
      const launch = await api.call<{ url: string; code: string }>("dubhive/workspace", "POST", {
        op: "open", embedded: false,
      })
      url = boardLaunch(launch, base, false).href
    }
    if (!current() || (await openUrl(url)).opened) return
  } catch {
    // Launch URLs contain a one-time credential.
  }
  if (current()) c.notice.set(localize("无法打开 Dubhive", "Could not open Dubhive", "無法開啟 Dubhive",
    "Dubhive を開けません", "Impossible d’ouvrir Dubhive", "Dubhive नहीं खुला"))
}
