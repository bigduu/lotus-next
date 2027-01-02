import { apiClient } from "../api"

import type { DubhiveClient } from "./types"
export type { DubhiveClient } from "./types"

export async function dubhiveClients(): Promise<DubhiveClient[]> {
  const data = await apiClient.get<{ clients: DubhiveClient[] }>("dubhive/clients", {
    cache: "no-store", signal: AbortSignal.timeout(15000),
  })
  if (!Array.isArray(data.clients) || data.clients.some(c => !c.target_id)) throw new Error("Missing Dubhive Clients")
  return data.clients
}

export async function bindDubhiveClient(client: DubhiveClient, projectId: string) {
  const project = client.projects.find(p => p.id === projectId)
  if (!project || !client.target_id) throw new Error("Unknown project")
  const expected = project.key ?? ""
  const saved = await apiClient.post<{ key: string }>("dubhive/clients", {
    device_id: client.device_id, profile: client.profile, target_id: client.target_id, expected, project_id: projectId,
  }, { signal: AbortSignal.timeout(20000) })
  if (typeof saved.key !== "string" || !!saved.key === !!expected) throw new Error("Dubhive binding was not confirmed")
}
