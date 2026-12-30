import { batch, cleanup, effect, signal, untracked } from "nsh"
import { drafts, forProfile, sameRecoveryScope, type RecoveryScope } from "./LocalRecovery"
import type { SessionSnapshot } from "./BambooSession"

type TextSignal = { (): string; set: (s: string) => void }
interface RecoveryInput {
  enabled: () => boolean
  profile: () => string | undefined
  writeGuard?: () => (() => boolean) | undefined
  base: () => string
  session: () => string
  info: () => SessionSnapshot | null
  draft: TextSignal
  hasWork: () => boolean
  transient: () => boolean
}
export type Recalled = { original: string; recalled: string }

export function composerRecovery(input: RecoveryInput) {
  const recall = signal<Recalled | undefined>(undefined)
  const saveFailed = signal(false)
  const status = signal<"pending" | "ready" | "failed">("pending")
  const blocked = new Set<string>()
  let scope: RecoveryScope | undefined
  let visit = 0,
    revision = 0,
    suppressed = false,
    dirty = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let pending: Promise<void> | undefined
  // Managed profiles can reuse both the loopback address and the Actor ID.
  // Suppress persistence of a detached ticket only under its own profile.
  const prefix = (origin: string) => JSON.stringify([input.profile(), origin]) + "\0"
  const sessionKey = (origin: string, sid: string) => prefix(origin) + JSON.stringify(sid) + "\0"
  const key = () => sessionKey(input.base(), input.session()) + JSON.stringify([scope?.actor, scope?.created])
  const canRestore = () => !!recall() && recall()?.recalled === input.draft()
  const original = () => (canRestore() ? recall()!.original : input.draft())
  // An identity replacement is not a normal session switch. Leave existing
  // recovery records alone and keep the last edit in memory only.
  function detach() {
    clearTimeout(timer)
    dirty = false
    return original()
  }
  function choose(value?: string) {
    const previous = original()
    batch(() => {
      recall.set(value == null ? undefined : { original: previous, recalled: value })
      input.draft.set(value ?? previous)
    })
  }
  function flush() {
    clearTimeout(timer)
    if (!scope || !dirty || suppressed || status() !== "ready") return pending
    dirty = false
    const epoch = visit, seq = revision
    const current = input.writeGuard?.()
    if (current && !current()) return pending
    const value = input.transient() || blocked.has(key()) ? undefined : original() || undefined
    pending = drafts.retain([{ scope, value }], current).then((result) => {
      if (visit === epoch && revision === seq) saveFailed.set(result !== "saved")
    })
    return pending
  }
  function leave() {
    flush()
    saveFailed.set(false)
    visit++
    revision = 0
    dirty = suppressed = false
    scope = undefined
    status.set("pending")
  }
  cleanup(leave)
  function forget(origin: string, sid?: string, exact?: RecoveryScope) {
    if (scope?.origin === origin && (!sid || scope.resource === sid) && (!exact || sameRecoveryScope(scope, exact))) {
      dirty = false
      leave()
    }
    if (sid && exact) blocked.delete(sessionKey(origin, sid) + JSON.stringify([exact.actor, exact.created]))
    else {
      const current = sid ? sessionKey(origin, sid) : prefix(origin)
      for (const entry of blocked) if (entry.startsWith(current)) blocked.delete(entry)
    }
    if (!input.enabled()) return
    if (exact) void drafts.retain([{ scope: exact }], input.writeGuard?.())
    else void drafts.remove(origin, sid, forProfile(input.profile()))
  }
  function submit() {
    suppressed = true
    clearTimeout(timer)
    if (scope) pending = drafts.retain([{ scope }], input.writeGuard?.()).then(() => {})
  }
  function finish(success: boolean) {
    suppressed = false
    if (success) {
      recall.set(undefined)
      blocked.delete(key())
      dirty = false
    } else {
      dirty = true
      flush()
    }
  }
  effect(() => {
    const text = input.draft(),
      hasWork = input.hasWork(),
      transient = input.transient()
    untracked(() => {
      if (!canRestore() && recall()) recall.set(undefined)
      revision++
      if (!input.enabled() || !input.session()) return
      if (hasWork) {
        // An older lifetime can share both this session ID and the profile.
        // A ticket hides only its own text backup. flush() clears that exact
        // scope once the confirmed session has attached.
        blocked.add(key())
      } else if (!text) blocked.delete(key())
      dirty = true
      if (!scope || status() !== "ready" || suppressed) return
      clearTimeout(timer)
      if (!text || transient || hasWork) flush()
      else timer = setTimeout(flush, 300)
    })
  })
  // Only the canonical Actor read supplies a lifetime witness. Never persist
  // unbound text, credentials, attachments, or a detached ticket reply.
  function automaticScope() {
    const info = input.info()
    if (!input.enabled() || !input.session() || !info?.birth || info.localText || !/^[a-f0-9]{64}$/i.test(info.birth))
      return
    const profile = input.profile()
    return {
      origin: input.base(), resource: input.session(),
      actor: profile ? profile + ":" + info.birth : info.birth, created: info.created,
    }
  }
  function readStatus() {
    const expected = automaticScope()
    if (!expected) return "ready"
    const state = status()
    return scope && sameRecoveryScope(scope, expected) ? state : "pending"
  }
  async function attach() {
    const next = automaticScope()
    if (!next) return
    if (scope && sameRecoveryScope(scope, next) && status() !== "failed") return
    const epoch = ++visit,
      before = revision
    scope = next
    status.set("pending")
    if (input.hasWork()) blocked.add(key())
    // A missing row proves the editor is empty only after a successful read.
    const rows = await drafts.inspect(next.origin, actor => actor === next.actor)
    if (visit !== epoch || !input.enabled()) return
    if (!rows) return status.set("failed")
    const saved = rows.find(row => sameRecoveryScope(row, next))?.value
    if (
      saved &&
      !suppressed &&
      revision === before &&
      !input.draft() &&
      !input.transient() &&
      !blocked.has(key()) &&
      !recall()
    ) {
      dirty = false
      input.draft.set(saved)
      dirty = false
    } else dirty = !!input.draft() || input.hasWork() || input.transient() || revision !== before
    status.set("ready")
    if (dirty) flush()
  }
  return { recall, canRestore, choose, attach, leave, forget, submit, finish, flush, detach, saveFailed, readStatus }
}
