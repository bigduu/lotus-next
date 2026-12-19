import { ensure, object, safeEndpoint, unconfirmed } from "./ProviderAPI"
import { loadCatalog, original, pathId } from "./CatalogService"
import { fresh, post, required, str, type Action, type Context, type Field, type Values } from "./CatalogActions"

export const versionPattern = /^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}$/
export function pluginEditor(ctx: Context): Action {
  const row = ctx.row,
    initial = row ? original(row).source : null
  const pkg = object(initial) ? str(initial.package) : ""
  const fields: Field[] = [
    {
      key: "type",
      label: "插件来源",
      value: "npm",
      options: [
        { value: "npm", label: "npm" },
        { value: "url", label: "HTTPS 压缩包" },
        { value: "local_dir", label: "本机目录" },
        { value: "local_archive", label: "本机压缩包" },
      ],
    },
    { key: "package", label: "软件包", value: pkg, placeholder: "@example/plugin", show: (v) => v.type === "npm" },
    { key: "version", label: "版本号", placeholder: "1.2.3", show: (v) => v.type === "npm" },
    { key: "path", label: "Bamboo 主机上的绝对路径", show: (v) => v.type.startsWith("local_") },
    { key: "url", label: "压缩包地址", show: (v) => v.type === "url" },
    { key: "hash", label: "SHA-256 校验值", show: (v) => v.type === "url" },
  ]
  const source = (v: Values) => {
    if (v.type === "npm") {
      const name = required(v.package, "软件包名称")
      ensure(/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(name), "请填写有效的 npm 包名。")
      ensure(versionPattern.test(v.version.trim()), "请填写具体版本号，例如 1.2.3。")
      return { type: "npm", package: name, version: v.version.trim() }
    }
    if (v.type === "url") {
      const url = required(v.url, "压缩包地址")
      ensure(safeEndpoint(url) && url.startsWith("https://"), "请使用不含凭据或参数的 HTTPS 地址。")
      ensure(/^[0-9a-f]{64}$/i.test(v.hash.trim()), "请填写完整的 SHA-256 校验值。")
      return { type: "url", url, sha256: v.hash.trim().toLowerCase() }
    }
    const path = required(v.path, "路径")
    ensure(
      ["local_dir", "local_archive"].includes(v.type) && path.startsWith("/") && !/[\r\n]/.test(path),
      "请填写本机绝对路径。",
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
      const page = await loadCatalog(ctx.base, "plugins")
      const saved = page.rows.find((r) => r.id === result.id)
      ensure(saved && original(saved).version === result.version && original(saved).status === "installed", unconfirmed)
      return { page }
    },
  }
}
