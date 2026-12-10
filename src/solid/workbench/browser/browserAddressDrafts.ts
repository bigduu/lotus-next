import { normalizeBrowserAddress } from "@/lib/browserInput"
import { readBrowserProfileReport } from "@services/browser/profileMode"
import type { BrowserState } from "@services/browser/types"

export type BrowserAddressDraftSlot = "entry" | "legacy" | `tab:${string}`
export type BrowserAddressDraftScope = { storageKey: string; profile: string }

const storageKey = (workbenchScope: string) => `${workbenchScope}:browser-addresses`

export function browserAddressDraftScope(
  workbenchScope: string | null,
  state: Pick<BrowserState, "tabs" | "profile_mode" | "storage_shared"> | null,
): BrowserAddressDraftScope | null {
  if (!workbenchScope || !state) return null
  const report = readBrowserProfileReport(state)
  if (report.kind === "invalid") return null
  const profile = report.kind === "reported" ? report.mode : "unreported"
  return { storageKey: storageKey(workbenchScope), profile: `${state.tabs ? "tabs" : "legacy"}:${profile}` }
}

export function sameBrowserAddressDraftScope(first: BrowserAddressDraftScope | null, second: BrowserAddressDraftScope | null): boolean {
  return first?.storageKey === second?.storageKey && first?.profile === second?.profile
}

function eligibleAddress(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 4096) return false
  const address = normalizeBrowserAddress(value)
  if (!address) return false
  const url = new URL(address)
  // Keep credential fields and potentially sensitive query/fragment data in memory.
  return !url.username && !url.password && !url.search && !url.hash
}

function read(scope: BrowserAddressDraftScope | null): Map<BrowserAddressDraftSlot, string> {
  const entries = new Map<BrowserAddressDraftSlot, string>()
  if (!scope) return entries
  try {
    const value = JSON.parse(sessionStorage.getItem(scope.storageKey) ?? "null")
    if (value?.profile !== scope.profile || !Array.isArray(value.entries)) return entries
    for (const item of value.entries) {
      if (!Array.isArray(item) || item.length !== 2) continue
      const [slot, address] = item
      if ((slot === "entry" || slot === "legacy" || typeof slot === "string" && slot.startsWith("tab:")) && eligibleAddress(address)) {
        entries.set(slot as BrowserAddressDraftSlot, address)
      }
    }
  } catch {
    // Storage can be unavailable in this browser context.
  }
  return entries
}

function write(scope: BrowserAddressDraftScope, entries: Map<BrowserAddressDraftSlot, string>) {
  try {
    if (entries.size) sessionStorage.setItem(scope.storageKey, JSON.stringify({ profile: scope.profile, entries: [...entries] }))
    else sessionStorage.removeItem(scope.storageKey)
  } catch {
    // Entering an address still works when local storage is unavailable.
  }
}

export function readBrowserAddressDraft(scope: BrowserAddressDraftScope | null, slot: BrowserAddressDraftSlot): string | undefined {
  return read(scope).get(slot)
}

export function writeBrowserAddressDraft(scope: BrowserAddressDraftScope | null, slot: BrowserAddressDraftSlot, address: string) {
  if (!scope) return
  const entries = read(scope)
  if (eligibleAddress(address)) entries.set(slot, address)
  else entries.delete(slot)
  write(scope, entries)
}

export function discardBrowserAddressDraft(scope: BrowserAddressDraftScope | null, slot: BrowserAddressDraftSlot, expected?: string) {
  if (!scope) return
  const entries = read(scope)
  if ((expected === undefined || entries.get(slot) === expected) && entries.delete(slot)) write(scope, entries)
}

export function reconcileBrowserAddressDrafts(scope: BrowserAddressDraftScope, tabIds: readonly string[] | undefined) {
  const entries = read(scope)
  const allowed = new Set<BrowserAddressDraftSlot>(["entry"])
  if (tabIds) for (const id of tabIds) allowed.add(`tab:${id}`)
  else allowed.add("legacy")
  for (const slot of entries.keys()) {
    if (!allowed.has(slot)) entries.delete(slot)
  }
  write(scope, entries)
}

export function discardBrowserAddressDrafts(workbenchScope: string) {
  try { sessionStorage.removeItem(storageKey(workbenchScope)) } catch {
    // Storage can be unavailable in this browser context.
  }
}
