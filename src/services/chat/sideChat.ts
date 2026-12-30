import { apiClient } from "@services/api"
import { subscribeAgent } from "./v2Stream"

import type { SideChatSource, SideChatSnapshot, SideChatTurnRequest } from "./sideChatProtocol"

export {
  SIDE_CHAT_FEATURE, SIDE_CHAT_MAX_QUESTION_BYTES, sideChatQuestionFits, sideChatQuote,
  type SideChatQuote, type SideChatSnapshot, type SideChatSource, type SideChatTurn, type SideChatTurnRequest,
} from "./sideChatProtocol"

type SideChatUpdate = {
  type: "side_chat_changed" | "side_chat_progress"
  chat_id?: unknown
  run_id?: unknown
  text?: unknown
}
const sessionPath = (sourceId: string) => "sessions/" + encodeURIComponent(sourceId) + "/side-chat"

export { newChatRequestId as newSideChatRequestId } from "./requestId"

export const sideChatClient = {
  async read(sourceId: string, signal?: AbortSignal) {
    const source = await apiClient.get<SideChatSource>(sessionPath(sourceId), { cache: "no-store", signal })
    if (typeof source.source_generation !== "string") throw new Error("Unknown Side Chat source")
    return source
  },
  async start(sourceId: string, request: SideChatTurnRequest) {
    const result = await apiClient.post<{ side_chat: SideChatSnapshot }>(sessionPath(sourceId) + "/turns", request)
    return result.side_chat
  },
  stop(sourceId: string, chatId: string, runId: string) {
    return apiClient.post<void>(sessionPath(sourceId) + "/runs/" + encodeURIComponent(runId) + "/stop", { chat_id: chatId })
  },
  subscribe(sourceId: string, changed: () => void, progress: (chatId: string, runId: string, text: string) => void) {
    return subscribeAgent("side-chat/" + sourceId, {}, (raw) => {
      const event = raw as unknown as SideChatUpdate
      if (event.type === "side_chat_changed") changed()
      if (event.type === "side_chat_progress" && typeof event.chat_id === "string"
        && typeof event.run_id === "string" && typeof event.text === "string") {
        progress(event.chat_id, event.run_id, event.text)
      }
    }).close
  },
}
