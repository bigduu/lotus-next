import { batch, cleanup, effect, signal, untracked } from "nsh"
import { automaticTextLimit, drafts, forProfile, sameRecoveryScope, type RecoveryScope, type Saved } from "./LocalRecovery"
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
  copiesReady: () => Promise<boolean>
  pendingPhoto?: () => boolean
  transient: () => boolean
}
// An in-memory draft may be newer than its last successful automatic save.
// Keep its exact predecessor through a managed host interruption only.
export type TextCheckpoint = { saved?: Saved<string> }
const sameText = (a: Saved<string>, b?: Saved<string>) =>
  !!b && sameRecoveryScope(a, b) && a.at === b.at && a.value === b.value

export type Recalled = { original: string; recalled: string }

export function composerRecovery(input: RecoveryInput) {
  const recall = signal<Recalled | undefined>(undefined)
  const saveFailed = signal(false)
  const status = signal<"pending" | "ready" | "failed" | "review">("pending")
  const earlier = signal<Saved<string> | undefined>(undefined)
  const removing = signal(false)
  const blocked = new Set<string>()
  let checkpoint: TextCheckpoint = {}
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
  const eligibleText = () => input.transient() || blocked.has(key()) ? undefined : original() || undefined
  function flush() {
    clearTimeout(timer)
    if (!scope || !dirty || suppressed || status() !== "ready") return pending
    dirty = false
    const epoch = visit, seq = revision
    const current = input.writeGuard?.()
    if (current && !current()) return pending
    const value = eligibleText()
    const point = checkpoint, target = scope
    let saved: Saved<string> | undefined
    pending = drafts.retain([{ scope, value }], (_, at) => {
      if (current && !current()) return false
      if (value) saved = { ...target, value, at }
      return true
    }).then((result) => {
      if (result === "saved") point.saved = saved
      if (visit === epoch && revision === seq) saveFailed.set(result !== "saved")
    })
    return pending
  }
  function leave() {
    flush()
    saveFailed.set(false)
    earlier.set(undefined)
    removing.set(false)
    visit++
    revision = 0
    dirty = suppressed = false
    scope = undefined
    checkpoint = {}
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
    // A missing detail is not a pending storage operation. In particular
    // an inaccessible Quick chat must still let its author clear local text.
    // Edits made before the first detail are reconciled separately in attach.
    const expected = automaticScope()
    if (!expected) return "ready"
    const state = status()
    return scope && sameRecoveryScope(scope, expected) ? state : "pending"
  }
  // A manual copy and an automatic text backup can both survive a crash.
  // Keep the earlier text out of the live editor until it has been reviewed.
  function review() {
    const row = earlier(), active = automaticScope()
    return row && active && sameRecoveryScope(row, active) ? row : undefined
  }
  async function removeReviewed(row: Saved<string>) {
    if (removing() || review() !== row) return
    const epoch = visit, allowed = input.writeGuard?.()
    removing.set(true)
    // A user can type before the first session detail arrives. Keep that
    // edit in the same transaction as the confirmed removal, even on quit.
    const live = eligibleText()
    const value = live && live.length <= automaticTextLimit ? live : undefined
    let saved: Saved<string> | undefined
    const write = drafts.retain([{ scope: row, value }], (rows, at) => {
      if (review() !== row || (allowed && !allowed()) || live !== eligibleText() ||
        !rows.some(item => sameText(item, row))) return false
      if (value) saved = { ...row, at, value }
      return true
    })
    // Normal quit waits for reviewed replacements just like any text write.
    pending = write.then(() => {})
    const result = await write
    if (visit !== epoch || earlier() !== row) return
    // A newer backup must be read before this visit can write again.
    batch(() => {
      removing.set(false)
      checkpoint = result === "saved" ? { saved } : {}
      if (result === "saved") saveFailed.set(live !== value)
      earlier.set(undefined)
      status.set(result === "saved" ? "ready" : "failed")
    })
  }
  async function attach() {
    const next = automaticScope()
    if (!next) return
    if (scope && sameRecoveryScope(scope, next) && status() !== "failed") return
    const epoch = ++visit,
      before = revision
    scope = next
    earlier.set(undefined)
    removing.set(false)
    status.set("pending")
    if (input.hasWork()) blocked.add(key())
    // A missing row proves the editor is empty only after a successful read.
    const rows = await drafts.inspect(next.origin, actor => actor === next.actor)
    const row = rows?.find(entry => sameRecoveryScope(entry, next))
    // An empty automatic slot permits temporary edits and manual export
    // even if the explicit copy index is unavailable.
    const ready = !row || await input.copiesReady()
    if (visit !== epoch) return
    const active = automaticScope()
    if (!active || !sameRecoveryScope(active, next)) {
      scope = undefined
      status.set("pending")
      return
    }
    if (!rows || !ready) return status.set("failed")
    const saved = row?.value
    // A pending image occupies this editor for restoration. Do not count a
    // picker as an edit in flush(), where it could erase the saved text.
    const occupied = input.transient() || input.pendingPhoto?.()
    const continued = !!row && sameText(row, checkpoint.saved) && !occupied && !blocked.has(key())
    if (
      saved && !continued &&
      !suppressed &&
      revision === before &&
      !input.draft() &&
      !occupied &&
      !blocked.has(key()) &&
      !recall()
    ) {
      dirty = false
      input.draft.set(saved)
      dirty = false
    } else if (row && !continued && row.value !== original()) {
      dirty = false
      earlier.set(row)
      status.set("review")
      return
    } else dirty = continued || !!input.draft() || input.hasWork() || input.transient() || revision !== before
    checkpoint.saved = row
    status.set("ready")
    if (dirty) flush()
  }
  return {
    recall, canRestore, choose, attach, leave, forget, submit, finish, flush, detach, saveFailed, readStatus,
    // This is the intended save, not an acknowledgement. Keep the exact
    // original through a fast switch even if leave() resets the live status.
    expectedText() {
      if (!scope || !automaticScope() || readStatus() !== "ready" || saveFailed() || input.hasWork() || suppressed) return
      const value = eligibleText()
      return value ? { scope, value } : undefined
    },
    checkpoint: () => checkpoint,
    resume(point?: TextCheckpoint) { checkpoint = point ?? {} },
    priorText: { review, removing, removeReviewed },
  }
}
