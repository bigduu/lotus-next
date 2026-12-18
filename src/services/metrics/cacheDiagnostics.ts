import { apiClient, isApiError } from "../api"

export type CacheEvent = "first_observation" | "scope_changed" | "epoch_changed" | "prefix_changed"
  | "policy_changed" | "unexplained_read_drop" | "unchanged" | "missing_evidence"
export type CacheSection = "tools" | "base" | "core_directives" | "paced_loop" | "system" | "stable_message"
export type CacheReset = "compression" | "rollback" | "hard_truncation" | "cache_scope_changed"
  | "retention_limit" | "explicit_history_rewrite" | "provider_switch"

export interface CacheCall {
  ended_at: string
  status: "success" | "error" | "cancelled"
  transition: CacheEvent
  first_changed_section: CacheSection | null
  reset: CacheReset | null
  policy_changed: boolean | null
  effort_changed: boolean | null
  input: number | null
  read: number | null
  creation: number | null
  write: number | null
  read_drop: number | null
}

export interface CacheDiagnostics {
  schema_version: 1
  session_id: string
  enabled: boolean
  partial: boolean
  calls: CacheCall[]
}

function count(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null
}

// Unknown counters stay absent. The provider's write counter can overlap input.
function normalize(call: CacheCall): CacheCall {
  if (!Number.isFinite(Date.parse(call.ended_at)) || !["success", "error", "cancelled"].includes(call.status)) {
    throw new Error("Invalid cache call")
  }
  const input = count(call.input)
  const read = count(call.read)
  const creation = count(call.creation)
  const validRead = input !== null && read !== null && read <= input
  return {
    ...call, input, read: validRead ? read : null,
    creation: input !== null && creation !== null && creation > input - (validRead ? read : 0) ? null : creation,
    write: count(call.write), read_drop: validRead ? count(call.read_drop) : null,
  }
}

export async function getCacheDiagnostics(sessionId: string, signal: AbortSignal): Promise<CacheDiagnostics | null> {
  try {
    const page = await apiClient.getOnce<CacheDiagnostics>(
      `sessions/${encodeURIComponent(sessionId)}/cache-diagnostics`, { signal, cache: "no-store" },
    )
    if (page?.schema_version !== 1 || page.session_id !== sessionId || typeof page.enabled !== "boolean"
      || typeof page.partial !== "boolean" || !Array.isArray(page.calls) || page.calls.length > 40) {
      throw new Error("Incompatible cache diagnostics")
    }
    return { ...page, calls: page.enabled ? page.calls.map(normalize) : [] }
  } catch (error) {
    if (isApiError(error) && error.status === 404) return null
    throw error
  }
}
