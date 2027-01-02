import { apiClient, isApiError } from "@services/api"
import { patrolFailure, patrolRequest, type PatrolReadTarget } from "./patrolProtocol"

export type { PatrolReadTarget } from "./patrolProtocol"

type ReadFailure = { status: "unknown" | "denied" | "unavailable" }

export async function readPatrol<T>(
  endpoint: "observation" | "status", target: PatrolReadTarget, signal: AbortSignal, decode: (value: unknown) => T,
): Promise<T | ReadFailure> {
  const { path, body, headers } = patrolRequest(endpoint, target)
  try {
    const value = await apiClient.postOnce<unknown>(path, body, {
      signal, cache: "no-store", ...(headers && { headers }),
    })
    return decode(value)
  } catch (failure) {
    return { status: patrolFailure(isApiError(failure) ? failure.status : undefined) }
  }
}
