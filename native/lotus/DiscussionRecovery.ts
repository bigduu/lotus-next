import { fits, targets, type Binding, type Post } from "./DiscussionService"
import { localRecords } from "./LocalRecovery"
import { safeId } from "./ProjectService"

export type RoomDraft = { text: string; ids: string[]; pending?: Post }
export const draftKey = (room: Binding) => JSON.stringify([room.group_id, room.member.id])
const content = (value: RoomDraft) => (value.text || value.ids.length || value.pending ? value : undefined)

function validDraft(value: unknown): value is RoomDraft {
  const d = value as RoomDraft
  if (
    !d ||
    typeof d.text !== "string" ||
    d.text.length > 8192 ||
    !Array.isArray(d.ids) ||
    d.ids.length > 24 ||
    !d.ids.every(safeId) ||
    new Set(d.ids).size !== d.ids.length
  )
    return false
  const p = d.pending
  if (p === undefined) return true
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
const drafts = localRecords("lotus.discussion.drafts.v1", 16, 8 * 60 * 60 * 1000, validDraft, 1024 * 1024)
const markers = localRecords(
  "lotus.discussion.seen.v1",
  512,
  120 * 24 * 60 * 60 * 1000,
  (v): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0,
)

export function discardDiscussionDrafts(origin: string) {
  return drafts.remove(origin)
}

export function discussionRecovery(origin: string, enabled: boolean) {
  const scope = (room: Binding) => ({ origin, resource: room.group_id, actor: room.member.id })
  const slots = new Map<string, ReturnType<typeof scope>>()
  return {
    enabled,
    async hydrate(list: Binding[], local: Map<string, RoomDraft>, seen: Map<string, number>) {
      if (!enabled) return
      const [values, reads] = await Promise.all([drafts.list(origin), markers.list(origin)])
      for (const room of list) {
        const key = draftKey(room)
        const match = (row: { resource: string; actor: string }) =>
          row.resource === room.group_id && row.actor === room.member.id
        const stored = values?.find(match)?.value,
          marker = reads?.find(match)?.value
        if (stored && !local.has(key)) {
          const pending = stored.pending
          // Project the allowlisted fields only. Never replay extra stored
          // request fields, even for a still-outstanding operation.
          local.set(key, {
            text: stored.text,
            ids: stored.ids,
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
    },
    save(room: Binding, value: RoomDraft) {
      if (!enabled) return
      const key = draftKey(room)
      slots.set(key, scope(room))
      void drafts.retain([{ scope: scope(room), value: content(value) }])
    },
    async keep(local: Map<string, RoomDraft>) {
      if (!enabled) return
      const changes = []
      for (const [key, draft] of local) {
        const target = slots.get(key)
        if (!target) return
        changes.push({ scope: target, value: content(draft) })
      }
      return drafts.retain(changes)
    },
    read(room: Binding, value: number) {
      if (enabled) void markers.put(scope(room), value)
    },
    forget(room?: Binding) {
      if (!enabled) return
      void drafts.remove(origin, room?.group_id)
      void markers.remove(origin, room?.group_id)
    },
    discard() {
      if (enabled) for (const target of slots.values()) void drafts.put(target, undefined)
    },
  }
}
