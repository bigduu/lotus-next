import { hasWorkerOrigin } from "@shared/types/chatMessages"
import { apiClient, isApiError } from "@services/api"
import { NetworkRequestError, RequestTimeoutError } from "@services/api/errors"
import { agentClient, type HistoryPageRequest, type HistoryResponse } from "@services/chat/AgentService"
import { onReconnected } from "@services/chat/v2Stream"
import { scopeProblem } from "./client"
import type { ScopeProblem } from "./types"
import { projectId, record, reference, safeRevision, sameSupervisor } from "./projectScopeProtocol"
import {
  currentUserEntry, decodeManagedSessionReceipt, decodeManagedSessions, invalid, InvalidManagedSessions, managedSessionId,
  type CurrentUserSessionTarget, type ManagedSessionIntent, type ManagedSessionLink, type ManagedSessionReceipt,
  type ManagedSessionSelection, type ManagedSessionsQuery, type SessionCandidate, type SessionCandidatesPage,
} from "./managedSessionProtocol"
export {
  canWriteManagedSessions, decodeManagedSessionReceipt, decodeManagedSessions, managedSessionId,
  type CurrentUserSessionTarget, type LegacyManagedLink, type ManagedSessionIntent, type ManagedSessionLink,
  type ManagedSessionReceipt, type ManagedSessionSelection, type ManagedSessionsQuery, type ManagedSessionsResponse,
  type SessionCandidate, type SessionCandidatesPage,
} from "./managedSessionProtocol"

export function managedSessionsProblem(error: unknown): ScopeProblem {
  if (error instanceof InvalidManagedSessions) return { kind: "invalid" }
  if (isApiError(error)) {
    if (error.status === 501) return { kind: "unsupported" }
    if (error.status >= 500) return { kind: "unavailable" }
  }
  if (error instanceof NetworkRequestError || error instanceof RequestTimeoutError) return { kind: "unavailable" }
  return scopeProblem(error)
}
function decodedTarget(value: unknown): CurrentUserSessionTarget {
  const target = record(value)
  if (!target) return invalid()
  const row = currentUserEntry({ session_id: target.session_id, link_revision: 0, enabled: true, authorized: true, authorization_error: null,
    target_created_at: target.created_at, target_project_id: target.project_id, target_metadata_version: target.metadata_version,
    kind: target.kind, root_session_id: target.root_session_id, parent_session_id: target.parent_session_id, current_user_target: target })
  return row.current_user_target!
}
const sameTargetIdentity = (a: CurrentUserSessionTarget, b: CurrentUserSessionTarget): boolean =>
  a.session_id === b.session_id && a.created_at === b.created_at && a.kind === b.kind
  && a.root_session_id === b.root_session_id && a.parent_session_id === b.parent_session_id
  && a.project_id === b.project_id && a.authority_sha256 === b.authority_sha256 && a.ancestry_sha256 === b.ancestry_sha256
const sameTarget = (a: CurrentUserSessionTarget, b: CurrentUserSessionTarget): boolean =>
  sameTargetIdentity(a, b) && a.metadata_version === b.metadata_version
/** Metadata revisions may change without changing the selected lifetime. */
export const sameManagedSelectionIdentity = (a: ManagedSessionSelection, b: ManagedSessionSelection): boolean =>
  sameSupervisor(a.supervisor, b.supervisor) && sameTargetIdentity(a.target, b.target)

function validBoundTokenUsage(value: unknown): boolean {
  if (value === null) return true
  const usage = record(value)
  if (!usage || !["system_tokens", "summary_tokens", "window_tokens", "total_tokens", "budget_limit", "segments_removed"].every((key) => safeRevision(usage[key]))
    || typeof usage.truncation_occurred !== "boolean") return false
  for (const key of ["max_context_tokens", "prompt_cached_tool_outputs", "prompt_cached_tool_tokens_saved", "thinking_tokens", "cache_read_input_tokens"]) {
    if (usage[key] !== undefined && !safeRevision(usage[key])) return false
  }
  if (usage.provider_prompt_usage !== undefined && usage.provider_prompt_usage !== null) {
    const provider = record(usage.provider_prompt_usage)
    if (!provider || !["input_tokens", "cache_creation_input_tokens", "cache_read_input_tokens"].every((key) => safeRevision(provider[key]))
      || provider.retained_from_previous_call !== undefined && typeof provider.retained_from_previous_call !== "boolean") return false
  }
  return true
}

interface BoundHistoryOptions {
  clearReadback?: boolean
  page?: HistoryPageRequest
  sinceMessageId?: string
  requireCursor?: true
  signal?: AbortSignal
}

export const managedSessionsClient = {
  onReconnected,
  /** The producer binds identity and history under one canonical storage read. */
  async readBoundHistory(selection: ManagedSessionSelection, options?: BoundHistoryOptions): Promise<HistoryResponse> {
    if (!reference(selection.supervisor) || !sameTarget(selection.target, decodedTarget(selection.target))) return invalid()
    const body = options?.clearReadback ? { ...selection, clear_readback: true }
      : options?.page ? { ...selection, query: options.page }
        : options?.sinceMessageId ? { ...selection, query: { since_message_id: options.sinceMessageId,
          ...(options.requireCursor ? { require_cursor: true } : {}) } } : selection
    const result = record(await apiClient.postOnce<unknown>(
      `supervisor/default/sessions/${encodeURIComponent(selection.target.session_id)}/history`, body,
      { cache: "no-store", ...(options?.signal ? { signal: options.signal } : {}) },
    ))
    if (!result || result.session_id !== selection.target.session_id || !reference(result.supervisor)
      || !sameSupervisor(result.supervisor, selection.supervisor) || !sameTarget(decodedTarget(result.current_user_target), selection.target)
      || result.history_snapshot_source !== "durable" || !Array.isArray(result.messages)
      || !Object.hasOwn(result, "bound_token_usage") || !validBoundTokenUsage(result.bound_token_usage)) return invalid()
    if (options?.clearReadback) {
      const evidence = record(result.bound_clear_evidence)
      if (!evidence || !safeRevision(evidence.full_message_count)
        || typeof evidence.execution_active !== "boolean" || typeof evidence.has_pending_question !== "boolean"
        || typeof evidence.has_pending_approval !== "boolean" || result.is_delta !== false || result.truncated !== false) return invalid()
    }
    return result as unknown as HistoryResponse
  },
  async read(signal?: AbortSignal, page?: ManagedSessionsQuery) {
    const params = new URLSearchParams()
    if (page) {
      const limit = page.limit ?? 20
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 20 || page.after !== undefined && !managedSessionId(page.after)
        || page.query !== undefined && typeof page.query !== "string") return invalid()
      params.set("limit", String(limit))
      if (page.after !== undefined) params.set("after", page.after)
      if (page.query !== undefined) params.set("query", page.query)
    }
    const response = decodeManagedSessions(await apiClient.get<unknown>(`supervisor/default/sessions${page ? `?${params}` : ""}`, { signal }))
    if (page?.after !== undefined && response.next_after === page.after) return invalid()
    return response
  },
  async describe(links: readonly ManagedSessionLink[], signal?: AbortSignal): Promise<readonly SessionCandidate[]> {
    return (await import("./sessionLabels")).describe(links, signal)
  },
  async candidates(offset = 0): Promise<SessionCandidatesPage> {
    const page = await agentClient.listSessions({ kind: "root", limit: 100, offset })
    if (!Array.isArray(page.sessions) || page.sessions.length > 256 || !safeRevision(page.total) || !safeRevision(page.offset)
      || page.next_offset !== undefined && (!safeRevision(page.next_offset) || page.next_offset <= offset)) return invalid()
    const sessions = page.sessions.filter((session) => session.kind === "root" && managedSessionId(session.id)).map((session) => {
      if (typeof session.title !== "string" || typeof session.model !== "string" || typeof session.is_running !== "boolean"
        || session.project_id != null && !projectId(session.project_id)) return invalid()
      return { session_id: session.id, title: session.title, project_id: session.project_id ?? null, model: session.model,
        ...(hasWorkerOrigin(session.kind, session.parent_session_id, session.worker_origin) ? { worker: true as const } : {}),
        is_running: session.is_running, ...(typeof session.last_run_status === "string" ? { last_run_status: session.last_run_status } : {}) }
    })
    return { sessions, nextOffset: page.next_offset ?? null }
  },
  async update(intent: ManagedSessionIntent): Promise<ManagedSessionReceipt> {
    if (!reference(intent.supervisor) || !safeRevision(intent.expected_state_revision) || !managedSessionId(intent.target_session_id) || typeof intent.enabled !== "boolean") return invalid()
    const response = record(await apiClient.putOnce<unknown>(`supervisor/default/sessions/${encodeURIComponent(intent.target_session_id)}`, {
      incarnation_id: intent.supervisor.incarnation_id, expected_state_revision: intent.expected_state_revision, enabled: intent.enabled,
    }))
    return decodeManagedSessionReceipt(response?.receipt, intent)
  },
}


/** Directory observations are not themselves a history read or access grant. */
async function findManagedTarget(selection: ManagedSessionSelection, current: () => boolean): Promise<CurrentUserSessionTarget | null> {
  const { target, supervisor } = selection
  // Search a UTF-8-safe prefix when the Session ID exceeds the producer's query limit.
  const encoder = new TextEncoder()
  let query = "", bytes = 0
  for (const character of target.session_id) {
    const size = encoder.encode(character).length
    if (bytes + size > 128) break
    query += character; bytes += size
  }
  if (!query.trim()) return null
  let after: string | undefined
  const seen = new Set<string>()
  while (current()) {
    const page = await managedSessionsClient.read(undefined, { query, limit: 20, ...(after ? { after } : {}) })
    if (!current() || page.management_access?.kind !== "current_user" || page.capabilities.current_user_bound_history_v1 !== true || !page.owner_authorization.available
      || !sameSupervisor(supervisor, page.scope.supervisor)) return null
    const found = page.sessions.find((entry) => entry.session_id === target.session_id)?.current_user_target
    if (found) return found
    if (!page.next_after || seen.has(page.next_after)) return null
    seen.add(page.next_after); after = page.next_after
  }
  return null
}


/** Re-read the exact observed directory identity before opening it. */
export async function revalidateManagedSelection(selection: ManagedSessionSelection, current: () => boolean): Promise<boolean> {
  const found = await findManagedTarget(selection, current)
  return found !== null && sameTarget(found, selection.target)
}

/** Retry one explicit target-stale response only for a newer metadata revision
 * of the identical Supervisor, lifetime, authority, ancestry and Project. */
export async function readBoundHistoryRefreshingMetadata(selection: ManagedSessionSelection, current: () => boolean,
  options?: BoundHistoryOptions): Promise<{ history: HistoryResponse; selection: ManagedSessionSelection }> {
  const read = (candidate: ManagedSessionSelection) => options
    ? managedSessionsClient.readBoundHistory(candidate, options) : managedSessionsClient.readBoundHistory(candidate)
  try {
    return { history: await read(selection), selection }
  } catch (error) {
    let code: unknown
    if (isApiError(error) && error.status === 409) {
      try { code = record(JSON.parse(error.body ?? "null"))?.code } catch { /* unknown conflicts are not retried */ }
    }
    if (code !== "target_observation_stale" || !current()) throw error
    const found = await findManagedTarget(selection, current)
    if (!current() || !found || !sameTargetIdentity(found, selection.target)
      || found.metadata_version <= selection.target.metadata_version) throw error
    const updated = { supervisor: selection.supervisor, target: found }
    return { history: await read(updated), selection: updated }
  }
}
