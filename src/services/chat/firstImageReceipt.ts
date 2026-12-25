import { apiClient } from "@services/api"
import type { ChatRequest } from "./AgentService"

export type FirstImageRequest = Readonly<{ id: string; body: string }>

export type FirstImageReceipt =
  | { status: "committed"; sessionId: string; messageId: string }
  | { status: "not_admitted" }
  | { status: "rejected"; message: string }
  | { status: "unknown" }

export async function checkFirstImageReceipt(request: FirstImageRequest): Promise<FirstImageReceipt> {
  try {
    const body: ChatRequest = JSON.parse(request.body)
    if (body.session_id != null || !body.images?.length || typeof body.message !== "string") return { status: "unknown" }
    const result = await apiClient.post<{
      status: string; session_id?: string; message_id?: string; error?: { message?: string }
    }>("chat/recover", body, { headers: { "Idempotency-Key": request.id } })
    if (result.status === "committed" && typeof result.session_id === "string" && result.session_id.trim()
      && typeof result.message_id === "string" && result.message_id.trim()) {
      return { status: "committed", sessionId: result.session_id, messageId: result.message_id }
    }
    if (result.status === "not_admitted") return { status: "not_admitted" }
    if (result.status === "rejected" && typeof result.error?.message === "string" && result.error.message.trim()) {
      return { status: "rejected", message: result.error.message }
    }
  } catch { /* Older hosts, unavailable receipts and transport errors remain uncertain. */ }
  return { status: "unknown" }
}
