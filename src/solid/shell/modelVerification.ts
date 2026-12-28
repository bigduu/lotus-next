import { getBackendStorageScope } from "@services/api"
import { createContext, createSignal, onCleanup, useContext } from "solid-js"

// The draft outlives the Settings page and its tabs. Only a successful
// readback for the latest first-run attempt can release it for sending.
export function createModelVerification() {
  const [pendingScope, setPendingScope] = createSignal<string | null>(null)
  // The instance editor can check ownership before Solid flushes the signal.
  let revision = 0
  return {
    pending() {
      const scope = pendingScope()
      return scope !== null && scope === getBackendStorageScope()
    },
    begin(mounted: () => boolean) {
      const scope = getBackendStorageScope()
      const current = ++revision
      setPendingScope(scope)
      const isCurrent = () => mounted() && current === revision && scope === getBackendStorageScope()
      return {
        isCurrent,
        confirm() {
          if (!isCurrent()) return false
          ++revision
          setPendingScope(null)
          return true
        },
      }
    },
  }
}

export const ModelVerificationContext = createContext<ReturnType<typeof createModelVerification> | null>(null)

export function useModelVerification() {
  const verification = useContext(ModelVerificationContext) ?? createModelVerification()
  let mounted = true
  onCleanup(() => { mounted = false })
  return { pending: verification.pending, begin: () => verification.begin(() => mounted) }
}
