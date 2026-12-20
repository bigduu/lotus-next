// Bamboo reads the handoff and owns all validation and settings writes. The UI
// sends the exact reviewed witness, never a gateway address, model or credential.

const PATH = "/bamboo/settings/magpie/handoff"
export const MAGPIE_PROTOCOLS = ["chat", "responses", "anthropic", "gemini"] as const
export type MagpieProtocol = typeof MAGPIE_PROTOCOLS[number]

type Witness = { host_incarnation: string; provider_revision: number }
type Selection = {
  available: true
  model: string
  gateway: string
  native_protocols: readonly MagpieProtocol[]
  output_cap?: number
  handoff_digest: string
  reviewed?: boolean
}

export type MagpieHandoff = Witness & ({ available: false; invalid_handoff?: true } | Selection) & {
  active_provider_instance_id?: string
  follow_supported?: boolean
  following?: boolean
  follow_pending?: boolean
}

export type MagpieApply = {
  host_incarnation: string
  expected_revision: number
  handoff_digest: string
  protocol: MagpieProtocol
  max_output_tokens?: number
  use_for_chat: boolean
  follow_model?: true
  allow_translation: boolean
}

// Older hosts reject unknown fields. Never turn a one-time provider save into
// a default binding, or grant permission based on a previous review.
export function magpieChatBinding(review: MagpieHandoff, useForChat: boolean) {
  return {
    use_for_chat: useForChat,
    ...(useForChat && review.follow_supported ? { follow_model: true as const } : {}),
  }
}

export function magpieFollowStatus(review?: MagpieHandoff | null) {
  if (review?.follow_pending) return "magpie_follow_pending" as const
  if (review?.following && review.available && review.reviewed) return "magpie_following" as const
}

// The handoff is a proposal. Only a change in the Host's saved binding or
// configuration can change a chat default. Always re-read the provider state.
export function magpieBindingChanged(previous: MagpieHandoff | undefined, next: MagpieHandoff) {
  return Boolean(previous?.following || next.following) && (
    previous?.host_incarnation !== next.host_incarnation ||
    previous.provider_revision !== next.provider_revision ||
    previous.active_provider_instance_id !== next.active_provider_instance_id ||
    previous.following !== next.following
  )
}

export type MagpieDisconnect = {
  host_incarnation: string
  expected_revision: number
  provider_instance_id: string
}

const chatBindings = ["not_requested", "bound", "restored", "preserved_operator_change", "not_owned"] as const
export type MagpieReceipt = {
  revision: number
  provider_instance_id: string
  chat_binding: typeof chatBindings[number]
  may_still_route?: boolean
}

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value)
const clean = (value: unknown, max: number): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= max && value === value.trim() &&
  ![...value].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)
const revision = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0
export const magpieOutputCap = (value: unknown): value is number => revision(value) && value > 0 && value <= 0xffffffff
export const magpieProtocol = (value: unknown): value is MagpieProtocol => MAGPIE_PROTOCOLS.some((protocol) => value === protocol)

export const localMagpieOrigin = (value: unknown, allowLocalhost = false): value is string => {
  if (!clean(value, 128)) return false
  try {
    const url = new URL(value)
    return url.origin === value && (url.protocol === "http:" || url.protocol === "https:") &&
      (/^127(?:\.\d{1,3}){3}$/.test(url.hostname) || (allowLocalhost && url.hostname === "localhost") || url.hostname === "[::1]")
  } catch { return false }
}

const providerId = (value: unknown): value is string => clean(value, 128)

function reviewedHandoff(value: unknown): MagpieHandoff {
  if (!record(value) || typeof value.available !== "boolean" || !clean(value.host_incarnation, 128) ||
      !revision(value.provider_revision) ||
      [value.follow_supported, value.following, value.follow_pending].some((flag) => flag !== undefined && typeof flag !== "boolean") ||
      (value.active_provider_instance_id !== undefined && !providerId(value.active_provider_instance_id))) {
    throw new Error("Invalid Magpie setup review")
  }
  const common = {
    host_incarnation: value.host_incarnation, provider_revision: value.provider_revision,
    active_provider_instance_id: value.active_provider_instance_id,
    follow_supported: value.follow_supported === true,
    following: value.follow_supported === true && value.following === true,
    follow_pending: value.follow_supported === true && value.follow_pending === true,
  }
  if (!value.available) return { ...common, available: false,
    ...(typeof value.handoff_error === "string" && value.handoff_error ? { invalid_handoff: true } : {}),
  }
  if (!clean(value.model, 512) || !localMagpieOrigin(value.gateway) || !Array.isArray(value.native_protocols) ||
      value.native_protocols.length > MAGPIE_PROTOCOLS.length || !value.native_protocols.every(magpieProtocol) ||
      new Set(value.native_protocols).size !== value.native_protocols.length ||
      (value.output_cap !== undefined && !magpieOutputCap(value.output_cap)) ||
      (value.reviewed !== undefined && typeof value.reviewed !== "boolean") ||
      typeof value.handoff_digest !== "string" || !/^[a-f0-9]{64}$/.test(value.handoff_digest)) {
    throw new Error("Invalid Magpie setup selection")
  }
  return {
    ...common, available: true, model: value.model, gateway: value.gateway,
    native_protocols: value.native_protocols, output_cap: value.output_cap, handoff_digest: value.handoff_digest, reviewed: value.reviewed,
  }
}

function receipt(value: unknown): MagpieReceipt {
  if (!record(value) || !revision(value.revision) || !providerId(value.provider_instance_id) ||
      (value.may_still_route !== undefined && typeof value.may_still_route !== "boolean")) {
    throw new Error("Invalid Magpie settings receipt")
  }
  const binding = chatBindings.find((kind) => kind === value.chat_binding)
  if (!binding) throw new Error("Invalid Magpie chat binding")
  return {
    revision: value.revision, provider_instance_id: value.provider_instance_id,
    chat_binding: binding, may_still_route: value.may_still_route,
  }
}

export function createMagpieHandoff(apiClient: {
  getOnce(path: string, options: { signal: AbortSignal; cache: "no-store" }): Promise<unknown>
  postOnce(path: string, body: object): Promise<unknown>
}) {
  return {
    async review(signal: AbortSignal): Promise<MagpieHandoff> {
      return reviewedHandoff(await apiClient.getOnce(PATH, { signal, cache: "no-store" }))
    },
    async apply(request: MagpieApply): Promise<MagpieReceipt> {
      return receipt(await apiClient.postOnce(`${PATH}/apply`, request))
    },
    async disconnect(request: MagpieDisconnect): Promise<MagpieReceipt> {
      return receipt(await apiClient.postOnce(`${PATH}/disconnect`, request))
    },
  }
}
