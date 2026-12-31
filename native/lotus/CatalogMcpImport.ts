import { parseMcpImportLocalized, previewMcpImport, mcpIdsKey } from "../../src/services/mcp/importParser"
import { text } from "./preferences"
import { fresh, post, same, type Context, type Action, type Values } from "./CatalogActions"
import { loadCatalog, original } from "./CatalogService"
import { conflict, ensure, object, SettingError, unconfirmed } from "./ProviderAPI"

export function mcpImport(ctx: Context): Action {
  const existing = ctx.page.rows.map((r) => r.id)
  function parse(v: Values) {
    const result = parseMcpImportLocalized(v.json, (key, args) => {
      const message = text(key)
      return args ? message.replace("{{v0}}", String(args.v0)).replace("{{v1}}", args.v1) : message
    })
    if (!result.ok) throw new SettingError(result.error)
    const { servers, mcpServers } = result.value
    const ids = servers.map((s) => s.id)
    const mode = v.mode === "replace" ? "replace" : "merge"
    const preview = previewMcpImport(ids, existing, mode)
    return { mode, preview, servers, mcpServers, ids }
  }
  return {
    id: "import",
    title: "导入 MCP 服务",
    action: "确认导入",
    danger: true,
    description: "仅导入可信的 mcpServers 配置。启用的服务将执行本机命令或连接远程地址。粘贴内容仅用于此次导入。",
    fields: [
      {
        key: "mode",
        label: "导入方式",
        value: "merge",
        options: [
          { value: "merge", label: "合并，覆盖同名服务" },
          { value: "replace", label: "完全替换现有服务" },
        ],
      },
      {
        key: "json",
        label: "完整 JSON 配置",
        verbatim: true,
        masked: true,
        placeholder: '{"mcpServers":{…}}',
        hint: "最多 1 MiB，包含凭据时请确认当前 Bamboo 主机可信。",
      },
    ],
    review(v) {
      const { preview, servers } = parse(v)
      return (
        "新增 " +
        preview.added.length +
        " 项，更新 " +
        preview.updated.length +
        " 项，删除 " +
        preview.removed.length +
        " 项。\n" +
        servers.map((s) => s.id + " · " + s.transport + (s.enabled ? " · 启动" : " · 停用")).join("\n") +
        (preview.removed.length ? "\n将移除 " + preview.removed.join("、") + "，无法撤销。" : "")
      )
    },
    async apply(v, active) {
      const { preview, mode, servers, mcpServers, ids } = parse(v)
      const latest = await fresh(ctx, active)
      ensure(
        active() &&
        mcpIdsKey(latest.rows.map((r) => r.id)) === mcpIdsKey(existing) &&
          latest.rows.every((row) => same(original(row), original(ctx.page.rows.find((r) => r.id === row.id)!))),
        conflict,
      )
      const reply = await post(ctx.base, "mcp/servers/import", "POST", { mode, mcpServers }, 120000)
      ensure(
        active() &&
          reply.mode === mode &&
          Array.isArray(reply.server_ids) &&
          reply.server_ids.every((id) => typeof id === "string") &&
          mcpIdsKey(reply.server_ids) === mcpIdsKey(ids) &&
          reply.added === preview.added.length &&
          reply.updated === preview.updated.length &&
          reply.removed === preview.removed.length &&
          (reply.start_errors === undefined || (Array.isArray(reply.start_errors) && reply.start_errors.length === 0)),
        unconfirmed,
      )
      const page = await loadCatalog(ctx.base, "mcp")
      ensure(
        (mode === "merge" || page.rows.length === ids.length) &&
          servers.every((s) => {
            const row = page.rows.find((r) => r.id === s.id)
            if (!row || row.toggle?.enabled !== s.enabled) return false
            const target = original(row).transport,
              raw = mcpServers[s.id]
            if (!object(target) || !object(raw)) return false
            const transport = object(raw.transport) ? raw.transport : raw
            return s.transport === "stdio"
              ? target.type === "stdio" &&
                  target.command === transport.command &&
                  same(target.args ?? [], transport.args ?? []) &&
                  (target.cwd ?? null) === (transport.cwd ?? null)
              : target.type !== "stdio" && target.url === transport.url
          }),
        unconfirmed,
      )
      return { page, notice: "已导入并核对 " + ids.length + " 个服务。" }
    },
  }
}
