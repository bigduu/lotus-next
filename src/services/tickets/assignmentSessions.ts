import { apiClient, isApiError } from "@services/api"
import type { GetSessionResponse } from "@services/chat/AgentService"

// A client access observation attached to a canonical receipt, not an owner or
// runtime-health DTO. Opening a Session never starts or creates one here.
export interface AssignmentSessionTarget { assignment_id: string; session_id: string; run_id: string }
export interface AssignmentSessionAccess extends AssignmentSessionTarget { access: "accessible" | "denied" | "missing" | "unknown" }
export const assignmentSessionKey = (value: AssignmentSessionTarget) => JSON.stringify([value.assignment_id, value.session_id, value.run_id])
export async function readAssignmentSessionAccess(target: AssignmentSessionTarget, projectId: string, signal: AbortSignal,
  expectedCreatedAt?: string): Promise<AssignmentSessionAccess> {
  let access: AssignmentSessionAccess["access"] = "unknown"
  try {
    const path = `sessions/${encodeURIComponent(target.session_id)}`
    const { session } = await apiClient.get<GetSessionResponse>(path, expectedCreatedAt === undefined ? { signal } : { signal, cache: "no-store" })
    if (session?.id === target.session_id && ["root", "child"].includes(session.kind)
      && (expectedCreatedAt === undefined ? session.project_id == null || session.project_id === projectId
        : session.project_id === projectId && session.created_at === expectedCreatedAt)) access = "accessible"
  } catch (failure) {
    if (signal.aborted) throw failure
    if (isApiError(failure)) access = failure.status === 403 ? "denied" : failure.status === 404 ? "missing" : "unknown"
  }
  return { ...target, access }
}
