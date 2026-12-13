type Status = keyof typeof statusLabel

export const statusLabel = {
  running: "running_1f0eb99b", done: "done_c0b3fbff", error: "failed_28384d7a",
  cancelled: "workflow_run_status_cancelled", queued: "workflow_run_status_queued",
  idle: "idle_dae661d1", retired: "exited_899df7e2", unknown: "plugin_connection_unknown",
} as const

export function statusOf(status?: string): Status {
  switch (status?.toLowerCase()) {
    case "running": return "running"
    case "completed": case "succeeded": case "done": return "done"
    case "error": case "failed": return "error"
    case "cancelled": return "cancelled"
    case "queued": case "reserved": return "queued"
    case "idle": case "cold": case "created": return "idle"
    case "retired": return "retired"
    default: return "unknown"
  }
}
