import { describe, expect, it } from "vitest"
import { bucket, changes, draftOf, keyOf, reminderTimes, tabOf } from "./model"
import type { Item } from "@services/ledger"

const item: Item = {
  body: "notes",
  synced: true,
  record: {
    id: "r",
    title: "Check",
    status: "open",
    scope: "global",
    priority: "high",
    updated_at: "2026-12-24T12:00:00Z",
    source: { created_by: "extractor" },
    tags: ["suggested", "keep"],
    time: { due_at: "2030-11-10T12:00:04.034Z", remind_at: ["2030-11-10T11:00:04.034Z", "2030-11-10T10:00:04.034Z"] },
  },
}
describe("Ledger editor", () => {
  it("confirms without replacing tags, body or precise timestamps", () => {
    expect(changes(draftOf(item), item)).toEqual({ confirm: true })
    expect(tabOf(item.record)).toBe("pending")
    expect(tabOf({ ...item.record, status: "cancelled" })).toBe("ignored")
    expect(tabOf({ ...item.record, status: "done" })).toBe("done")
    expect(tabOf({ ...item.record, source: { created_by: "agent" } })).toBe("active")
    expect(keyOf(item.record)).not.toEqual(keyOf({ ...item.record, project_key: "p" }))
  })
  it("retains sub-minute alarms when adding and removing another reminder", () => {
    const d = draftOf(item)
    const extra = "2030-11-12T18:30"
    const edit = changes({ ...d, dates: [d.dates[0], extra] }, item, Date.parse("2030-11-10T11:00:02Z"))
    expect(edit).toEqual({ confirm: true, remind_at: ["2030-11-10T11:00:04.034Z", new Date(extra).toISOString()] })
  })
  it("keeps deadlines distinct from notifications", () => {
    const d = { ...draftOf(item), mode: "30" }
    expect(changes(d, item, 0)).toEqual({ confirm: true, reminder_lead_minutes: 30 })
    expect(reminderTimes(d)[0]).toBe(Date.parse(d.due) - 1800000)
    expect(changes({ ...d, mode: "none", due: "" }, item, 0)).toEqual({ confirm: true, clear_due_at: true, remind_at: [] })
    expect(changes({ ...d, due: "" }, item, 0)).toBe("time")
    expect(changes(d, item, Date.parse(d.due))).toBe("time")
    expect(changes({ ...d, mode: "custom", dates: [d.due, d.due] }, item, 0)).toBe("time")
    expect(bucket(item.record, Date.parse("2030-11-10T12:05:00Z"))).toBe("overdue")
  })
})
