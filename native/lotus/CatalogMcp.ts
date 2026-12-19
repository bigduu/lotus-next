import {
  createDefaultMcpServerConfig,
  MCP_SERVER_ID_PATTERN,
  DEFAULT_STDIO_STARTUP_TIMEOUT_MS,
  DEFAULT_HTTP_CONNECT_TIMEOUT_MS,
} from "../../src/services/mcp/types"
import { credentialChange, type CredentialChange } from "../../src/lib/maskedSettingsValue"
import { object, ensure, safeEndpoint, unconfirmed, conflict } from "./ProviderAPI"
import { original, pathId, loadCatalog, type Entry } from "./CatalogService"
import {
  fresh,
  numberIn,
  bool,
  post,
  required,
  same,
  str,
  type Action,
  type Field,
  type Values,
  type Context,
} from "./CatalogActions"

const cleanList = (v: string) => [...new Set(v.split(/[\s,]+/).filter(Boolean))]
const join = (v: unknown) => (Array.isArray(v) ? v.join("\n") : "")
function args(value: string) {
  if (!value.trim()) return []
  try {
    const parsed: unknown = JSON.parse(value)
    if (Array.isArray(parsed) && parsed.every((arg) => typeof arg === "string")) return parsed as string[]
  } catch {}
  throw new Error("invalid arguments")
}
function credentials(raw: string, env: boolean) {
  const entries = new Map<string, CredentialChange>()
  if (!raw) return entries
  let record: unknown
  try {
    record = JSON.parse(raw)
  } catch {}
  ensure(object(record), "凭据请使用 JSON 对象。")
  const names = new Set<string>()
  for (const [name, value] of Object.entries(record)) {
    const key = env ? name : name.toLowerCase()
    ensure(
      !names.has(key) && (env ? /^[A-Za-z_][A-Za-z_0-9]*$/ : /^[a-zA-Z0-9_-]+$/).test(name),
      "请检查凭据名称，不能重复。",
    )
    names.add(key)
    ensure(
      value === null || (typeof value === "string" && value.trim() && !/[\r\n]/.test(value)),
      "凭据值须为非空字符串，移除时请填 null。",
    )
    try {
      entries.set(name, credentialChange(value ?? "", false))
    } catch {
      ensure(false, "不能使用掩码作为凭据。")
    }
  }
  return entries
}

export function mcpEditor(ctx: Context): Action {
  const row = ctx.row
  const source = row ? original(row) : {}
  const transport = object(source.transport) ? source.transport : {}
  const local = transport.type !== "streamable_http" && transport.type !== "streamablehttp"
  const mode = local ? "stdio" : "streamable_http"
  const stored = Array.isArray(transport.keys) ? (transport.keys as string[]) : []
  const fields: Field[] = [
    ...(!row
      ? [
          { key: "id", label: "服务 ID", hint: "可使用字母、数字、连字符和下划线。" },
          {
            key: "mode",
            label: "连接方式",
            value: mode,
            options: [
              { value: "stdio", label: "本地命令" },
              { value: "streamable_http", label: "Streamable HTTP" },
            ],
          },
        ]
      : []),
    { key: "name", label: "名称", value: str(source.name) },
    bool("enabled", "启用服务", !!row?.toggle?.enabled),
    { key: "command", label: "可执行文件", value: str(transport.command), show: (v) => (v.mode ?? mode) === "stdio" },
    {
      key: "args",
      label: "启动参数（JSON 数组）",
      verbatim: true,
      masked: true,
      show: (v) => (v.mode ?? mode) === "stdio",
      placeholder: row ? "留空保留原参数，输入 [] 清空" : '["--verbose"]',
    },
    { key: "cwd", label: "工作目录", value: str(transport.cwd), show: (v) => (v.mode ?? mode) === "stdio" },
    {
      key: "url",
      label: "服务地址",
      value: safeEndpoint(str(transport.url)) ? str(transport.url) : "",
      show: (v) => (v.mode ?? mode) === "streamable_http",
    },
    {
      key: "keys",
      label: "凭据变更（JSON）",
      verbatim: true,
      hint:
        "本地命令使用环境变量，HTTP 使用请求头。留空保留已有凭据，用 null 移除指定项。" +
        (stored.length ? "已配置 " + stored.join("、") : ""),
      masked: true,
    },
    {
      key: "allow",
      label: "允许的工具",
      value: join(source.allowed_tools),
      multiline: true,
      placeholder: "每行一个，留空不过滤",
    },
    { key: "deny", label: "拒绝的工具", value: join(source.denied_tools), multiline: true },
    { key: "timeout", label: "请求超时（毫秒）", value: String(source.request_timeout_ms ?? 60000) },
    { key: "health", label: "健康检查间隔（毫秒）", value: String(source.healthcheck_interval_ms ?? 30000) },
  ]
  function build(v: Values) {
    const id = row?.id || required(v.id, "服务 ID")
    ensure(row || MCP_SERVER_ID_PATTERN.test(id), "服务 ID 格式不正确。")
    const stdio = (v.mode ?? mode) === "stdio"
    const config = createDefaultMcpServerConfig(id)
    const name = v.name.trim()
    const actions = credentials(v.keys, stdio)
    const command = stdio ? required(v.command, "可执行文件") : ""
    const url = stdio ? "" : required(v.url, "服务地址")
    ensure(stdio || safeEndpoint(url), "请使用 HTTP 或 HTTPS 地址，并通过凭据设置请求头。")
    let argv: string[] = []
    if (stdio) {
      try {
        argv = row && !v.args.trim() ? ((transport.args as string[]) ?? []) : args(v.args)
      } catch {
        ensure(false, "启动参数需为 JSON 字符串数组。")
      }
    }
    const cwd = stdio ? v.cwd.trim() : ""
    const changed = stdio
      ? command !== transport.command || !same(argv, transport.args ?? []) || cwd !== str(transport.cwd)
      : url !== transport.url
    for (const key of stored) {
      if (actions.has(key)) continue
      ensure(!changed, "更改连接目标时需替换或移除已有凭据。")
      actions.set(key, { action: "keep" })
    }
    const allowed = cleanList(v.allow),
      denied = cleanList(v.deny)
    ensure(!allowed.some((value) => denied.includes(value)), "同一个工具不能同时列入允许和拒绝列表。")
    const toTransport = stdio
      ? {
          type: "stdio",
          command,
          args: argv,
          cwd: cwd || undefined,
          env: {},
          startup_timeout_ms: transport.startup_timeout_ms ?? DEFAULT_STDIO_STARTUP_TIMEOUT_MS,
        }
      : {
          type: "streamable_http",
          url,
          headers: [...actions].filter(([, a]) => a.action !== "clear").map(([name]) => ({ name })),
          connect_timeout_ms: transport.connect_timeout_ms ?? DEFAULT_HTTP_CONNECT_TIMEOUT_MS,
        }
    const values = Object.fromEntries(actions)
    return {
      config: {
        ...config,
        name: name || undefined,
        enabled: v.enabled === "yes",
        request_timeout_ms: numberIn(v.timeout, 1, 2147483647, "请求超时"),
        healthcheck_interval_ms: numberIn(v.health, 0, 2147483647, "健康检查"),
        allowed_tools: allowed,
        denied_tools: denied,
        reconnect: source.reconnect,
        task_tools: source.task_tools,
        transport: toTransport,
      },
      credential_changes: { env: stdio ? values : {}, headers: stdio ? {} : values },
    }
  }
  return {
    id: row ? "edit" : "add",
    title: row ? "编辑 MCP 服务" : "添加 MCP 服务",
    fields,
    danger: true,
    review(v) {
      const { config } = build(v)
      const destination = config.transport.command || config.transport.url
      return (
        "保存服务 " +
        config.id +
        "（" +
        destination +
        "）。" +
        (config.enabled ? "Bamboo 将启动本地进程或连接远程地址。" : "该服务将保持停用。") +
        (v.keys ? "已填写的凭据变更会一并生效。" : "")
      )
    },
    async apply(v, active) {
      const data = build(v),
        id = data.config.id
      const inventory = await fresh(ctx, active)
      ensure(row || !inventory.rows.some((item) => item.id === id), "服务 ID 已存在，请改用编辑。")
      const reply = await post(ctx.base, "mcp/servers" + (row ? "/" + pathId(id) : ""), row ? "PUT" : "POST", data)
      ensure(active() && reply.server_id === id, unconfirmed)
      const page = await loadCatalog(ctx.base, ctx.tab)
      const saved = page.rows.find((r) => r.id === id)
      ensure(saved && saved.toggle?.enabled === data.config.enabled, unconfirmed)
      const now = original(saved),
        actual = now.transport,
        expected = data.config.transport
      ensure(object(actual) && (!data.config.name || now.name === data.config.name), unconfirmed)
      if (expected.type === "stdio")
        ensure(
          actual.command === expected.command &&
            same(actual.args ?? [], expected.args) &&
            str(actual.cwd) === str(expected.cwd),
          unconfirmed,
        )
      else ensure(actual.url === expected.url, unconfirmed)
      const changed = { ...data.credential_changes.env, ...data.credential_changes.headers }
      const keys = Object.keys(changed)
        .filter((key) => changed[key].action !== "clear")
        .sort()
      ensure(same(keys, actual.keys), unconfirmed)
      return { page }
    },
  }
}

export function mcpOperation(ctx: Context, row: Entry, refresh: boolean): Action {
  return {
    id: refresh ? "refresh-tools" : "restart",
    title: refresh ? "刷新工具" : "重新连接",
    fields: [],
    danger: !refresh,
    review: () =>
      refresh ? "重新获取此服务提供的工具列表。" : "重新连接会重启服务或重新发起网络连接，可能影响正在执行的任务。",
    async apply(_, active) {
      ensure(row.toggle?.enabled, conflict)
      await fresh(ctx, active)
      const reply = await post(ctx.base, "mcp/servers/" + pathId(row.id) + (refresh ? "/refresh" : "/connect"), "POST")
      ensure(active() && reply.server_id === row.id, unconfirmed)
      const page = await loadCatalog(ctx.base, ctx.tab)
      ensure(page.rows.find((r) => r.id === row.id)?.toggle?.enabled, unconfirmed)
      return { page, notice: refresh ? "已刷新工具列表" : "已提交重连请求，请核对服务状态。" }
    },
  }
}
