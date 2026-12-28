import type { ChatItem } from "@shared/types/chatMessages"

// Bamboo's built-in assistant identity. User-created titles carry no role.
export const DEFAULT_SUPERVISOR_SESSION_ID = "bamboo-default-supervisor"

export function isDefaultSupervisor(chat: ChatItem): boolean {
  return chat.id === DEFAULT_SUPERVISOR_SESSION_ID
    && !chat.parentSessionId && chat.kind !== "child"
}

// Localize only the reserved names on Bamboo's built-in root. Old servers
// still send "Supervisor". Never rewrite the title in storage or on the wire.
export function sessionDisplayTitle(chat: ChatItem | null | undefined, botName: string) {
  if (!chat || !isDefaultSupervisor(chat) || (chat.titleVersion ?? 0) !== 0) return chat?.title
  const title = chat.title?.trim()
  return !title || title === "Supervisor" || title === "Personal Bot" ? botName : chat.title
}
