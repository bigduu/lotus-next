import type { ChatItem } from "@shared/types/chatMessages"

function scheduleKey(chat: ChatItem) {
  return chat.createdByScheduleId?.trim()
    ? JSON.stringify([chat.config?.projectId?.trim() || null, chat.createdByScheduleId])
    : null
}

export function failedSchedule(chat: ChatItem) {
  return !!chat.createdByScheduleId && (chat.lastRunStatus === "error" || chat.lastRunStatus === "failed" || chat.lastRunStatus === "timeout")
}

export function quietSchedule(chat: ChatItem) {
  return Boolean(chat.createdByScheduleId?.trim()) && chat.activity !== "waiting_user"
    && (chat.lastRunStatus === "completed" || chat.lastRunStatus === "success")
}

// Group before pagination and across date/section boundaries. Keep actual session
// objects so commands, links and read markers always target a single conversation.
export function scheduleSidebar(chats: ChatItem[], rank: (chat: ChatItem) => number) {
  const bySchedule = new Map<string, ChatItem[]>()
  for (const chat of chats) {
    const key = scheduleKey(chat)
    if (!key) continue
    const members = bySchedule.get(key)
    if (members) members.push(chat)
    else bySchedule.set(key, [chat])
  }
  const history = new Map<string, ChatItem[]>()
  const parent = new Map<string, string>()
  for (const members of bySchedule.values()) {
    if (members.length < 2) continue
    members.sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id))
    const head = members.reduce((best, chat) => rank(chat) < rank(best) ? chat : best)
    members.splice(members.indexOf(head), 1)
    history.set(head.id, members)
    for (const member of members) parent.set(member.id, head.id)
  }
  return { history, parent }
}
