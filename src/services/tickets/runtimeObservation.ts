import { readPatrol } from "./patrolRead"
import { decodeRuntimeObservation, type ObservationTarget, type RuntimeObservationRead } from "./runtimeObservationProtocol"

export type { RuntimeObservationMode, RuntimeObservationRead } from "./runtimeObservationProtocol"

export async function readRuntimeObservation(target: ObservationTarget, signal: AbortSignal): Promise<RuntimeObservationRead> {
  return readPatrol("observation", target, signal, (value) => decodeRuntimeObservation(value, target))
}
