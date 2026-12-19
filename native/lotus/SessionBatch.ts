import { isLocalTextChatId, loopback } from "./LocalChat"
import type { SessionItem } from "./BambooChat"
import { clearMessages, request, sendRequest, sessionURL, validRevision } from "./BambooSession"
import { originOf, type Origin } from "./SessionPlacement"
import { isRecord } from "./messageProjection"
import { checkOwner } from "./settingsCatalog"
import { sessionActions } from "./SessionActions"
export type BatchKind = "pin" | "unpin" | "delete"
export type BatchItem = Origin & { pinned: boolean; title: string; birth?: string }
export type BatchResult = "saved" | "changed" | "uncertain"
export type Group = {
  id: string
  name: string
  sections: { id: string; name: string }[]
  assignments: Record<string, string | null>
}
export type Listed = SessionItem & {
  project_id?: string | null
  category?: string | null
  kind?: string
  parent_session_id?: string | null
  root_mode_birth_token?: string
}

export function member(base: string, item: Listed): BatchItem | null {
  if (item.chat_transport === "local-jsonl" || isLocalTextChatId(item.id)) return null
  return historyTarget(base, item)
}

export function historyTarget(base: string, item: Listed, birth?: string): BatchItem | null {
  const origin = originOf(base, item)
  const local = isLocalTextChatId(item.id)
  if (local !== (item.chat_transport === "local-jsonl") || (local && (!loopback(base) || item.project_id !== null)))
    return null
  if (birth && item.root_mode_birth_token !== undefined && item.root_mode_birth_token !== birth) return null
  if (!origin || item.parent_session_id || typeof item.pinned !== "boolean" || typeof item.title !== "string")
    return null
  return { ...origin, pinned: item.pinned, title: item.title, birth: item.root_mode_birth_token ?? birth }
}
export function sameTarget(a: BatchItem | null, b: BatchItem | null) {
  return (
    !!a &&
    !!b &&
    a.base === b.base &&
    a.session === b.session &&
    a.created === b.created &&
    a.project === b.project &&
    a.title === b.title &&
    a.pinned === b.pinned &&
    a.birth === b.birth
  )
}
const valid = (v: unknown): v is string => typeof v === "string" && !!v.trim() && v !== "." && v !== ".."
export async function readGroups(base: string, active: () => boolean): Promise<Group[]> {
  if (!active() || !(await checkOwner(base)) || !active()) throw Error()
  const data = await (await request(base + "/api/v1/projects", { headers: { "Cache-Control": "no-cache" } })).json()
  if (!active() || !Array.isArray(data?.projects)) throw Error()
  const seen = new Set<string>()
  return data.projects.map((project: unknown) => {
    if (!isRecord(project) || !valid(project.id) || !valid(project.name) || seen.has(project.id)) throw Error()
    seen.add(project.id)
    const sidebar = project.sidebar
    const assignments: Record<string, string | null> = Object.create(null)
    const sections: { id: string; name: string }[] = []
    if (isRecord(sidebar)) {
      if (Array.isArray(sidebar.sections)) {
        for (const part of sidebar.sections) {
          if (
            isRecord(part) &&
            valid(part.id) &&
            part.id !== "legacy" &&
            valid(part.name) &&
            !sections.some((s) => s.id === part.id)
          )
            sections.push({ id: part.id, name: part.name })
        }
      }
      if (isRecord(sidebar.session_sections)) {
        for (const [session, id] of Object.entries(sidebar.session_sections)) if (valid(id)) assignments[session] = id
      }
    }
    if (valid(project.section) && !(isRecord(sidebar) && sidebar.hidden_legacy))
      sections.unshift({ id: "legacy", name: project.section })
    return {
      id: project.id,
      name: project.name + (project.status === "archived" ? " · 已归档" : ""),
      sections,
      assignments,
    }
  })
}

function same(before: BatchItem, s: unknown) {
  return (
    isRecord(s) &&
    s.id === before.session &&
    s.id !== "bamboo-default-supervisor" &&
    s.created_at === before.created &&
    s.kind === "root" &&
    !s.parent_session_id &&
    s.project_id === before.project &&
    s.title === before.title
  )
}
const headers = { "Cache-Control": "no-cache" }
// The list index omits Root mode and its lifetime token. Only a fresh detail
// read can authorize a destructive action. Local JSONL has no Actor ETag.
function idleRoot(item: BatchItem, session: unknown) {
  if (
    !isRecord(session) ||
    !same(item, session) ||
    session.parent_session_id !== null ||
    session.pinned !== item.pinned ||
    session.thinking_mode !== "standard" ||
    session.root_orchestration_only !== false ||
    session.is_running !== false ||
    !(session.activity === "idle" || session.activity === "terminal") ||
    session.has_pending_question !== false ||
    (session.has_pending_approval !== undefined && session.has_pending_approval !== false) ||
    (isRecord(session.plan_mode) && session.plan_mode.status === "awaiting_approval") ||
    session.running_child_count !== 0
  )
    return false
  if (isLocalTextChatId(item.session))
    return (
      loopback(item.base) &&
      item.project === null &&
      session.chat_transport === "local-jsonl" &&
      session.live_model_selection === false &&
      session.permission_mode === "default" &&
      session.root_mode_birth_token == null &&
      session.execution_compatibility == null
    )
  return (
    session.chat_transport !== "local-jsonl" &&
    typeof session.root_mode_birth_token === "string" &&
    /^[0-9a-f]{64}$/i.test(session.root_mode_birth_token) &&
    (item.birth === undefined || item.birth === session.root_mode_birth_token) &&
    isRecord(session.execution_compatibility) &&
    session.execution_compatibility.execution_allowed === true
  )
}

export async function changeHistory(
  item: BatchItem,
  method: "delete" | "clear",
  active: () => boolean,
): Promise<BatchResult> {
  if (!active()) return "changed"
  const url = sessionURL(item)
  const before = await request(url, { headers })
  const { session } = await before.json()
  const etag = before.headers.get("etag")
  const local = isLocalTextChatId(item.session)
  if (!active() || !idleRoot(item, session) || (!local && !validRevision(etag))) return "changed"
  // Neither endpoint currently fences concurrent changes on the server. Do
  // not retry an uncertain write or drop a draft until readback confirms it.
  if (method === "clear") {
    if (local || !etag) return "changed"
    // The session detail only reflects durable state. The pending endpoint
    // also checks the live session for questions or permission requests.
    try {
      const pending = await sessionActions(item, active).pending()
      if (pending || !active()) return "changed"
    } catch {
      return "changed"
    }
    const snapshot = { ...item, birth: session.root_mode_birth_token }
    await clearMessages(item, etag, (fresh) => active() && idleRoot(snapshot, fresh))
    return active() ? "saved" : "uncertain"
  }
  const response = await request(url, { method: "DELETE", headers: !local && etag ? { "If-Match": etag } : undefined })
  if (response.status !== 200 || !active()) return "uncertain"
  const check = await sendRequest(url, { headers })
  return active() && check.status === 404 ? "saved" : "uncertain"
}

export async function mutateOne(item: BatchItem, method: BatchKind, active: () => boolean): Promise<BatchResult> {
  if (!active()) return "changed"
  const url = sessionURL(item)
  try {
    if (method === "delete") return await changeHistory(item, method, active)
    const before = await request(url, { headers }),
      etag = before.headers.get("etag")
    const { session } = await before.json()
    if (
      !active() ||
      !validRevision(etag) ||
      !same(item, session) ||
      session.pinned !== item.pinned ||
      session.execution_compatibility?.execution_allowed !== true
    )
      return "changed"
    const pinned = method === "pin"
    if (session.pinned === pinned) return "saved"
    const result = await request(url, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", "If-Match": etag },
      body: JSON.stringify({ pinned }),
    })
    const next = result.headers.get("etag")
    if (!validRevision(next) || BigInt(next.slice(1, -1)) !== BigInt(etag.slice(1, -1)) + 1n || !active())
      return "uncertain"
    const fresh = await request(url, { headers })
    const value = await fresh.json()
    return active() &&
      fresh.headers.get("etag") === next &&
      same(item, value?.session) &&
      value.session.pinned === pinned
      ? "saved"
      : "uncertain"
  } catch {
    return "uncertain"
  }
}
