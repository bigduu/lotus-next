import { cleanup, signal, type KeyEvent, type ViewRef } from "nsh"
import type { ProjectReport, ProjectReports } from "../../src/services/project/goalProtocol"

export type Filter = "all" | "unread"
export const visibleReports = (reports: ProjectReport[], filter: Filter) =>
  filter === "all" ? reports : reports.filter((r) => !r.read)

export function freshPress(e: Pick<KeyEvent, "key" | "repeat" | "cancelled">) {
  return !e.repeat && !e.cancelled && (e.key === "Enter" || e.key === " ")
}

// Follow the old reading order, never the position of a newly inserted row.
// A read report in All still has its own Open action.
export function nextReportFocus(
  key: string, before: ProjectReport[], after: ProjectReport[], filter: Filter, inbox: boolean,
) {
  if (key === "all" || key === "unread") return key
  if (key === "mark-all") return after.filter((r) => !r.read).length > 1 ? key : filter
  const rows = visibleReports(before, filter)
  const next = new Map(visibleReports(after, filter).map((r) => [r.id, r]))
  const index = rows.findIndex((r) => key === "open-" + r.id || key === "ack-" + r.id)
  if (index < 0) return filter
  for (const old of rows.slice(index).concat(rows.slice(0, index).reverse())) {
    const row = next.get(old.id)
    if (!row || old.project_id !== row.project_id || old.goal_id !== row.goal_id) continue
    if (!row.read && (!inbox || key.startsWith("ack-"))) return "ack-" + row.id
    if (inbox) return "open-" + row.id
  }
  return filter
}

export function createReportFocus(inbox: boolean, initial: Filter = "all") {
  const filter = signal<Filter>(initial)
  const refs = new Map<string, ViewRef>()
  let focused: string | undefined
  let ticket = 0
  function enter(key?: string) {
    focused = key
    ticket++
  }
  cleanup(() => { enter(); refs.clear() })
  function replacing(before: ProjectReports, after: ProjectReports) {
    if (!focused) return
    const target = nextReportFocus(focused, before.reports, after.reports, filter(), inbox)
    if (target === focused) return
    const pending = ++ticket
    requestAnimationFrame(() => {
      // A focus move to another row or the dialog header wins over refresh.
      if (ticket !== pending) return
      const ref = refs.get(target)
      ref?.focus()
      ref?.reveal({ vertical: "nearest", animated: false })
    })
  }
  return {
    filter, replacing, enter, refs,
    blur(key: string) { if (focused === key) focused = undefined },
  }
}

export type ReportFocus = ReturnType<typeof createReportFocus>
