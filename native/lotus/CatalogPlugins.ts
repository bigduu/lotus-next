import { nativeText } from "./locales/native"
import { text } from "./preferences"
import { conflict, ensure, object, safeEndpoint, unconfirmed } from "./ProviderAPI"
import { loadCatalog, matchesPluginSource, original, pathId } from "./CatalogService"
import { fresh, post, required, str, type Action, type Context, type Field, type Values } from "./CatalogActions"

export const versionPattern = /^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}$/
// Official install uses the stable-channel versionPattern. Only an explicit pin
// can opt into a prerelease. Never accept package tags, aliases or ranges.
export function pinnedVersion(input: string) {
  if (input.length > 256 || input !== input.trim()) return false
  const match = /^([^+-]+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.exec(
    input,
  )
  return (
    !!match &&
    versionPattern.test(match[1]) &&
    match[1].split(".").every((part) => Number.isSafeInteger(Number(part))) &&
    !match[2]?.split(".").some((part) => /^0\d+$/.test(part))
  )
}

export function pluginEditor(ctx: Context): Action {
  const row = ctx.row,
    initial = row ? original(row).source : null
  const pkg = object(initial) ? str(initial.package) : ""
  const fields: Field[] = [
    {
      key: "type",
      label: text("source_type_38e1e77b"),
      value: "npm",
      options: [
        { value: "npm", label: "npm" },
        { value: "url", label: nativeText("httpsArchive") },
        { value: "local_dir", label: text("local_directory_path_80cfccba") },
        { value: "local_archive", label: text("local_archive_path_8a4bb71d") },
      ],
    },
    {
      key: "package",
      label: nativeText("package"),
      value: pkg,
      placeholder: "@example/plugin",
      show: (v) => v.type === "npm",
    },
    { key: "version", label: nativeText("version"), placeholder: "1.2.3-rc.1+build.7", show: (v) => v.type === "npm" },
    { key: "path", label: nativeText("absolutePath"), show: (v) => v.type.startsWith("local_") },
    { key: "url", label: "HTTPS URL", show: (v) => v.type === "url" },
    { key: "hash", label: "SHA-256", show: (v) => v.type === "url" },
  ]
  const source = (v: Values) => {
    if (v.type === "npm") {
      const name = required(v.package, nativeText("packageName"))
      ensure(/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(name), text("plugin_npm_invalid"))
      ensure(pinnedVersion(v.version.trim()), text("plugin_npm_invalid"))
      return { type: "npm", package: name, version: v.version.trim() }
    }
    if (v.type === "url") {
      const url = required(v.url, "HTTPS URL")
      ensure(safeEndpoint(url) && url.startsWith("https://"), nativeText("secureURL"))
      ensure(/^[0-9a-f]{64}$/i.test(v.hash.trim()), nativeText("checksum"))
      return { type: "url", url, sha256: v.hash.trim().toLowerCase() }
    }
    const path = required(v.path, nativeText("path"))
    ensure(
      ["local_dir", "local_archive"].includes(v.type) && path.startsWith("/") && !/[\r\n]/.test(path),
      text("path_is_required_72b2ecec"),
    )
    return { type: v.type, path }
  }
  return {
    id: row ? "update" : "add",
    title: row ? "更新插件" : "安装插件",
    fields,
    danger: true,
    action: row ? "更新" : "安装",
    review(v) {
      const s = source(v)
      const origin = s.package ? s.package + "@" + s.version : s.url || s.path
      return (
        (row ? "将从 " + origin + " 更新「" + row.title + "」。" : "将从 " + origin + " 安装插件。") +
        "插件可注册工具或启动进程。请仅继续使用可信来源。"
      )
    },
    async apply(v, active) {
      const spec = source(v)
      if (row) await fresh(ctx, active)
      ensure(active(), conflict)
      const result = await post(
        ctx.base,
        row ? "plugins/" + pathId(row.id) + "/update" : "plugins/install",
        "POST",
        { source: spec },
        180000,
      )
      ensure(
        active() &&
          result.status === "installed" &&
          typeof result.id === "string" &&
          result.id &&
          typeof result.version === "string",
        unconfirmed,
      )
      ensure(row ? row.id === result.id : !ctx.page.rows.some((r) => r.id === result.id), unconfirmed)
      if (spec.type === "npm") ensure(result.version === spec.version, unconfirmed)
      // The host can add provenance such as a signed bundle. Check every
      // selected field, then compare its full receipt with the inventory.
      const receipt = result.source
      ensure(object(receipt) && Object.entries(spec).every(([key, value]) => receipt[key] === value), unconfirmed)
      const page = await loadCatalog(ctx.base, "plugins")
      const saved = page.rows.find((r) => r.id === result.id)
      ensure(active() && saved && matchesPluginSource(saved, receipt) &&
        original(saved).version === result.version && original(saved).status === "installed", unconfirmed)
      return { page }
    },
  }
}
