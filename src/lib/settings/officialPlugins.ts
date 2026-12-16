import type { InstalledPluginView, JianduSetupReport, PluginSourceNpm } from "@services/plugin/types"

// Bamboo owns the reviewed version. The pin is for servers without npm_version.
export function officialSource(id: "nova" | "jiandu", version?: string | null): PluginSourceNpm {
  const fallback = id === "nova" ? "0.3.2" : "0.10.0"
  return { type: "npm", package: `@bigduu/${id}-plugin`, version: version && /^\d+\.\d+\.\d+$/.test(version) ? version : fallback }
}

export const NOVA_PLUGIN = { id: "nova", source: officialSource("nova") } as const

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
