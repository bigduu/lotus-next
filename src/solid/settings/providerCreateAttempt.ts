import { getBackendStorageScope } from "@services/api"
import { providerStore, type ProviderCreateAttempt } from "@shared/store/appStore/slices/providerState"
import type { CreateProviderInstanceRequest } from "@shared/types/providerConfig"

const storageKey = (scope: string) => `lotus-next.pending-provider-create.v1:${scope}`
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
type StoredAttempts = { active?: string; deferred?: string }
const unpersistedAttempts = new Map<string, StoredAttempts>()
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

function readStoredAttempts(scope: string): StoredAttempts {
  const current = unpersistedAttempts.get(scope)
  if (current) return current
  try {
    const saved = sessionStorage.getItem(storageKey(scope))
    if (!saved) return {}
    if (saved === "legacy" || uuid.test(saved)) return { active: saved }

    const tokens = JSON.parse(saved) as { active?: unknown; deferred?: unknown } | null
    return {
      active: typeof tokens?.active === "string" && (tokens.active === "legacy" || uuid.test(tokens.active))
        ? tokens.active : undefined,
      deferred: typeof tokens?.deferred === "string" && uuid.test(tokens.deferred) ? tokens.deferred : undefined,
    }
  } catch { return {} }
}

function restoredAttempt(scope: string, token: string): ProviderCreateAttempt {
  return {
    scope, operationId: token === "legacy" ? null : token,
    hasRequest: false, phase: "unconfirmed", verification: "unchecked",
  }
}

export function restoreProviderCreateAttempt(): ProviderCreateAttempt | null {
  const scope = getBackendStorageScope()
  const current = providerStore.getState().pendingProviderCreate
  if (current?.scope === scope) return current
  const saved = readStoredAttempts(scope).active
  if (!saved) return null
  const attempt = restoredAttempt(scope, saved)
  providerStore.setState({ pendingProviderCreate: attempt })
  return attempt
}

function storeAttempt(
  scope: string,
  attempt: ProviderCreateAttempt | null,
  deferred: string | undefined,
  request?: CreateProviderInstanceRequest,
): void {
  if (!attempt?.hasRequest) originalRequest = undefined
  else if (request) originalRequest = { scope, operationId: attempt.operationId, request }
  const active = attempt ? attempt.operationId ?? "legacy" : undefined
  const tokens = { active, deferred }
  // Move tokens in one storage write. Older entries contain only the active token.
  try {
    const saved = deferred ? JSON.stringify(tokens) : active
    if (saved) sessionStorage.setItem(storageKey(scope), saved)
    else sessionStorage.removeItem(storageKey(scope))
    unpersistedAttempts.delete(scope)
  } catch {
    unpersistedAttempts.set(scope, tokens)
  }
  providerStore.setState({ pendingProviderCreate: attempt })
}

export function rememberProviderCreateAttempt(
  attempt: ProviderCreateAttempt | null,
  request?: CreateProviderInstanceRequest,
): void {
  const scope = getBackendStorageScope()
  if (attempt && attempt.scope !== scope) return
  storeAttempt(scope, attempt, readStoredAttempts(scope).deferred, request)
}

export function deferProviderCreateAttempt(attempt: ProviderCreateAttempt): boolean {
  const scope = getBackendStorageScope()
  if (attempt.scope !== scope || !attempt.operationId || providerStore.getState().pendingProviderCreate !== attempt) return false
  const deferred = readStoredAttempts(scope).deferred
  if (deferred && deferred !== attempt.operationId) return false
  storeAttempt(scope, null, attempt.operationId)
  return true
}

export function resumeDeferredProviderCreateAttempt(): ProviderCreateAttempt | null {
  if (restoreProviderCreateAttempt()) return null
  const scope = getBackendStorageScope()
  const deferred = readStoredAttempts(scope).deferred
  if (!deferred) return null
  const attempt = restoredAttempt(scope, deferred)
  storeAttempt(scope, attempt, undefined)
  return attempt
}
