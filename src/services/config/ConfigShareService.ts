import { apiClient, isApiError } from "../api"
import { settingsService } from "./SettingsService"
import { parseProviderInstancesConfig } from "@shared/types/providerConfig"
import type { ShareApplyRequest, ShareInput, ShareInventory, ShareOperation, SharePreviewResponse, ShareSelection, ShareRevisions } from "@shared/types/configShare"
import {
  ConfigShareError, SHARE_MODEL_REF_KEYS, validatePassphrase, validateInput, validatePreview,
  validateOperationId, validateOperation, validRevisions, providerRefreshObserved,
} from "./shareValidation"
export { ConfigShareError } from "./shareValidation"

const route = "/bamboo/config/share"
const options = (signal?: AbortSignal): RequestInit => ({
  cache: "no-store", headers: { "Cache-Control": "no-store" }, signal,
})
const safeFailure = (error: unknown, fallback: "unavailable" | "unconfirmed"): ConfigShareError => {
  if (error instanceof ConfigShareError) return error
  if (isApiError(error) && error.status === 409) return new ConfigShareError("stale")
  // share_busy (429) is guaranteed by Bamboo before this attempt enters
  // derivation or commit. The UI never replays an uncertain operation id.
  if (isApiError(error) && [400, 401, 403, 413, 422, 429].includes(error.status)) return new ConfigShareError("invalid")
  return new ConfigShareError(fallback)
}

export class ConfigShareService {
  /** Wait only for the server-owned saved configuration; never query a provider catalog. */
  async waitForProviderRefresh(revisions?: ShareRevisions): Promise<void> {
    if (!validRevisions(revisions)) throw new ConfigShareError("unavailable")
    const signal = AbortSignal.timeout(3_000)
    try {
      for (let attempt = 0; attempt < 15; attempt += 1) {
        const value = await apiClient.get<unknown>("/bamboo/config/live-health", options(signal))
        if (providerRefreshObserved(value, revisions)) return
        if (attempt < 14 && !signal.aborted) await new Promise<void>((resolve) => {
          const finish = () => { clearTimeout(timer); signal.removeEventListener("abort", finish); resolve() }
          const timer = setTimeout(finish, 200)
          signal.addEventListener("abort", finish, { once: true })
          if (signal.aborted) finish()
        })
        if (signal.aborted) break
      }
    } catch { throw new ConfigShareError("unavailable") }
    throw new ConfigShareError("unavailable")
  }

  async inventory(): Promise<ShareInventory> {
    try {
      const [rawProviders, env] = await Promise.all([settingsService.getProviderInstances(), settingsService.getEnvVars()])
      const snapshot = parseProviderInstancesConfig(rawProviders)
      // Match Bamboo's configured_provider_routing_key: exact id, selected
      // default of that type, then the lexical first enabled instance.
      const instancesById = new Map(snapshot.instances.map((instance) => [instance.id, instance]))
      const retiredAliases = new Set(snapshot.retired_provider_aliases)
      const selected = instancesById.get(snapshot.default_provider_instance_id ?? "")
      const routingId = (provider: string): string | undefined => {
        const normalized = provider.trim()
        if (instancesById.has(normalized)) return normalized
        if (retiredAliases.has(normalized)) return undefined
        if (selected?.type === normalized) return selected.id
        return snapshot.instances.filter((candidate) => candidate.enabled && candidate.type === normalized)
          .map((candidate) => candidate.id).sort()[0]
      }
      // Store only display metadata. Existing GETs never supply API keys.
      return {
        providers: snapshot.instances.map(({ id, label, type }) => ({ id, label, type })),
        scenarios: SHARE_MODEL_REF_KEYS.flatMap((name) => {
          const ref = snapshot.defaults?.[name]
          const provider = ref && routingId(ref.provider)
          return ref && provider ? [{ name, provider, model: ref.model }] : []
        }),
        subagent_models: Object.entries(snapshot.defaults?.subagent_models ?? {}).flatMap(([name, ref]) => {
          const provider = routingId(ref.provider)
          return provider ? [{ name, provider, model: ref.model }] : []
        }),
        env: env.entries.map(({ name, secret, has_value }) => ({ name, secret, has_value })),
      }
    } catch { throw new ConfigShareError("unavailable") }
  }

  async export(selection: ShareSelection, includeSecrets: boolean, passphrase?: string, signal?: AbortSignal): Promise<string> {
    validatePassphrase(passphrase)
    const hasSecrets = selection.provider_api_keys.length > 0 || Object.values(selection.env).some(Boolean)
    if (hasSecrets && (!includeSecrets || !passphrase)) throw new ConfigShareError("invalid")
    try {
      const result = await apiClient.postOnce<{ share_string: string }>(`${route}/export`, {
        selection, include_secrets: includeSecrets, ...(passphrase ? { passphrase } : {}),
      }, options(signal))
      if (!result || typeof result.share_string !== "string") throw new ConfigShareError("unavailable")
      validateInput({ share_string: result.share_string })
      return result.share_string
    } catch (error) { throw safeFailure(error, "unavailable") }
  }

  async preview(input: ShareInput, signal?: AbortSignal): Promise<SharePreviewResponse> {
    validateInput(input)
    try {
      return validatePreview(await apiClient.postOnce<unknown>(`${route}/preview`, input, options(signal)))
    } catch (error) { throw safeFailure(error, "unavailable") }
  }

  async apply(request: ShareApplyRequest): Promise<ShareOperation> {
    validateInput(request)
    validateOperationId(request.operation_id)
    try {
      return validateOperation(await apiClient.postOnce<unknown>(`${route}/apply`, request, options()), request.operation_id)
    } catch (error) { throw safeFailure(error, "unconfirmed") }
  }

  async operation(operationId: string): Promise<ShareOperation> {
    validateOperationId(operationId)
    try {
      return validateOperation(await apiClient.get<unknown>(`${route}/operations/${operationId}`, options()), operationId)
    } catch (error) { throw safeFailure(error, "unconfirmed") }
  }
}
export const configShareService = new ConfigShareService()
