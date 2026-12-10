import type { DiscussionBinding } from "@services/discussions"
import type { ChatItem } from "@shared/types/chatMessages"
import { isDefaultSupervisor } from "./supervisor"

export function discussionProjectId(
  binding: DiscussionBinding,
  findSession: (id: string) => ChatItem | null | undefined,
): string | undefined {
  const origin = binding.local_members.find((link) => link.member_id === binding.member.id)
  if (!origin) return undefined
  const session = findSession(origin.session_id)
  if (!session || session.parentSessionId || isDefaultSupervisor(session) || session.createdAtExact !== origin.session_birth) {
    return undefined
  }
  return session.config?.projectId?.trim()
}
