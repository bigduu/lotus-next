import { computed, signal } from "nsh"
import { chatLimitBytes, imageRoute } from "../../src/lib/chatImagePolicy"
import type { ProviderInstancesConfig, ProviderKind } from "../../src/shared/types/providerConfig"
import type { Attachment } from "./attachments"
import type { PickerModelRef } from "./modelEffort"
import { loadSnapshot, maskedOriginKey, type Snapshot } from "./ProviderAPI"
import { localize, text } from "./preferences"

// Keep only the fields needed to check the route. The endpoint comparison
// remains private to this controller: never include it in UI, drafts or requests.
type Projection = ProviderInstancesConfig & { destinations: Map<string, string> }
function project(snapshot: Snapshot): Projection {
  const { chat, vision } = snapshot.routes
  return {
    destinations: new Map(snapshot.instances.flatMap(instance => {
      const { enabled, id, type, fields, hiddenOrigin } = instance
      const endpoint = hiddenOrigin ? maskedOriginKey(instance) : fields.base_url
      if (!enabled || (hiddenOrigin && !endpoint)) return []
      return [[id, JSON.stringify([type, endpoint, hiddenOrigin, fields.target_provider])] as const]
    })),
    default_provider_instance_id: snapshot.primary,
    defaults: chat.model ? { chat, vision: vision.model ? vision : undefined } : undefined,
    instances: snapshot.instances.map(({ id, label, type, enabled, models, fields, visionSupport }) => ({
      id, label, type: type as ProviderKind, enabled,
      config: {
        runtime_models: models,
        vision_model: fields.vision_model,
        model_capabilities: Object.fromEntries(
          Object.entries(visionSupport).map(([model, supports_vision]) => [model, { supports_vision }]),
        ),
      },
    })),
  }
}

export const reviewImages = () => localize(
  "无法确认图片发送目标。草稿已保留，请核对模型后再发送。",
  "Could not confirm the image destination. Your draft is intact. Check the model before sending.",
  "無法確認圖片傳送目標。草稿已保留，請核對模型後再傳送。",
  "画像の送信先を確認できません。下書きは保持されています。モデルを確認してから送信してください。",
  "Destination des images non confirmée. Le brouillon est conservé. Vérifiez le modèle avant l’envoi.",
  "चित्र का गंतव्य सत्यापित नहीं हुआ। ड्राफ़्ट बरकरार है। भेजने से पहले मॉडल जाँचें।",
)

export function imageAdmission(
  images: () => Attachment[], owner: () => boolean, model: () => PickerModelRef | null | undefined,
) {
  const config = signal<Projection | null>(null)
  const update = (snapshot?: Snapshot) => config.set(snapshot ? project(snapshot) : null)
  const destination = computed(() => {
    const snapshot = owner() ? config() : null
    const selected = model()
    const ref = selected === undefined ? snapshot?.defaults?.chat : selected
    const route = imageRoute(snapshot, ref)
    const message = route === "unknown" ? text("image_route_unknown")
      : route === "unsupported" ? text("image_route_unsupported")
      : route === "direct" ? ""
      : text("image_route_fallback").replace("{{model}}", () => route.provider + " / " + route.model)
    return {
      verified: !!ref && !!snapshot?.destinations.has(ref.provider) &&
        (typeof route === "string" || snapshot.destinations.has(route.provider)),
      blocked: route === "unsupported",
      message,
      identity: JSON.stringify([
        ref?.provider, ref?.model, ref && snapshot?.destinations.get(ref.provider),
        typeof route === "string" ? route : [route.provider, route.model, snapshot?.destinations.get(route.provider)],
      ]),
    }
  })
  // A pending upload may be checked before its images have been restored
  // into the editor. Compare the route independently of the visible chips.
  const routeKey = computed(() => {
    const value = destination()
    return value.verified ? crypto.createHash("sha256").update(value.identity).digest("hex") : undefined
  })
  const assessment = computed(() => {
    if (!images().length) return
    if (images().reduce((n, image) => n + image.base64.length, 0) > chatLimitBytes)
      return { blocked: true, message: text("image_request_limit"), identity: undefined }
    return destination()
  })
  const status = computed(() => {
    const value = assessment()
    return value && { blocked: value.blocked, message: value.message }
  })
  // If the reviewed destination changed elsewhere, reveal the new one and
  // require a new send gesture. Never override the chat model with Vision.
  function review(base: string, active: () => boolean) {
    const seen = assessment()
    if (!seen) return
    const original = images()
    const current = () => active() && original === images() && !seen.blocked && assessment()?.identity === seen.identity
    async function verify() {
      const before = config()
      if (before && owner()) {
        const next = await loadSnapshot(base)
        if (!current() || before !== config()) throw Error(reviewImages())
        update(next)
      }
      if (!current()) throw Error(reviewImages())
    }
    return { verify, current }
  }
  // A pending work message owns its original photos. A different draft may
  // now occupy the editor, so compare the route without reading its chips.
  async function verifyRoute(base: string, expected: string | undefined, current: () => boolean) {
    if (!expected || expected !== routeKey() || !current()) return false
    const before = config()
    const next = await loadSnapshot(base)
    if (!current() || before !== config()) return false
    update(next)
    return current() && expected === routeKey() && !destination().blocked
  }
  return { update, status, review, routeKey, verifyRoute }
}
