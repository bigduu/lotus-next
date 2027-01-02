import { apiClient } from "../api"

import type { DubhiveClient } from "./types"
export type { DubhiveClient } from "./types"

export async function dubhiveClients(): Promise<DubhiveClient[]> {
  const data = await apiClient.get<{ clients: DubhiveClient[] }>("dubhive/clients", {
    cache: "no-store", signal: AbortSignal.timeout(15000),
  })
  if (!Array.isArray(data.clients)) throw new Error("Missing Dubhive Clients")
  return data.clients
}

export async function bindDubhiveClient(client: DubhiveClient, projectId: string) {
  const saved = await apiClient.post<{ project_id: string }>("dubhive/clients", {
    device_id: client.device_id, profile: client.profile, expected: client.project_id, project_id: projectId,
  }, { signal: AbortSignal.timeout(20000) })
  if (saved.project_id !== projectId) throw new Error("Dubhive binding was not confirmed")
}
