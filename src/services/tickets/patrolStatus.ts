import { readPatrol } from "./patrolRead"
import type { PatrolReadTarget } from "./patrolProtocol"
import { decodePatrolStatus, type PatrolStatusRead } from "./patrolStatusProtocol"

export type { PatrolStatusRead } from "./patrolStatusProtocol"

export function readPatrolStatus(target: PatrolReadTarget, signal: AbortSignal): Promise<PatrolStatusRead> {
  return readPatrol("status", target, signal, (value) => decodePatrolStatus(value, target))
}
