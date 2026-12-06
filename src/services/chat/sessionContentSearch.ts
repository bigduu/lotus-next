import { apiClient } from "@services/api"

export const SESSION_CONTENT_SEARCH_FEATURE = "sessions.content_search.v1"
export const SESSION_CONTENT_SEARCH_MAX_QUERY_CHARS = 256

export interface SessionContentMatch {
  session_id: string
  message_id: string
  session_title: string
  content_preview: string
}

export async function searchSessionContent(query: string, signal: AbortSignal): Promise<SessionContentMatch[]> {
  const response = await apiClient.postOnce<{ matches: SessionContentMatch[] }>(
    "sessions/content/search", { query }, { signal, cache: "no-store" },
  )
  if (!Array.isArray(response?.matches) || !response.matches.every((match) =>
    typeof match?.session_id === "string" && match.session_id.length > 0
    && typeof match.message_id === "string" && match.message_id.length > 0
    && typeof match.session_title === "string" && typeof match.content_preview === "string"
  )) throw new Error("Invalid session content search response")
  return response.matches
}
