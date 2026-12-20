import type { InstalledPluginView, JianduSetupReport, PluginSourceNpm, PluginSourceSpec } from "../../services/plugin/types"

// Stable releases before 0.3.8 exposed a CLI only under @bigduu/nova.
// Earlier Bamboo hosts still advertise those versions under a separate name.
function novaPackage(version: string) {
  const order = compareStableTarget(version, "0.3.8")
  if (order === null) return null
  return order > 0 ? "@bigduu/nova-plugin" : "@bigduu/nova"
}

export function isStableVersion(value: unknown): value is string {
  return typeof value === "string" && /^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}$/.test(value)
}

// A missing or unverifiable target must never replay an installed version.
export function officialSource(id: "nova" | "jiandu", version?: string | null): PluginSourceNpm | null {
  if (!isStableVersion(version)) return null
  const pkg = id === "jiandu" ? "@bigduu/jiandu-plugin" : novaPackage(version)
  return pkg ? { type: "npm", package: pkg, version } : null
}

export function officialNpmTarget(source: PluginSourceSpec) {
  if (source.type !== "npm") return null
  const { version } = source
  if (source.package === "@bigduu/jiandu-plugin") return { id: "jiandu", version }
  return novaPackage(version) === source.package ? { id: "nova", version } : null
}

// Discovery only returns stable releases. Build metadata has no precedence,
// and a stable release outranks every prerelease with the same numeric core.
export function compareStableTarget(installed: string, target: string): number | null {
  const match = /^((?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2})(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.exec(installed)
  if (!match || match[2]?.split(".").some(part => /^0\d+$/.test(part))) return null
  const current = match[1].split(".").map(BigInt)
  const available = target.split(".").map(BigInt)
  const index = available.findIndex((part, i) => part !== current[i])
  if (index < 0) return match[2] ? 1 : 0
  return available[index] > current[index] ? 1 : -1
}

export function officialUpdate(plugin: InstalledPluginView, version?: string | null) {
  if (!isOfficialSource(plugin)) return plugin.source
  const target = officialSource(plugin.id === "nova" ? "nova" : "jiandu", version)
  return target && compareStableTarget(plugin.version, target.version) === 1 ? target : null
}

export function isJianduNpmRelease(release: NonNullable<JianduSetupReport["release"]>) {
  const { version, manifest_url } = release
  return /^\d+\.\d+\.\d+$/.test(version) && manifest_url === `https://registry.npmjs.org/@bigduu/jiandu-plugin/-/jiandu-plugin-${version}.tgz`
}

export function jianduReleaseLabel(release: JianduSetupReport["release"] | undefined) {
  if (!release) return ""
  if (isJianduNpmRelease(release)) return `npm · @bigduu/jiandu-plugin@${release.version}`
  const { version, manifest_url } = release
  return /^\d+\.\d+\.\d+$/.test(version) &&
    manifest_url === `https://github.com/bigduu/Jiandu/releases/download/v${version}/jiandu-plugin-v${version}.tar.gz`
    ? `GitHub · bigduu/Jiandu v${version}` : manifest_url
}

// Older hosts recorded the upstream signed bundle URL even for npm installs.
// Match only the exact official release, leaving custom sources untouched.
export function isOfficialSource({ id, source, version }: InstalledPluginView) {
  if (id !== "nova" && id !== "jiandu") return false
  if (source.type === "npm") return officialNpmTarget(source)?.id === id
  const repo = id === "nova" ? "Nova" : "Jiandu"
  return source.type === "url" && /^\d+\.\d+\.\d+$/.test(version) &&
    source.url === `https://github.com/bigduu/${repo}/releases/download/v${version}/${id}-plugin-v${version}.tar.gz`
}

export function pluginName(plugin: InstalledPluginView) {
  if (isOfficialSource(plugin)) return plugin.id === "nova" ? "Nova" : "Jiandu"
  return plugin.name || plugin.id
}
