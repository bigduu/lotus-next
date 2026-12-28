import { getApiErrorCode, isApiError } from "@services/api/errors"
import { ServerStatus, type McpServer, type McpServerConfig } from "@services/mcp"
import { observableMcpConfig } from "@services/mcp/importConfig"
import { isMcpServerPathId } from "@services/mcp/types"

export class UnconfirmedEdit extends Error {}

function editSettings(config: McpServerConfig) {
  // The Host omits empty task permissions. Edits preserve these even though imports don't accept them.
  return JSON.stringify({ ...observableMcpConfig(config), task_tools: [...new Set(config.task_tools)].sort() })
}

export function acknowledgedEdit(config: McpServerConfig) {
  return { id: config.id, name: config.name ?? config.id, enabled: config.enabled, expected: editSettings(config) }
}

export function editMatches(edit: ReturnType<typeof acknowledgedEdit>, servers: McpServer[]) {
  const app = servers.find((row) => row.id === edit.id)
  return app?.name === edit.name && app.enabled === edit.enabled &&
    editSettings(app.config) === edit.expected
}

export function canReconnect(server: McpServer) {
  const status = server.runtime?.status
  return server.enabled && isMcpServerPathId(server.id) && (status == null ||
    status === ServerStatus.Stopped || status === ServerStatus.Error || status === ServerStatus.Degraded)
}

export type AppAction = "enable" | "disable" | "refresh" | "reconnect" | "undo"
export type AppTab = "tools" | "config"
export type AppFilter = "all" | "ready" | "attention" | "off"

export function connection(server: McpServer, confirmed: boolean, pending?: AppAction) {
  if (pending === "disable") return "closing"
  if (pending && pending !== "refresh") return ServerStatus.Connecting
  if (!confirmed) return ServerStatus.Unknown
  const runtime = server.runtime
  const status = runtime?.status ?? ServerStatus.Stopped
  if (status !== ServerStatus.Stopped) return status
  if (!server.enabled) return "off"
  if (runtime?.connected_at || runtime?.disconnected_at || runtime?.last_ping_at || runtime?.restart_count || runtime?.last_error) {
    return ServerStatus.Stopped
  }
  return "idle"
}

export type Connection = ReturnType<typeof connection>

export const statusLabels = {
  ready: "mcp_connected", connecting: "connecting_a898478b", closing: "mcp_closing",
  degraded: "degraded_ab342d36", error: "mcp_failed", unknown: "mcp_status_unknown",
  stopped: "stopped_f006455e", idle: "mcp_enabled_idle", off: "mcp_disabled",
} as const

export function matchesFilter(state: Connection, filter: AppFilter) {
  if (filter === "all") return true
  if (filter === "attention") return state === ServerStatus.Degraded || state === ServerStatus.Error ||
    state === ServerStatus.Stopped || state === "idle" || state === ServerStatus.Unknown
  return filter === state
}

// Only Bamboo's explicit pre-commit rejection guarantees no settings were saved.
export function initializationRejected(error: unknown) {
  return isApiError(error) && getApiErrorCode(error) === "mcp_initialization_failed"
}

// MCP error payloads may contain credentials or remote response bodies. Map
// known Bamboo categories to fixed messages. Never render the payload itself.
export function runtimeHint(server: McpServer) {
  const runtime = server.runtime
  if (!runtime || (runtime.status !== ServerStatus.Error && runtime.status !== ServerStatus.Degraded &&
    !(server.enabled && runtime.status === ServerStatus.Stopped))) return
  const error = runtime.last_error
  if (!error) return runtime.status === ServerStatus.Error ? "mcp_no_error_detail" : undefined
  if (error === "Max reconnection attempts reached") return "mcp_retry_limit"
  if (error.startsWith("Timeout error:")) return "mcp_timeout"
  if (error.startsWith("Invalid configuration:")) return "mcp_invalid_config"
  if (error === "Connection error: MCP startup" || error === "Protocol error: MCP startup" || /^HTTP [45]\d{2}$/.test(error)) {
    return server.config.transport.type === "stdio" ? "mcp_check_command" : "mcp_check_endpoint"
  }
  if (error.startsWith("Transport error:") || error.startsWith("Connection error:")) return "mcp_transport_error"
  return "the_server_is_unhealthy_error_details_are_hidden_to_pro_efc23f19"
}
