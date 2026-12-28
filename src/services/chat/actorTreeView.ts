import type { ActorLifecycle, ActorHealth, ActorPlacement } from "./actorTopology"

export const ACTOR_SNAPSHOT_MAX_NODES = 1024

/** Public visual fields; snapshot views need no event sequence or global revision. */
export interface ActorTreeNode {
  actorId: string
  parentActorId: string | null
  depth: number
  title: string
  role: string | null
  lifecycle: ActorLifecycle | "active" | "unknown" | "unconfirmed"
  placement: ActorPlacement | "docker" | "ssh" | "schedulable"
  /** Why the snapshot cannot report execution placement; never a guessed host. */
  placementUnavailableReason?: "no_activation" | "native_task" | "not_reported" | null
  health: ActorHealth | null
  /** Native execution evidence does not replace the canonical business outcome. */
  localTaskDiagnostic?: "stopped" | "stop_unconfirmed" | null
  queuedCount: number | null
  waitingForCount: number | null
  pendingRequestCount: number | null
}

export interface ActorTreeData {
  rootActorId: string
  byId: Readonly<Record<string, ActorTreeNode>>
  childrenById: Readonly<Record<string, readonly string[]>>
  needsSnapshot: boolean
}
