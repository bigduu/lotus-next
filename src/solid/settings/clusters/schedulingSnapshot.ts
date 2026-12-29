// The Host stamps both times. Only elapsed request time comes from this device.
export const snapshotLifetime = 60_000
export const blockerLabels = {
  paused: "pool_paused",
  cluster_membership: "pool_cluster_membership",
  permission_mode: "pool_permission_mode",
  at_capacity: "pool_at_capacity",
  missing_tools: "pool_missing_tools",
  no_matching_role: "pool_no_matching_role",
  route_unavailable: "pool_route_unavailable",
  trust: "pool_trust",
  workspace: "pool_workspace",
  environment: "pool_environment",
} as const

type Blocker = keyof typeof blockerLabels
function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}
function identifier(value: unknown): value is string {
  return typeof value === "string" && /^[a-zA-Z0-9_.-]{1,128}$/.test(value)
}
function count(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
}
function blocker(value: unknown): value is Blocker {
  return typeof value === "string" && Object.hasOwn(blockerLabels, value)
}
function time(value: unknown) {
  return typeof value === "string" && /^\d{4}-\d\d-\d\dT.*Z$/.test(value) ? Date.parse(value) : NaN
}

function readBindings(value: unknown) {
  if (!object(value)) return
  const entries = Object.entries(value)
  if (entries.length > 32) return
  const bindings = new Map<string, string>()
  for (const [role, pool] of entries) {
    if (!identifier(role) || !identifier(pool)) return
    bindings.set(role, pool)
  }
  return bindings
}

function readDecision(value: unknown, serverTime: number, elapsed: number, bindings?: Map<string, string>) {
  if (!object(value)) return
  const { role, pool, candidates, eligible, dispatched, blockers, missing_tools, worker_label } = value
  const age = serverTime - time(value.observed_at)
  if (!Number.isFinite(age) || age < 0 || age + elapsed >= snapshotLifetime) return
  if (!identifier(role) || !identifier(pool) || (bindings && bindings.get(role) !== pool)) return
  if (!count(candidates) || !count(eligible) || eligible > candidates || typeof dispatched !== "boolean") return
  if (dispatched && !eligible) return
  if (!Array.isArray(blockers) || blockers.length > Object.keys(blockerLabels).length || !blockers.every(blocker)) return
  if (!Array.isArray(missing_tools) || missing_tools.length > 16 || !missing_tools.every(identifier)) return
  const worker = dispatched && typeof worker_label === "string" &&
    /^[\p{L}\p{N} _-]{1,80}$/u.test(worker_label) ? worker_label.trim() : undefined
  return {
    role, pool, candidates, eligible, dispatched, worker, blockers,
    tools: blockers.includes("missing_tools") ? missing_tools : [],
    remaining: snapshotLifetime - age - elapsed,
  }
}

export function readScheduling(value: unknown, elapsed: number) {
  if (!object(value) || !Number.isFinite(elapsed) || elapsed < 0 || elapsed >= snapshotLifetime) return
  const serverTime = time(value.observed_at)
  if (!Number.isFinite(serverTime)) return
  const bindings = readBindings(value.pool_bindings)
  if (value.pool_bindings != null && !bindings) return
  return { bindings, decision: readDecision(value.last_decision, serverTime, elapsed, bindings) }
}
