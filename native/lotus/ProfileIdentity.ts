import { signal } from "nsh"
import { activeBundledEngine } from "./Transport"

// Only the bundled supervisor can bind a profile. A user-entered loopback URL
// is insufficient, even if it happens to use the same port.
export const nativeProfileId = signal<string | undefined>(undefined)

export function nativeProfileScope(base: string) {
  return activeBundledEngine(base) ? nativeProfileId() : undefined
}
