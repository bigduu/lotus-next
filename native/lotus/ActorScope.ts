import { cleanup, computed, effect, signal } from "nsh"
import type { Conversation } from "./conversation"
import { nativeProfileScope } from "./ProfileIdentity"
import type { ChildRequest } from "./SessionActions"
import type { ActorSubtreeSnapshot } from "../../src/services/chat/publicActorSnapshot"

function identity(c: Conversation) {
  if (c.sessionAccess?.() === false) return ""
  const info = c.info()
  return JSON.stringify([c.base(), nativeProfileScope(c.base()), c.selected(), info?.birth, info?.created,
    info?.projectId, info?.rootMode?.epoch, c.owner?.(), c.connecting()])
}
export function actorScope(c: Conversation) {
  const info = c.info()
  return c.base() && c.selected() && c.owner?.() && !c.connecting() && info && (info.birth || info.created)
    ? identity(c) : ""
}

// Mirror only identities from the chat's existing canonical read. The side panel
// never receives approval payloads, decision authority or its own polling loop.
type Hint = Pick<ChildRequest, "session" | "attempt">
function channel() {
  return signal<{ scope: string; owner: object; items: Hint[] } | null>(null)
}
const approvals = new WeakMap<Conversation, ReturnType<typeof channel>>()
function hints(c: Conversation) {
  let current = approvals.get(c)
  if (!current) approvals.set(c, current = channel())
  return current
}

export function childApprovalHints(c: Conversation) {
  const state = hints(c), owner = {}
  const scope = computed(() => identity(c))
  function clear() {
    state.update(previous => previous?.owner === owner ? null : previous)
  }
  effect(() => { if (!scope()) clear() })
  cleanup(clear)
  return {
    scope, clear,
    publish(key: string, items: readonly Hint[]) {
      if (!key || key !== scope()) return
      state.set({ scope: key, owner, items: items.map(({ session, attempt }) => ({ session, attempt })) })
    },
  }
}

export function pendingActors(c: Conversation, key: string, snapshot: ActorSubtreeSnapshot) {
  const current = hints(c)()
  if (!key || current?.scope !== key) return
  const requests = new Map<string, Set<number>>()
  for (const { session, attempt } of current.items) {
    if (!requests.has(session)) requests.set(session, new Set())
    requests.get(session)!.add(attempt)
  }
  const ids = new Set<string>()
  for (const node of snapshot.nodes) {
    const attempts = requests.get(node.actor_id)
    if (node.role === "child" && attempts &&
        (!node.activation || attempts.has(node.activation.attempt))) ids.add(node.actor_id)
  }
  return ids
}
