import { expect, it } from "vitest"
import type { DiscussionBinding } from "@services/discussions"
import { mergeDiscussionList, recentDiscussions, saveDiscussion } from "./discussionOrder"

function room(group_id: string, created_at?: string): DiscussionBinding {
  return { group_id, created_at, title: group_id, can_add_members: true, local_members: [],
    member: { id: "owner", name: "Lin", role: "Host" } }
}
const noPoll = () => undefined

it("uses the newest visible message even for an older group and ignores metadata edits", () => {
  const earlier = room("first", "2026-12-01T00:00:00Z")
  const second = room("second", "2026-12-02T00:00:00Z")
  const active = { ...earlier, last_sequence: 4, last_message_at: "2026-12-03T00:00:00Z" }
  const renamed = { ...second, title: "Renamed", revision: 8, placement: { project_id: "new", section_id: null } }
  const rooms = saveDiscussion([second, active], renamed, false)
  expect(recentDiscussions(rooms, binding => binding === active ? {
    group_id: "first", member_id: "owner", last_sequence: 3, last_incoming_sequence: 2,
    last_message_at: "2026-12-01T08:00:00Z",
  } : undefined)).toEqual([active, renamed])
  expect(rooms).toEqual([renamed, active])
})

it("distinguishes sub-millisecond instants, breaks ties by identity and leaves unknown times last", () => {
  const a = room("a", "2026-12-01T08:00:00.000001+08:00")
  const b = room("b", "2026-12-01T00:00:00.000001Z")
  const c = room("c", "2026-12-01T00:00:00.000002Z")
  const unknown = { ...room("legacy"), local_members: [
    { member_id: "owner", session_id: "root", session_birth: "2026-12-10T00:00:00Z" },
  ] }
  expect(recentDiscussions([unknown, b, c, a], noPoll)).toEqual([c, a, b, unknown])
})

it("keeps legacy create confirmations first without duplicating a listed room or rolling back revisions", () => {
  const older = room("alpha")
  const created = room("beta")
  const renamed = { ...created, title: "Changed", revision: 1 }
  expect(recentDiscussions(saveDiscussion([older], created, true), noPoll)).toEqual([created, older])
  expect(saveDiscussion([older, renamed], created, true)).toEqual([renamed, older])
  expect(saveDiscussion([older, created], renamed, false)).toEqual([older, renamed])
})

it("retains the newest message independently of newer metadata in either arrival order", () => {
  const active = { ...room("a", "2026-12-01T00:00:00Z"), revision: 0, last_sequence: 3, last_message_at: "2026-12-03T00:00:00Z" }
  const moved = { ...active, revision: 1, title: "New", placement: { project_id: "other", section_id: null },
    last_sequence: 0, last_message_at: null }
  const expected = { ...moved, last_sequence: 3, last_message_at: active.last_message_at }
  expect(saveDiscussion([active], moved, false)).toEqual([expected])
  expect(saveDiscussion([moved], active, false)).toEqual([expected])
  expect(mergeDiscussionList([moved], [active], new Set())).toEqual([expected])
  expect(mergeDiscussionList([active], [moved], new Set())).toEqual([expected])
})

it("keeps list placement, skips retired groups and never mixes readers", () => {
  const current = room("a")
  const other = { ...current, member: { ...current.member, id: "other" }, revision: 3,
    last_sequence: 4, last_message_at: "2026-12-05T00:00:00Z" }
  const older = room("b")
  expect(mergeDiscussionList([current], [older, other, room("gone")], new Set(["gone"]))).toEqual([current, older])
  expect(saveDiscussion([other], current, false)).toEqual([current])
})

it("preserves known dates on a tied sequence but never borrows an older message timestamp", () => {
  const active = { ...room("a", "2026-12-01T00:00:00Z"), last_sequence: 1, last_message_at: "2026-12-02T00:00:00Z" }
  const saved = { ...room("a"), title: "Updated", last_sequence: 1 }
  expect(saveDiscussion([active], saved, false)).toEqual([{ ...active, title: saved.title }])
  expect(saveDiscussion([active], { ...saved, last_sequence: 2 }, false)).toEqual([
    { ...saved, created_at: active.created_at, last_sequence: 2 },
  ])
})
