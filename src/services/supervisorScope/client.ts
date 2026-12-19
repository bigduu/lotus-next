import { apiClient, isApiError } from "@services/api"
import { projectService } from "@services/project"
import { scopeErrorCodes, type ProjectOption, type ProjectScopeIntent, type ProjectScopeReceipt, type ScopeErrorCode, type ScopeProblem } from "./types"
import { decodeProjectScope, decodeProjectScopeReceipt, InvalidScopeResponse, invalid, projectId, record, reference, safeRevision } from "./projectScopeProtocol"
export { canWriteProjectScope, decodeProjectScope, decodeProjectScopeReceipt, projectId, safeRevision, sameProjects, sameSupervisor } from "./projectScopeProtocol"

export function scopeProblem(failure: unknown): ScopeProblem {
  if (failure instanceof InvalidScopeResponse) return { kind: "invalid" }
  if (!isApiError(failure)) return { kind: "error" }
  let code: ScopeErrorCode | undefined
  try {
    const value = record(JSON.parse(failure.body ?? "null"))?.code
    if (scopeErrorCodes.includes(value as ScopeErrorCode)) code = value as ScopeErrorCode
  } catch { /* Unknown responses confer no authority. */ }
  return { kind: failure.status === 401 ? "authentication" : failure.status === 403 ? "forbidden"
    : failure.status === 404 ? code === "supervisor_missing" ? "missing" : code === "project_unavailable" ? "error" : "unsupported"
    : failure.status === 409 ? "conflict" : failure.status === 503 ? "unavailable" : "error", code }
}

/** Shared business HTTP API for plain web and shell renderers. No native commands. */
export const supervisorScopeClient = {
  async read(signal?: AbortSignal) {
    return decodeProjectScope(await apiClient.get<unknown>("supervisor/default/scope", { signal }))
  },
  async projects(): Promise<readonly ProjectOption[]> {
    const result = await projectService.listProjects()
    if (!Array.isArray(result?.projects) || result.projects.some((p) => !projectId(p.id) || typeof p.name !== "string" || !["active", "archived"].includes(p.status))
      || new Set(result.projects.map((p) => p.id)).size !== result.projects.length) return invalid()
    return result.projects.map(({ id, name, status }) => ({ id, name, status }))
  },
  async update(intent: ProjectScopeIntent): Promise<ProjectScopeReceipt> {
    const ids = [...intent.mutation.allowed_projects]
    if (!reference(intent.supervisor) || !safeRevision(intent.expected_state_revision) || ids.length > 64
      || !ids.every(projectId) || new Set(ids).size !== ids.length || intent.mutation.kind !== "configure_project_scope") return invalid()
    const body = { incarnation_id: intent.supervisor.incarnation_id, expected_state_revision: intent.expected_state_revision, allowed_projects: ids }
    // Never use the generic PUT retry budget for a user-confirmed CAS.
    const response = record(await apiClient.putOnce<unknown>("supervisor/default/scope", body))
    return decodeProjectScopeReceipt(response?.receipt, intent)
  },
}
