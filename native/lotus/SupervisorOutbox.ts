import { batch, cleanup, computed, effect, signal, untracked } from "nsh"
import {
  limitPreviews, receivedPreview, type Delivery, type Outgoing, type Submission, type WorkPosition,
} from "./SupervisorPreviews"
import { reviewImages } from "./ImageAdmission"
import { rememberPositions, timeline } from "./SupervisorOrder"
import type { HistoryWindow, TranscriptRow } from "./messageProjection"
import { localize as l } from "./preferences"
import {
  changedTarget, IngressProblem, postIngress, prepareIngress, runningChannel, supervisorBinding,
  type WorkBinding,
} from "./SupervisorIngress"

const rejectedText = () => l(
  "工单消息未被接受。草稿已恢复。", "Work message declined. The draft has been restored.",
  "工單訊息未被接受。草稿已恢復。", "作業メッセージは受理されませんでした。下書きを復元しました。",
  "Message refusé. Brouillon restauré.", "कार्य संदेश अस्वीकार हुआ। ड्राफ़्ट बहाल कर दिया गया है।",
)

export type SuspendedWork = Omit<Outgoing, "current" | "retire" | "restored">

// Shared only by the panes of this shell. Neither bodies nor replay tokens
// belong in the stored conversation or a later login at the same address.
function supervisorStore() {
  const rows = signal<Delivery[]>([])
  const checking = signal<{ owner: string; id: string; origin: string; current(): boolean } | undefined>(undefined)
  const readers = new Map<symbol, Pick<Context, "owner" | "observing" | "syncHistory">>()
  return { rows, checking, readers }
}

type Context = {
  origin(): string
  visit(): number
  owner(): string
  observing(origin: string, owner: string): boolean
  syncHistory(): void
  grant(): () => boolean
  ready(): boolean
  ordinaryOnly(): boolean
  runningTarget(): string
  destination(): string
  imageRoute(): string | undefined
  history(): TranscriptRow[]
  control(): object | null
  editor(): object
  empty(): boolean
  take(focus: boolean): void
  restore(submission: Submission): void
  verify(submission: Submission, active: () => boolean): Promise<void>
  accepted(run?: string): void
  refresh(): void
  error(message: string): void
}

export function supervisorOutbox(ctx: Context, store = supervisorStore()) {
  const { rows, checking, readers } = store
  const pane = Symbol()
  readers.set(pane, { owner: ctx.owner, observing: ctx.observing, syncHistory: ctx.syncHistory })
  cleanup(() => { readers.delete(pane) })
  const channel = runningChannel(ctx.origin, ctx.runningTarget, ctx.grant)
  const current = computed(() => {
    const owner = ctx.owner()
    return owner ? rows().filter(row => row.owner === owner && row.current()) : []
  })
  const pending = computed(() => current().find((row): row is Outgoing => row.state !== "saved"))
  const inReview = () => {
    const read = checking()
    return !!read && read.owner === ctx.owner() && read.current()
  }
  const blocked = () => inReview() || !!pending()
  const inEditor = (row: Delivery) => row.state !== "saved" && !!row.restored && row.restored === ctx.editor()
  // The primary may have already parked and cleared the shared rows when
  // the other pane suspends. Its untouched editor still belongs to the
  // outstanding message. This marker cannot retain a draft or survive edits.
  const recovered = new WeakSet<object>()
  const restored = (suspending = false) => rows().some(inEditor) || (suspending && recovered.has(ctx.editor()))
  // Receipts are shared, but the primary and split transcript have separate
  // history windows. The first reader must not remove the other pane's row.
  const readHere = (item: Delivery) => item.seen?.has(pane)
  function synchronized(row: Delivery, seen?: ReadonlySet<symbol>) {
    if (!seen?.size) return false
    for (const [id, reader] of readers)
      if (!seen.has(id) && reader.observing(row.origin, row.owner)) return false
    return true
  }
  const hydrated = computed(() => {
    const ids = new Set(current().filter(item => !readHere(item)).map(item => item.id))
    const seen = new Map<string, WorkPosition>()
    if (ids.size) for (const row of ctx.history()) {
      if (row.role === "user" && !row.isError && ids.has(row.id))
        seen.set(row.id, { id: row.id, index: row.historyIndex })
    }
    return seen
  })
  // Paging away from an observed user row must not resurrect its provisional
  // copy. A matching assistant/tool ID is never proof of user delivery.
  effect(() => {
    const seen = hydrated()
    if (seen.size) untracked(() => rows.update(items => rememberPositions(items, pane, ctx.owner(), seen).flatMap<Delivery>(row => {
      if (row.owner !== ctx.owner() || !seen.has(row.id)) return [row]
      const observed = new Set(row.seen).add(pane)
      return row.state === "saved" && synchronized(row, observed) ? [] : [{ ...row, seen: observed }]
    })))
  })
  const visible = computed(() => current().filter(row => !readHere(row) && !hydrated().has(row.id) && !inEditor(row)))
  const canRetry = () => {
    const item = pending()
    return !!item && (item.state === "unconfirmed" || item.state === "rejected") && !inReview() &&
      ctx.ready() && ctx.destination() === item.destination
  }
  function forget(origin: string, owner?: string) {
    // The other pane may already have verified a newer actor under the
    // same session ID. A stale detail only invalidates its predecessor.
    const matches = (row: { origin: string; owner: string }) =>
      row.origin === origin && (owner === undefined || owner === row.owner)
    rows.update(items => items.filter(row => !matches(row)))
    const read = checking()
    if (read && matches(read)) checking.set(undefined)
  }
  const unsettled = () => {
    const row = rows().find(row => row.origin === ctx.origin() && row.current() && row.state !== "saved")
    if (row) return row.id
    const read = checking()
    return read?.origin === ctx.origin() && read.current() ? read.id : undefined
  }
  const unsaved = () => !!unsettled()
  const exit = {
    pending: unsettled,
    stopCheck(id: string) { if (checking()?.id === id) checking.set(undefined) },
  }
  // Only the primary's verified local profile can park this in memory.
  // Neither an old account grant nor a control in a previous editor may be
  // carried over. Losing an in-flight transport is not a refusal.
  function suspend(): SuspendedWork | undefined {
    const row = rows().find(item => item.origin === ctx.origin() && item.state !== "saved")
    if (!row || row.state === "saved") return
    const { current: _grant, retire: _retire, restored: _editor, ...work } = row
    return { ...work, state: row.state === "sending" ? "unconfirmed" : row.state }
  }
  function resume(work: SuspendedWork) {
    if (work.origin !== ctx.origin()) return
    rows.set([{ ...work, current: ctx.grant() }])
  }
  function dismiss() {
    const row = pending()
    if (!row || inReview() || (row.state !== "rejected" && row.state !== "start_failed")) return
    rows.update(items => items.filter(item => item !== row))
    ctx.error("")
  }
  async function settle(row: Outgoing, released: object | undefined, payload: ReturnType<typeof prepareIngress>) {
    const visit = ctx.visit()
    const result = await postIngress(row.origin, payload, !!row.replay)
    const live = rows().find(item => item.id === row.id)
    if (live?.state !== "sending" || live.current !== row.current || !live.current()) return
    const active = live.owner === ctx.owner() && ctx.visit() === visit
    const seen = hydrated().has(row.id) ? new Set(live.seen).add(pane) : live.seen
    const state = result.state === "rejected" && seen ? "unconfirmed" : result.state
    const saved = state === "saved" || state === "start_failed"
    // Even if it is empty now, an editor the user edited and cleared after
    // admission belongs to the next message.
    const restore = !saved && !seen && active && released && ctx.editor() === released && ctx.empty()
    batch(() => {
      if (restore) ctx.restore(row)
      const restored = restore ? ctx.editor() : undefined
      if (restored && state === "unconfirmed") recovered.add(restored)
      const retire = restored ? () => {
        if (live.current() && ctx.owner() === row.owner && ctx.editor() === restored) ctx.take(false)
      } : undefined
      rows.update(items => {
        const next = items.flatMap<Delivery>(item => {
          if (item !== live) return [item]
          if (state === "saved") return synchronized(live, seen) ? [] : [receivedPreview(live, seen)]
          if (state === "rejected" && restored) return []
          return [{ ...live, state, seen, restored, retire }]
        })
        return state === "saved" && live.options.images?.length ? limitPreviews(next) : next
      })
      if (active && state === "saved") ctx.accepted("run" in result ? result.run : undefined)
      else if (live.owner === ctx.owner() && saved) ctx.refresh()
      if (saved) for (const [id, reader] of readers) {
        if (id !== pane && !seen?.has(id) && reader.owner() === live.owner) reader.syncHistory()
      }
      if (active && state === "rejected" && restored) ctx.error(rejectedText())
    })
  }
  // false is the legacy unreferenced chat path, never the result of a
  // failed negotiation, changed owner or missing receipt.
  async function submit(message: Submission, previous?: Outgoing, running?: WorkBinding) {
    const owner = ctx.owner(), control = ctx.control()
    if (!owner || !control || !ctx.ready() || inReview() || pending() !== previous) return true
    const currentGrant = ctx.grant(), draft = ctx.editor(), visit = ctx.visit()
    const same = () => currentGrant() && owner === ctx.owner() && ctx.visit() === visit && ctx.control() === control
    const token = { owner, id: message.id, origin: ctx.origin(), current: same }
    const active = () => checking() === token && same() && ctx.ready() &&
      ctx.destination() === message.destination &&
      (previous ? pending()?.id === previous.id : draft === ctx.editor() && !ctx.ordinaryOnly() &&
        (running ? channel.binding() === running : !ctx.runningTarget()))
    checking.set(token)
    ctx.error("")
    try {
      const binding = await supervisorBinding(ctx.origin(), active, message.options.reference, previous?.binding ?? running)
      if (!active()) throw Error()
      if (!binding) return false
      const payload = prepareIngress(message)
      await ctx.verify(message, active)
      if (!active()) throw Error()
      // The model can stay unchanged while a provider refresh redirects
      // photos during the final session read. Check again at admission.
      if (message.options.images?.length && (!message.route || message.route !== ctx.imageRoute()))
        throw new IngressProblem(reviewImages())
      const take = !previous || (inEditor(previous) && draft === ctx.editor())
      const row: Outgoing = {
        ...message, owner, origin: ctx.origin(), binding, current: currentGrant, state: "sending", restored: undefined,
        seen: previous && pending()?.seen, retire: undefined, replay: previous?.state === "unconfirmed",
      }
      batch(() => {
        rows.update(items => [...items.filter(item => item.id !== row.id && item.current()), row])
        if (take) ctx.take(true)
        else previous?.retire?.()
        // Begin the guarded request in this admission, before navigation or
        // editor observers can run. The response never owns a new editor.
        void settle(row, take ? ctx.editor() : undefined, payload)
      })
    } catch (error) {
      if (checking() === token && same())
        ctx.error(error instanceof IngressProblem ? error.message : changedTarget())
    } finally {
      if (checking() === token) checking.set(undefined)
    }
    return true
  }
  function retry() {
    const item = pending()
    if (item && canRetry()) void submit(item, item)
  }
  return {
    store, channel, pending, restored, blocked, submit, inReview, canRetry, retry, dismiss, forget, unsaved, exit, suspend, resume,
    display: (history: TranscriptRow[], window?: HistoryWindow) => timeline(history, window, visible(), pane),
    check: () => { if (pending() && !inReview()) ctx.refresh() },
  }
}
