/**
 * Best-effort registry of models that have reached an acknowledged chat send.
 *
 * Keep the legacy Lotus key so existing desktop users carry their recently
 * used models into Lotus Next. This registry is discovery-only: Bamboo remains
 * authoritative for persisted model-limit overrides and runtime token budgets.
 */
const STORAGE_KEY = "zenith.usedModels.v1"
const PROVIDERS_KEY = "zenith.usedModelProviders.v1"

export interface UsedModelRoute {
  model: string
  provider?: string
}

function readStorage(key: string): unknown {
  if (typeof window === "undefined") return undefined
  try {
    const raw = window.localStorage.getItem(key)
    return raw ? JSON.parse(raw) as unknown : undefined
  } catch {
    return undefined
  }
}

/** Models the user has used, most-recently-used first. */
export function getUsedModels(): string[] {
  const models = readStorage(STORAGE_KEY)
  if (!Array.isArray(models)) return []
  return models.filter((model): model is string => typeof model === "string" && !!model.trim())
}

export function getUsedModelRoutes(): UsedModelRoute[] {
  const stored = readStorage(PROVIDERS_KEY)
  const providers = typeof stored === "object" && stored !== null ? stored as Record<string, unknown> : {}
  return getUsedModels().map((entry) => {
    const model = entry.trim()
    const provider = Object.hasOwn(providers, model) ? providers[model] : undefined
    return typeof provider === "string" && provider.trim() ? { model, provider: provider.trim() } : { model }
  })
}

function writeUsedModels(routes: UsedModelRoute[]): string[] {
  const models = routes.map(({ model }) => model)
  try {
    const providers = Object.fromEntries(routes.filter((route) => route.provider).map((route) => [route.model, route.provider]))
    const storage = window.localStorage
    // A failed write can leave an unqualified row available for legacy lookup.
    storage.removeItem(PROVIDERS_KEY)
    storage.setItem(STORAGE_KEY, JSON.stringify(models))
    storage.setItem(PROVIDERS_KEY, JSON.stringify(providers))
  } catch {
    // Discovery is best-effort and must never block a chat submission.
  }
  return models
}

/** Keep the provider from the latest acknowledged send for each model. */
export function recordUsedModel(model: string | undefined | null, provider?: string): string[] {
  const normalized = typeof model === "string" ? model.trim() : ""
  if (!normalized || typeof window === "undefined") return getUsedModels()

  return writeUsedModels([
    { model: normalized, provider: provider?.trim() || undefined },
    ...getUsedModelRoutes().filter((entry) => entry.model !== normalized),
  ])
}

/** Remove a discovery entry without touching Bamboo's persisted overrides. */
export function removeUsedModel(model: string | undefined | null): string[] {
  const normalized = typeof model === "string" ? model.trim() : ""
  if (!normalized || typeof window === "undefined") return getUsedModels()

  return writeUsedModels(getUsedModelRoutes().filter((entry) => entry.model !== normalized))
}

export function clearUsedModels(): void {
  if (typeof window === "undefined") return
  try {
    window.localStorage.removeItem(STORAGE_KEY)
    window.localStorage.removeItem(PROVIDERS_KEY)
  } catch {
    // Discovery is best-effort.
  }
}
