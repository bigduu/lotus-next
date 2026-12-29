import { batch, signal } from "nsh"
import { activeBundledEngine, isBundledEngine } from "./Transport"

// Only the bundled supervisor can bind a profile. A user-entered loopback URL
// is insufficient, even if it happens to use the same port.
export const nativeProfileId = signal<string | undefined>(undefined)

const imported = signal<string | undefined>(undefined)
const legacy = signal(false)

export function bindProfile(id?: string, transferred = false) {
  batch(() => {
    legacy.set(false)
    imported.set(transferred ? id : undefined)
    nativeProfileId.set(id)
  })
}

// A legacy desktop can view rooms once its host is admitted. Never assign
// unscoped drafts to an imported profile or reuse them after a restart.
export function bindLegacyHost() {
  batch(() => {
    bindProfile()
    legacy.set(true)
  })
}

export function profileAvailable(base: string) {
  const bound = !!nativeProfileId() || legacy()
  return !isBundledEngine(base) || (bound && activeBundledEngine(base))
}

export function importedProfile(base: string) {
  const id = nativeProfileScope(base)
  return !!id && id === imported()
}

export function nativeProfileScope(base: string) {
  return activeBundledEngine(base) ? nativeProfileId() : undefined
}
