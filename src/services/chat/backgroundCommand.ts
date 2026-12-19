import { apiClient } from "@services/api"
import { readBackgroundCommandSnapshot, type BackgroundCommandRef, type BackgroundCommandSnapshot } from "./backgroundCommandProtocol"
export * from "./backgroundCommandProtocol"

export async function fetchBackgroundCommand(reference: BackgroundCommandRef, signal: AbortSignal): Promise<BackgroundCommandSnapshot> {
  const path = `sessions/${encodeURIComponent(reference.sessionId)}/runs/${encodeURIComponent(reference.runId)}/background-commands/${encodeURIComponent(reference.commandId)}`
  const response = await apiClient.fetchRaw(path, {
    signal, cache: "no-store", headers: { "Bamboo-Session-Created-At": reference.createdAt },
  })
  return readBackgroundCommandSnapshot(await response.json(), reference)
}
