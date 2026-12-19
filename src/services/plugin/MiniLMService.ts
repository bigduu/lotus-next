import { apiClient } from "../api"
import { parseState } from "./localModelValidation"
export type { MiniLMState } from "./localModelValidation"

const endpoint = "plugins/models/minilm"

export const miniLMService = {
  async status(signal: AbortSignal) {
    return parseState(await apiClient.get<unknown>(endpoint, { signal, cache: "no-store" }))
  },
  async install(signal: AbortSignal) {
    return parseState(await apiClient.postOnce<unknown>(`${endpoint}/install`, undefined, { signal }))
  },
}
