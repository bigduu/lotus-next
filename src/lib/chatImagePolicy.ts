import { resolveAdmittedModelRef, type ProviderInstancesConfig } from "../shared/types/providerConfig"
import type { ProviderModelRef } from "../shared/types/providerModelRef"

export const chatLimitBytes = 25 * 1024 * 1024

export function exceedsChatLimit<T extends { images?: readonly { base64: string }[] }>(request: T): boolean {
  if (!request.images?.length) return false
  // Base64 is ASCII and never needs JSON escaping. Measure the envelope without copying the payload.
  const payload = request.images.reduce((bytes, image) => bytes + image.base64.length, 0)
  if (payload > chatLimitBytes) return true
  const envelope = { ...request, images: request.images.map(image => ({ ...image, base64: "" })) }
  return payload + new TextEncoder().encode(JSON.stringify(envelope)).length > chatLimitBytes
}

export function imageRoute(snapshot: ProviderInstancesConfig | null, model?: ProviderModelRef | null) {
  if (!model || !snapshot) return "unknown"
  const provider = snapshot.instances.find(entry => entry.id === model.provider && entry.enabled)
  const direct = provider?.config.model_capabilities?.[model.model]?.supports_vision
  if (direct === true) return "direct"
  if (!provider || direct !== false) return "unknown"
  const legacy = provider.config.vision_model
  const fallback = snapshot.defaults?.vision ?? (typeof legacy === "string" && legacy.trim()
    ? { provider: model.provider, model: legacy.trim() } : undefined)
  if (!fallback || !resolveAdmittedModelRef(snapshot, fallback)) return "unsupported"
  const target = snapshot.instances.find(entry => entry.id === fallback.provider)
  return target?.config.model_capabilities?.[fallback.model]?.supports_vision === false ? "unsupported" : fallback
}
