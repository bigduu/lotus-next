import { hasWorkerOrigin } from "@shared/types/chatMessages"
import { apiClient, isApiError } from "@services/api"
import { NetworkRequestError, RequestTimeoutError } from "@services/api/errors"
import { agentClient, type HistoryPageRequest, type HistoryResponse } from "@services/chat/AgentService"
import { onReconnected } from "@services/chat/v2Stream"
import { projectId, safeRevision, sameSupervisor, scopeProblem } from "./client"
import type { ScopeProblem, SupervisorReference } from "./types"

export interface ManagedSessionLink {
  readonly session_id: string
  readonly link_revision: number
  readonly enabled: boolean
  readonly authorized: boolean
  readonly target_created_at: string
  readonly target_project_id: string | null
  readonly target_metadata_version: number
  readonly authorization_error?: "target_authority_unavailable" | null
  readonly kind?: "root" | "child"
  readonly root_session_id?: string
  readonly parent_session_id?: string | null
  readonly current_user_target?: CurrentUserSessionTarget
}
/** Canonical observation kept intact for a future exact-target adapter, never a grant. */
export interface CurrentUserSessionTarget {
  readonly session_id: string
  readonly created_at: string
  readonly kind: "root" | "child"
  readonly root_session_id: string
  readonly parent_session_id: string | null
  readonly authority_sha256: string
  readonly ancestry_sha256: string
  readonly metadata_version: number
  readonly project_id: string | null
}
export interface ManagedSessionSelection { readonly supervisor: SupervisorReference; readonly target: CurrentUserSessionTarget }
export interface ManagedSessionsQuery { readonly query?: string; readonly after?: string; readonly limit?: number }
export interface LegacyManagedLink {
  readonly revision: number
  readonly enabled: boolean
  readonly target_created_at: string
  readonly target_project_id: string
  readonly target_metadata_version: number
}
export interface ManagedSessionsResponse {
  readonly capabilities: { readonly managed_sessions_http_v1: true; readonly supervisor_current_user_scope_v1?: true; readonly current_user_bound_history_v1?: boolean }
  readonly scope: { readonly supervisor: SupervisorReference; readonly state_revision: number; readonly allowed_projects: readonly string[] }
  readonly sessions: readonly ManagedSessionLink[]
  readonly management_access?: { readonly kind: "current_user"; readonly requires_session_attachment: false }
  readonly next_after?: string | null
  readonly legacy_links?: Readonly<Record<string, LegacyManagedLink>>
  readonly owner_authorization: { readonly available: boolean; readonly required: true; readonly kind: "existing_access"; readonly http_registration: false; readonly code: null }
}
/** Owner index metadata helps selection and display. It never grants management. */
export interface SessionCandidate {
  readonly session_id: string
  readonly title: string
  readonly project_id: string | null
  readonly model: string
  readonly is_running: boolean
  readonly last_run_status?: string
  readonly worker?: true
  /** Display metadata is bound to the observed identity and never grants access. */
  readonly observedTarget?: CurrentUserSessionTarget
}
export interface SessionCandidatesPage { readonly sessions: readonly SessionCandidate[]; readonly nextOffset: number | null }
export interface ManagedSessionIntent {
  readonly supervisor: SupervisorReference
  readonly expected_state_revision: number
  readonly target_session_id: string
  readonly enabled: boolean
}
export interface ManagedSessionReceipt {
  readonly supervisor: SupervisorReference
  readonly state_revision: number
  readonly changed: boolean
  readonly link_revision: number | null
}
const record = (value: unknown): Record<string, unknown> | null => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null
export const managedSessionId = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 256
  && value.trim() === value && value !== "." && !value.includes("..") && !value.includes("/") && !value.includes("\\")
  && ![...value].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) >= 127 && character.charCodeAt(0) <= 159) && value !== "bamboo-default-supervisor"
const reference = (value: unknown): value is SupervisorReference => {
  const ref = record(value)
  return ref?.session_id === "bamboo-default-supervisor" && typeof ref.incarnation_id === "string"
    && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(ref.incarnation_id)
}
class InvalidManagedSessions extends Error {}
const invalid = (): never => { throw new InvalidManagedSessions("invalid_managed_sessions_response") }
const locator = (value: unknown): value is string => value === "bamboo-default-supervisor" || managedSessionId(value)
const timestamp = (value: unknown): value is string => typeof value === "string" && Number.isFinite(Date.parse(value))
function currentUserEntry(value: unknown): ManagedSessionLink {
  const entry = record(value), target = record(entry?.current_user_target)
  if (!entry || !target || !managedSessionId(entry.session_id) || entry.link_revision !== 0 || entry.enabled !== true || entry.authorized !== true
    || entry.authorization_error !== null || !timestamp(entry.target_created_at) || !safeRevision(entry.target_metadata_version)
    || entry.target_project_id !== null && !projectId(entry.target_project_id)
    || target.session_id !== entry.session_id || target.created_at !== entry.target_created_at || target.metadata_version !== entry.target_metadata_version || target.project_id !== entry.target_project_id
    || (target.kind !== "root" && target.kind !== "child") || entry.kind !== target.kind
    || !locator(target.root_session_id) || entry.root_session_id !== target.root_session_id || entry.parent_session_id !== target.parent_session_id
    || (target.kind === "root" ? target.root_session_id !== target.session_id || target.parent_session_id !== null
      : !locator(target.parent_session_id) || target.parent_session_id === target.session_id)
    || typeof target.authority_sha256 !== "string" || !/^[a-f0-9]{64}$/.test(target.authority_sha256)
    || typeof target.ancestry_sha256 !== "string" || !/^[a-f0-9]{64}$/.test(target.ancestry_sha256)) return invalid()
  const parent = target.parent_session_id
  if (parent !== null && !locator(parent)) return invalid()
  return { session_id: entry.session_id, link_revision: 0, enabled: true, authorized: true,
    target_created_at: entry.target_created_at, target_project_id: entry.target_project_id, target_metadata_version: entry.target_metadata_version,
    kind: target.kind, root_session_id: target.root_session_id, parent_session_id: parent, authorization_error: null,
    current_user_target: { session_id: target.session_id, created_at: entry.target_created_at, kind: target.kind,
      root_session_id: target.root_session_id, parent_session_id: parent, authority_sha256: target.authority_sha256,
      ancestry_sha256: target.ancestry_sha256, metadata_version: entry.target_metadata_version, project_id: entry.target_project_id } }
}
export function decodeManagedSessions(value: unknown): ManagedSessionsResponse {
  const body = record(value), scope = record(body?.scope), caps = record(body?.capabilities), owner = record(body?.owner_authorization)
  const projects = scope?.allowed_projects, links = body?.sessions
  if (!body || !scope || !reference(scope.supervisor) || !safeRevision(scope.state_revision)
    || !Array.isArray(projects) || projects.length > 64 || !projects.every(projectId) || new Set(projects).size !== projects.length
    || caps?.managed_sessions_http_v1 !== true || !Array.isArray(links) || links.length > 256
    || typeof owner?.available !== "boolean" || owner.required !== true || owner.kind !== "existing_access" || owner.http_registration !== false || owner.code !== null) return invalid()
  if (caps.current_user_bound_history_v1 !== undefined && typeof caps.current_user_bound_history_v1 !== "boolean") return invalid()
  const management = record(body?.management_access)
  if (management || caps.supervisor_current_user_scope_v1 !== undefined) {
    if (management?.kind !== "current_user" || management.requires_session_attachment !== false || caps.supervisor_current_user_scope_v1 !== true
      || links.length > 20 || body?.next_after !== null && !managedSessionId(body?.next_after) || !record(body?.legacy_links)) return invalid()
    const sessions = links.map(currentUserEntry)
    if (new Set(sessions.map((session) => session.session_id)).size !== sessions.length) return invalid()
    const legacyEntries = Object.entries(record(body.legacy_links)!)
    if (legacyEntries.length > 256) return invalid()
    const stateRevision = scope.state_revision
    const legacy = Object.fromEntries(legacyEntries.map(([id, value]) => {
      const link = record(value)
      if (!managedSessionId(id) || !link || !safeRevision(link.revision) || link.revision === 0 || link.revision > stateRevision
        || typeof link.enabled !== "boolean" || !timestamp(link.target_created_at) || !projectId(link.target_project_id) || !safeRevision(link.target_metadata_version)) return invalid()
      return [id, { revision: link.revision, enabled: link.enabled, target_created_at: link.target_created_at,
        target_project_id: link.target_project_id, target_metadata_version: link.target_metadata_version }]
    }))
    return { scope: { supervisor: { ...scope.supervisor }, state_revision: scope.state_revision, allowed_projects: [...projects].sort() },
      capabilities: { managed_sessions_http_v1: true, supervisor_current_user_scope_v1: true,
        ...(caps.current_user_bound_history_v1 !== undefined ? { current_user_bound_history_v1: caps.current_user_bound_history_v1 } : {}) },
      owner_authorization: { available: owner.available, required: true, kind: "existing_access", http_registration: false, code: null },
      management_access: { kind: "current_user", requires_session_attachment: false }, sessions,
      next_after: body.next_after as string | null, legacy_links: legacy }
  }
  if (body?.management_access !== undefined || body?.legacy_links !== undefined || body?.next_after !== undefined) return invalid()
  const sessions: ManagedSessionLink[] = []
  for (const value of links) {
    const link = record(value)
    if (!link || !managedSessionId(link.session_id) || !safeRevision(link.link_revision) || link.link_revision === 0 || link.link_revision > scope.state_revision
      || typeof link.enabled !== "boolean" || typeof link.authorized !== "boolean" || !projectId(link.target_project_id)
      || typeof link.target_created_at !== "string" || !Number.isFinite(Date.parse(link.target_created_at)) || !safeRevision(link.target_metadata_version)
      || link.authorization_error !== undefined && (link.authorization_error !== "target_authority_unavailable" || link.authorized)
      || link.authorized && (!link.enabled || !projects.includes(link.target_project_id))
      || sessions.some((previous) => previous.session_id === link.session_id)) return invalid()
    sessions.push({ session_id: link.session_id, link_revision: link.link_revision, enabled: link.enabled, authorized: link.authorized,
      target_created_at: link.target_created_at, target_project_id: link.target_project_id, target_metadata_version: link.target_metadata_version,
      ...(link.authorization_error === "target_authority_unavailable" ? { authorization_error: link.authorization_error } : {}) })
  }
  return { capabilities: { managed_sessions_http_v1: true }, scope: { supervisor: { ...scope.supervisor }, state_revision: scope.state_revision, allowed_projects: [...projects].sort() },
    sessions: sessions.sort((a, b) => a.session_id.localeCompare(b.session_id)),
    owner_authorization: { available: owner.available, required: true, kind: "existing_access", http_registration: false, code: null } }
}
export function decodeManagedSessionReceipt(value: unknown, intent: ManagedSessionIntent): ManagedSessionReceipt {
  const receipt = record(value)
  if (!receipt || !reference(receipt.supervisor) || !sameSupervisor(receipt.supervisor, intent.supervisor)
    || !safeRevision(receipt.state_revision) || typeof receipt.changed !== "boolean"
    || (receipt.changed ? receipt.state_revision <= intent.expected_state_revision : receipt.state_revision !== intent.expected_state_revision)
    || receipt.link_revision !== null && (!safeRevision(receipt.link_revision) || receipt.link_revision === 0 || receipt.link_revision > receipt.state_revision)) return invalid()
  return { supervisor: { ...receipt.supervisor }, state_revision: receipt.state_revision, changed: receipt.changed, link_revision: receipt.link_revision }
}
export const canWriteManagedSessions = (value: ManagedSessionsResponse | null) => value?.management_access === undefined
  && value?.capabilities.managed_sessions_http_v1 === true && value.owner_authorization.available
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
