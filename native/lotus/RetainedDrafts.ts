import { batch, cleanup, computed, effect, signal, Storage } from "nsh"
import type { Timing } from "./SessionActions"
import { history, recoverFirst, type SendOptions } from "./BambooChat"
import { readSession, type SessionLifetime, type SessionSnapshot } from "./BambooSession"
import { checkOwner } from "./settingsCatalog"
import { photoDestination } from "./PhotoSource"
import { nativeProfileScope } from "./ProfileIdentity"
import { fileMessage } from "./fileDraft"
import { localize as l, text as tr } from "./preferences"
import {
  copyContent, draftScope, firstTarget, hasContent, lifetime, retainedDrafts, retentionKey, sameDraftLifetime, validContent,
  type Copy, type DraftContent, type Retained,
} from "./DraftStorage"
import { forProfile, sameRecoveryScope, type RecoveryScope } from "./LocalRecovery"
import type { composerRecovery } from "./ComposerRecovery"

type Context = Pick<SendOptions, "prompt" | "skillIds">

interface Input {
  origin(): string
  session(): string
  snapshot(): SessionLifetime | null
  project(): string
  workspace(): string
  target(snapshot?: SessionSnapshot): string
  guidanceTarget(withImages: boolean): string | undefined
  allowed(): boolean
  manualReceipt(): boolean
  quick(): boolean
  photoOrigin?(): string | undefined
  stale(): boolean
  locked(): boolean
  matchesContext(expected?: Context): boolean
  recovery(): Pick<ReturnType<typeof composerRecovery>, "canRestore" | "readStatus" | "attach">
  content(): DraftContent
  apply(next: DraftContent): void
  pendingElsewhere(): boolean
  retireAttempt(id: string): void
  resolved(session: string): void
  report(text: string): void
}

const key = (scope: RecoveryScope | undefined) =>
  scope && JSON.stringify([scope.origin, scope.resource, scope.actor, scope.created])
const stale = () => l("草稿已更改，请重新核对。", "The draft has changed. Review it again.")
const empty: DraftContent = { text: "", files: [], images: [] }
const same = (left: DraftContent, right: DraftContent) =>
  left.text === right.text && left.images.length === right.images.length && left.files.length === right.files.length &&
  left.images.every((image, i) => image.id === right.images[i].id && image.base64 === right.images[i].base64 &&
    image.name === right.images[i].name && image.type === right.images[i].type) &&
  left.files.every((file, i) => file.name === right.files[i].name && file.parts.length === right.files[i].parts.length &&
    file.parts.every((part, j) => part.path === right.files[i].parts[j].path && part.text === right.files[i].parts[j].text))

export function createRetention(input: Input) {
  const rows = signal<Retained[]>([]), loading = signal(false), shelfFailed = signal(false)
  const temporary = signal<Retained[]>([])
  // A recovery request must match the original chat payload. Prompts and skill
  // choices stay with the in-memory attempt, never in storage or draft files.
  const contexts = new WeakMap<Copy, Context>()
  const entries = computed(() => {
    if (!input.allowed()) return []
    const origin = input.origin(), include = forProfile(nativeProfileScope(origin))
    return [...rows(), ...temporary()].filter((entry) => entry.origin === origin && include(entry.actor))
  })
  const saving = signal(false), issue = signal(""), checking = signal(false)
  const scope = () => {
    if (!input.allowed() || input.quick() || input.stale() || input.manualReceipt()) return
    const ref = draftScope(input.origin(), input.session(), input.snapshot(), input.project(), input.workspace())
    const original = input.photoOrigin?.()
    // Keep the first-turn receipt independent from an occupied New Session.
    // Only an in-memory receipt belongs to a reversible photo review.
    return ref && original ? { ...ref, resource: "\0" + JSON.stringify(["", "", original]) } : ref
  }
  const current = computed(() => {
    const ref = scope()
    return ref && (temporary().find((entry) => sameRecoveryScope(entry, ref)) || rows().find((entry) => sameRecoveryScope(entry, ref)))
  })
  const memoryOnly = (entry = current()) => !!entry && temporary().includes(entry)
  const matches = () => !!current() && same(current()!.value.content, input.content())
  const occupied = () => hasContent(input.content()) || !input.matchesContext()
  const uncertain = () => !!current()?.value.delivery
  // Keep workspace paths and provider details out of the delivery record.
  // Older receipts can still be checked, but cannot prove a retry destination.
  const guidanceTarget = computed(() => {
    const content = current()?.value.content ?? input.content()
    const target = input.guidanceTarget(!!content.images.length)
    return target && crypto.createHash("sha256").update(target).digest("hex")
  })
  const guidanceChanged = () => {
    const pending = current()?.value.delivery
    return !!pending?.guidance && (!pending.guidanceTarget || pending.guidanceTarget !== guidanceTarget())
  }
  // Automatic text and explicitly retained copies share one editor. An
  // empty control is not an empty destination while the former is loading.
  const textStatus = () => input.recovery().readStatus()
  const editingBlocked = () => textStatus() !== "ready"
  const working = () => loading() || saving() || checking()
  const busy = () => working() || editingBlocked() || input.locked()
  const unavailable = () => shelfFailed() || textStatus() === "failed"
  const canSave = () => !input.photoOrigin?.() && !!scope() && !unavailable() && !uncertain() && input.matchesContext() && !input.recovery().canRestore() &&
    hasContent(input.content()) && !busy()
  const blocksSend = (guidance?: Timing) => {
    if (input.stale() || working() || editingBlocked() || (!!scope() && unavailable())) return true
    const entry = current()
    if (!entry) return false
    if (!matches() || !input.matchesContext(contexts.get(entry.value)) || guidanceChanged()) return true
    const delivery = entry.value.delivery
    return !!delivery && (delivery.guidance !== guidance || (!guidance && !memoryOnly(entry)))
  }
  let generation = 0, version = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  function publish(entries: Retained[]) {
    rows.set(entries)
    clearTimeout(timer)
    if (entries.length) {
      const expiry = Math.min(...entries.map((entry) => entry.at + lifetime))
      timer = setTimeout(() => void load(), Math.max(1, expiry - Date.now()))
    }
  }
  let indexRead: Promise<void> | undefined
  function load() {
    indexRead = loadIndex()
    return indexRead
  }
  // Manual copies and automatic text use distinct storage queues. Wait for
  // the current index, even if a change notification supersedes a read.
  async function copiesReady() {
    let previous: Promise<void> | undefined
    do {
      previous = indexRead
      await previous
    } while (indexRead !== previous)
    return !loading() && !shelfFailed()
  }
  async function loadIndex() {
    const seq = ++generation
    const origin = input.origin(), profile = nativeProfileScope(origin)
    const allowed = input.allowed()
    clearTimeout(timer)
    loading.set(allowed)
    shelfFailed.set(false)
    rows.set([])
    if (!allowed) return
    const entries = await retainedDrafts.list(origin)
    if (seq !== generation || !input.allowed() || origin !== input.origin()) return
    batch(() => {
      const include = forProfile(profile)
      publish((entries ?? []).filter((entry) => include(entry.actor)))
      shelfFailed.set(!entries)
      loading.set(false)
    })
  }
  effect(() => { void load() })
  const stop = Storage.on("change", (event) => {
    if (!event.key || event.key === retentionKey) void load()
  })
  cleanup(() => {
    generation++
    clearTimeout(timer)
    stop()
  })
  effect(() => {
    input.target()
    input.content()
    input.matchesContext()
    version++
    issue.set("")
  })
  async function change(ref: RecoveryScope, before?: Copy, next?: Copy) {
    if (before && temporary().some((row) => row.value === before && sameRecoveryScope(row, ref))) {
      temporary.update((items) => items.filter((row) => row.value !== before))
      issue.set("")
      return true
    }
    const gen = generation
    const active = () => gen === generation && input.allowed() && input.origin() === ref.origin
    saving.set(true)
    try {
      const result = await retainedDrafts.change(ref, before, next, active)
      if (!active()) return false
      if (result !== "saved") {
        issue.set(result === "full"
          ? l("本机草稿已满，请导出或删除其他副本。", "Draft storage is full. Export or remove another copy.")
          : result === "stale" ? stale() : tr(next ? "desktop_save_failed" : "desktop_delete_failed"))
        if (result === "stale") void load()
        return false
      }
      const remaining = rows().filter((row) => !sameRecoveryScope(row, ref))
      if (next) remaining.unshift({ ...ref, value: next, at: Date.now() })
      publish(remaining)
      issue.set("")
      return true
    } finally {
      saving.set(false)
    }
  }
  async function save() {
    const ref = scope()
    if (!ref || !canSave()) return
    const content = input.content()
    if (!validContent(content)) return issue.set(tr("desktop_save_failed"))
    await change(ref, current()?.value, { revision: crypto.randomUUID(), content: copyContent(content) })
  }
  async function discard(entry: Retained) {
    if (busy() || !entries().includes(entry)) return
    if (await change(entry, entry.value) && entry.value.delivery) input.retireAttempt(entry.value.delivery.id)
  }
  async function continueAsNew(entry: Retained) {
    if (busy() || entry !== current() || !entry.value.delivery || (occupied() && !matches())) return
    const content = copyContent(entry.value.content)
    if (await change(entry, entry.value, { revision: crypto.randomUUID(), content }) && key(scope()) === key(entry)) {
      input.retireAttempt(entry.value.delivery.id)
      if (!occupied()) input.apply(content)
    }
  }
  function restore() {
    const saved = current()
    if (!saved || occupied() || busy() || (uncertain() && !saved.value.delivery?.guidance) ||
      saved.at + lifetime <= Date.now()) return
    input.apply(copyContent(saved.value.content))
  }
  const canBackup = () => !!scope() && !busy() && !input.recovery().canRestore() && input.matchesContext()
  const canExchange = () => !input.photoOrigin?.() && !shelfFailed() && canBackup()
  // A previous lifetime has no editor in this session. It can still be
  // backed up from the local shelf, with no retry identity or send options.
  function backup(entry?: Retained) {
    if (entry) {
      if (busy() || unavailable() || !entries().includes(entry) || entry.at + lifetime <= Date.now()) return
      return {
        content: copyContent(entry.value.content),
        uncertain: !!entry.value.delivery,
        identity: JSON.stringify([key(entry), input.target(), generation, entry.value.revision]),
      }
    }
    const ref = scope()
    if (!ref || !canBackup()) return
    return {
      content: copyContent(input.content()),
      uncertain: uncertain() || unavailable(),
      identity: JSON.stringify([key(ref), input.target(), version, generation, current()?.value.revision]),
    }
  }
  const exchange = () => canExchange() ? backup() : undefined
  function importContent(content: DraftContent, identity: string) {
    const target = exchange()
    if (!target || target.identity !== identity || target.uncertain || occupied() || current() ||
      !validContent(content) || !hasContent(content)) return false
    input.apply(copyContent(content))
    return true
  }

  // Write the pending marker before admission. No content is persisted merely
  // because it was sent. An explicit local copy must never lose this marker.
  async function begin(id: string, options?: SendOptions, guidance?: Timing) {
    const saved = current(), ref = scope()
    if (blocksSend(guidance) || (saved && saved.at + lifetime <= Date.now())) throw Error(stale())
    if (!ref || options?.reference) return
    if (!input.matchesContext(options)) throw Error(stale())
    if (saved) {
      const destination = input.target(), seen = input.snapshot()
      const active = () => current() === saved && destination === input.target() && !blocksSend(guidance)
      if (!(await checkOwner(ref.origin)) || !active()) throw Error(stale())
      // The session may have changed while checking the owner. A receipt
      // also covers in-memory retries, which have no saved-file preflight.
      if (input.session()) {
        const fresh = await readSession({ base: ref.origin, session: ref.resource })
        if (!active() || !sameDraftLifetime(seen, fresh) || input.target(fresh) !== destination ||
          (guidance ? !fresh.running || fresh.waiting || !fresh.executionAllowed : !fresh.canSend)) throw Error(stale())
      }
    }
    const delivery = options ? { id, first: input.session() ? undefined : firstTarget(options) }
      : { id, guidance, guidanceTarget: guidanceTarget() }
    if (!saved) {
      const value = { revision: crypto.randomUUID(), content: copyContent(input.content()), delivery }
      if (options?.prompt || options?.skillIds?.length)
        contexts.set(value, { prompt: options.prompt, skillIds: options.skillIds?.slice() })
      const pending = { ...ref, value, at: Date.now() }
      temporary.update((items) => [...items, pending])
      return pending
    }
    if (saved.value.delivery) {
      if (JSON.stringify(delivery) !== JSON.stringify(saved.value.delivery)) throw Error(tr("desktop_uncertain"))
      return saved
    }
    const next = { ...saved.value, revision: crypto.randomUUID(), delivery }
    if (!(await change(saved, saved.value, next))) throw Error(issue() || stale())
    return { ...saved, value: next }
  }
  async function accepted(entry: Retained) {
    const updated = await change(entry, entry.value)
    if (updated && entry.value.delivery) input.retireAttempt(entry.value.delivery.id)
    return updated
  }
  async function check() {
    const saved = current(), attempt = saved?.value.delivery
    if (!saved || !attempt || busy() || saved.at + lifetime <= Date.now()) return
    const gen = generation, session = input.session(), seen = input.snapshot(), destination = input.target()
    const active = () => gen === generation && current() === saved && destination === input.target() &&
      !input.locked() && saved.at + lifetime > Date.now()
    checking.set(true)
    issue.set("")
    try {
      if (!(await checkOwner(saved.origin)) || !active()) throw Error()
      const content = saved.value.content, context = contexts.get(saved.value)
      let committed: string | undefined
      if (!session && attempt.first) {
        const result = await recoverFirst(saved.origin, fileMessage(content.text, content.files), attempt.id, {
          ...firstTarget(attempt.first), ...context, images: content.images, projectId: input.project(), workspacePath: input.workspace(),
        })
        if (!active()) return
        if (result.state === "rejected") {
          if (await change(saved, saved.value, { revision: crypto.randomUUID(), content }))
            if (key(scope()) === key(saved)) {
              input.retireAttempt(attempt.id)
              input.report(tr("desktop_not_admitted"))
            }
          return
        }
        const source = input.photoOrigin?.()
        if (result.state === "committed" && (!source || photoDestination(source, result.session))) committed = result.session
      } else if (session && seen?.birth && !attempt.first) {
        const ref = { base: saved.origin, session }
        if (!sameDraftLifetime(seen, await readSession(ref)) || !active()) throw Error()
        // A queued copy can still require same-id activation after a 503.
        // Only committed history can settle an ambiguous queue operation.
        const delivered = (await history(ref)).messages.some((m) => m.role === "user" && m.id === attempt.id)
        if (active() && delivered && sameDraftLifetime(seen, await readSession(ref))) committed = session
      }
      if (!active()) return
      if (!committed) throw Error()
      if (await accepted(saved)) {
        if (key(scope()) !== key(saved) || destination !== input.target()) return
        if (same(input.content(), content) && input.matchesContext(context)) input.apply(empty)
        input.resolved(committed)
      }
    } catch {
      if (active()) issue.set(tr("desktop_still_unknown"))
    } finally {
      checking.set(false)
    }
  }
  function forget(origin: string, session?: string, exact?: RecoveryScope) {
    if (exact) {
      const gen = generation
      temporary.update((items) => items.filter((row) => !sameRecoveryScope(row, exact)))
      void retainedDrafts.removeCopy(exact).then(() => {
        if (gen === generation) void load()
      })
      return
    }
    const include = forProfile(nativeProfileScope(origin))
    temporary.update((items) => items.filter((row) => row.origin !== origin || !include(row.actor) ||
      (!!session && row.resource !== session)))
    if (input.origin() === origin) {
      generation++
      loading.set(false)
      publish(session ? rows().filter((row) => row.resource !== session) : [])
    }
    void retainedDrafts.remove(origin, session, include)
  }
  return {
    current, rows: entries, issue, unavailable, editingBlocked, saving, checking, scope, occupied, matches, uncertain, memoryOnly, busy, canSave,
    save, discard, continueAsNew, restore, canExchange, exchange, backup, importContent, forget, check, begin, accepted, blocksSend,
    guidanceTarget, guidanceChanged, copiesReady,
    blocksHandoff: () => working() || unavailable() || !!entries().length || input.pendingElsewhere(),
    async reload() {
      if (shelfFailed()) await load()
      if (!shelfFailed() && textStatus() === "failed") await input.recovery().attach()
    },
    stale: input.stale,
  }
}
