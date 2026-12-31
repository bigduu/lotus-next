import { createRuntimeEndpointSet } from "../../src/runtime/runtimeConfig"
import { parseActorChannelFrame, parseActorTreeFrame } from "../../src/services/chat/actorChannel"
import type { PublicActorSnapshotNode } from "../../src/services/chat/publicActorSnapshot"
import { streamSocket } from "./Transport"

export type ActorChange = { cursor?: string; gap?: boolean; offline?: boolean }

// Subscribe only after REST has established the root and membership. Frames are
// invalidations, never transcript data, execution evidence or additional grants.
export function watchActorChanges(
  origin: string,
  root: string,
  cursor: string,
  notify: (change: ActorChange) => void,
  connect = streamSocket,
) {
  const socket = connect(origin, createRuntimeEndpointSet(origin).v2Stream)
  const tree = "tree." + root
  let closed = false, ready = false
  let child: PublicActorSnapshotNode | undefined, last = 0
  let heartbeat: ReturnType<typeof setInterval> | undefined
  let timeout = setTimeout(disconnected, 8000)
  function close() {
    if (closed) return
    closed = true
    clearTimeout(timeout)
    clearInterval(heartbeat)
    socket.close()
  }
  function disconnected() {
    if (closed) return
    close()
    notify({ gap: true, offline: true })
  }
  function send(frame: object) {
    if (closed) return
    try { socket.send(JSON.stringify(frame)) } catch { disconnected() }
  }
  function subscribe() {
    // Never infer a per-actor sequence from its directory revision. A fresh
    // subscription requests an initial snapshot, including after a reconnect.
    if (ready && child) send({ type: "subscribe", ch: "actor." + child.actor_id, actor_resume: { epoch: null } })
  }
  function select(next?: PublicActorSnapshotNode) {
    if (closed || (next && (next.root_actor_id !== root || !next.parent_actor_id || next.actor_id === root))) return
    if (next?.actor_id !== child?.actor_id) {
      if (ready && child) send({ type: "unsubscribe", ch: "actor." + child.actor_id })
      last = 0
      child = next
      subscribe()
    } else child = next
  }
  socket.onopen = () => send({ type: "hello" })
  socket.onerror = socket.onclose = disconnected
  socket.onmessage = ({ data }) => {
    if (closed) return
    if (typeof data !== "string" || data.length > 16384) return disconnected()
    let frame: Record<string, unknown>
    try { frame = JSON.parse(data) } catch { return disconnected() }
    if (!frame || typeof frame !== "object" || Array.isArray(frame)) return disconnected()
    clearTimeout(timeout)
    timeout = setTimeout(disconnected, 45000)
    if (!ready) {
      if (frame.type !== "welcome" || Object.keys(frame).length !== 1) return disconnected()
      ready = true
      heartbeat = setInterval(() => send({ type: "ping" }), 15000)
      send({ type: "subscribe_tree", ch: tree, cursor })
      subscribe()
      return
    }
    if (frame.type === "error") return disconnected()
    if (frame.ch === tree) {
      const control = parseActorTreeFrame(frame, root)
      if (!control || control.reason === "unavailable") return disconnected()
      notify({ cursor: control.cursor ?? undefined, gap: control.reason === "gap" })
      return
    }
    if (!child || frame.ch !== "actor." + child.actor_id) return
    const parsed = parseActorChannelFrame(frame, child.actor_id)
    if (!parsed) return notify({ gap: true })
    if (parsed.type === "replay_complete") return // no resume cursor was claimed
    if (parsed.seq <= last) return
    const gap = last === 0 ? parsed.type === "event" : parsed.seq !== last + 1
    last = parsed.seq
    if (parsed.type === "control") return notify({ gap: gap || parsed.control.reason === "gap" })
    const event = parsed.event, activation = child.activation
    if (gap || event.root_actor_id !== root || event.parent_actor_id !== child.parent_actor_id)
      return notify({ gap: true })
    if (activation && event.attempt < activation.attempt) return
    notify({ gap: !activation || activation.attempt !== event.attempt || activation.activation_id !== event.activation_id })
  }
  return { close, select }
}
