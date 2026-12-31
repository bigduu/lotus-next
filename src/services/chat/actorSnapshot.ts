import { uiText } from "@shared/i18n/text"
import { apiClient } from "@services/api"
import { projectPublicActorTree } from "./publicActorTree"
import type { ActorTreeData } from "./actorTreeView"
import {
  ACTOR_SNAPSHOT_ACCEPT, ACTOR_SNAPSHOT_MAX_BYTES, ACTOR_SNAPSHOT_V2_MEDIA_TYPE, V1_MAX_BYTES,
  parsePublicActorSnapshot, type ActorSubtreeSnapshot,
} from "./publicActorSnapshot"
export {
  ACTOR_SNAPSHOT_ACCEPT, ACTOR_SNAPSHOT_MAX_BYTES, ACTOR_SNAPSHOT_MAX_NODES, ACTOR_SNAPSHOT_V2_MEDIA_TYPE,
  actorSnapshotLifecycle, actorSnapshotRegresses, type ActorSubtreeSnapshot, type PublicActorSnapshotNode,
  type PublicLocalTaskObservation,
} from "./publicActorSnapshot"
import { validActorId as actorId } from "./actorChannel"
export { actorTreeCursorCovers, parseActorTreeCursor, type ActorTreeCursor } from "./actorChannel"

export class InvalidActorSnapshotError extends Error {
  constructor() { super(uiText("the_agent_structure_response_is_invalid_or_unsupported__d3bdb4ac")) }
}

const invalid = (): never => { throw new InvalidActorSnapshotError() }

export function parseActorSnapshot(value: unknown, rootId: string, subtreeId = rootId): ActorSubtreeSnapshot {
  try { return parsePublicActorSnapshot(value, rootId, subtreeId) } catch { return invalid() }
}

/** A bounded body read through the existing authenticated cancellation kernel. */
export async function getActorSnapshot(rootId: string, subtreeId = rootId, signal?: AbortSignal): Promise<ActorSubtreeSnapshot> {
  if (!actorId(rootId) || !actorId(subtreeId)) return invalid()
  const query = new URLSearchParams({ subtree_id: subtreeId })
  const response = await apiClient.fetchRaw(`actors/${encodeURIComponent(rootId)}/snapshot?${query}`, { signal, cache: "no-store", headers: { Accept: ACTOR_SNAPSHOT_ACCEPT } })
  const reader = response.body?.getReader()
  if (!reader) return invalid()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    const mediaType = response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase()
    if (mediaType !== "application/json" && mediaType !== ACTOR_SNAPSHOT_V2_MEDIA_TYPE) return invalid()
    const maxBytes = mediaType === ACTOR_SNAPSHOT_V2_MEDIA_TYPE ? ACTOR_SNAPSHOT_MAX_BYTES : V1_MAX_BYTES
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) break
      size += chunk.value.byteLength
      if (size > maxBytes) return invalid()
      chunks.push(chunk.value)
    }
  } finally {
    await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
  let value: unknown
  try { value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) } catch { return invalid() }
  return parseActorSnapshot(value, rootId, subtreeId)
}

/** Project the wire snapshot with the current locale, retaining stable references. */
export function actorSnapshotTree(
  snapshot: ActorSubtreeSnapshot,
  loading = false,
  previous?: ActorTreeData,
): ActorTreeData {
  return projectPublicActorTree(snapshot, {
    root: uiText("root_agent_9cfcb9f9"), child: uiText("sub_agent_acd37b4c"),
  }, loading, previous)
}
