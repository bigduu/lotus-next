import type { InstalledPluginView, JianduSetupReport, PluginSourceNpm } from "@services/plugin/types"

// A missing or unverifiable target must never replay an installed version.
export function officialSource(id: "nova" | "jiandu", version?: string | null): PluginSourceNpm | null {
  if (!version || !/^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}$/.test(version)) return null
  return { type: "npm", package: `@bigduu/${id}-plugin`, version }
}

export function officialUpdate(plugin: InstalledPluginView, version?: string | null) {
  if (!isOfficialSource(plugin)) return plugin.source
  const target = officialSource(plugin.id === "nova" ? "nova" : "jiandu", version)
  if (!target || !/^\d+\.\d+\.\d+$/.test(plugin.version)) return null
  const installed = plugin.version.split(".").map(BigInt)
  const available = target.version.split(".").map(BigInt)
  const index = available.findIndex((part, i) => part !== installed[i])
  return index >= 0 && available[index] > installed[index] ? target : null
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
  if (source.type === "npm") return source.package === `@bigduu/${id}-plugin`
  const repo = id === "nova" ? "Nova" : "Jiandu"
  return source.type === "url" && /^\d+\.\d+\.\d+$/.test(version) &&
    source.url === `https://github.com/bigduu/${repo}/releases/download/v${version}/${id}-plugin-v${version}.tar.gz`
}
