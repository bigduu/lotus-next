import { apiClient } from "./api"

export const LEDGER_FEATURE = "ledger.todos.v1"
export type Priority = "low" | "medium" | "high" | "critical"
export type Status = "open" | "in_progress" | "blocked" | "done" | "cancelled" | "expired"
export type Todo = {
  id: string
  project_key?: string
  scope: "global" | "project"
  title: string
  priority: Priority
  status: Status
  updated_at: string
  tags?: string[]
  source?: { created_by: string; session_id?: string; excerpt?: string }
  time?: { due_at?: string; remind_at?: string[]; reminder_lead_minutes?: number; recurrence?: unknown }
}
export type Item = { record: Todo; body: string; synced: boolean }
export type Alert = Pick<Todo, "id" | "title" | "updated_at"> & { at: string; due_at?: string; project_key?: string | null }
export type Snapshot = { items: Item[]; pending: number; alerts: Alert[] }
export type Edit = {
  title?: string
  priority?: Priority
  body?: string
  due_at?: string
  clear_due_at?: boolean
  reminder_lead_minutes?: number
  remind_at?: string[]
  confirm?: boolean
  snooze_at?: string
  status?: Status
}
export const ledgerApi = {
  list: (summary = false) => apiClient.get<Snapshot>("ledger/todos" + (summary ? "?summary=true" : "")),
  create: (project: string, fields: Edit) =>
    apiClient.post<Item>("ledger/records", {
      ...fields,
      kind: "todo",
      scope: project ? "project" : "global",
      project_key: project || undefined,
    }),
  patch: (record: Pick<Todo, "id" | "updated_at"> & { project_key?: string | null }, fields: Edit) => {
    const query = new URLSearchParams({ scope: record.project_key ? "project" : "global" })
    if (record.project_key) query.set("project_key", record.project_key)
    return apiClient.patch<Item>(`ledger/records/${encodeURIComponent(record.id)}?${query}`, {
      ...fields,
      expected_updated_at: record.updated_at,
    })
  },
}
