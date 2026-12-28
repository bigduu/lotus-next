import { getBackendStorageScope } from "@services/api"
import { createContext, createSignal, useContext } from "solid-js"

// The draft outlives the Settings page and its tabs. Only a successful
// readback for the latest first-run attempt can release it for sending.
export function createModelVerification() {
  const [attempt, setAttempt] = createSignal<{ scope: string } | null>(null)
  return {
    pending() {
      const current = attempt()
      return current !== null && current.scope === getBackendStorageScope()
    },
    begin() {
      const current = { scope: getBackendStorageScope() }
      setAttempt(current)
      return () => {
        if (attempt() !== current || current.scope !== getBackendStorageScope()) return false
        setAttempt(null)
        return true
      }
    },
  }
}

export const ModelVerificationContext = createContext<ReturnType<typeof createModelVerification> | null>(null)
export const useModelVerification = () => useContext(ModelVerificationContext) ?? createModelVerification()
