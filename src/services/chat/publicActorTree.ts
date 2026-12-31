import type { ActorTreeData, ActorTreeNode } from "./actorTreeView"
import { actorSnapshotLifecycle, type ActorSubtreeSnapshot } from "./publicActorSnapshot"

const sameTreeNode = (left: ActorTreeNode, right: ActorTreeNode): boolean =>
  left.actorId === right.actorId && left.parentActorId === right.parentActorId &&
  left.depth === right.depth && left.title === right.title && left.role === right.role &&
  left.lifecycle === right.lifecycle && left.placement === right.placement &&
  left.placementUnavailableReason === right.placementUnavailableReason &&
  left.health === right.health && left.localTaskDiagnostic === right.localTaskDiagnostic && left.queuedCount === right.queuedCount &&
  left.waitingForCount === right.waitingForCount && left.pendingRequestCount === right.pendingRequestCount

/** Snapshot-only rendering never fabricates per-Actor event cursors. */
export function projectPublicActorTree(
  snapshot: ActorSubtreeSnapshot,
  roles: { root: string; child: string },
  loading = false,
  previous?: ActorTreeData,
): ActorTreeData {
  const prior = previous?.rootActorId === snapshot.subtree_actor_id ? previous : undefined
  const byId: Record<string, ActorTreeNode> = Object.create(null)
  const childrenById: Record<string, readonly string[]> = Object.create(null)
  const children: Record<string, string[]> = Object.create(null)
  for (const node of snapshot.nodes) {
    const projected: ActorTreeNode = {
      actorId: node.actor_id, parentActorId: node.parent_actor_id, depth: node.depth,
      title: node.title, role: roles[node.role],
      lifecycle: actorSnapshotLifecycle(node), placement: node.placement_class ?? "unknown",
      placementUnavailableReason: node.placement_class !== null ? null
        : node.local_task ? "native_task" : node.activation === null ? "no_activation" : "not_reported",
      health: node.local_task && node.local_task.state !== "running" ? "unknown" : null,
      localTaskDiagnostic: node.local_task && node.local_task.state !== "running" ? node.local_task.state : null,
      queuedCount: null, waitingForCount: null, pendingRequestCount: null,
    }
    const old = prior?.byId[node.actor_id]
    byId[node.actor_id] = old && sameTreeNode(old, projected) ? old : projected
    children[node.actor_id] = []
  }
  for (const node of snapshot.nodes) {
    if (node.actor_id !== snapshot.subtree_actor_id && node.parent_actor_id !== null) children[node.parent_actor_id].push(node.actor_id)
  }
  for (const [actorId, ids] of Object.entries(children)) {
    const old = prior?.childrenById[actorId]
    childrenById[actorId] = old && old.length === ids.length && old.every((id, index) => id === ids[index]) ? old : ids
  }
  if (prior && prior.needsSnapshot === loading && Object.keys(prior.byId).length === snapshot.nodes.length &&
    snapshot.nodes.every((node) => prior.byId[node.actor_id] === byId[node.actor_id] &&
      prior.childrenById[node.actor_id] === childrenById[node.actor_id])) return prior
  return { rootActorId: snapshot.subtree_actor_id, byId, childrenById, needsSnapshot: loading }
}
