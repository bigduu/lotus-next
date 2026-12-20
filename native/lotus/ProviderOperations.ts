import { providerValidation } from "./ProviderLabels"
import { text } from "./preferences"
import { openAiProtocol } from "../../src/lib/providerProtocol"
import { isMaskedSecret } from "../../src/lib/maskedSettingsValue"
import { ORDINARY_EFFORTS } from "./modelEffort"
import {
  api,
  conflict,
  ensure,
  loadSnapshot,
  metadata,
  object,
  providerPath,
  safeEndpoint,
  SettingError,
  unconfirmed,
  type Instance,
  type Snapshot,
} from "./ProviderAPI"

export const kinds = [
  { value: "anthropic", label: "Anthropic" },
  { value: "openai", label: "OpenAI" },
  { value: "gemini", label: "Google Gemini" },
]
export const blankProvider = (item?: Instance) => {
  const fields = item?.fields ?? {}
  const value = (key: string) => (typeof fields[key] === "string" ? fields[key] : "")
  return {
    label: item?.label ?? "",
    type: item?.type ?? "anthropic",
    enabled: item?.enabled ?? true,
    endpoint: value("base_url"),
    key: "",
    clear: false,
    model: value("model"),
    effort: value("reasoning_effort"),
    models: item?.models ?? [],
    fast: value("fast_model"),
    vision: value("vision_model"),
    target: value("target_provider"),
    supports: item?.visionSupport ?? ({} as Record<string, boolean | null>),
    liteLLM: item?.liteLLM,
    overrides: "",
    overrideMode: "keep",
    protocol: item ? item.protocol : ("legacy" as const),
    responses: Array.isArray(fields.responses_only_models) ? fields.responses_only_models.join("\n") : "",
  }
}
export type ProviderDraft = ReturnType<typeof blankProvider>
const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
function equivalent(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => equivalent(v, b[i]))
  if (object(a) && object(b))
    return (
      Object.keys(a).length === Object.keys(b).length &&
      Object.keys(a).every((k) => Object.hasOwn(b, k) && equivalent(a[k], b[k]))
    )
  return false
}
function instancePath(item: Instance) {
  ensure(![".", ".."].includes(item.id) && !/[\\/]/.test(item.id))
  return providerPath + "/" + encodeURIComponent(item.id)
}

export async function discover(base: string, item: Instance) {
  ensure(item.enabled)
  const reply = await api(base, "bamboo/provider-catalog/fetch-models", "POST", { provider: item.id })
  ensure(object(reply) && Array.isArray(reply.fetched))
  const result = reply.fetched.find((entry) => object(entry) && entry.provider === item.id)
  ensure(
    object(result) && !result.error && !result.error_code && Array.isArray(result.models),
    providerValidation.upstream(),
  )
  const models = new Set<string>()
  for (const value of result.models) {
    ensure(object(value) && object(value.reference))
    const { provider, model } = value.reference
    ensure(typeof model === "string" && model.trim())
    if (provider === item.id) models.add(model.trim())
  }
  return [...models]
}

export async function verifyModel(base: string, item: Instance, model: string) {
  ensure(item.enabled && item.models.includes(model))
  const result = await api(base, instancePath(item) + "/probe", "POST", { model }).catch(() => null)
  const status = object(result) ? result.status : undefined
  ensure(
    status === "ready",
    text(
      status === "authentication_failed"
        ? "model_probe_auth_failed"
        : status === "model_unavailable"
          ? "model_probe_unavailable"
          : status === "timed_out"
            ? "model_probe_timed_out"
            : "model_probe_request_failed",
    ),
  )
}

export function providerEdit(
  snapshot: Snapshot,
  item: Instance | undefined,
  draft: ProviderDraft,
  operationId?: string,
  protocolSupported = false,
) {
  const initial = blankProvider(item)
  const label = draft.label.trim() || kinds.find((k) => k.value === draft.type)?.label
  ensure(
    label && (!item ? kinds.some((k) => k.value === draft.type) : item.type === draft.type),
    providerValidation.identity(),
  )
  const endpoint = draft.endpoint.trim()
  ensure(!endpoint || safeEndpoint(endpoint), providerValidation.endpoint())
  const key = draft.key.trim()
  ensure(!key || (!isMaskedSecret(key) && !/^•+$/.test(key)), providerValidation.maskedKey())
  ensure(!draft.clear || (!!item?.configured && !draft.enabled && !key), providerValidation.clearKey())
  ensure(!draft.enabled || key || item?.configured, providerValidation.keyRequired())
  ensure(
    !item?.hiddenOrigin || (!key && !endpoint && draft.overrideMode !== "replace"),
    providerValidation.unsafeEndpoint(),
  )
  if (item?.overridesConfigured && draft.overrideMode === "keep" && endpoint !== initial.endpoint)
    ensure(
      endpoint && initial.endpoint && new URL(endpoint).origin === new URL(initial.endpoint).origin,
      providerValidation.resetOverrides(),
    )
  if (item?.configured && endpoint !== initial.endpoint && !key && !draft.clear) {
    ensure(
      endpoint && initial.endpoint && new URL(endpoint).origin === new URL(initial.endpoint).origin,
      providerValidation.reenterKey(),
    )
  }
  ensure(!draft.effort || ORDINARY_EFFORTS.some((e) => e === draft.effort && e !== "auto"))
  const models = [...new Set(draft.models.map((m) => m.trim()).filter(Boolean))]
  for (const model of [draft.model, draft.fast, draft.vision]) {
    ensure(!model || models.includes(model), providerValidation.switchModel())
  }
  if (item) {
    const used = Object.values(snapshot.routes).filter((r) => r.provider === item.id)
    ensure(draft.enabled || (!used.length && snapshot.primary !== item.id), providerValidation.disableDefault())
    ensure(
      used.every((r) => models.includes(r.model)),
      providerValidation.taskModel(),
    )
  }
  const config: Record<string, unknown> = {}
  const original: Record<string, unknown> = {}
  const field = (name: string, next: unknown, displayed?: unknown) => {
    const prev = item?.fields[name] ?? null
    if (item ? equal(displayed ?? prev, next) : next === null) return
    config[name] = next
    original[name] = prev
  }
  function advanced(name: string, value: unknown) {
    config[name] = value
    original[name] = metadata(item, name)
  }
  if (draft.type === "bodhi" && draft.target !== initial.target) {
    ensure(!draft.target || kinds.some((k) => k.value === draft.target))
    field("target_provider", draft.target || null)
  }
  const caps = Object.fromEntries(
    models
      .filter((id) => Object.hasOwn(draft.supports, id) && draft.supports[id] !== initial.supports[id])
      .map((id) => [id, { supports_vision: draft.supports[id] }]),
  )
  if (Object.keys(caps).length) advanced("model_capabilities", caps)
  if (draft.liteLLM !== initial.liteLLM) {
    ensure(typeof initial.liteLLM === "boolean" && typeof draft.liteLLM === "boolean")
    advanced("litellm_wire_types", draft.liteLLM)
  }
  if (draft.overrideMode === "clear") {
    ensure(item?.overridesConfigured)
    advanced("request_overrides", null)
  } else if (draft.overrideMode === "replace") {
    let data: unknown
    try {
      data = JSON.parse(draft.overrides)
    } catch {
      throw new SettingError(providerValidation.jsonObject())
    }
    ensure(
      object(data) &&
        Object.keys(data).length &&
        Object.keys(data).every((k) => ["common", "endpoints", "rules"].includes(k)),
      providerValidation.overrideFields(),
    )
    advanced("request_overrides", data)
  }
  field("base_url", endpoint || null)
  field("model", draft.model || null)
  field("fast_model", draft.fast || null)
  field("vision_model", draft.vision || null)
  field("reasoning_effort", draft.effort || null)
  field("runtime_models", models, initial.models)
  if (draft.type === "openai") {
    const confirmed = protocolSupported && initial.protocol !== null
    if (draft.protocol !== initial.protocol) {
      ensure(
        confirmed && draft.protocol && openAiProtocol(draft.protocol) === draft.protocol,
        text("provider_protocol_unconfirmed"),
      )
      advanced("openai_wire_protocol", draft.protocol)
    }
    // A label edit must preserve the original rules byte-for-byte, even for an unknown protocol.
    if (draft.responses !== initial.responses) {
      ensure(confirmed || initial.protocol === "legacy", text("provider_protocol_unconfirmed"))
      const patterns = draft.responses.split(/[\s,]+/).filter(Boolean)
      if (item || patterns.length) field("responses_only_models", patterns, item?.fields.responses_only_models ?? [])
    }
  }
  // Headers can reference credentials too. Bind either replacement to
  // the confirmed endpoint even when the user kept the original URL.
  if (item && (key || draft.overrideMode === "replace")) {
    config.base_url = endpoint || null
    original.base_url = item.fields.base_url ?? null
  }
  if (key || draft.clear) {
    if (snapshot.credentialActions)
      config.credential_change = key ? { action: "replace", value: key } : { action: "clear" }
    else config.api_key = key || null
  }
  if (!item) {
    ensure(!snapshot.createOperations || operationId)
    return {
      label,
      type: draft.type,
      enabled: draft.enabled,
      config,
      ...(snapshot.createOperations ? { operation_id: operationId } : {}),
    }
  }
  return {
    base: {
      type: item.type,
      config: original,
      ...(label !== item.label ? { label: item.label } : {}),
      ...(draft.enabled !== item.enabled ? { enabled: item.enabled } : {}),
    },
    config,
    ...(label !== item.label ? { label } : {}),
    ...(draft.enabled !== item.enabled ? { enabled: draft.enabled } : {}),
  }
}

export async function removeProvider(base: string, state: Snapshot, item: Instance, active: () => boolean) {
  ensure(
    state.instances.includes(item) && !Object.values(state.routes).some((r) => r.provider === item.id),
    "请先移除对此提供方的默认引用。",
  )
  const current = await loadSnapshot(base)
  ensure(active() && equal(current, state), conflict)
  const result = await api(base, instancePath(item), "DELETE")
  ensure(active() && object(result) && result.success === true && result.deleted === item.id, unconfirmed)
  const fresh = await loadSnapshot(base)
  ensure(!fresh.instances.some((i) => i.id === item.id), unconfirmed)
  return fresh
}

// A request with a lost acknowledgement is checked by operation ID, never
// reissued automatically. The identifier is retained only by the open form.
export async function saveProvider(
  base: string,
  state: Snapshot,
  item: Instance | undefined,
  draft: ProviderDraft,
  operationId: string,
  active: () => boolean,
  protocolSupported = false,
) {
  const edit = providerEdit(state, item, draft, operationId, protocolSupported)
  let id = item?.id
  if (item) {
    ensure(state.instances.includes(item))
    const result = await api(base, instancePath(item), "PUT", edit)
    ensure(object(result) && result.id === id, unconfirmed)
  } else {
    try {
      const result = await api(base, providerPath, "POST", edit)
      ensure(object(result) && typeof result.id === "string" && result.id.trim(), unconfirmed)
      id = result.id
    } catch (error) {
      if (!active() || !state.createOperations || (error instanceof SettingError && error.message === conflict))
        throw error
      const receipt = await api(base, providerPath + "/operations/" + encodeURIComponent(operationId)).catch(() => null)
      if (!object(receipt) || receipt.present !== true || typeof receipt.instance_id !== "string") throw error
      id = receipt.instance_id
    }
    ensure(!state.instances.some((i) => i.id === id), unconfirmed)
  }
  ensure(active(), unconfirmed)
  const snapshot = await loadSnapshot(base)
  const found = snapshot.instances.find((i) => i.id === id)
  ensure(
    found &&
      found.type === draft.type &&
      found.label === (edit.label ?? item?.label) &&
      found.enabled === draft.enabled,
    unconfirmed,
  )
  ensure(!((draft.key.trim() && !found.configured) || (draft.clear && found.configured)), unconfirmed)
  for (const [name, value] of Object.entries(edit.config)) {
    if (["credential_change", "api_key"].includes(name)) continue
    if (name === "openai_wire_protocol") {
      ensure(found.protocol === value, unconfirmed)
      continue
    }
    if (name === "model_capabilities" && object(value)) {
      ensure(
        Object.entries(value).every(
          ([model, cap]) => object(cap) && found.visionSupport[model] === cap.supports_vision,
        ),
        unconfirmed,
      )
      continue
    }
    if (name === "litellm_wire_types") {
      ensure(found.liteLLM === value, unconfirmed)
      continue
    }
    if (name === "request_overrides") {
      ensure(equivalent(metadata(found, name), value), unconfirmed)
      continue
    }
    const actual = found.fields[name] ?? (name === "responses_only_models" ? [] : null)
    ensure(equal(value, actual), unconfirmed)
  }
  return snapshot
}
