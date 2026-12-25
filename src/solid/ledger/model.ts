import type { Edit, Item, Todo, Priority } from "@services/ledger"

export const tabs = ["pending", "active", "done", "ignored"] as const
export type Tab = (typeof tabs)[number]
export const priorities: Priority[] = ["low", "medium", "high", "critical"]
export const keyOf = (r: { project_key?: string | null; id: string }) => JSON.stringify([r.project_key || "", r.id])
export function tabOf(r: Todo): Tab {
  if (r.status === "done") return "done"
  if (r.status === "cancelled" || r.status === "expired") return "ignored"
  return r.source?.created_by === "extractor" && r.tags?.includes("suggested") ? "pending" : "active"
}
export const localInput = (date: Date) =>
  new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
export const local = (s?: string) => (s ? localInput(new Date(s)) : "")
export function draftOf(item?: Item, project = "") {
  const r = item?.record,
    time = r?.time,
    lead = time?.reminder_lead_minutes
  const dates = time?.remind_at ?? []
  return {
    project: r?.project_key ?? project,
    title: r?.title ?? "",
    body: item?.body ?? "",
    priority: r?.priority ?? "medium",
    due: local(time?.due_at),
    mode: lead != null ? String(lead) : dates.length ? "custom" : "none",
    // Keep exact server timestamps until their own input is edited.
    dates: [...dates],
  }
}
export type Draft = ReturnType<typeof draftOf>
export function reminderTimes(d: Draft): number[] {
  if (d.mode === "none") return []
  if (d.mode === "custom") return d.dates.map(Date.parse)
  return [Date.parse(d.due) - Number(d.mode) * 60000]
}
// Never rewrite untouched timestamps. The form shows local minutes while the
// server may be holding instants with sub-second precision and multiple alarms.
export function changes(d: Draft, original?: Item, now = Date.now()): Edit | "title" | "time" {
  if (!d.title.trim()) return "title"
  const old = draftOf(original)
  const result: Edit = {}
  if (!original || d.title.trim() !== old.title) result.title = d.title.trim()
  if (!original || d.priority !== old.priority) result.priority = d.priority
  if (old.body !== d.body) result.body = d.body
  if (d.due !== old.due) {
    if (!d.due) result.clear_due_at = true
    else if (!Number.isFinite(Date.parse(d.due)) || localInput(new Date(d.due)) !== d.due) return "time"
    else result.due_at = new Date(d.due).toISOString()
  }
  if (original && tabOf(original.record) === "pending") result.confirm = true
  if (
    d.mode !== old.mode ||
    (d.mode === "custom" ? JSON.stringify(d.dates) !== JSON.stringify(old.dates) : d.mode !== "none" && old.due !== d.due)
  ) {
    const times = reminderTimes(d)
    if (
      new Set(times).size !== times.length ||
      times.some(
        (at, i) =>
          !Number.isFinite(at) ||
          (at <= now && !(d.mode === "custom" && old.dates.includes(d.dates[i]))) ||
          (d.mode === "custom" && !old.dates.includes(d.dates[i]) && localInput(new Date(at)) !== d.dates[i]),
      )
    )
      return "time"
    if (d.mode === "custom" || d.mode === "none")
      result.remind_at = times.map((at, i) => (old.dates.includes(d.dates[i]) ? d.dates[i] : new Date(at).toISOString()))
    else result.reminder_lead_minutes = Number(d.mode)
  }
  return result
}
export function bucket(r: Todo, now: number) {
  const due = r.time?.due_at
  if (!due) return "undated"
  if (Date.parse(due) < now) return "overdue"
  return local(due).slice(0, 10) === localInput(new Date(now)).slice(0, 10) ? "today" : "upcoming"
}
