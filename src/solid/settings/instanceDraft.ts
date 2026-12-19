import { getErrorMessage } from "@services/api"
import type { uiText as translate } from "@shared/i18n/text"
import { getRuntimeModelIds, PROVIDER_LABELS, type ProviderInstance, type ProviderKind, type UpdateProviderInstanceRequest } from "@shared/types/providerConfig"
import { credentialChange, isMaskedSecret } from "@/lib/maskedSettingsValue"

export interface InstanceSavePayload {
  type: ProviderKind
  label: string
  enabled: boolean
  config: Record<string, unknown>
  edit?: UpdateProviderInstanceRequest
}

export const openAiProtocolCapability = "providers.openai_wire_protocol.v1"
export const openAiProtocols = ["legacy", "chat_completions", "responses"] as const
type OpenAiProtocol = (typeof openAiProtocols)[number]

export function openAiProtocol(value: unknown): OpenAiProtocol | null {
  if (value == null) return "legacy"
  return openAiProtocols.find((mode) => mode === value) ?? null
}

export function protocolLabel(mode: OpenAiProtocol, text: typeof translate) {
  if (mode === "legacy") return text("provider_protocol_legacy")
  return mode === "chat_completions" ? "Chat Completions" : "Responses"
}

export interface Draft {
  type: ProviderKind
  label: string
  enabled: boolean
  clearKey: boolean
  apiKey: string
  baseUrl: string
  model: string
  /** null means this instance has no legacy assignment to edit. */
  fastModel: string | null
  visionModel: string | null
  runtimeModels: string[]
  modelCapabilities: NonNullable<ProviderInstance["config"]["model_capabilities"]>
  reasoningEffort: string
  openaiProtocol: OpenAiProtocol | null
  responsesOnlyModels: string
  targetProvider: string
  requestOverridesJson: string
  litellmWireTypes?: boolean
}

export const str = (v: unknown) => (typeof v === "string" ? v : v == null ? "" : String(v))

export function draftFromInstance(inst: ProviderInstance | null): Draft {
  const cfg = (inst?.config ?? {}) as Record<string, unknown>
  return {
    type: inst?.type ?? "anthropic",
    label: inst?.label ?? "",
    enabled: inst?.enabled ?? true,
    apiKey: "",
    clearKey: false,
    baseUrl: str(cfg.base_url),
    model: str(cfg.model),
    fastModel: typeof cfg.fast_model === "string" && cfg.fast_model.trim() ? cfg.fast_model : null,
    visionModel: typeof cfg.vision_model === "string" && cfg.vision_model.trim() ? cfg.vision_model : null,
    runtimeModels: inst ? getRuntimeModelIds(inst) : [],
    modelCapabilities: structuredClone(inst?.config.model_capabilities ?? {}),
    reasoningEffort: str(cfg.reasoning_effort),
    openaiProtocol: openAiProtocol(cfg.openai_wire_protocol),
    responsesOnlyModels: Array.isArray(cfg.responses_only_models)
      ? (cfg.responses_only_models as unknown[]).map(str).filter(Boolean).join("\n")
      : "",
    targetProvider: str(cfg.target_provider),
    requestOverridesJson:
      cfg.request_overrides != null ? JSON.stringify(cfg.request_overrides, null, 2) : "",
  }
}

/**
 * Build the config payload from the draft.
 *
 * Edit mode sends explicit `null` for cleared optional fields — the backend
 * PUT deep-merges the patch onto the existing instance, so omitting a key
 * would keep the old value instead of clearing it.
 */
export function buildPayload(
  draft: Draft,
  initial: Draft,
  isEdit: boolean,
  hasStoredApiKey: boolean,
  text: typeof translate,
): { payload: InstanceSavePayload } | { error: string } {
  const type = draft.type
  const config: Record<string, unknown> = {}
  config.model_capabilities = draft.modelCapabilities
  config.runtime_models = [...new Set(draft.runtimeModels.map((model) => model.trim()).filter(Boolean))]
  if (draft.model.trim() && !(config.runtime_models as string[]).includes(draft.model.trim())) {
    return { error: text("runtime_models_default_required") }
  }

  const setOrClear = (key: string, value: unknown, hasValue: boolean) => {
    if (hasValue) config[key] = value
    else if (isEdit) config[key] = null
  }

  const apiKey = draft.apiKey.trim()
  if (apiKey && isMaskedSecret(apiKey)) return { error: text("a_masked_api_key_cannot_be_used_2b50d591") }
  if (isEdit && !draft.enabled && draft.clearKey && !apiKey) {
    config.credential_change = credentialChange("", false)
  } else if (apiKey) {
    config.credential_change = credentialChange(apiKey, false)
  } else if (draft.enabled && !(isEdit && hasStoredApiKey)) {
    return { error: text("api_key_is_required_91482829") }
  }
  // Empty while editing a configured instance: omit api_key = keep stored key.
  setOrClear("base_url", draft.baseUrl.trim(), draft.baseUrl.trim() !== "")

  setOrClear("model", draft.model.trim(), draft.model.trim() !== "")
  if (draft.fastModel !== null) {
    setOrClear("fast_model", draft.fastModel.trim(), draft.fastModel.trim() !== "")
  }
  if (draft.visionModel !== null) {
    setOrClear("vision_model", draft.visionModel.trim(), draft.visionModel.trim() !== "")
  }
  setOrClear("reasoning_effort", draft.reasoningEffort, draft.reasoningEffort !== "")

  // NOTE: no max_tokens field here on purpose — the backend instance→provider
  // projection hardcodes it to None (bamboo provider_registry.rs), so an
  // instance-level max_tokens would be accepted but silently inert.

  // An omitted protocol keeps an existing pin. Only an explicit change back to legacy clears it.
  if (type === "openai" && draft.openaiProtocol && draft.openaiProtocol !== initial.openaiProtocol) {
    config.openai_wire_protocol = draft.openaiProtocol
  }
  if (type === "openai" && draft.responsesOnlyModels !== initial.responsesOnlyModels) {
    const models = draft.responsesOnlyModels
      .split(/[\s,]+/)
      .map((m) => m.trim())
      .filter(Boolean)
    if (models.length > 0 || isEdit) config.responses_only_models = models
  }

  if (type === "bodhi") {
    setOrClear("target_provider", draft.targetProvider, draft.targetProvider !== "")
  }

  const overridesRaw = draft.requestOverridesJson.trim()
  if (overridesRaw) {
    try {
      config.request_overrides = JSON.parse(overridesRaw)
    } catch (e) {
      return { error: text("could_not_parse_request_overrides_json_d2ce243c", { v0: (e as Error).message }) }
    }
  } else if (isEdit) {
    config.request_overrides = null
  }

  if (draft.litellmWireTypes !== undefined) {
    config.litellm_wire_types = draft.litellmWireTypes
  }

  return {
    payload: {
      type,
      label: draft.label.trim() || PROVIDER_LABELS[type] || type,
      enabled: draft.enabled,
      config,
    },
  }
}

export const redactProviderError = (error: unknown, secrets: readonly unknown[]): string => {
  let message = getErrorMessage(error)
  for (const secret of secrets) {
    if (typeof secret !== "string" || secret.trim() === "") continue
    message = message.replaceAll(secret, "[REDACTED]")
  }
  return message.replace(/[*.]{4,}/g, "[REDACTED]")
}

// Values in a form can include inferred defaults and write-only credentials.
// Send only user changes and use the original API representation as the base.
export function instanceEdit(source: ProviderInstance, initial: Draft, next: InstanceSavePayload): UpdateProviderInstanceRequest {
  const config: Record<string, unknown> = {}
  const original: Record<string, unknown> = {}
  const base: NonNullable<UpdateProviderInstanceRequest["base"]> = { type: source.type, config: original }
  const patch: UpdateProviderInstanceRequest = { base, config }
  if (next.label !== initial.label) {
    patch.label = next.label
    base.label = source.label
  }
  if (next.enabled !== initial.enabled) {
    patch.enabled = next.enabled
    base.enabled = source.enabled
  }
  for (const [key, value] of Object.entries(next.config)) {
    if (key === "credential_change") { config[key] = value; continue }
    const before = source.config[key] ?? null
    const displayed = key === "runtime_models" ? initial.runtimeModels
      : key === "model_capabilities" ? initial.modelCapabilities
      : key === "responses_only_models" ? before ?? [] : before
    if (JSON.stringify(displayed) === JSON.stringify(value)) continue
    config[key] = value
    original[key] = before
  }
  return patch
}
