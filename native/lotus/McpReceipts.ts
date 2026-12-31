import { acknowledgedEdit, editMatches } from "../../src/services/mcp/editReceipt"
import { signal } from "nsh"
import type { CredentialChange } from "../../src/lib/maskedSettingsValue"
import {
  DEFAULT_HEALTHCHECK_INTERVAL_MS, DEFAULT_REQUEST_TIMEOUT_MS, type McpServerConfig,
} from "../../src/services/mcp/types"
import { fresh, same, type Context } from "./CatalogActions"
import { catalogDenied, catalogText, loadCatalog, original, pathId, type Data, type Entry } from "./CatalogService"
import { conflict, ensure, object, SettingError } from "./ProviderAPI"
import { sameAuthorization, sendRequest } from "./Transport"
import { ownerGuard } from "./settingsCatalog"
import { text } from "./preferences"
import { catalog } from "./locales/catalog"

export class McpReceiptError extends Error {}

// Both the editor and the redacted inventory describe the same public
// settings. Only credential names enter this projection, never their values.
function config(data: Data, keys?: string[]): McpServerConfig {
  const t = data.transport
  ensure(object(t))
  ensure(data.name === undefined || typeof data.name === "string")
  for (const n of [data.request_timeout_ms, data.healthcheck_interval_ms, t.startup_timeout_ms, t.connect_timeout_ms])
    ensure(n === undefined || Number.isSafeInteger(n))
  const names = keys ?? t.keys
  ensure(Array.isArray(names) && names.every(key => typeof key === "string"))
  for (const set of [data.allowed_tools, data.denied_tools, data.task_tools])
    ensure(set === undefined || (Array.isArray(set) && set.every(tool => typeof tool === "string")))
  const reconnect = data.reconnect
  if (reconnect !== undefined) {
    ensure(object(reconnect) && (reconnect.enabled === undefined || typeof reconnect.enabled === "boolean"))
    for (const key of ["initial_backoff_ms", "max_backoff_ms", "max_attempts"])
      ensure(reconnect[key] === undefined || Number.isSafeInteger(reconnect[key]))
  }
  return {
    ...data,
    request_timeout_ms: data.request_timeout_ms ?? DEFAULT_REQUEST_TIMEOUT_MS,
    healthcheck_interval_ms: data.healthcheck_interval_ms ?? DEFAULT_HEALTHCHECK_INTERVAL_MS,
    allowed_tools: data.allowed_tools ?? [],
    denied_tools: data.denied_tools ?? [],
    transport: t.type === "stdio"
      ? { ...t, args: t.args ?? [], env: Object.fromEntries(names.map(key => [key, ""])) }
      : { ...t, type: "streamable_http", headers: names.map(name => ({ name, value: "" })) },
  } as McpServerConfig
}
function unconfigured(row?: Entry): string[] {
  const transport = row && original(row).transport
  return object(transport) && Array.isArray(transport.unconfigured) ? transport.unconfigured : []
}
function server(row: Entry) {
  const data = original(row)
  ensure(typeof data.registrationName === "string")
  return { id: row.id, name: data.registrationName, enabled: row.toggle!.enabled, config: config(data), missing: unconfigured(row) }
}

// One mounted Host visit. An acknowledgement survives unavailable reads,
// but never a new authorization, a different Host or a different tab.
export function createMcpEdits(base: string, onOwnerLost?: () => void) {
  type Warning = "mcp_edit_checking" | "mcp_edit_unreadable" | "mcp_edit_mismatch"
  const warning = signal<{ key: Warning; ids: string[] } | null>(null)
  const account = sameAuthorization(base)
  const pending = new Map<string, ReturnType<typeof acknowledgedEdit> & { missing: string[] }>()
  function warn(key: Warning) {
    warning.set(pending.size ? { key, ids: [...pending.keys()] } : null)
  }
  function message() {
    const state = warning()
    return state?.ids.map(id => text(state.key).replace("{{id}}", () => catalogText(id))).join("\n") ?? ""
  }
  function forget(id: string) {
    if (pending.delete(id)) warn("mcp_edit_mismatch")
  }
  let valid = true
  const current = () => valid && account()
  const owner = ownerGuard(base, current)
  function invalidate(): never {
    valid = false
    pending.clear()
    warning.set(null)
    throw new McpReceiptError(conflict)
  }
  function stale(active: () => boolean, error?: unknown) {
    return !active() || !current() || catalogDenied(error)
  }
  async function verify(active: () => boolean) {
    if (stale(active)) invalidate()
    const admitted = await owner().catch(error => {
      if (!stale(active) && catalogDenied(error)) onOwnerLost?.()
      throw error
    })
    if (stale(active)) invalidate()
    if (!admitted) {
      onOwnerLost?.()
      invalidate()
    }
  }
  async function read(active: () => boolean) {
    const checking = pending.size > 0
    try {
      if (checking) await verify(active)
      if (!active() || !current()) invalidate()
      if (checking) warn("mcp_edit_checking")
      const page = await loadCatalog(base, "mcp")
      if (checking) await verify(active)
      if (!active() || !current()) invalidate()
      if (!checking) return { page, notice: "" }
      const servers = page.rows.filter(row => pending.has(row.id)).map(server)
      for (const [id, edit] of pending)
        if (same(edit.missing, servers.find(row => row.id === id)?.missing) && editMatches(edit, servers)) pending.delete(id)
      warn("mcp_edit_mismatch")
      return { page, notice: pending.size ? "" : catalog("saveSuccess") }
    } catch (error) {
      if (stale(active, error)) invalidate()
      if (!checking) throw error
      warn("mcp_edit_unreadable")
      throw new McpReceiptError("")
    }
  }
  async function save(ctx: Context, data: { config: Data }, changed: Record<string, CredentialChange>, active: () => boolean) {
    const names = Object.keys(changed).filter(key => changed[key].action !== "clear")
    const missing = unconfigured(ctx.row).filter(key => changed[key]?.action === "keep")
    const edit = acknowledgedEdit(config(data.config, names))
    const { id } = edit
    if (base !== ctx.base || stale(active)) invalidate()
    try {
      await verify(active)
      const inventory = await fresh(ctx, () => active() && current())
      ensure(ctx.row || !inventory.rows.some(row => row.id === id), "服务 ID 已存在，请改用编辑。")
      await verify(active)
    } catch (error) {
      if (stale(active, error) || (error instanceof SettingError && error.message === conflict)) invalidate()
      throw error instanceof SettingError ? error : new SettingError(catalog("loadError"))
    }
    const url = base + "/api/v1/mcp/servers" + (ctx.row ? "/" + pathId(id) : "")
    // A prior acknowledgement for this id must not confirm a newer attempt.
    forget(id)
    try {
      const response = await sendRequest(url, {
        method: ctx.row ? "PUT" : "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data),
      }, 30000)
      if (!active() || !current() || response.status === 401 || response.status === 403) invalidate()
      const reply = await response.json()
      if (!response.ok || reply?.server_id !== id || reply?.error) {
        await verify(active)
        if (response.status === 500 && reply?.error?.code === "mcp_initialization_failed")
          throw new SettingError(text("mcp_edit_rejected"))
        throw new McpReceiptError(text("mcp_edit_uncertain"))
      }
    } catch (error) {
      if (stale(active, error)) invalidate()
      if (error instanceof SettingError || error instanceof McpReceiptError) throw error
      throw new McpReceiptError(text("mcp_edit_uncertain"))
    }
    if (stale(active)) invalidate()
    pending.set(id, { ...edit, missing })
    return read(active)
  }
  return { current, read, save, forget, warning: message }
}
