import { openUrl } from "nsh"
import { localize } from "./preferences"
import type { Conversation } from "./conversation"

export async function openDubhive(c: Conversation, url = "http://127.0.0.1:4317/") {
  if (!c.owner() || !url) return
  try {
    if ((await openUrl(url)).opened) return
  } catch {
    // Leave the address available when macOS cannot open the browser.
  }
  c.notice.set(localize("无法打开 Dubhive", "Could not open Dubhive", "無法開啟 Dubhive",
    "Dubhive を開けません", "Impossible d’ouvrir Dubhive", "Dubhive नहीं खुला") + " · " + url)
}
