import { describe, expect, it } from "vitest"
import { createRecord, editRecord } from "../../lib/ledger/protocol"
import { bucket, changes, draftOf, groupItems, keyOf, matchesItem, reminderTimes, tabOf } from "../../lib/ledger/model"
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

describe("Ledger shared lists and commands", () => {
  it("keeps overlapping ids in their own scope and matches the original conversation", () => {
    const project: Item = {
      ...item,
      record: {
        ...item.record,
        scope: "project",
        project_key: "P&2",
        source: { created_by: "extractor", session_id: "start" },
      },
    }
    const title = (id: string) => (id === "start" ? "First Invoice" : undefined)
    expect(matchesItem(project, "", "invoice", title)).toBe(false)
    expect(matchesItem(project, "*", "  INVOICE ", title)).toBe(true)
    expect(matchesItem(project, "P&2", "NOTES", title)).toBe(true)
    const list = [item, project]
    expect(groupItems(list, "pending", () => true, false, 0)).toEqual([
      { name: "", list: [item] },
      { name: "P&2", list: [project] },
    ])
    expect(editRecord(project.record, { confirm: true })).toEqual({
      path: "ledger/records/r?scope=project&project_key=P%262",
      body: { expected_updated_at: item.record.updated_at, confirm: true },
    })
    expect(editRecord(item.record, {}).path).toBe("ledger/records/r?scope=global")
    expect(createRecord("", { title: "Check" })).toEqual({ title: "Check", kind: "todo", scope: "global" })
    expect(createRecord("P&2", { title: "Check" }).project_key).toBe("P&2")
  })
  it("orders active groups by due dates and only sorts priorities within a group", () => {
    const active = (id: string, priority: "critical" | "low", due_at?: string): Item => ({
      ...item,
      record: { ...item.record, id, priority, time: { due_at }, tags: [] },
    })
    const plain = active("note", "critical")
    const later = active("later", "critical", "2033-12-20T12:00:00Z")
    const early = active("early", "low", "2033-11-20T12:00:00Z")
    const overdue = active("overdue", "low", "2020-11-20T12:00:00Z")
    const list = [plain, later, item, early, overdue]
    const groups = (sorted: boolean) =>
      groupItems(list, "active", () => true, sorted, Date.parse("2029-01-01T00:00:00Z"))
    expect(groups(false)).toEqual([
      { name: "overdue", list: [overdue] },
      { name: "upcoming", list: [early, later] },
      { name: "undated", list: [plain] },
    ])
    expect(groups(true)[1].list).toEqual([later, early])
    expect(list).toEqual([plain, later, item, early, overdue])
  })
})
