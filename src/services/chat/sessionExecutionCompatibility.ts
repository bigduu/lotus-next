import { isApiError } from "../api/errors"
import { isReasoningEffort } from "@shared/utils/reasoningEffort"
import { agentClient, type ReasoningEffort } from "./AgentService"

export interface SessionExecutionCompatibility {
  session_version: number | null
  current_session_version: number
  status: "compatible" | "legacy_compatible" | "conflict"
  history_readable: true
  execution_allowed: boolean
  conflicts: readonly { code: string; message: string }[]
}
export interface SessionCompatibilitySnapshot {
  report: SessionExecutionCompatibility | null
  observed: boolean
  legacy: boolean
  loading: boolean
  readError: boolean
  childReasoning?: {
    createdAt: string
    effort: ReasoningEffort | null
    fromModel?: { provider: string; model: string }
  }
}
const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null
const u32 = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 0xffffffff

function readChildReasoning(session: Record<string, unknown>): SessionCompatibilitySnapshot["childReasoning"] {
  if (session.kind !== "child" || typeof session.created_at !== "string" || !session.created_at) return
  const createdAt = session.created_at
  if (session.reasoning_effort != null) {
    if (!isReasoningEffort(session.reasoning_effort)) return
    return { createdAt, effort: session.reasoning_effort }
  }
  const ref = record(session.model_ref)
  if (!ref) return { createdAt, effort: null }
  if (typeof ref.provider !== "string" || typeof ref.model !== "string") return
  if (ref.reasoning_effort != null && !isReasoningEffort(ref.reasoning_effort)) return
  return { createdAt, effort: ref.reasoning_effort ?? null, fromModel: { provider: ref.provider, model: ref.model } }
}

export function decodeSessionExecutionCompatibility(value: unknown): SessionExecutionCompatibility | null {
  const body = record(value)
  if (!body || body.session_version !== null && !u32(body.session_version) || !u32(body.current_session_version)
    || typeof body.status !== "string" || !["compatible", "legacy_compatible", "conflict"].includes(body.status)
    || body.history_readable !== true || typeof body.execution_allowed !== "boolean"
    || (body.status === "conflict") === body.execution_allowed
    || !Array.isArray(body.conflicts)) return null
  const conflicts: { code: string; message: string }[] = []
  for (const entry of body.conflicts) {
    const reason = record(entry)
    if (!reason || typeof reason.code !== "string" || !reason.code
      || typeof reason.message !== "string") return null
    conflicts.push({ code: reason.code, message: reason.message })
  }
  // Versions are displayed, never compared here to invent a support policy.
  return { session_version: body.session_version as number | null, current_session_version: body.current_session_version,
    status: body.status as SessionExecutionCompatibility["status"], history_readable: true,
    execution_allowed: body.execution_allowed, conflicts }
}

const empty: SessionCompatibilitySnapshot = { report: null, observed: false, legacy: false, loading: false, readError: false }
const snapshots = new Map<string, SessionCompatibilitySnapshot>()
const generations = new Map<string, { generation: number; modelChanged?: boolean }>()
const listeners = new Set<() => void>()
let sequence = 0
export const getSessionCompatibilitySnapshot = (id: string | null): SessionCompatibilitySnapshot => id ? snapshots.get(id) ?? empty : empty
export const isSessionExecutionBlocked = (id: string | null | undefined): boolean => !!id && snapshots.get(id)?.report?.status === "conflict"
export function subscribeSessionCompatibility(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } }
function publish(id: string, value: SessionCompatibilitySnapshot) {
  snapshots.set(id, value)
  for (const listener of listeners) listener()
}
// A model PATCH replaces model_ref, including any effort stored on it. Preserve
// explicit session overrides and compatibility evidence from a concurrent GET.
export function forgetChildModelReasoning(id: string) {
  const read = generations.get(id)
  if (read) read.modelChanged = true
  const snapshot = getSessionCompatibilitySnapshot(id)
  if (snapshot.childReasoning?.fromModel) publish(id, { ...snapshot, childReasoning: undefined })
}
export function beginSessionCompatibilityRead(id: string): number {
  const generation = ++sequence
  generations.set(id, { generation })
  publish(id, { ...getSessionCompatibilitySnapshot(id), loading: true, readError: false })
  return generation
}
export function completeSessionCompatibilityRead(id: string, generation: number, value: unknown): boolean {
  const read = generations.get(id)
  if (read?.generation !== generation) return false
  const session = record(record(value)?.session)
  if (session?.id !== id) { failSessionCompatibilityRead(id, generation); return false }
  const previous = getSessionCompatibilitySnapshot(id)
  const report = decodeSessionExecutionCompatibility(session.execution_compatibility)
  const reasoning = readChildReasoning(session)
  const invalid = session.execution_compatibility != null && !report
  publish(id, { report: report ?? (previous.report?.status === "conflict" ? previous.report : null), observed: true,
    legacy: !report && session.session_version == null, loading: false, readError: invalid,
    childReasoning: read.modelChanged && reasoning?.fromModel ? undefined : reasoning,
  })
  return !invalid
}
export function failSessionCompatibilityRead(id: string, generation: number) {
  if (generations.get(id)?.generation === generation) publish(id, { ...getSessionCompatibilitySnapshot(id), loading: false, readError: true })
}

export async function readSessionExecutionDetail(id: string, options?: { shareObservation?: boolean }) {
  const generation = beginSessionCompatibilityRead(id)
  try {
    const detail = options?.shareObservation && !isSessionExecutionBlocked(id)
      ? await agentClient.getSession(id, options)
      : await agentClient.getSession(id)
    completeSessionCompatibilityRead(id, generation, detail)
    return detail
  } catch (error) {
    failSessionCompatibilityRead(id, generation)
    throw error
  }
}
/** A typed refusal invalidates older in-flight reads; a later canonical read may recover it. */
export function observeSessionExecutionConflict(id: string | null | undefined, error: unknown): boolean {
  if (!id || !isApiError(error) || error.status !== 409) return false
  try {
    const body = record(JSON.parse(error.body ?? "null")), detail = record(body?.error)
    if (body?.session_id !== id || detail?.code !== "session_execution_incompatible") return false
    const report = decodeSessionExecutionCompatibility(body.compatibility)
    if (report?.status !== "conflict") return false
    generations.set(id, { generation: ++sequence })
    publish(id, { ...getSessionCompatibilitySnapshot(id), report, observed: true, legacy: false, loading: false, readError: false })
    return true
  } catch { return false }
}
/** Memory-only observations, not a persistent version, permission, or migration store. */
export function clearSessionCompatibilityObservations() { snapshots.clear(); generations.clear(); for (const listener of listeners) listener() }
