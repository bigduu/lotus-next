import { isApiError } from "@services/api/errors"
import { apiClient } from "@services/api"
import { checkedOrchestration, type Orchestration } from "./orchestrationProtocol"

export * from "./orchestrationProtocol"

export const orchestrationClient = {
  async recheck(id: string, reference: string, signal: AbortSignal) {
    await apiClient.postOnce("sessions/" + encodeURIComponent(id) + "/orchestration/recheck",
      { reference }, { signal, logicalTimeoutMs: 35000 })
  },
  async read(id: string, signal: AbortSignal, review = false): Promise<Orchestration | undefined> {
    const row = await apiClient.getOnce<Orchestration>("sessions/" + encodeURIComponent(id) + "/orchestration" + (review ? "?review_outline=true" : ""), { signal, cache: "no-store" }).catch((error: unknown) => {
      if (isApiError(error) && [401, 403, 404, 405, 410, 501].includes(error.status)) return undefined
      throw error
    })
    return checkedOrchestration(id, row)
  },
}
