import { getBackendStorageScope } from "@services/api"
import { providerStore, type ProviderCreateAttempt } from "@shared/store/appStore/slices/providerState"
import type { CreateProviderInstanceRequest } from "@shared/types/providerConfig"

const storageKey = (scope: string) => `lotus-next.pending-provider-create.v1:${scope}`
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
// The original payload contains a credential. Keep it module-private and
// in memory for an explicit retry, outside the observable provider store.
let originalRequest: { scope: string; operationId: string | null; request: CreateProviderInstanceRequest } | undefined

export function readProviderCreateRequest(attempt: ProviderCreateAttempt): CreateProviderInstanceRequest | undefined {
  return originalRequest?.scope === attempt.scope && originalRequest.operationId === attempt.operationId
    ? originalRequest.request : undefined
}

export function newProviderCreateOperationId(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID()
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6]! & 15) | 64
  bytes[8] = (bytes[8]! & 63) | 128
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-")
}

export function restoreProviderCreateAttempt(): ProviderCreateAttempt | null {
  const scope = getBackendStorageScope()
  const current = providerStore.getState().pendingProviderCreate
  if (current?.scope === scope) return current
  try {
    const token = sessionStorage.getItem(storageKey(scope))
    if (!token || (token !== "legacy" && !uuid.test(token))) return null
    const attempt: ProviderCreateAttempt = {
      scope, operationId: token === "legacy" ? null : token, hasRequest: false, phase: "unconfirmed", checked: false,
    }
    providerStore.setState({ pendingProviderCreate: attempt })
    return attempt
  } catch { return null }
}

export function rememberProviderCreateAttempt(
  attempt: ProviderCreateAttempt | null,
  request?: CreateProviderInstanceRequest,
): void {
  const scope = getBackendStorageScope()
  if (attempt && attempt.scope !== scope) return
  if (!attempt?.hasRequest) originalRequest = undefined
  else if (request) originalRequest = { scope, operationId: attempt.operationId, request }
  providerStore.setState({ pendingProviderCreate: attempt })
  try {
    if (attempt) sessionStorage.setItem(storageKey(scope), attempt.operationId ?? "legacy")
    else sessionStorage.removeItem(storageKey(scope))
  } catch { /* The request stays available in memory for this page. */ }
}
