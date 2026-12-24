import { apiClient } from "@services/api"

export type LessonSource = {
  target: string
  id: string
  title: string
  scope: "section" | "project" | "global"
  pending: boolean
  can_withdraw: boolean
  can_skip: boolean
}
export type Decision = "once" | "withdraw"
export type Receipt = "once" | "withdrawn" | "pending"

const endpoint = (session: string, message: string) =>
  `sessions/${encodeURIComponent(session)}/messages/${encodeURIComponent(message)}/corrections`

export async function listLessons(session: string, message: string): Promise<LessonSource[]> {
  const response = await apiClient.get<{ items: LessonSource[] }>(endpoint(session, message), { cache: "no-store", redirect: "error" })
  const targets = new Set<string>()
  if (!Array.isArray(response?.items)) throw new Error("Invalid lesson response")
  for (const item of response.items) {
    if (!item || ![item.target, item.id].every(value => typeof value === "string" && value.trim()) ||
      typeof item.title !== "string" || (!item.pending && !item.title.trim()) ||
      typeof item.can_skip !== "boolean" || (item.pending && (item.can_skip || !item.can_withdraw)) ||
      !["section", "project", "global"].includes(item.scope) || typeof item.can_withdraw !== "boolean" ||
      typeof item.pending !== "boolean" || targets.has(item.target)) throw new Error("Invalid lesson source")
    targets.add(item.target)
  }
  return response.items
}

export async function applyCorrection(session: string, message: string, target: string, action: Decision): Promise<Receipt> {
  const result = await apiClient.postOnce<{ status: Receipt }>(endpoint(session, message), { target, action }, { redirect: "error" })
  if (action === "once" ? result?.status !== "once" : !["withdrawn", "pending"].includes(result?.status)) {
    throw new Error("Unconfirmed correction")
  }
  return result.status
}
