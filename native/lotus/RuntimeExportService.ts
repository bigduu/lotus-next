import { parseProviderInstancesConfig, type ProviderDefaultModelRefKey } from "../../src/shared/types/providerConfig"
import { emptyShareSelection, type ShareSelection } from "../../src/shared/types/configShare"
import {
  SHARE_MODEL_REF_KEYS,
  validateInput,
  validatePreview,
  validatePassphrase,
} from "../../src/services/config/shareValidation"
import { purposes, safeEndpoint } from "./ProviderAPI"

type Route = { name: string; provider: string; model: string }
type Env = { name: string; secret: boolean; has_value: boolean }
// The path may itself be sensitive. Compare it in memory, never in a row or JSON payload.
const endpoint = Symbol("provider-endpoint")
type Provider = { id: string; label: string; type: string; origin?: string; configured: boolean; [endpoint]?: string }
type Versions = { providers?: number; credentials?: number }
export interface Inventory {
  envRevision: number
  versions: Versions
  providers: Provider[]
  env: Env[]
  scenarios: (Route & { name: ProviderDefaultModelRefKey })[]
  subagent_models: Route[]
}
function check(value: unknown): asserts value {
  if (!value) throw Error("配置分享核对失败")
}
export function readInventory(
  raw: unknown,
  env: { revision: number; entries: Env[] },
  versions: Versions = {},
): Inventory {
  const snapshot = parseProviderInstancesConfig(raw)
  const providers = snapshot.instances.map(({ id, label, type, config }) => {
    const raw = config.base_url
    const url = typeof raw === "string" && safeEndpoint(raw) ? raw : undefined
    return {
      id,
      label,
      type,
      configured: config.api_key_configured === true,
      origin: url ? new URL(url).origin : undefined,
      [endpoint]: url,
    }
  })
  const ids = new Map(snapshot.instances.map((instance) => [instance.id, instance]))
  const selected = ids.get(snapshot.default_provider_instance_id ?? "")
  // Keep the same lookup order as ConfigShareService.inventory and Bamboo's configured_provider_routing_key.
  function resolve(value: string) {
    const key = value.trim()
    if (ids.has(key)) return key
    if (snapshot.retired_provider_aliases?.includes(key)) return
    if (selected?.type === key) return selected.id
    return snapshot.instances
      .filter((p) => p.enabled && p.type === key)
      .map((p) => p.id)
      .sort()[0]
  }
  const scenarios = SHARE_MODEL_REF_KEYS.flatMap((name) => {
    const ref = snapshot.defaults?.[name]
    const provider = ref && resolve(ref.provider)
    return ref && provider ? [{ name, provider, model: ref.model }] : []
  })
  const subagent_models = Object.entries(snapshot.defaults?.subagent_models ?? {}).flatMap(([name, ref]) => {
    const provider = resolve(ref.provider)
    return provider ? [{ name, provider, model: ref.model }] : []
  })
  check(Array.isArray(env.entries) && Number.isSafeInteger(env.revision) && env.revision >= 0)
  const names = new Set<string>()
  const entries = env.entries.map(({ name, has_value, secret }) => {
    check(
      typeof name === "string" &&
        !!name.trim() &&
        !names.has(name.toUpperCase()) &&
        typeof has_value === "boolean" &&
        typeof secret === "boolean",
    )
    names.add(name.toUpperCase())
    return { name, secret, has_value }
  })
  return { versions, providers, scenarios, subagent_models, env: entries, envRevision: env.revision }
}
export function inventoryRows(inventory: Inventory) {
  return [
    ...inventory.providers.map(({ id, label, type }) => ({
      id: "provider:" + id,
      name: label || id,
      kind: "provider" as const,
      detail: id + " · " + type,
      pick: true,
    })),
    ...inventory.scenarios.map(({ name, provider, model }) => ({
      id: "scenario:" + name,
      name: purposes[name],
      kind: "scenario" as const,
      detail: name + " · " + provider + " / " + model,
      pick: true,
    })),
    ...inventory.subagent_models.map(({ name, provider, model }) => ({
      id: "agent:" + name,
      name,
      kind: "agentModel" as const,
      detail: provider + " / " + model,
      pick: true,
    })),
    ...inventory.env.map(({ name, secret, has_value }) => ({
      id: "env:" + name,
      name,
      kind: "env" as const,
      detail: (secret ? "密钥" : "普通变量") + " · " + (has_value ? "默认仅名称" : "未设置值"),
      pick: true,
    })),
  ]
}
export function toggleItem(inventory: Inventory, picked: string[], id: string, wanted: boolean) {
  const next = new Set(picked)
  if (wanted) next.add(id)
  else next.delete(id)
  function dependencies(items: Route[], prefix: string) {
    for (const item of items) {
      const key = prefix + item.name,
        provider = "provider:" + item.provider
      if (wanted && id === key) next.add(provider)
      if (!wanted && id === provider) next.delete(key)
    }
  }
  dependencies(inventory.scenarios, "scenario:")
  dependencies(inventory.subagent_models, "agent:")
  return [...next]
}
export function selectedInventory(data: Inventory, picked: string[]): Inventory {
  const chosen = {
    envRevision: data.envRevision,
    versions: data.versions,
    providers: data.providers.filter((p) => picked.includes("provider:" + p.id)),
    env: data.env.filter((e) => picked.includes("env:" + e.name)),
    scenarios: data.scenarios.filter((e) => picked.includes("scenario:" + e.name)),
    subagent_models: data.subagent_models.filter((e) => picked.includes("agent:" + e.name)),
  }
  check(picked.length > 0 && picked.length === inventoryRows(chosen).length)
  const ids = new Set(chosen.providers.map((p) => p.id))
  check([...chosen.scenarios, ...chosen.subagent_models].every((s) => ids.has(s.provider)))
  return chosen
}
export function exportSelection(
  items: Inventory,
  addresses: string[],
  keys: string[],
  values: string[],
): ShareSelection {
  const selection = emptyShareSelection()
  check(items.providers.length <= 64 && items.env.length <= 256 && items.subagent_models.length <= 64)
  check(addresses.every((id) => items.providers.some((p) => p.id === id && p.origin)))
  check(keys.every((id) => items.providers.some((p) => p.id === id && p.configured)))
  check(values.every((name) => items.env.some((e) => e.name === name && e.has_value)))
  selection.providers = items.providers.map((p) => p.id)
  selection.provider_api_keys = keys
  selection.provider_base_urls = addresses
  selection.scenarios = items.scenarios.map((s) => s.name)
  selection.subagent_models = items.subagent_models.map((s) => s.name)
  for (const item of items.env) selection.env[item.name] = values.includes(item.name)
  return selection
}
type Call = <T>(path: string, method?: string, body?: unknown) => Promise<T>
async function providerVersions(call: Call): Promise<Versions> {
  type Section = { revision?: number; status?: string }
  const current = (section?: Section) =>
    section?.status === "healthy" &&
    typeof section.revision === "number" &&
    Number.isSafeInteger(section.revision) &&
    section.revision >= 0
      ? section.revision
      : undefined
  try {
    const health = await call<{ application?: { sections?: { providers?: Section; credentials?: Section } } }>(
      "bamboo/config/live-health",
    )
    const sections = health?.application?.sections
    return { providers: current(sections?.providers), credentials: current(sections?.credentials) }
  } catch {
    // A names-only share does not need access to section versions.
    return {}
  }
}
export async function loadInventory(call: Call) {
  // Read this first. A change while the inventory is loading must also
  // invalidate a later export, even when the preview only returns origins.
  const versions = await providerVersions(call)
  const [providers, env] = await Promise.all([
    call("bamboo/settings/provider-instances"),
    call<{ revision: number; entries: Env[] }>("bamboo/env-vars"),
  ])
  return readInventory(providers, env, versions)
}
export type ExportOptions = { addresses: string[]; keys: string[]; values: string[]; passphrase?: string }
export async function exportShare(call: Call, items: Inventory, options: ExportOptions) {
  const { addresses, keys, values, passphrase } = options
  validatePassphrase(passphrase)
  const sensitive = !!(keys.length || values.length)
  check(!sensitive || passphrase)
  const selection = exportSelection(items, addresses, keys, values)
  const selected = inventoryRows(items).map((r) => r.id)
  const current = selectedInventory(await loadInventory(call), selected)
  function checkVersions(other: Versions) {
    if (addresses.length || keys.length)
      check(items.versions.providers !== undefined && items.versions.providers === other.providers)
    if (keys.length) check(items.versions.credentials !== undefined && items.versions.credentials === other.credentials)
  }
  checkVersions(current.versions)
  for (const id of addresses) {
    const url = items.providers.find((p) => p.id === id)?.[endpoint]
    check(url && current.providers.find((p) => p.id === id)?.[endpoint] === url)
  }
  // Env values are never retained locally. Bind their selection to the Env section
  // revision on both sides of the export. Names alone need no value revision.
  check(!values.length || items.envRevision === current.envRevision)
  for (const kind of ["providers", "env", "scenarios", "subagent_models"] as const) {
    check(JSON.stringify(items[kind]) === JSON.stringify(current[kind]))
  }
  const path = "bamboo/config/share/"
  const auth = passphrase ? { passphrase } : {}
  const { share_string } = await call<{ share_string: string }>(path + "export", "POST", {
    selection,
    include_secrets: sensitive,
    ...auth,
  })
  const input = { share_string, ...auth }
  validateInput(input)
  const { preview, expected_revisions } = validatePreview(await call(path + "preview", "POST", input))
  checkVersions(expected_revisions)
  check(!values.length || expected_revisions.env === items.envRevision)
  check(preview.contains_secrets === sensitive)
  function match<T, U>(
    chosen: T[],
    rows: U[],
    identity: (item: T) => string,
    actual: (row: U) => string,
    verify: (item: T, row: U) => boolean,
  ) {
    const map = new Map(rows.map((row) => [actual(row), row]))
    check(rows.length === map.size && rows.length === chosen.length)
    for (const item of chosen) {
      const row = map.get(identity(item))
      check(row && verify(item, row))
    }
  }
  match(
    items.providers,
    preview.providers,
    (p) => p.id,
    (p) => p.id,
    (p, r) => {
      const address = addresses.includes(p.id)
      return (
        r.provider_type === p.type &&
        (!r.label || r.label === p.label) &&
        r.has_api_key === keys.includes(p.id) &&
        r.has_base_url === address &&
        (!address || r.source_origin === p.origin) &&
        !r.retired_id &&
        !r.credential_origin_risk
      )
    },
  )
  match(
    items.env,
    preview.env,
    (e) => e.name,
    (e) => e.name,
    (e, r) => r.has_value === selection.env[e.name] && r.secret === e.secret,
  )
  const route = (a: Route, b: Pick<Route, "provider" | "model">) => a.provider === b.provider && a.model === b.model
  match(
    items.scenarios,
    preview.scenarios,
    (s) => s.name,
    (s) => s.scenario,
    route,
  )
  match(
    items.subagent_models,
    preview.subagent_models,
    (s) => s.name,
    (s) => s.name,
    route,
  )
  return share_string
}
