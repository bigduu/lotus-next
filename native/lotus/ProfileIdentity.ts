import { batch, signal } from "nsh"
import { activeBundledEngine } from "./Transport"

// Only the bundled supervisor can bind a profile. A user-entered loopback URL
// is insufficient, even if it happens to use the same port.
export const nativeProfileId = signal<string | undefined>(undefined)

const imported = signal<string | undefined>(undefined)
export function bindProfile(id?: string, transferred = false) {
  batch(() => {
    imported.set(transferred ? id : undefined)
    nativeProfileId.set(id)
  })
}

export function importedProfile(base: string) {
  const id = nativeProfileScope(base)
  return !!id && id === imported()
}

export function nativeProfileScope(base: string) {
  return activeBundledEngine(base) ? nativeProfileId() : undefined
}
