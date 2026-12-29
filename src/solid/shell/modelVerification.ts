import { getBackendStorageScope } from "@services/api"
import { createContext, createSignal, onCleanup, useContext } from "solid-js"

const key = (scope: string) => `lotus-next.pending-chat-default.v1:${scope}`

function read(scope: string) {
  try { return localStorage.getItem(key(scope)) }
  catch { return undefined }
}

// Keep probes local until a first-run Chat write is about to leave this renderer.
// A replacement renderer only needs an opaque attempt ID, never the draft or credentials.
export function createModelVerification() {
  const initial = getBackendStorageScope()
  const [pendingScope, setPendingScope] = createSignal<string | null>(read(initial) ? initial : null)
  let revision = 0
  return {
    observe() {
      // Another tab may start setup after this shell mounted. A removal alone
      // cannot verify our cached pair, so release only on a fresh load or probe.
      const check = () => {
        const scope = getBackendStorageScope()
        if (read(scope)) setPendingScope(scope)
      }
      const changed = (event: StorageEvent) => {
        if (event.key === key(getBackendStorageScope())) check()
      }
      window.addEventListener("storage", changed)
      check()
      return () => window.removeEventListener("storage", changed)
    },
    pending() {
      const scope = pendingScope()
      return scope !== null && scope === getBackendStorageScope()
    },
    begin(mounted: () => boolean) {
      const scope = getBackendStorageScope()
      const current = ++revision
      let token = read(scope)
      setPendingScope(scope)
      const isCurrent = () => mounted() && current === revision && scope === getBackendStorageScope() &&
        read(scope) === token
      return {
        isCurrent,
        beforeWrite() {
          if (!isCurrent()) return false
          try {
            const next = crypto.getRandomValues(new Uint32Array(4)).join("-")
            localStorage.setItem(key(scope), next)
            token = next
            return isCurrent()
          } catch { return false }
        },
        confirm() {
          if (!isCurrent()) return false
          if (token != null) {
            try { localStorage.removeItem(key(scope)) }
            catch { return false }
          }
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
