import type { Attachment } from "@shared/store/appStore/slices/inputStateSlice"
import { resolveAdmittedModelRef, type ProviderInstancesConfig } from "@shared/types/providerConfig"
import type { ProviderModelRef } from "@shared/types/providerModelRef"
import { fileToAttachment } from "./chatImageAttachments"

export const chatLimitBytes = 25 * 1024 * 1024

export function exceedsChatLimit(request: { message: string; images?: readonly { base64: string }[] }): boolean {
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

export async function smallerCopy(image: Attachment): Promise<Attachment> {
  if (!/^image\/(jpeg|png)$/.test(image.type)) return image
  const source = new Image()
  source.src = `data:${image.type};base64,${image.base64}`
  await source.decode()
  const canvas = document.createElement("canvas")
  const scale = Math.min(1, 2048 / Math.max(source.naturalWidth, source.naturalHeight))
  canvas.width = Math.max(1, Math.round(source.naturalWidth * scale))
  canvas.height = Math.max(1, Math.round(source.naturalHeight * scale))
  const context = canvas.getContext("2d")
  if (!context) return image
  context.fillStyle = "white"
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.drawImage(source, 0, 0, canvas.width, canvas.height)
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/jpeg", 0.85))
  if (!blob || blob.type !== "image/jpeg" || blob.size >= image.size) return image
  const { id, name, type, size, base64 } = await fileToAttachment(
    new File([blob], image.name.replace(/\.[^.]+$/, "") + ".jpg", { type: blob.type }),
  )
  return { id, name, type, size, base64 }
}
