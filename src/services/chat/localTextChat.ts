import type { SessionSummary } from "./AgentService"

export function isLocalTextChatId(id: string): boolean {
  return /^local-chat-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)
}

/** Local text chats expose a fixed mode and have no Actor mode authority. */
export function isLocalTextChat(session: SessionSummary): boolean {
  return isLocalTextChatId(session.id) && session.kind === "root"
    && session.thinking_mode === "standard" && session.root_orchestration_only === false
    && session.live_model_selection === false
    && session.root_mode_birth_token == null && session.root_mode_transition_epoch == null
}
