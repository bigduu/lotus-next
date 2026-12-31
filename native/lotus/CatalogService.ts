import { request, type PermissionMode } from "./BambooSession"
import { memoryClient, overviewIssue, type OverviewIssue } from "./CatalogMemory"
import { MCP_SERVER_ID_PATTERN } from "../../src/services/mcp/types"
import { connection, parseStatus, statusLabels, type Connection } from "../../src/services/mcp/connection"
import { permissionModes } from "../../src/shared/i18n/permissionModes"
import { catalog } from "./locales/catalog"
import { text as tr, localize as l } from "./preferences"

export type Data = Record<string, unknown>
type Rule = { pattern: string; match_type: string; enabled: boolean }
type Policy = { revision: number; mode: PermissionMode; handoff?: boolean }
export type Entry = {
  id: string
  title: string
  summary: string
  category: string
  details: string[]
  connections?: { id: string; server?: Entry }[]
  connectionState?: Connection
  fraction?: number
  rename?: boolean
  toggle?: { enabled: boolean; stamp?: string }
}
export type Page = {
  memoryIssue?: OverviewIssue
  rows: Entry[]
  summary?: string
  policy?: Policy
  ask?: string[]
  rules?: Rule[]
}
export type Change =
  | { type: "toggle"; entry: Entry; plugin?: Entry }
  | { type: "ask"; rule: string }
  | { type: "rename"; entry: Entry; name: string }
  | { type: "mode"; value: string }
  | { type: "handoff"; value: boolean }
  | { type: "mask"; pattern: string; match: string }
  | { type: "prompt"; name: string; content: string }

const endpoints: Record<string, string> = {
  mcp: "mcp/servers",
  plugins: "plugins",
  prompts: "prompt-presets",
  schedules: "schedules",
  permissions: "bamboo/permission/default-session-mode",
  masking: "bamboo/keyword-masking",
}
const url = (base: string, path: string) => base + "/api/v1/" + path
function check(value: unknown): asserts value {
  if (!value) throw Error("无效的设置响应")
}
function object(value: unknown): Data {
  check(value && typeof value === "object" && !Array.isArray(value))
  return value as Data
}
function list(value: unknown): unknown[] {
  check(Array.isArray(value))
  return value
}
function string(value: unknown) {
  check(typeof value === "string" && value.trim())
  return value
}
function count(value: unknown) {
  check(typeof value === "number" && Number.isSafeInteger(value) && value >= 0)
  return value
}
function bool(value: unknown) {
  check(typeof value === "boolean")
  return value
}
const enabledLabel = (enabled: boolean) => catalog(enabled ? "active" : "disabled")
function label(value: unknown) {
  return catalogText(string(value), "内容已隐藏")
}
export function catalogText(text = "", hidden = tr("share_hidden_value")) {
  // No raw URLs, launch arguments, error strings, rule bodies or credentials in cards.
  return /:\/\/|(?:bearer\s|password|token\s*[:=]|api[_-]?key\s*[:=]|sk-[a-z0-9_-]{8,})/i.test(text)
    ? hidden
    : text
}
function date(value: unknown) {
  if (value == null) return tr("none_yet_b336a174")
  const d = new Date(string(value))
  check(Number.isFinite(d.getTime()))
  return d.toLocaleString()
}
export async function get(base: string, path: string) {
  return object(await (await request(url(base, path), { cache: "no-store" })).json())
}
async function write(base: string, path: string, method: string, body?: unknown) {
  const result = await request(
    url(base, path),
    {
      method,
      headers: { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    30000,
  )
  return object(await result.json())
}
function records(value: unknown) {
  const ids = new Set<string>()
  return list(value).map((raw) => {
    const item = object(raw),
      id = string(item.id)
    check(!ids.has(id))
    ids.add(id)
    return { item, id, title: label(item.name || id) }
  })
}
const breakdownLabels: Record<string, string> = {
  global: "全局记忆",
  project: "项目记忆",
  user: "用户偏好",
  feedback: "反馈",
  reference: "参考资料",
  active: "有效",
  stale: "过时",
  superseded: "已替代",
  contradicted: "存在冲突",
  archived: "已归档",
}
async function overview(base: string): Promise<Page> {
  const data = await memoryClient(base).getOverview().catch(overviewIssue)
  // A failed aggregate is not an empty inventory. The page can still host
  // the explicit setup check and its separately confirmed actions.
  if (typeof data === "string") return { rows: [], memoryIssue: data }
  const total = data.totalMemories
  function breakdown(name: string, values: Record<string, number>) {
    return Object.entries(values).map(([key, n]) => ({
      id: name + key,
      title: breakdownLabels[key],
      category: name,
      summary: n + " 条",
      fraction: total ? n / total : 0,
      details: ["占记忆总数 " + (total ? ((100 * n) / total).toFixed(1) : 0) + "%"],
    }))
  }
  const rows = [
    ...breakdown("范围", { global: data.globalMemories, project: data.projectMemories }),
    ...breakdown("类型", data.byType),
    ...breakdown("状态", data.byStatus),
  ]
  return {
    rows: total ? rows : [],
    summary:
      "共 " +
      total +
      " 条记忆 · " +
      data.projectCount +
      " 个项目\n最近索引  " +
      date(data.lastReindexAt) +
      "    最近整理  " +
      date(data.lastDreamAt),
  }
}
function policy(data: Data): Policy {
  check(data.status === undefined || data.status === "healthy" || data.status === "missing")
  const mode = permissionModes.find((m) => m.value === data.mode)?.value
  check(mode)
  return {
    revision: count(data.revision),
    mode,
    handoff:
      data.supervisor_approval_handoff_enabled === undefined
        ? undefined
        : bool(data.supervisor_approval_handoff_enabled),
  }
}
function readRules(data: Data): Rule[] {
  return list(data.entries).map((raw) => {
    const x = object(raw)
    check(x.match_type === "exact" || x.match_type === "regex")
    return { pattern: string(x.pattern), match_type: x.match_type, enabled: bool(x.enabled) }
  })
}
const degraded = () => l("服务降级", "Degraded", "服務降級", "機能制限中", "Service dégradé", "सेवा सीमित है")
function mcpObservation(item: Data, enabled: boolean) {
  // Older inventories flattened runtime fields onto the server. Newer hosts
  // supply them under runtime, sometimes with only the counters at top level.
  const runtime = object(item.runtime ?? item)
  function history(key: string) {
    const value = runtime[key] ?? item[key]
    check(value == null || typeof value === "string")
    return value ?? undefined
  }
  const toolCount = count(runtime.tool_count ?? item.tool_count ?? 0)
  const restartCount = count(runtime.restart_count ?? item.restart_count ?? 0)
  const lastPing = history("last_ping_at")
  const state = connection({
    enabled,
    runtime: {
      status: parseStatus(runtime.status ?? item.status),
      tool_count: toolCount,
      restart_count: restartCount,
      last_ping_at: lastPing,
      connected_at: history("connected_at"),
      disconnected_at: history("disconnected_at"),
      last_error: history("last_error"),
    },
  }, true)
  // Keep diagnostic text out of both the rendered row and its search index.
  return { state, toolCount, restartCount, lastChecked: lastPing == null ? undefined : date(lastPing) } as const
}
function pluginStatus(state: string) {
  switch (state) {
    case "starting":
      return tr("ticket_starting")
    case "running":
      return tr("workflow_run_status_running")
    case "degraded":
      return degraded()
    case "crashed":
      return l("已崩溃", "Crashed", "已當機", "クラッシュ", "Arrêt inattendu", "क्रैश हो गया")
    case "restarting":
      return l("重启中", "Restarting", "重新啟動中", "再起動中", "Redémarrage", "फिर शुरू हो रहा है")
    case "stopping":
      return l("正在停止", "Stopping", "正在停止", "停止中", "Arrêt en cours", "रुक रहा है")
    case "stopped":
      return tr("stopped_f006455e")
    default:
      return tr("assignment_health_unknown")
  }
}
function restarts(value: number) {
  return l(
    "重启 {{count}} 次",
    "Restarts: {{count}}",
    "重新啟動 {{count}} 次",
    "再起動 {{count}} 回",
    "Redémarrages : {{count}}",
    "पुनः आरंभ: {{count}}",
  ).replace("{{count}}", String(value))
}
const sourceNames: Record<string, string> = {
  local_dir: "本地目录",
  local_archive: "本地压缩包",
  url: "远程下载",
  npm: "npm",
}
const frequencies: Record<string, string> = {
  daily: "每天",
  weekly: "每周",
  monthly: "每月",
  cron: "Cron",
  once: "单次",
  interval: "定时",
}
function executionSummary(item: Data) {
  if (!item.run_config) return ""
  const task = object(item.run_config)
  const target = task.workflow_target ? object(task.workflow_target) : null
  return [
    target
      ? "工作流 " + label(target.workflow_id) + " · v" + count(target.revision)
      : task.auto_execute
        ? "自动执行"
        : "仅准备会话",
    task.model ? label(task.model) : "",
  ]
    .filter(Boolean)
    .join(" · ")
}
function policies(item: Data) {
  const missed: Record<string, string> = {
    run_once: "补跑一次",
    catch_up_all: "全部补跑",
    catch_up_window: "限定补跑范围",
    skip: "跳过错过的任务",
  }
  const overlap: Record<string, string> = { queue_one: "排队一次", skip: "跳过重叠任务", allow: "允许并行" }
  return [
    item.misfire_policy && missed[string(object(item.misfire_policy).type)],
    item.overlap_policy && overlap[string(item.overlap_policy)],
  ]
    .filter(Boolean)
    .join(" · ")
}
function schedule(trigger: Data) {
  const type = string(trigger.type)
  if (type === "interval") {
    const n = count(trigger.every_seconds)
    return "每 " + (n % 3600 === 0 ? n / 3600 + " 小时" : n % 60 === 0 ? n / 60 + " 分钟" : n + " 秒")
  }
  if (type === "once") return "单次 · " + date(trigger.at)
  const weekdays: Record<string, string> = {
    mon: "一",
    tue: "二",
    wed: "三",
    thu: "四",
    fri: "五",
    sat: "六",
    sun: "日",
  }
  const tag =
    type === "weekly"
      ? "每周" +
        list(trigger.weekdays)
          .map((d) => weekdays[string(d)] ?? "?")
          .join("、")
      : type === "monthly"
        ? "每月" + list(trigger.days).map(count).join("、") + "日"
        : (frequencies[type] ?? "定时")
  if (type === "cron" && typeof trigger.expr === "string" && /^[\d*\s,?/-]+$/.test(trigger.expr))
    return tag + " " + trigger.expr
  if (trigger.hour != null && trigger.minute != null)
    return (
      tag +
      " " +
      String(count(trigger.hour)).padStart(2, "0") +
      ":" +
      String(count(trigger.minute)).padStart(2, "0") +
      (trigger.second ? ":" + String(count(trigger.second)).padStart(2, "0") : "")
    )
  return tag
}
// A display label can be redacted or shared. Only compare original names
// when checking the service state before and after a rename.
const entryNames = new WeakMap<Entry, string>()
function named(row: Entry, name: unknown) {
  entryNames.set(row, string(name || row.id))
  return row
}
function promptPage(data: Data): Page {
  return {
    rows: records(data.prompts).map(({ id, title, item }) => {
      check(typeof item.content === "string")
      const content = item.content
      return named(
        {
          id,
          title,
          rename: item.is_default === false && id !== "general_assistant",
          category: bool(item.is_default) ? "默认" : "自定义",
          summary: Array.from(content).length + " 字",
          details: ["预设 ID  " + label(id), "共 " + content.split("\n").length + " 行 · 正文已隐藏"],
        },
        item.name,
      )
    }),
  }
}
// Keep the private launch arguments out of renderable entries. Do not connect
// a replacement command or URL that appeared while the dialog was open.
const launchTargets = new WeakMap<Entry, string>()
// Retain the install source for equality only. It may contain a private path,
// registry or URL that must not be exposed to the card or its edit form.
const pluginSources = new WeakMap<Entry, string>()
function sourceIdentity(value: Data) {
  return JSON.stringify(value, (_, part) =>
    part && typeof part === "object" && !Array.isArray(part)
      ? Object.fromEntries(Object.keys(part).sort().map(key => [key, part[key]])) : part)
}
// Editing data stays out of list rows, accessibility labels and search.
const originals = new WeakMap<Entry, Data>()
export function original(row: Entry) {
  const raw = originals.get(row)
  check(raw)
  return raw
}
function editData(tab: string, item: Data): Data {
  if (tab === "prompts") return { name: item.name, content: item.content, description: item.description }
  if (tab === "schedules") {
    const {
      name,
      enabled,
      trigger,
      timezone,
      start_at,
      end_at,
      misfire_policy,
      overlap_policy,
      updated_at,
      run_config,
    } = item
    return {
      name,
      enabled,
      trigger,
      timezone,
      start_at,
      end_at,
      misfire_policy,
      overlap_policy,
      updated_at,
      run_config,
    }
  }
  if (tab === "plugins") {
    const { type, package: pkg, version } = object(item.source)
    return {
      id: item.id,
      version: item.version,
      status: item.status,
      installed_at: item.installed_at,
      source: { type, package: pkg, version },
      registered: item.registered,
    }
  }
  const config = object(item.config),
    transport = object(config.transport)
  const {
    id,
    name,
    enabled,
    request_timeout_ms,
    healthcheck_interval_ms,
    reconnect,
    allowed_tools,
    denied_tools,
    task_tools,
  } = config
  const { command, args, cwd, url, connect_timeout_ms, startup_timeout_ms } = transport
  const keys: string[] = [], unconfigured: string[] = []
  if (transport.type === "stdio") {
    for (const [name, value] of Object.entries(object(transport.env ?? {}))) {
      check(value === true || typeof value === "string")
      keys.push(name)
      if (typeof value === "string" && !value.trim()) unconfigured.push(name)
    }
  } else {
    for (const raw of list(transport.headers ?? [])) {
      const header = object(raw), key = string(header.name)
      check(header.configured === undefined || typeof header.configured === "boolean")
      keys.push(key)
      // A legacy name-only header can still be kept, but cannot establish
      // that a newly supplied credential was actually configured.
      const configured = header.configured ?? (typeof header.value === "string" && !!header.value.trim())
      if (!configured) unconfigured.push(key)
    }
  }
  return {
    id: id ?? item.id,
    name: name ?? item.name,
    registrationName: item.name ?? name ?? item.id,
    enabled: enabled ?? item.enabled,
    request_timeout_ms,
    healthcheck_interval_ms,
    reconnect,
    allowed_tools,
    denied_tools,
    task_tools,
    transport: {
      type: transport.type,
      command,
      args,
      cwd,
      url,
      connect_timeout_ms,
      startup_timeout_ms,
      keys: keys.sort(),
      unconfigured: unconfigured.sort(),
    },
  }
}
export async function loadCatalog(base: string, tab: string): Promise<Page> {
  if (base && tab === "jiandu") return overview(base)
  check(base && Object.prototype.hasOwnProperty.call(endpoints, tab))
  const data = await get(base, endpoints[tab])
  const page = await readCatalog(base, tab, data)
  const inventory: Record<string, string> = {
    mcp: "servers",
    plugins: "plugins",
    prompts: "prompts",
    schedules: "schedules",
  }
  if (inventory[tab]) {
    const records = list(data[inventory[tab]])
    page.rows.forEach((row, index) => {
      const item = object(records[index])
      originals.set(row, editData(tab, item))
      if (tab === "plugins") pluginSources.set(row, sourceIdentity(object(item.source)))
    })
  }
  if (tab === "plugins") await attachConnections(base, page)
  return page
}

// Registration is the only link between an app and an MCP server. A matching
// display name or a healthy plugin process says nothing about its connections.
async function attachConnections(base: string, page: Page) {
  const pending = new Map<Entry, string[]>()
  const claims = new Map<string, number>()
  for (const app of page.rows) {
    const data = original(app)
    const ids = object(data.registered ?? {}).mcp_server_ids ?? []
    if (Array.isArray(ids)) {
      if (!ids.length) continue
      for (const id of ids)
        if (typeof id === "string") claims.set(id, (claims.get(id) ?? 0) + 1)
    }
    const valid = (id: unknown): id is string =>
      typeof id === "string" && MCP_SERVER_ID_PATTERN.test(id) && label(id) === id
    if (data.status !== "installed" || !Array.isArray(ids) || !ids.every(valid) || new Set(ids).size !== ids.length) {
      app.connections = []
      continue
    }
    pending.set(app, ids)
  }
  if (!pending.size) return
  const servers = new Map<string, Entry>()
  try {
    for (const row of (await loadCatalog(base, "mcp")).rows) servers.set(row.id, row)
  } catch {
    // The Apps inventory is still useful. Never reuse a previous server snapshot.
  }
  for (const [app, ids] of pending)
    app.connections = ids.map(id => ({ id, server: claims.get(id) === 1 ? servers.get(id) : undefined }))
}

function linkedServer(page: Page, plugin: Entry, id: string) {
  const app = page.rows.find(item => item.id === plugin.id)
  check(app && app.title === plugin.title && equal(original(app), original(plugin)) &&
    pluginSources.has(plugin) && pluginSources.get(app) === pluginSources.get(plugin))
  const server = app.connections?.find(item => item.id === id)?.server
  check(server?.toggle && server.connectionState !== "unknown")
  return server
}

function sameServer(row: Entry, current: Entry) {
  // A successful switch changes only enabled. Inventory may report new runtime
  // counters, but authority, launch target and configuration must still match.
  return row.id === current.id && row.title === current.title &&
    launchTargets.has(row) && launchTargets.get(row) === launchTargets.get(current) &&
    equal({ ...original(row), enabled: undefined }, { ...original(current), enabled: undefined })
}

async function changeServer(base: string, row: Entry, current: Entry, enabled: boolean) {
  check(sameServer(row, current) && current.toggle?.enabled === !enabled)
  const path = endpoints.mcp + "/" + pathId(row.id) + (enabled ? "/connect" : "/disconnect")
  const reply = await write(base, path, "POST")
  check(reply.server_id === row.id)
}

async function readCatalog(base: string, tab: string, data: Data): Promise<Page> {
  switch (tab) {
    case "mcp":
      return {
        rows: records(data.servers).map(({ id, item, title }) => {
          const config = object(item.config),
            transport = object(config.transport),
            enabled = bool(item.enabled)
          check(config.id === undefined || config.id === id)
          const type = string(transport.type)
          check(config.enabled === undefined || config.enabled === enabled)
          check(["stdio", "streamablehttp", "streamable_http"].includes(type))
          const channel = () =>
            type === "stdio"
              ? l(
                  "标准输入输出",
                  "Standard I/O",
                  "標準輸入輸出",
                  "標準入出力",
                  "Entrée/sortie standard",
                  "मानक इनपुट/आउटपुट",
                )
              : "Streamable HTTP"
          if (type === "stdio") {
            string(transport.command)
            check(transport.args === undefined || list(transport.args).every((a) => typeof a === "string"))
          } else string(transport.url)
          const { state, toolCount, restartCount, lastChecked } = mcpObservation(item, enabled)
          const row: Entry = {
            id,
            title,
            get category() {
              return enabledLabel(enabled)
            },
            get summary() {
              return channel() + " · " + (state === "degraded" ? degraded() : tr(statusLabels[state]))
            },
            get details() {
              return [
                l("工具数量", "Tools", "工具數量", "ツール数", "Outils", "टूल") + "  " + toolCount,
                l(
                  "重新启动  {{n}} 次",
                  "Restarts: {{n}}",
                  "重新啟動 {{n}} 次",
                  "再起動 {{n}} 回",
                  "Redémarrages : {{n}}",
                  "पुनः आरंभ: {{n}}",
                ).replace("{{n}}", String(restartCount)),
                l("上次检查", "Last checked", "上次檢查", "最終確認", "Dernière vérification", "पिछली जाँच") +
                  "  " +
                  (lastChecked ?? tr("none_yet_b336a174")),
              ]
            },
            connectionState: state,
            toggle: { enabled, stamp: type },
          }
          launchTargets.set(row, JSON.stringify([transport.command, transport.args, transport.cwd, transport.url]))
          return row
        }),
      }
    case "plugins":
      return {
        rows: records(data.plugins).map(({ id, item, title }) => {
          const source = object(item.source),
            resources = object(item.registered ?? {})
          check(item.status === "installed" || item.status === "installing")
          const origin = sourceNames[string(source.type)] ?? "其他来源"
          const amount = (key: string) => list(resources[key] ?? []).length
          const serverIds = resources.mcp_server_ids ?? [],
            serverCount = Array.isArray(serverIds) ? serverIds.length : "—",
            skillCount = amount("skill_dirs"),
            promptCount = amount("preset_ids"),
            workflowCount = amount("workflow_filenames")
          const services = list(item.service_status ?? []).map((value) => {
            const service = object(value)
            const name = label(service.id),
              state = string(service.state),
              times = count(service.restart_count)
            return () => name + " · " + pluginStatus(state) + " · " + restarts(times)
          })
          return {
            id,
            title,
            category:
              item.status === "installed"
                ? l("已安装", "Installed", "已安裝", "インストール済み", "Installé", "इंस्टॉल है")
                : l("安装中", "Installing", "安裝中", "インストール中", "Installation", "इंस्टॉल हो रहा है"),
            summary: origin + " · " + label(item.version),
            get details() {
              return [
                l("插件 ID", "Plugin ID", "外掛 ID", "プラグイン ID", "ID du plugin", "प्लगइन ID") + "  " + label(id),
                l("MCP 服务", "MCP servers", "MCP 服務", "MCP サーバー", "Serveurs MCP", "MCP सर्वर") +
                  " " +
                  serverCount +
                  "    " +
                  tr("skills_99aea2f9") +
                  " " +
                  skillCount,
                l("提示词", "Prompts", "提示詞", "プロンプト", "Prompts", "प्रॉम्प्ट") +
                  " " +
                  promptCount +
                  "    " +
                  tr("workflow_c71d0bca") +
                  " " +
                  workflowCount,
                ...services.map((render) => render()),
              ]
            },
          }
        }),
      }
    case "prompts":
      return promptPage(data)
    case "schedules":
      return {
        rows: records(data.schedules).map(({ id, title, item }) => {
          const state = object(item.state),
            enabled = bool(item.enabled)
          return named(
            {
              id,
              title,
              rename: true,
              summary: [
                schedule(object(item.trigger)),
                item.timezone ? label(item.timezone) : "",
                executionSummary(item),
                policies(item),
              ]
                .filter(Boolean)
                .join(" · "),
              category: enabled ? "已启用" : "已暂停",
              details: [
                ...(executionSummary(item) ? [executionSummary(item)] : []),
                ...(policies(item) ? [policies(item)] : []),
                enabled ? "下次执行  " + date(state.next_fire_at) : tr("schedule_disabled_trigger_hint"),
                "执行中 " +
                  count(state.running_run_count ?? 0) +
                  " · 排队中 " +
                  count(state.queued_run_count ?? 0) +
                  " · 错过 " +
                  count(state.total_missed_count ?? 0),
                "最近完成  " + date(state.last_finished_at),
                "共运行 " +
                  count(state.total_run_count) +
                  " 次 · 成功 " +
                  count(state.total_success_count) +
                  " 次 · 失败 " +
                  count(state.total_failure_count) +
                  " 次",
              ],
              toggle: { enabled, stamp: string(item.updated_at) },
            },
            item.name,
          )
        }),
      }
    case "permissions": {
      const response = await get(base, "bamboo/permission/ask-rules")
      const rules = list(response.rules).map(string)
      const current = policy(data)
      if (response.revision !== undefined) check(response.revision === current.revision)
      return {
        policy: current,
        ask: response.revision === undefined ? undefined : rules,
        summary: tr("settings_permission_rule_count").replace("{{v0}}", String(rules.length)),
        rows: rules.map((rule, i) => {
          const tool = /^([a-zA-Z0-9_.-]+)\(/.exec(rule)?.[1]
          return {
            id: String(i),
            title: tool ? label(tool) : catalog("ruleName") + " " + (i + 1),
            category: tool ? catalog("toolCall") : tr("general_835b700e"),
            summary: catalog(current.mode === "auto" ? "skipped" : "forced"),
            details: [catalog("ruleName") + " " + (i + 1) + " · " + catalog("hidden"), catalog("skipHint")],
          }
        }),
      }
    }
    case "masking": {
      const rules = readRules(data)
      return {
        rules,
        summary: tr("settings_hint_masking"),
        rows: rules.map((r, i) => ({
          id: String(i),
          title: catalog("ruleName") + " " + (i + 1),
          category: enabledLabel(r.enabled),
          summary: catalog(r.match_type === "exact" ? "exact" : "regex"),
          details: [catalog("hidden")],
        })),
      }
    }
    default:
      throw Error("未识别的设置页")
  }
}

const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
export function pathId(id: string) {
  check(id !== "." && id !== ".." && !/[\\/]/.test(id) && !Array.from(id).some((c) => c.charCodeAt(0) < 32))
  return encodeURIComponent(id)
}
export async function saveCatalog(
  base: string,
  tab: string,
  seen: Page,
  change: Change,
  active: () => boolean,
): Promise<Page> {
  const path = endpoints[tab]
  check(base && path && active())
  // Every command is single-shot. A read failure never triggers a second mutation.
  if (change.type === "mode" || change.type === "handoff") {
    const current = seen.policy
    check(tab === "permissions" && current)
    if (change.type === "mode") check(permissionModes.some((m) => m.value === change.value))
    else check(current.handoff !== undefined)
    const endpoint = change.type === "mode" ? path : "bamboo/permission/supervisor-handoff"
    const fields = change.type === "mode" ? { mode: change.value } : { enabled: change.value }
    const ack = policy(await write(base, endpoint, "PUT", { ...fields, expected_revision: current.revision }))
    check(ack.revision >= current.revision && ack[change.type] === change.value)
    const refreshed = await loadCatalog(base, tab)
    check(
      refreshed.policy && refreshed.policy.revision >= ack.revision && refreshed.policy[change.type] === change.value,
    )
    return refreshed
  }
  if (change.type === "ask") {
    const current = seen.policy,
      previous = seen.ask
    const rule = string(change.rule).trim()
    check(tab === "permissions" && current && previous && !previous.includes(rule))
    const rules = [...previous, rule]
    const reply = await write(base, "bamboo/permission/ask-rules", "PUT", {
      rules,
      expected_revision: current.revision,
    })
    const revision = count(reply.revision)
    check(revision >= current.revision && equal(reply.rules, rules))
    const refreshed = await loadCatalog(base, tab)
    check(refreshed.policy && refreshed.policy.revision >= revision && equal(refreshed.ask, rules))
    return refreshed
  }
  if (change.type === "rename") {
    const row = change.entry,
      name = string(change.name).trim()
    check((tab === "schedules" || tab === "prompts") && row.rename && seen.rows.includes(row))
    const id = pathId(row.id)
    const before = (await loadCatalog(base, tab)).rows.find((r) => r.id === row.id)
    check(before?.rename && entryNames.has(row) && entryNames.get(before) === entryNames.get(row) && active())
    const reply = await write(base, path + "/" + id, "PATCH", { name })
    const stored = tab === "prompts" ? object(reply.prompt) : reply
    check(stored.id === row.id && stored.name === name)
    const refreshed = await loadCatalog(base, tab)
    const after = refreshed.rows.find((r) => r.id === row.id)
    check(after && entryNames.get(after) === name)
    return refreshed
  }
  if (change.type === "prompt") {
    check(tab === "prompts")
    const name = string(change.name).trim(),
      content = string(change.content).trim()
    const created = object((await write(base, path, "POST", { name, content })).prompt)
    check(created.name === name && created.content === content && created.is_default === false)
    const id = string(created.id)
    check(!seen.rows.some((r) => r.id === id))
    const data = await get(base, path)
    const stored = records(data.prompts).find((r) => r.id === id)?.item
    check(stored?.name === name && stored.content === content && stored.is_default === false)
    return promptPage(data)
  }
  if (change.type === "mask") {
    check(tab === "masking" && seen.rules && ["exact", "regex"].includes(change.match))
    const pattern = string(change.pattern)
    check(!seen.rules.some((r) => r.pattern === pattern && r.match_type === change.match))
    const next = [...seen.rules, { pattern, match_type: change.match, enabled: true }]
    const validation = await write(base, path + "/validate", "POST", next)
    check(validation.valid === true && active())
    const current = readRules(await get(base, path))
    check(equal(current, seen.rules) && active())
    check(equal(readRules(await write(base, path, "POST", next)), next))
    const refreshed = await loadCatalog(base, tab)
    check(equal(refreshed.rules, next))
    return refreshed
  }
  const { entry: row, plugin } = change
  if (plugin) {
    check(tab === "plugins" && seen.rows.includes(plugin) && linkedServer(seen, plugin, row.id) === row && row.toggle)
    const before = linkedServer(await loadCatalog(base, tab), plugin, row.id)
    const enabled = !row.toggle.enabled
    check(active())
    await changeServer(base, row, before, enabled)
    check(active())
    const refreshed = await loadCatalog(base, tab)
    const after = linkedServer(refreshed, plugin, row.id)
    check(active() && sameServer(row, after) && after.toggle?.enabled === enabled)
    return refreshed
  }
  check(row.toggle && seen.rows.includes(row) && ["mcp", "schedules"].includes(tab))
  const id = pathId(row.id),
    enabled = !row.toggle.enabled
  const current = (await loadCatalog(base, tab)).rows.find((r) => r.id === row.id)
  check(current?.title === row.title && equal(current.toggle, row.toggle) && active())
  if (tab === "schedules") {
    check(entryNames.get(current) === entryNames.get(row) && equal(original(current), original(row)))
    const reply = await write(base, path + "/" + id, "PATCH", { enabled })
    check(reply.id === row.id && reply.enabled === enabled)
  } else {
    await changeServer(base, row, current, enabled)
  }
  const refreshed = await loadCatalog(base, tab)
  check(refreshed.rows.find((r) => r.id === row.id)?.toggle?.enabled === enabled)
  return refreshed
}

const runStates: Record<string, string> = {
  queued: "排队中",
  running: "执行中",
  success: "成功",
  failed: "失败",
  skipped: "已跳过",
  missed: "错过",
  cancelled: "已取消",
}
export async function loadRuns(base: string, id: string) {
  const response = await get(base, "schedules/" + pathId(id) + "/runs")
  check(response.schedule_id === id)
  const seen = new Set<string>()
  const runs = list(response.runs).map((raw) => {
    const run = object(raw)
    const key = string(run.run_id)
    const time = string(run.scheduled_for)
    check(run.schedule_id === id && !seen.has(key) && Number.isFinite(Date.parse(time)))
    seen.add(key)
    const code = string(run.status)
    const duration = run.execution_duration_ms == null ? undefined : count(run.execution_duration_ms)
    const state = Object.hasOwn(runStates, code) ? runStates[code] : "未知"
    const session = run.session_id ? string(run.session_id) : undefined
    const summary = [
      date(time) + " · " + state + (run.was_catch_up === true ? " · 补跑" : ""),
      "开始 " + date(run.started_at) + " · 结束 " + date(run.completed_at),
      duration == null ? "" : "耗时 " + (duration < 1000 ? duration + " ms" : (duration / 1000).toFixed(1) + " 秒"),
      session ? "会话 " + label(session) : "",
      run.workflow_run_id ? "工作流运行 " + label(run.workflow_run_id) : "",
    ]
      .filter(Boolean)
      .join("\n")
    return {
      id: key,
      time,
      code,
      state,
      summary,
      session,
      cancellable: !!session && code === "running" && run.workflow_run_id == null,
    }
  })
  return runs.sort((a, b) => Date.parse(b.time) - Date.parse(a.time))
}
export type ScheduleRun = Awaited<ReturnType<typeof loadRuns>>[number]
export async function inspectCatalog(base: string, tab: string, id: string): Promise<string> {
  if (tab === "mcp") {
    const response = await get(base, "mcp/servers/" + pathId(id) + "/tools")
    const names = list(response.tools).map((raw) => {
      const tool = object(raw)
      check(tool.server_id === id)
      return label(tool.original_name)
    })
    return names.length ? names.sort().join(" · ") : "暂无可用工具"
  }
  check(tab === "plugins" && (id === "jiandu" || id === "nova"))
  const result = await get(base, "plugins/official/" + id + "/release")
  const version = string(result.version)
  check(result.id === id && /^\d+\.\d+\.\d+$/.test(version))
  return "官方版本  " + version
}
