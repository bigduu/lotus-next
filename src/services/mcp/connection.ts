import { ServerStatus, type McpServer } from "./types"

export type AppAction = "enable" | "disable" | "refresh" | "reconnect" | "undo"

// Missing status is the legacy stopped default. Only known wire values can
// become live connection states. In particular, idle and off are UI states.
export const parseStatus = (value: unknown): ServerStatus => {
  const normalized = typeof value === "string" ? value.trim().toLowerCase() : ""
  switch (normalized) {
    case ServerStatus.Connecting:
      return ServerStatus.Connecting
    case ServerStatus.Ready:
      return ServerStatus.Ready
    case ServerStatus.Degraded:
      return ServerStatus.Degraded
    case ServerStatus.Error:
      return ServerStatus.Error
    case ServerStatus.Stopped:
      return ServerStatus.Stopped
    default:
      return value == null ? ServerStatus.Stopped : ServerStatus.Unknown
  }
}

export function connection(server: Pick<McpServer, "enabled" | "runtime">, confirmed: boolean, pending?: AppAction) {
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
