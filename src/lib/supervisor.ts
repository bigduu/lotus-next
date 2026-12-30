// Bamboo's built-in assistant identity. User-created titles carry no role.
export const DEFAULT_SUPERVISOR_SESSION_ID = "bamboo-default-supervisor"

export const PERSONAL_ASSISTANT_FEATURE = "supervisor.personal_ledger.v1"
export const PERSONAL_STARTERS = ["today", "reminder", "follow_up", "project"] as const

interface AssistantIdentity {
  id: string
  kind?: "root" | "child"
  parentSessionId?: string | null
}
interface TitledAssistant extends AssistantIdentity {
  title: string
  titleVersion?: number
}
export function isDefaultSupervisor(chat: AssistantIdentity): boolean {
  return chat.id === DEFAULT_SUPERVISOR_SESSION_ID
    && !chat.parentSessionId && chat.kind !== "child"
}

// Localize only the reserved names on Bamboo's built-in root. Old servers
// still send "Supervisor". Never rewrite the title in storage or on the wire.
export function sessionDisplayTitle(chat: TitledAssistant | null | undefined, botName: string) {
  if (!chat || !isDefaultSupervisor(chat) || (chat.titleVersion ?? 0) !== 0) return chat?.title
  const title = chat.title?.trim()
  return !title || title === "Supervisor" || title === "Personal Bot" ? botName : chat.title
}
