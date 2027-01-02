import { expect, it } from "vitest"
import { checked, type FollowupSnapshot } from "./protocol"

const agenda = {
  id: "a", source: { kind: "agenda" }, goal: "daily", status: "active",
  next_check_at: null, last_check_at: null, expires_at: null, reason: null,
}
const legacy = { ...agenda, id: "t", source: { kind: "ticket", ticket_id: "old" } }
const read = (...watches: unknown[]) => checked({
  revision: "7", paused: false, next_brief_at: null, watches,
  settings: { timezone: "UTC", language: "en", morning: "08:00", evening: null, quiet_from: null, quiet_until: null },
  reports: [{ id: "r", watch_id: "t", kind: "update", text: "history", created_at: "2026-01-01T00:00:00Z", read: true }],
} as FollowupSnapshot)

it.each(["paused", "completed", "active"])("ignores %s legacy watches without losing other follow-ups", status => {
  const inbox = { ...agenda, id: "i", source: { kind: "inbox" } }
  expect(read(agenda, { ...legacy, status }, inbox)).toEqual(read(agenda, inbox))
})

it("still rejects unknown or malformed sources and duplicate ids across the full revision", () => {
  expect(() => read(agenda, { ...legacy, source: { kind: "future" } })).toThrow()
  expect(() => read(agenda, { ...legacy, source: { kind: "ticket" } })).toThrow()
  expect(() => read(agenda, { ...legacy, id: agenda.id })).toThrow()
})
