import { compareRfc3339Instants } from "../../src/shared/utils/compareRfc3339Instants"
import type { SessionItem } from "./BambooChat"
import { isLocalTextChatId } from "./LocalChat"
import { safeId, supervisorId } from "./ProjectService"

export type Marker = {
  count: number
  at: number
  pending: boolean
  /** Keep sub-millisecond precision across restarts. Older markers only have at. */
  read?: string
  observed?: string
  observedRun?: string
  run?: string
}

const validId = (id: unknown) => safeId(id) && id.trim() === id && id.length <= 256 && !/\p{Cc}/u.test(id)
const date = (s: unknown): s is string => typeof s === "string" && Number.isFinite(Date.parse(s))
export const active = (s: SessionItem) =>
  !!s.is_running || ["running", "waiting_bash", "waiting_children"].includes(s.activity ?? "")

// Bamboo .41 lists created_at even when Root mode details are not projected.
// A title, the presence of a timestamp alone or an absent project are not provenance.
function knownRoot(s: SessionItem) {
  return s.kind === "root" && validId(s.id) && s.id !== supervisorId && !isLocalTextChatId(s.id) &&
    s.chat_transport !== "local-jsonl" && s.parent_session_id == null &&
    (s.root_session_id == null || s.root_session_id === s.id) && date(s.created_at) &&
    (s.root_mode_birth_token == null || /^[a-f0-9]{64}$/i.test(s.root_mode_birth_token)) &&
    (s.project_id === null || validId(s.project_id)) &&
    (s.created_by_schedule_id == null || validId(s.created_by_schedule_id)) &&
    (s.schedule_run_id == null || validId(s.schedule_run_id))
}
function settled(s: SessionItem) {
  return s.is_running === false && s.has_pending_question === false &&
    s.plan_mode?.status !== "awaiting_approval" && !s.running_child_count &&
    (s.activity === "terminal" || s.activity === "idle")
}
export function quietSchedule(s: SessionItem) {
  return !!s.created_by_schedule_id && knownRoot(s) && settled(s) &&
    (s.last_run_status === "completed" || s.last_run_status === "success")
}
export function failedSchedule(s: SessionItem) {
  return !!s.created_by_schedule_id && knownRoot(s) && ["error", "failed", "timeout"].includes(s.last_run_status ?? "")
}

export function observed(s: SessionItem, seen?: Marker) {
  return !!seen?.pending && seen.observedRun === (s.schedule_run_id ?? undefined) &&
    (!seen.observed || (date(s.last_activity_at) && compareRfc3339Instants(s.last_activity_at, seen.observed) >= 0))
}

export function unread(s: SessionItem, seen?: Marker) {
  if (quietSchedule(s)) return false
  if (observed(s, seen)) return true
  if (!failedSchedule(s) && !(Number(s.message_count) > 0)) return false
  if (!seen || Number(s.message_count) > seen.count) return true
  if (failedSchedule(s) && s.schedule_run_id && s.schedule_run_id !== seen.run) return true
  return date(s.last_activity_at) && (seen.read
    ? compareRfc3339Instants(s.last_activity_at, seen.read) > 0
    : Date.parse(s.last_activity_at) > seen.at)
}
export function eligible(s: SessionItem, seen?: Marker) {
  return knownRoot(s) && settled(s) && s.activity === "terminal" &&
    ["completed", "error", "failed", "timeout", "cancelled", "skipped"].includes(s.last_run_status ?? "") &&
    Number.isSafeInteger(s.message_count) && s.message_count! >= (seen?.count ?? 0) &&
    date(s.last_activity_at) && (!seen?.observed || compareRfc3339Instants(s.last_activity_at, seen.observed) >= 0) &&
    (!seen?.read || compareRfc3339Instants(s.last_activity_at, seen.read) >= 0) &&
    (observed(s, seen) || failedSchedule(s))
}
export function marker(s: SessionItem, old: Marker | undefined, reading: boolean): Marker {
  const pending = active(s)
  let read = old?.read, at = old?.at ?? 0
  const time = s.last_activity_at
  if (reading && date(time) && (read ? compareRfc3339Instants(time, read) > 0 : Date.parse(time) >= at)) {
    read = time
    at = Date.parse(time)
  }
  const observed = pending && date(time) && (!old?.observed || compareRfc3339Instants(time, old.observed) > 0)
    ? time : pending ? old?.observed : undefined
  const count = reading ? Math.max(s.message_count ?? 0, old?.count ?? 0) : (old?.count ?? 0)
  const run = reading && validId(s.schedule_run_id) ? s.schedule_run_id! : old?.run
  const observedRun = pending && validId(s.schedule_run_id) ? s.schedule_run_id! : undefined
  if (old && old.at === at && old.count === count && old.pending === pending &&
    old.read === read && old.observed === observed && old.observedRun === observedRun && old.run === run) return old
  return { at, count, pending, read, observed, observedRun, run }
}

export function sameMarker(a: Marker, b?: Marker) {
  return b && a.at === b.at && a.count === b.count && a.pending === b.pending &&
    a.read === b.read && a.observed === b.observed && a.observedRun === b.observedRun && a.run === b.run
}

export type ScheduleGroup = { id: string; members: SessionItem[] }
/** Only passive rows can be folded. Pinned, selected and actionable rows keep their own controls. */
export function scheduleGroups(items: SessionItem[], selected: string, priority: (s: SessionItem) => boolean) {
  const groups = new Map<string, SessionItem[]>()
  for (const s of items) {
    if (!s.created_by_schedule_id || s.pinned !== false || selected === s.id || !knownRoot(s) || !settled(s)) continue
    const key = JSON.stringify([s.project_id, s.created_by_schedule_id])
    const members = groups.get(key) ?? []
    members.push(s)
    groups.set(key, members)
  }
  const heads = new Map<string, ScheduleGroup>(), children = new Set<string>()
  for (const [id, members] of groups) {
    if (members.length < 2) continue
    members.sort((a, b) => compareRfc3339Instants(b.created_at!, a.created_at!) || a.id.localeCompare(b.id))
    const head = members.find(priority) ?? members[0]
    members.splice(members.indexOf(head), 1)
    heads.set(head.id, { id, members })
    for (const m of members) children.add(m.id)
  }
  return { heads, children }
}
