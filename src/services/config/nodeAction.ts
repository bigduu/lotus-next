/** Shared Host protocol. Echo also starts a worker and can replace one. */
export type NodeAction = "test" | "echo" | "deploy" | "stop"
type Target = {
  enabled: boolean
  state?: { status: string; worker_id?: string; remote_pid?: number } | null
}

export function canRunNode(node: Target, action: NodeAction) {
  if (action === "test") return true
  const status = node.state == null ? "not_deployed" : node.state.status
  if (action === "stop") return ["running", "deploying", "failed", "unreachable"].includes(status)
  return node.enabled === true && (status === "not_deployed" || status === "stopped" ||
    (status === "failed" && !node.state?.worker_id && !node.state?.remote_pid))
}

export function nodeActionPath(id: string, action: NodeAction, revision: number) {
  if (!Number.isSafeInteger(revision) || revision < 0 || !id.trim() || id === "." || id === ".." || /[\\/\p{Cc}]/u.test(id))
    throw new Error("Invalid node selection")
  return "/bamboo/settings/nodes/" + encodeURIComponent(id) + "/" + (action === "echo" ? "deploy" : action) +
    "?expected_revision=" + revision + (action === "echo" ? "&echo=true" : "")
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

// Only retain the fields needed to match the chosen node on readback.
export function nodeReceipt(input: unknown, id: string, action: NodeAction, expected: number) {
  if (!record(input) || input.id !== id || !Number.isSafeInteger(expected) || expected < 0) return
  const { revision, state } = input
  if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < expected) return
  if (action === "test") {
    if (input.ok === true && typeof input.preflight === "string" && revision === expected) return { revision }
    return
  }
  if (!record(state)) return
  if (action === "stop") return state.status === "stopped" ? { revision } : undefined
  if (state.status === "running" && typeof state.worker_id === "string" && state.worker_id.trim())
    return { revision, worker: state.worker_id }
}
