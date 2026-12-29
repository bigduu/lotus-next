import { fits, targets, type Binding } from "./DiscussionService"
import type { DraftBody, RoomDraft } from "./DiscussionDraft"
import { localRecords } from "./LocalRecovery"
import { safeId } from "./ProjectService"
import { nativeProfileScope } from "./ProfileIdentity"
import { isBundledEngine } from "./Transport"

export const draftKey = (room: Binding) => JSON.stringify([room.group_id, room.member.id])
const content = (value: RoomDraft) => (value.text || value.ids.length || value.pending ? value : undefined)

function validBody(d: DraftBody) {
  return !!d && typeof d.text === "string" && d.text.length <= 8192 &&
    Array.isArray(d.ids) && d.ids.length <= 24 && d.ids.every(safeId) && new Set(d.ids).size === d.ids.length
}
function validDraft(value: unknown): value is RoomDraft {
  const d = value as RoomDraft
  if (!validBody(d)) return false
  const p = d.pending
  if (p === undefined) return d.edit === undefined
  if (d.edit !== undefined && !validBody(d.edit)) return false
  return (
    !!p &&
    typeof p.operation_id === "string" &&
    /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(p.operation_id) &&
    !!p.text &&
    p.text === d.text.trim() &&
    fits(p.text, 4096) &&
    (p.mention === null || safeId(p.mention)) &&
    (p.mentions === undefined || (p.mention === null && Array.isArray(p.mentions) && p.mentions.length > 1)) &&
    JSON.stringify(targets(p)) === JSON.stringify(d.ids)
  )
}
// Older records have no managed profile witness. Keep them for standalone
// connections, without adopting them on the bundled engine's shared port.
function roomStores(profile?: string) {
  const suffix = profile ? "." + profile : ""
  const drafts = localRecords("lotus.discussion.drafts.v1" + suffix, 16, 8 * 60 * 60 * 1000, validDraft, 1024 * 1024)
  const markers = localRecords(
    "lotus.discussion.seen.v1" + suffix,
    512,
    120 * 24 * 60 * 60 * 1000,
    (v): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0,
  )
  return { drafts, markers }
}

export function inspectDiscussionDrafts(origin: string, profile: string) {
  if (!profile || profile !== nativeProfileScope(origin)) return
  return roomStores(profile).drafts.inspect(origin)
}

export function discardDiscussionDrafts(origin: string) {
  const profile = nativeProfileScope(origin)
  if (isBundledEngine(origin) && !profile) return
  return roomStores(profile).drafts.remove(origin)
}

export function discussionRecovery(origin: string, enabled: boolean) {
  const profile = nativeProfileScope(origin)
  enabled = enabled && (!isBundledEngine(origin) || !!profile)
  const current = () => enabled && profile === nativeProfileScope(origin)
  const { drafts, markers } = roomStores(profile)
  const scope = (room: Binding) => ({ origin, resource: room.group_id, actor: room.member.id })
  let readable = false
  const slots = new Map<string, ReturnType<typeof scope>>()
  return {
    enabled,
    async hydrate(list: Binding[], local: Map<string, RoomDraft>, seen: Map<string, number>) {
      if (enabled && !current()) return false
      // A replacement member cannot keep or discard the previous member's
      // drafts. Leave their saved records intact for the original identity.
      const members = new Map(list.map((room) => [room.group_id, room.member.id]))
      for (const [key, previous] of slots) {
        const member = members.get(previous.resource)
        if (member !== undefined && member !== previous.actor) {
          slots.delete(key)
          local.delete(key)
          seen.delete(key)
        }
      }
      if (!enabled) return true
      const [values, reads] = await Promise.all([drafts.list(origin), markers.list(origin)])
      // Unreadable storage is not an empty draft list. Let people read
      // history, but never replace a delivery record we could not restore.
      readable = current() && !!values
      if (!readable || !values) return false
      for (const room of list) {
        const key = draftKey(room)
        const match = (row: { resource: string; actor: string }) =>
          row.resource === room.group_id && row.actor === room.member.id
        const stored = values.find(match)?.value,
          marker = reads?.find(match)?.value
        if (stored && !local.has(key)) {
          const pending = stored.pending
          // Project the allowlisted fields only. Never replay extra stored
          // request fields, even for a still-outstanding operation.
          local.set(key, {
            text: stored.text,
            ids: stored.ids,
            ...(stored.edit ? { edit: { text: stored.edit.text, ids: stored.edit.ids } } : {}),
            ...(pending
              ? {
                  pending: {
                    operation_id: pending.operation_id,
                    text: pending.text,
                    mention: pending.mention,
                    mentions: pending.mentions,
                  },
                }
              : {}),
          })
          slots.set(key, scope(room))
        }
        if (marker !== undefined && !seen.has(key)) seen.set(key, marker)
      }
      return true
    },
    save(room: Binding, value: RoomDraft, allow?: () => boolean) {
      const target = scope(room)
      slots.set(draftKey(room), target)
      if (!current() || !readable) return
      return drafts.retain([{ scope: target, value: content(value) }], () => current() && readable && (!allow || allow()))
    },
    async keep(local: Map<string, RoomDraft>) {
      if (!current() || !readable) return
      const changes = []
      for (const [key, draft] of local) {
        const target = slots.get(key)
        if (!target) return
        changes.push({ scope: target, value: content(draft) })
      }
      return drafts.retain(changes)
    },
    read(room: Binding, value: number) {
      if (current()) void markers.put(scope(room), value)
    },
    forget(room?: Binding) {
      if (room) slots.delete(draftKey(room))
      else slots.clear()
      if (!current() || !readable) return
      const include = room ? (actor: string) => actor === room.member.id : undefined
      void drafts.remove(origin, room?.group_id, include)
      void markers.remove(origin, room?.group_id, include)
    },
    discard() {
      if (current() && readable) void drafts.retain(Array.from(slots.values(), (scope) => ({ scope })))
    },
  }
}
