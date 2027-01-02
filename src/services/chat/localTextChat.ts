import type { ChatRequest, SessionSummary } from "./AgentService"

export function isLocalTextChatId(id: string): boolean {
  return /^local-chat-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)
}

/** Local text chats expose a fixed mode and have no Actor mode authority. */
export function isLocalTextChat(session: SessionSummary): boolean {
  return session.chat_transport === "local-jsonl" || isLocalTextChatId(session.id) && session.kind === "root"
    && session.thinking_mode === "standard" && session.root_orchestration_only === false
    && session.live_model_selection === false
    && session.root_mode_birth_token == null && session.root_mode_transition_epoch == null
}

export function canStartLocalTextChat(request: ChatRequest): boolean {
  if (request.session_id || request.message_id) return false
  return request.thinking_mode !== "ultra" && request.root_orchestration_only !== true
    && request.root_orchestration_prompt !== true && !request.expected_root_mode
    && !!request.model_ref && !request.project_id && !request.workspace_path
    && !request.images?.length && !request.selected_skill_ids?.length
    && !request.message.trimStart().startsWith("/")
}
