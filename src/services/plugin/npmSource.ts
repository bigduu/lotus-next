export const registryNames = ["npm", "tencent", "npmmirror", "custom"] as const
export type RegistryName = typeof registryNames[number]
export type NpmSource = { source: "auto" | Exclude<RegistryName, "custom"> } | { source: "custom"; registry: string }

export function isRegistryName(value: unknown): value is RegistryName {
  return registryNames.some((name) => value === name)
}

export function parseNpmSource(value: unknown): NpmSource | undefined {
  if (!value || typeof value !== "object" || !("source" in value)) return
  const { source } = value
  if (source !== "auto" && !isRegistryName(source)) return
  if (source !== "custom") return { source }
  if (!("registry" in value) || typeof value.registry !== "string") return
  const raw = value.registry.trim()
  if (raw.length > 2048 || !/^https:\/\/[^/]/.test(raw) || /[\s\\@?#]/.test(raw)) return
  try {
    const url = new URL(raw)
    if (url.hostname && !url.username && !url.password) {
      return { source, registry: url.href.replace(/\/+$/, "") }
    }
  } catch { return }
}

export function sameNpmSource(a: NpmSource, b?: NpmSource) {
  return a.source === b?.source && (a.source !== "custom" || (b.source === "custom" && a.registry === b.registry))
}
