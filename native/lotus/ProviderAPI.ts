import { bambooStatus, sendRequest } from "./BambooSession"
import { text } from "./preferences"
import { openAiProtocol, type OpenAiProtocol } from "../../src/lib/providerProtocol"
import { ORDINARY_EFFORTS, type OrdinaryEffort } from "./modelEffort"
import { uiZhCn as zh } from "../../src/shared/i18n/resources/ui-zh-CN"

export class SettingError extends Error {}
export function ensure(condition: unknown, message = "Bamboo 返回的设置格式不兼容"): asserts condition {
  if (!condition) throw new SettingError(message)
}

export const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value)

export const conflict = zh.settings_field_conflict
export const unconfirmed = "保存结果未确认，请重新加载并核对设置。"

// Keep server diagnostics, connection metadata and credential fields out of the UI.
export async function api(base: string, path: string, method = "GET", payload?: unknown): Promise<unknown> {
  const response = await sendRequest(base + "/api/v1/" + path, {
    method,
    headers: { "Cache-Control": "no-cache", ...(payload === undefined ? {} : { "Content-Type": "application/json" }) },
    body: payload === undefined ? undefined : JSON.stringify(payload),
  })
  ensure(response.status !== 409 && response.status !== 412, conflict)
  ensure(response.ok, bambooStatus(response.status))
  if (response.status === 204) return null
  return response.json()
}

export async function section(base: string, name: "core" | "model-limits", edit?: { base: unknown; changes: unknown }) {
  const result = await api(base, "bamboo/config/sections/" + name, edit ? "PATCH" : "GET", edit)
  ensure(object(result) && "data" in result)
  // A missing sidecar uses the effective defaults until its first edit.
  ensure(
    !result.status || result.status === "healthy" || (!edit && result.status === "missing"),
    zh.settings_invalid_file,
  )
  return result.data
}

export const purposes = {
  get chat() {
    return text("chat_required_e8946535")
  },
  get fast() {
    return text("fast_db945cfe")
  },
  get vision() {
    return text("vision_209c47b5")
  },
  get sub_agent() {
    return text("sub_agent_acd37b4c")
  },
  get task_summary() {
    return text("task_summary_6c36c26b")
  },
  get memory_background() {
    return text("memory_background_86e700b0")
  },
  get planning() {
    return text("planning_29d38fc5")
  },
  get search() {
    return text("search_44ce7ae9")
  },
  get code_review() {
    return text("code_review_1fa3244c")
  },
  get work_review() {
    return text("work_review_model_purpose")
  },
}
export type Route = { provider: string; model: string; effort: OrdinaryEffort }
export type Instance = {
  id: string
  label: string
  type: string
  enabled: boolean
  models: string[]
  configured: boolean
  protocol: OpenAiProtocol | null
  fields: Record<string, string | string[]>
  hiddenOrigin: boolean
  visionSupport: Record<string, boolean | null>
  liteLLM?: boolean
  overridesConfigured: boolean
}
// Keep server-provided override values out of form state and rendered labels.
// They are used only as the conditional base when that exact option is replaced.
const originals = new WeakMap<Instance, Record<string, unknown>>()
// Distinguish two non-displayable endpoints without putting the address in
// the form, serialized provider state, draft or image payload.
const maskedOrigins = new WeakMap<Instance, string>()
export const maskedOriginKey = (instance: Instance) => maskedOrigins.get(instance)
export const metadata = (instance: Instance | undefined, name: string) =>
  instance ? (originals.get(instance)?.[name] ?? null) : null
function instanceFields(cfg: Record<string, unknown>) {
  const fields: Instance["fields"] = {}
  for (const key of ["model", "fast_model", "vision_model", "reasoning_effort", "target_provider"]) {
    if (typeof cfg[key] === "string") fields[key] = cfg[key]
  }
  for (const key of ["runtime_models", "responses_only_models"]) {
    if (Array.isArray(cfg[key]) && cfg[key].every((value) => typeof value === "string")) fields[key] = cfg[key]
  }
  if (typeof cfg.base_url === "string" && safeEndpoint(cfg.base_url)) fields.base_url = cfg.base_url
  return {
    configured: cfg.api_key_configured === true,
    fields,
    hiddenOrigin: Boolean(cfg.base_url && !fields.base_url),
  }
}

export function safeEndpoint(url: string) {
  try {
    const parsed = new URL(url)
    return (
      ["http:", "https:"].includes(parsed.protocol) &&
      !parsed.username &&
      !parsed.password &&
      !parsed.search &&
      !parsed.hash &&
      !/[?#]/.test(url)
    )
  } catch {
    return false
  }
}
export type Defaults = { routes: Record<string, Route>; ultra: boolean }
export type Snapshot = Defaults & {
  instances: Instance[]
  primary: string | null
  credentialActions: boolean
  createOperations: boolean
}

export const emptyRoute = (): Route => ({ provider: "", model: "", effort: "auto" })
function readRoute(value: unknown): Route {
  if (value == null) return emptyRoute()
  ensure(
    object(value) &&
      typeof value.provider === "string" &&
      value.provider.trim() &&
      typeof value.model === "string" &&
      value.model.trim(),
  )
  const effort = value.reasoning_effort ?? "auto"
  ensure(ORDINARY_EFFORTS.some((entry) => entry === effort))
  return { provider: value.provider, model: value.model, effort: effort as OrdinaryEffort }
}
const prefix = "subagent:"
export function parseSnapshot(raw: unknown): Snapshot {
  ensure(object(raw) && Array.isArray(raw.instances))
  const defaults = raw.defaults ?? {}
  ensure(object(defaults) && (!raw.defaults || defaults.chat))
  const agents = defaults.subagent_models ?? {}
  ensure(object(agents))
  const routes = Object.fromEntries([
    ...Object.keys(purposes).map((key) => [key, readRoute(defaults[key])] as const),
    ...Object.entries(agents).map(([name, ref]) => [prefix + name, readRoute(ref)] as const),
  ])
  const primary = raw.default_provider_instance_id ?? null
  ensure(primary === null || typeof primary === "string")
  const features = raw.features ?? {}
  ensure(
    object(features) &&
      (features.chat_ultra_by_default === undefined || typeof features.chat_ultra_by_default === "boolean"),
  )
  // Retired Copilot aliases can still be referenced on older hosts. Keep
  // their broken mappings editable but never offer them as routing targets.
  const instances: Instance[] = raw.instances
    .filter((item) => !object(item) || item.type !== "copilot")
    .map((item: unknown) => {
      ensure(
        object(item) &&
          typeof item.id === "string" &&
          item.id.trim() &&
          typeof item.label === "string" &&
          typeof item.type === "string" &&
          ["openai", "anthropic", "gemini", "bodhi"].includes(item.type) &&
          typeof item.enabled === "boolean" &&
          object(item.config),
      )
      const cfg = item.config
      // Match Lotus runtime admission. Discovery alone never grants a routing choice.
      const ids =
        cfg.runtime_models === undefined
          ? [
              cfg.model,
              cfg.fast_model,
              cfg.vision_model,
              ...Object.values(routes)
                .filter((r) => r.provider === item.id)
                .map((r) => r.model),
            ].filter(Boolean)
          : cfg.runtime_models
      ensure(Array.isArray(ids) && ids.every((v) => typeof v === "string" && v.trim()))
      const caps = object(cfg.model_capabilities) ? cfg.model_capabilities : {}
      const visionSupport = Object.fromEntries(
        Object.entries(caps).flatMap(([model, entry]) => {
          if (!object(entry)) return []
          const supported = entry.supports_vision
          return typeof supported === "boolean" || supported === null ? [[model, supported]] : []
        }),
      )
      const liteLLM =
        object(item.experiments) && typeof item.experiments.litellm_wire_types === "boolean"
          ? item.experiments.litellm_wire_types
          : undefined
      const instance: Instance = {
        id: item.id,
        label: item.label,
        type: item.type,
        enabled: item.enabled,
        models: [...new Set(ids.map((v: string) => v.trim()))],
        ...instanceFields(cfg),
        protocol: openAiProtocol(cfg.openai_wire_protocol),
        visionSupport,
        liteLLM,
        overridesConfigured: cfg.request_overrides != null,
      }
      if (instance.hiddenOrigin && typeof cfg.base_url === "string")
        maskedOrigins.set(instance, crypto.createHash("sha256").update(cfg.base_url).digest("hex"))
      originals.set(instance, {
        openai_wire_protocol: cfg.openai_wire_protocol,
        model_capabilities: cfg.model_capabilities,
        litellm_wire_types: cfg.litellm_wire_types,
        request_overrides: cfg.request_overrides,
      })
      return instance
    })
  ensure(new Set(instances.map((i) => i.id)).size === instances.length)
  return {
    instances,
    primary,
    ultra: features.chat_ultra_by_default === true,
    routes,
    credentialActions: raw.provider_credential_actions_v1 === true,
    createOperations: raw.provider_create_operation_v1 === true,
  }
}

export const providerPath = "bamboo/settings/provider-instances"
const path = providerPath
export async function loadSnapshot(base: string) {
  return parseSnapshot(await api(base, path))
}

export const sameRoute = (a: Route, b?: Route) => a.provider === b?.provider && a.model === b.model && a.effort === b.effort

export function buildDefaultsEdit(original: Snapshot, draft: Defaults) {
  const roles: Record<string, unknown> = {}
  const agents: Array<[string, unknown]> = []
  for (const [key, ref] of Object.entries(draft.routes)) {
    const prev = original.routes[key]
    const custom = key.startsWith(prefix)
    const cleared = !ref.provider && !ref.model
    const label = custom ? key.slice(prefix.length) : purposes[key as keyof typeof purposes]
    if (cleared) ensure(!custom && key !== "chat", label + "需要选择提供方和模型")
    else
      ensure(
        original.instances.some((i) => i.enabled && i.id === ref.provider && i.models.includes(ref.model)),
        label + "需要选择已启用的提供方和运行时模型",
      )
    if (sameRoute(ref, prev)) continue
    const value = cleared
      ? null
      : {
          provider: ref.provider,
          model: ref.model,
          ...(ref.effort !== "auto"
            ? { reasoning_effort: ref.effort }
            : prev.effort !== "auto"
              ? { reasoning_effort: null }
              : {}),
        }
    if (custom) agents.push([key.slice(prefix.length), value])
    else roles[key] = value
  }
  if (agents.length) roles.subagent_models = Object.fromEntries(agents)
  return {
    ...(Object.keys(roles).length ? { defaults: roles } : {}),
    ...(roles.chat && original.primary !== draft.routes.chat.provider
      ? { default_provider_instance: draft.routes.chat.provider }
      : {}),
    ...(original.ultra !== draft.ultra ? { features: { chat_ultra_by_default: draft.ultra } } : {}),
  }
}

export async function supportsModelSetup(base: string) {
  // A failed status read is not evidence that a host predates model probes.
  // Only an absent endpoint, an explicit flag or a legacy status is conclusive.
  const response = await sendRequest(base + "/api/v1/bamboo/setup/status", {
    headers: { "Cache-Control": "no-cache" },
  })
  if ([404, 405, 501].includes(response.status)) return false
  ensure(response.ok, bambooStatus(response.status))
  const setup: unknown = await response.json()
  const unavailable = text("provider_settings_are_currently_unavailable_b04506b2")
  ensure(object(setup), unavailable)
  if (typeof setup.model_setup_in_app === "boolean") return setup.model_setup_in_app
  ensure(!("model_setup_in_app" in setup) && typeof setup.is_complete === "boolean" &&
    typeof setup.has_proxy_config === "boolean" && typeof setup.has_proxy_env === "boolean", unavailable)
  return false
}

export async function saveDefaults(
  base: string,
  original: Snapshot,
  draft: Defaults,
  active: () => boolean,
) {
  // The root settings API has no revision parameter. Preflight the projection,
  // write only edited fields and verify the canonical readback after the write.
  const current = await loadSnapshot(base)
  ensure(active(), conflict)
  const changed = Object.entries(draft.routes).filter(([key, value]) => !sameRoute(value, original.routes[key]))
  const ultraChanged = original.ultra !== draft.ultra
  const moved = !sameRoute(original.routes.chat, current.routes.chat)
  if (moved && sameRoute(draft.routes.chat, original.routes.chat)) {
    // Following may add a provider and move both defaults. Preserve that new
    // binding, but keep the precondition on the user's edited settings.
    for (const [key] of changed) ensure(sameRoute(original.routes[key], current.routes[key]), conflict)
    ensure(original.ultra === current.ultra, conflict)
  } else {
    ensure(JSON.stringify(original) === JSON.stringify(current), conflict)
  }
  const edit = buildDefaultsEdit(current, {
    routes: { ...current.routes, ...Object.fromEntries(changed) },
    ultra: ultraChanged ? draft.ultra : current.ultra,
  })
  if (!current.routes.chat.model && changed.some(([key, route]) => key === "chat" && route.model)) {
    // A provider edit or a host upgrade can invalidate an earlier legacy read.
    ensure(!(await supportsModelSetup(base)) && active(), conflict)
  }
  if (Object.keys(edit).length) await api(base, "bamboo/config", "POST", edit)
  ensure(active(), unconfirmed)
  const fresh = await loadSnapshot(base)
  ensure(
    active() && (!ultraChanged || fresh.ultra === draft.ultra) &&
      changed.every(([key, v]) => sameRoute(v, fresh.routes[key]) && (key !== "chat" || fresh.primary === v.provider)),
    unconfirmed,
  )
  return fresh
}

export async function toggleInstance(base: string, instance: Instance, active: () => boolean) {
  ensure(![".", ".."].includes(instance.id))
  await api(base, path + "/" + encodeURIComponent(instance.id), "PUT", {
    enabled: !instance.enabled,
    base: { type: instance.type, enabled: instance.enabled },
  })
  ensure(active(), unconfirmed)
  const fresh = await loadSnapshot(base)
  ensure(
    fresh.instances.some((i) => i.id === instance.id && i.enabled === !instance.enabled),
    unconfirmed,
  )
  return fresh
}

export async function renameInstance(base: string, instance: Instance, name: string, active: () => boolean) {
  ensure(![".", ".."].includes(instance.id) && name.trim(), "请填写提供方名称。")
  const label = name.trim()
  await api(base, path + "/" + encodeURIComponent(instance.id), "PUT", {
    label,
    config: {},
    base: { type: instance.type, label: instance.label, config: {} },
  })
  ensure(active(), unconfirmed)
  const fresh = await loadSnapshot(base)
  ensure(
    fresh.instances.some((i) => i.id === instance.id && i.label === label),
    unconfirmed,
  )
  return fresh
}
