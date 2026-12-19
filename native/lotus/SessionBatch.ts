import { isLocalTextChatId } from "./LocalChat"
import type { SessionItem } from "./BambooChat"
import { request, sessionURL, validRevision } from "./BambooSession"
import { originOf, type Origin } from "./SessionPlacement"
import { isRecord } from "./messageProjection"
import { checkOwner } from "./settingsCatalog"
export type BatchKind = "pin" | "unpin" | "delete"
export type BatchItem = Origin & { pinned: boolean; title: string }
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
}

export function member(base: string, item: Listed): BatchItem | null {
  if (item.chat_transport === "local-jsonl" || isLocalTextChatId(item.id)) return null
  const origin = originOf(base, item)
  if (!origin || item.parent_session_id || typeof item.pinned !== "boolean" || typeof item.title !== "string")
    return null
  return { ...origin, pinned: item.pinned, title: item.title }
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
export async function mutateOne(item: BatchItem, method: BatchKind, active: () => boolean): Promise<BatchResult> {
  if (!active()) return "changed"
  const url = sessionURL(item)
  try {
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
    if (method === "delete") {
      if (
        session.is_running !== false ||
        !(session.activity === "idle" || session.activity === "terminal") ||
        session.has_pending_question !== false ||
        session.has_pending_approval === true ||
        session.plan_mode?.status === "awaiting_approval" ||
        session.running_child_count > 0
      )
        return "changed"
      // DELETE currently has no transactional revision check. Submit once, then verify absence.
      await request(url, { method: "DELETE", headers: { "If-Match": etag } })
      if (!active()) return "uncertain"
      try {
        await request(url, { headers })
      } catch (e) {
        if (e instanceof Error && e.message.endsWith("HTTP 404")) return "saved"
      }
      return "uncertain"
    }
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
