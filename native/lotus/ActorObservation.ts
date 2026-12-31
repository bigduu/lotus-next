import { cleanup, signal, untracked } from "nsh"
import { actorTreeCursorCovers, validActorId } from "../../src/services/chat/actorChannel"
import {
  ACTOR_SNAPSHOT_ACCEPT, ACTOR_SNAPSHOT_MAX_BYTES, ACTOR_SNAPSHOT_V2_MEDIA_TYPE, V1_MAX_BYTES,
  actorExpiry, actorSnapshotRegresses, parsePublicActorSnapshot, type ActorExpiry, type ActorSubtreeSnapshot, type PublicActorSnapshotNode,
} from "../../src/services/chat/publicActorSnapshot"
import { BambooResponseError } from "./BambooSession"
import { PanelError, requireRecord, safeId, type withPanel } from "./WorkbenchParts"
import { text } from "./preferences"
import { watchActorChanges, type ActorChange } from "./ActorEvents"

type Panel = ReturnType<typeof withPanel>
async function readTree(io: Panel) {
  const root = io.ref.session, id = safeId(root)
  requireRecord(validActorId(root))
  const response = await io.send(io.root + "actors/" + id + "/snapshot?subtree_id=" + id, {
    headers: { Accept: ACTOR_SNAPSHOT_ACCEPT, "Cache-Control": "no-cache" },
  })
  const type = response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase()
  requireRecord(type === "application/json" || type === ACTOR_SNAPSHOT_V2_MEDIA_TYPE)
  const limit = type === "application/json" ? V1_MAX_BYTES : ACTOR_SNAPSHOT_MAX_BYTES
  const length = response.headers.get("content-length")
  requireRecord(length === null || (/^[0-9]+$/.test(length) && Number(length) <= limit))
  const bytes = new Uint8Array(await response.arrayBuffer())
  requireRecord(bytes.length <= limit)
  try {
    return parsePublicActorSnapshot(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)), root)
  } catch {
    throw new PanelError(() => text("the_agent_structure_response_is_invalid_or_unsupported__d3bdb4ac"))
  }
}

function sameChild(prior: PublicActorSnapshotNode, next: PublicActorSnapshotNode) {
  return prior.actor_id === next.actor_id && prior.parent_actor_id === next.parent_actor_id &&
    prior.activation?.attempt === next.activation?.attempt && prior.activation?.activation_id === next.activation?.activation_id
}

// Only a successful canonical read can advance the observed cursor. Keep the
// required cursor until covered, even if a retry fails or returns stale data.
export function actorObservation(io: Panel, current: () => boolean, watch = watchActorChanges) {
  const tree = signal<ActorSubtreeSnapshot | null>(null), selected = signal("")
  const gap = signal(false), manual = signal(false), updating = signal(false)
  let previous: ActorSubtreeSnapshot | null = null, required: string | undefined
  let feed: ReturnType<typeof watchActorChanges> | undefined
  let timer: ReturnType<typeof setTimeout> | undefined, expiry: ReturnType<typeof setTimeout> | undefined
  let lease: ActorExpiry | null = null
  let generation = 0, disposed = false, queued = false, gapObserved = false
  const alive = () => !disposed && io.alive() && current()
  const child = (snapshot: ActorSubtreeSnapshot | null, id: string) =>
    snapshot?.nodes.find(n => n.actor_id === id && n.role === "child")
  function select(id: string) {
    if (!alive()) return
    const next = id && !io.pending() && !updating() ? child(tree(), id) : undefined
    selected.set(next?.actor_id ?? "")
    feed?.select(next)
  }
  function stop() {
    clearTimeout(timer)
    clearTimeout(expiry)
    feed?.close()
    feed = undefined
  }
  function invalidate() {
    stop()
    generation++
    updating.set(false)
    selected.set("")
    tree.set(null)
  }
  cleanup(() => { disposed = true; stop() })
  function observeLease(snapshot: ActorSubtreeSnapshot) {
    clearTimeout(expiry)
    if (snapshot.schema_version !== 2) return
    const { observation, delay } = actorExpiry(snapshot, lease, Date.now())
    lease = observation
    if (delay === null) return
    expiry = setTimeout(() => {
      observation.consumed = true
      notify({})
    }, delay)
  }
  function queue() {
    clearTimeout(timer)
    timer = setTimeout(() => {
      if (!alive()) return
      if (io.pending()) queue()
      else void refresh()
    }, 120)
  }
  function notify(change: ActorChange) {
    if (!alive()) return
    const cursor = change.cursor
    if (cursor) {
      if (!change.gap && (actorTreeCursorCovers(previous?.stream_cursor ?? null, cursor) ||
          actorTreeCursorCovers(required ?? null, cursor))) return
      if (!required || actorTreeCursorCovers(cursor, required)) required = cursor
    }
    updating.set(true)
    if (change.gap) {
      gapObserved = true
      select("")
    }
    if (change.offline) {
      feed = undefined
      manual.set(true)
    }
    // Coalesce a burst without postponing refresh indefinitely.
    if (!queued) {
      queued = true
      queue()
    }
  }
  async function refresh(reconnect = false) {
    if (!alive() || io.pending()) return
    clearTimeout(timer)
    queued = false
    const read = ++generation
    await io.run(async () => {
      try {
        const next = await readTree(io)
        if (!alive() || read !== generation) return
        if ((previous && actorSnapshotRegresses(previous, next)) ||
            (required && !actorTreeCursorCovers(next.stream_cursor, required))) {
          if (queued) return
          throw new PanelError(() => text("agent_structure_or_permissions_are_changing_and_cannot__bc1899b0"))
        }
        if (!queued) updating.set(false)
        gap.set(gapObserved)
        required = undefined
        const before = child(previous, selected()), after = child(next, selected())
        if (!before || !after || !sameChild(before, after)) select("")
        else feed?.select(after)
        previous = next
        tree.set(next)
        if (!next.stream_cursor) manual.set(true)
        else if (!feed && (reconnect || !manual())) {
          // An explicit reconnect may still be denied. Keep every dependent
          // view paused until this snapshot confirms the current owner.
          manual.set(false)
          try {
            feed = watch(io.ref.base, io.ref.session, next.stream_cursor, notify)
            feed.select(child(next, selected()))
          } catch { manual.set(true) }
        }
        observeLease(next)
      } catch (error) {
        if (!alive()) return
        invalidate()
        if (error instanceof BambooResponseError || error instanceof PanelError) throw error
        throw new PanelError(() => text("actor_structure_read_network"))
      }
    })
  }
  untracked(() => { void refresh() })
  return { tree, selected, select, manual, gap, updating, invalidate, refresh: () => refresh(true) }
}
