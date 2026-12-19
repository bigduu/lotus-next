import { apiClient } from "@services/api"
import { decodeSessionVersionMigrationAssessment, decodeSessionVersionMigrationReceipt, type SessionVersionMigrationIntent } from "./sessionVersionMigrationProtocol"
export * from "./sessionVersionMigrationProtocol"

const endpoint = (id: string) => "sessions/" + encodeURIComponent(id) + "/version-migration"
export const sessionVersionMigrationClient = {
  async assess(sessionId: string) {
    return decodeSessionVersionMigrationAssessment(await apiClient.get<unknown>(endpoint(sessionId), { cache: "no-store" }), sessionId)
  },
  async migrate(intent: SessionVersionMigrationIntent) {
    return decodeSessionVersionMigrationReceipt(await apiClient.postOnce<unknown>(endpoint(intent.sessionId), intent.request), intent)
  },
}
