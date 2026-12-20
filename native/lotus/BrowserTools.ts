import { browserText } from "./BrowserLabels"
import type { BrowserState, BrowserDomSnapshot, BrowserInput } from "../../src/services/browser/types"
import { playwrightKey } from "../../src/lib/browserInput"
import type { KeyEvent } from "nsh"
export function samePage(a: BrowserState, b: BrowserState | null) {
  return (
    b !== null &&
    a.page_epoch === b.page_epoch &&
    a.active_tab_id === b.active_tab_id &&
    a.profile_mode === b.profile_mode &&
    a.storage_shared === b.storage_shared &&
    a.native_view_id === b.native_view_id
  )
}
export function verifiedDom(page: BrowserState, snapshot: BrowserDomSnapshot) {
  if (
    !snapshot ||
    snapshot.page_epoch !== page.page_epoch ||
    (snapshot.active_tab_id ?? "") !== (page.active_tab_id ?? "") ||
    typeof snapshot.snapshot !== "string" ||
    snapshot.snapshot.length > 2 * 1024 * 1024 ||
    typeof snapshot.url !== "string" ||
    typeof snapshot.title !== "string"
  )
    throw Error(browserText("invalidDOM"))
  return snapshot
}
export async function verifiedScreenshot(page: BrowserState, response: Response) {
  return (await readPageImage(page, response)).data
}
export async function readPageImage(page: BrowserState, response: Response) {
  const raw = response.headers.get("X-Page-Epoch"),
    tab = response.headers.get("X-Tab-Id")
  if (
    !raw ||
    !/^\d+$/.test(raw) ||
    Number(raw) !== page.page_epoch ||
    (tab ?? "") !== (page.active_tab_id ?? "") ||
    response.headers.get("content-type")?.toLowerCase().split(";")[0] !== "image/jpeg"
  )
    throw Error(browserText("unknownSource"))
  const blob = await response.blob()
  if (!blob.size || blob.size > 24 * 1024 * 1024) throw Error(browserText("invalidScreenshot"))
  const data = new Uint8Array(await blob.arrayBuffer())
  if (data[0] !== 255 || data[1] !== 216 || data[2] !== 255) throw Error(browserText("invalidImage"))
  return { blob, data }
}
export function keyInput(e: Pick<KeyEvent, "key" | "modifiers" | "isComposing">): BrowserInput | null {
  if (e.isComposing || !e.key || ["Unidentified", "Dead", "Process", "Meta", "Control", "Alt", "Shift"].includes(e.key))
    return null
  const { control, platform, alt, shift } = e.modifiers
  if (!control && !platform && !alt && Array.from(e.key).length === 1) return { kind: "type", text: e.key }
  return {
    kind: "key",
    key: playwrightKey({ key: e.key, ctrlKey: control, metaKey: platform, altKey: alt, shiftKey: shift }),
  }
}
