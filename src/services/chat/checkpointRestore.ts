import { apiClient } from "@services/api"

export type CheckpointPreview = {
  session_id: string
  target_message_id: string
  preview_token: string
  messages_removed: number
  later_messages: { message_id: string; role: "user" | "assistant"; excerpt: string }[]
  files: { path: string; action: "remove_created" | "restore_deleted" | "restore_modified" }[]
}

const endpoint = (sessionId: string) => `sessions/${encodeURIComponent(sessionId)}/checkpoint`

// Neither operation may fall back to the older, non-transactional /restore.
export async function previewCheckpoint(sessionId: string, messageId: string): Promise<CheckpointPreview> {
  const data = await apiClient.postOnce<CheckpointPreview>(`${endpoint(sessionId)}/preview`, { target_message_id: messageId }, { redirect: "error" })
  if (data?.session_id !== sessionId || data.target_message_id !== messageId ||
      !/^[0-9a-f]{64}$/.test(data.preview_token) || typeof data.preview_token !== "string" ||
      !Number.isSafeInteger(data.messages_removed) || data.messages_removed < 1 ||
      !Array.isArray(data.later_messages) || data.later_messages.length > data.messages_removed ||
      !data.later_messages.every((row) => typeof row?.message_id === "string" && row.message_id &&
        (row.role === "user" || row.role === "assistant") && typeof row.excerpt === "string") ||
      !Array.isArray(data.files) || !data.files.every((file) => typeof file?.path === "string" && file.path &&
        ["remove_created", "restore_deleted", "restore_modified"].includes(file.action))) {
    throw new Error("Invalid workspace checkpoint preview")
  }
  return data
}

export async function confirmCheckpoint(preview: CheckpointPreview): Promise<void> {
  const { session_id, target_message_id, preview_token } = preview
  const result = await apiClient.postOnce<{
    success: boolean; restore_files: boolean; preview_token: string; session_id: string; target_message_id: string; messages_removed: number; file_errors?: unknown
  }>(`${endpoint(session_id)}/confirm`, { target_message_id, preview_token }, { redirect: "error" })
  if (result?.success !== true || result.restore_files !== true || result.preview_token !== preview_token || result.session_id !== session_id || result.target_message_id !== target_message_id ||
      result.messages_removed !== preview.messages_removed || result.file_errors !== undefined) {
    throw new Error("Unconfirmed workspace checkpoint restore")
  }
}
