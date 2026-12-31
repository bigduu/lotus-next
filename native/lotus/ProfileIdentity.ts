import { batch, signal } from "nsh"
import { activeBundledEngine, isBundledEngine } from "./Transport"

// Only the bundled supervisor can bind a profile. A user-entered loopback URL
// is insufficient, even if it happens to use the same port.
export const nativeProfileId = signal<string | undefined>(undefined)

const imported = signal<string | undefined>(undefined)
const legacy = signal(false)
const visit = signal(0)
let plannedStop = -1

// The application has already reviewed this visit before stopping the
// writer for a handoff, installation or quit. Keep revocation unchanged.
export function stopManagedProfile() {
  plannedStop = visit()
  bindProfile()
}

export function bindProfile(id?: string, transferred = false) {
  batch(() => {
    legacy.set(false)
    imported.set(transferred ? id : undefined)
    nativeProfileId.set(id)
    visit.update((value) => value + 1)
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
  if (!isBundledEngine(base)) return
  // Suspended panes still need to observe the next verified binding.
  const id = nativeProfileId()
  return activeBundledEngine(base) ? id : undefined
}

// A reconnect can reuse the port and profile id while reads from the
// previous supervisor are still pending. Only verified profiles can
// recover in-memory content across those visits.
export function profileVisit(base: string) {
  if (!isBundledEngine(base)) return
  const epoch = visit(), id = nativeProfileScope(base)
  return {
    id,
    ephemeral: "visit." + epoch,
    stoppedByApp: () => plannedStop === epoch,
    current: () => visit() === epoch && profileAvailable(base) && nativeProfileScope(base) === id,
  }
}
