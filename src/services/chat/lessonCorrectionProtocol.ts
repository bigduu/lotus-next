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

export const lessonEndpoint = (session: string, message: string) =>
  `sessions/${encodeURIComponent(session)}/messages/${encodeURIComponent(message)}/corrections`

export function lessonSources(response: unknown): LessonSource[] {
  if (!response || typeof response !== "object" || !("items" in response) || !Array.isArray(response.items)) {
    throw new Error("Invalid lesson response")
  }
  const targets = new Set<string>()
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

export function lessonReceipt(result: unknown, action: Decision): Receipt {
  if (result && typeof result === "object" && "status" in result) {
    if (action === "once" && result.status === "once") return result.status
    if (action === "withdraw" && (result.status === "withdrawn" || result.status === "pending")) return result.status
  }
  throw new Error("Unconfirmed correction")
}
