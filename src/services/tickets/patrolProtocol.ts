import type { SnapshotRef } from "./types"

export interface PatrolReadTarget {
  projectId: string
  workId: string
  assignmentId: string
  generation: number
  assignmentAuthorityEpoch: number
  snapshot: SnapshotRef
}

export const object = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined

export const nonNegativeInteger = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0

// Both views render four-digit ISO dates from server times.
export const timestamp = (value: unknown): value is number =>
  nonNegativeInteger(value) && value <= 253402300799999

export function matchesPatrolScope(value: unknown, target: PatrolReadTarget): boolean {
  const scope = object(value)
  return scope?.project_id === target.projectId && scope.work_id === target.workId
    && scope.assignment_id === target.assignmentId && scope.generation === target.generation
    && scope.authority_epoch === target.assignmentAuthorityEpoch
}

export function patrolRequest(endpoint: "status" | "observation", target: PatrolReadTarget) {
  return {
    path: "tickets/patrol/" + endpoint,
    body: { project_id: target.projectId, work_id: target.workId, assignment_id: target.assignmentId },
    ...(endpoint === "observation" && { headers: { "x-bamboo-shadow-card": "1" } }),
  }
}

export function patrolFailure(status?: number): "denied" | "unavailable" | "unknown" {
  if (status === 401 || status === 403) return "denied"
  // A 404 may also indicate a stale selector on a newer host.
  if (status === 404 || status === 405 || status === 501) return "unavailable"
  return "unknown"
}
