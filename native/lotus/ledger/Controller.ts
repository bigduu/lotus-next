import { batch, cleanup, computed, effect, signal, untracked } from "nsh"
import { LEDGER_FEATURE, type Alert, type Edit, type Item, type Version } from "../../../src/lib/ledger/protocol"
import {
  changes, draftOf, groupItems, inScope, keyOf, matchesItem, tabOf, type Draft, type Tab,
} from "../../../src/lib/ledger/model"
import type { Conversation } from "../conversation"
import { OwnerCheckUnavailable } from "../OwnerFeature"
import { projectClient, type ProjectSummary } from "../ProjectService"
import { LedgerFailure, ledgerService } from "./Service"

type Notice = "ledger_updated" | "ledger_added" | "ledger_done" | "ledger_ignored" | "ledger_synced"
type Problem = "ownerCheckUnavailable" | "ledger_error" | "ledger_conflict" | "ledger_title_error" | "ledger_time_error"
type Step = () => void
const alertKey = (a: Alert) => JSON.stringify([keyOf(a), a.at, a.updated_at])

export function createLedger(chat: Conversation, currentAccount: () => boolean) {
  const revoked = signal(false)
  const enabled = () => currentAccount() && !!chat.base() && chat.owner() && !chat.connecting() &&
    chat.capabilities().includes(LEDGER_FEATURE) && !revoked()
  const opened = () => enabled() && chat.panel() === "ledger"
  const pending = signal(0), alerts = signal<Alert[]>([])
  const items = signal<Item[]>([]), projects = signal<ProjectSummary[]>([])
  const now = signal(0), scope = signal("*"), query = signal(""), tab = signal<Tab>("pending")
  const sorted = signal(false), folded = signal<string[]>([])
  const selected = signal<Item | undefined>(undefined)
  const draft = signal<Draft | null>(null)
  const notice = signal<Notice | null>(null), problem = signal<Problem | null>(null)
  const undo = signal<{ saved: Item; before: Item } | null>(null)
  const loading = signal(false), busy = signal(false), needsRead = signal(false)
  const blocked = () => !enabled() || busy() || loading()
  const discard = signal(false)
  const seen = new Map<string, number>()
  let afterDiscard: Step | undefined
  let session = 0, serial = 0, visit = 0
  let initialProject = ""
  let api: ReturnType<typeof ledgerService> | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const title = (id: string) => chat.list().find((s) => s.id === id)?.title
  const matches = (item: Item) => matchesItem(item, scope(), query(), title)
  const groups = computed(() => groupItems(items(), tab(), matches, sorted(), now()))
  const visible = computed(() => groups().flatMap((g) => folded().includes(g.name) ? [] : g.list))
  const index = () => selected() ? visible().findIndex((i) => keyOf(i.record) === keyOf(selected()!.record)) : -1
  const dirty = () => !!draft() && JSON.stringify(draft()) !== JSON.stringify(
    draftOf(selected(), selected() ? "" : initialProject),
  )
  const activeProjects = () => projects().filter((p) => p.status === "active")
  const name = (key: string) => projects().find((p) => p.id === key)?.name ?? key
  const projectKeys = computed(() => [...new Set([
    ...activeProjects().map((p) => p.id), ...items().map((i) => i.record.project_key || "").filter(Boolean),
  ])])
  function pick(value?: Item) {
    selected.set(value)
    draft.set(value ? draftOf(value) : null)
    if (!needsRead()) problem.set(null)
  }
  function reveal(item: Item) {
    if (!inScope(item, scope())) scope.set("*")
    if (!matches(item)) query.set("")
    tab.set(tabOf(item.record))
    folded.set([])
    pick(item)
  }
  function resetNotice() {
    clearTimeout(timer)
    undo.set(null)
    notice.set(null)
  }
  function notify(label: Notice, saved?: Item, before?: Item) {
    resetNotice()
    notice.set(label)
    if (saved && before) undo.set({ saved, before })
    timer = setTimeout(resetNotice, 6500)
  }
  function clear() {
    ++visit
    ++serial
    batch(() => {
      pick()
      loading.set(false)
      busy.set(false)
      needsRead.set(false)
      problem.set(null)
      resetNotice()
      items.set([])
      projects.set([])
      scope.set("*")
      query.set("")
      tab.set("pending")
      folded.set([])
      sorted.set(false)
      discard.set(false)
      afterDiscard = undefined
    })
  }
  function cancelDiscard() {
    discard.set(false)
    afterDiscard = undefined
  }
  function guard(action: Step) {
    if (busy() || discard()) return
    if (!dirty()) return action()
    afterDiscard = action
    discard.set(true)
  }
  function acceptDiscard() {
    const next = afterDiscard
    cancelDiscard()
    if (!next || !opened() || busy()) return
    pick()
    next()
  }
  function leave(source?: string) {
    guard(() => {
      clear()
      chat.panel.set(null)
      if (source && enabled()) chat.select(source)
      void load(true)
    })
  }
  function fail(error: unknown, mutation: boolean) {
    if (error instanceof LedgerFailure && error.kind === "access") {
      revoked.set(true)
      clear()
      pending.set(0)
      alerts.set([])
      if (chat.panel() === "ledger") chat.panel.set(null)
      return
    }
    if (error instanceof OwnerCheckUnavailable) {
      problem.set("ownerCheckUnavailable")
      return
    }
    if (mutation) needsRead.set(true)
    problem.set(error instanceof LedgerFailure && error.kind === "conflict" ? "ledger_conflict" : "ledger_error")
  }

  async function load(summary: boolean, target?: Version, quiet = false) {
    if (!api || !enabled() || busy() || summary === opened()) return
    const id = ++serial
    if (!summary && !quiet) loading.set(true)
    try {
      const snap = await api.list(summary)
      if (id !== serial || !enabled() || opened() === summary) return
      const time = Date.now()
      for (const [key, stamp] of seen) if (time - stamp > 180000) seen.delete(key)
      alerts.set(snap.alerts.filter((a) => !seen.has(alertKey(a))))
      pending.set(snap.pending)
      now.set(time)
      // A refresh started before the first keystroke cannot move the editor.
      if (summary || dirty() || discard() || (quiet && (needsRead() || (draft() && !selected())))) return
      items.set(snap.items)
      needsRead.set(false)
      problem.set(null)
      const anchor = target ?? selected()?.record
      const item = anchor && snap.items.find((i) => keyOf(i.record) === keyOf(anchor))
      if (target && item) reveal(item)
      else if (item && matches(item) && tabOf(item.record) === tab()) pick(item)
      else if (anchor) pick()
    } catch (error) {
      if (id === serial && (!summary || error instanceof LedgerFailure)) fail(error, false)
    } finally {
      if (id === serial) loading.set(false)
    }
  }

  function enter() {
    if (blocked() || opened() || chat.busy()) return false
    clear()
    chat.panel.set("ledger")
    const page = visit, base = chat.base()
    const current = () => opened() && chat.base() === base && page === visit
    void projectClient(base, current).list()
      .then((rows) => { if (current()) projects.set(rows) })
      .catch(() => {}) // Existing items remain reachable by scope key if project discovery fails.
    return true
  }
  function open(target?: Version) {
    if (enter()) void load(false, target)
  }

  effect(() => {
    const base = chat.base(), caps = chat.capabilities()
    const authorized = currentAccount() && base && chat.owner() && !chat.connecting() && caps.includes(LEDGER_FEATURE)
    const lifetime = ++session
    untracked(() => {
      clear()
      pending.set(0)
      alerts.set([])
      revoked.set(false)
      seen.clear()
      api = undefined
      if (chat.panel() === "ledger") chat.panel.set(null)
    })
    if (!authorized) return
    const current = () => session === lifetime && enabled() && chat.base() === base && chat.capabilities() === caps
    api = ledgerService(base, current)
    untracked(() => void load(true))
    const interval = setInterval(() => {
      if (current() && !blocked() && !discard() && !dirty() && !needsRead()) void load(!opened(), undefined, true)
    }, 45000)
    cleanup(() => {
      ++session
      ++serial
      clearInterval(interval)
      clearTimeout(timer)
    })
  })

  function update(fields: Partial<Draft>) {
    if (blocked() || discard()) return
    draft.update((d) => d ? { ...d, ...fields } : null)
    if (!needsRead()) problem.set(null)
  }
  function navigate(change: Step) {
    if (blocked()) return
    guard(() => {
      pick()
      folded.set([])
      change()
    })
  }
  async function commit(original: Item | undefined, fields: Edit, project = "", move = false) {
    if (!api || !opened() || blocked() || needsRead() || discard()) return
    if (!original && project && !activeProjects().some((p) => p.id === project)) return
    if (original && !items().some((i) =>
      keyOf(i.record) === keyOf(original.record) && i.record.updated_at === original.record.updated_at)) {
      fail(new LedgerFailure("conflict"), true)
      return
    }
    const id = ++serial
    const next = visible()[index() + 1]
    resetNotice()
    busy.set(true)
    problem.set(null)
    try {
      const saved = await api.write(original?.record, fields, project)
      if (!opened() || id !== serial) return
      const key = keyOf(saved.record)
      if (!original && items().some((i) => keyOf(i.record) === key)) throw new LedgerFailure("unknown")
      const all = [saved, ...items().filter((i) => keyOf(i.record) !== key)]
      items.set(all)
      now.set(Date.now())
      pending.set(all.filter((i) => tabOf(i.record) === "pending").length)
      alerts.update((old) => old.filter((a) => keyOf(a) !== key))
      if (move && saved.synced && original) {
        pick(next)
        notify(fields.status === "done" ? "ledger_done" : "ledger_ignored", saved, original)
      } else {
        reveal(saved)
        if (saved.synced)
          notify(!original || fields.confirm ? "ledger_added" : fields.snooze_at || !Object.keys(fields).length ? "ledger_synced" : "ledger_updated")
      }
    } catch (error) {
      if (id === serial) fail(error, true)
    } finally {
      if (id === serial) busy.set(false)
    }
  }
  function save(complete = false) {
    const d = draft()
    if (!d || blocked()) return
    const fields = changes(d, selected())
    if (typeof fields === "string") {
      problem.set(fields === "title" ? "ledger_title_error" : "ledger_time_error")
      return
    }
    if (complete) fields.status = "done"
    void commit(selected(), fields, d.project, complete)
  }
  function perform(fields: Edit, move = false) {
    const item = selected()
    if (item) guard(() => void commit(item, fields, "", move))
  }
  function dismiss(a: Alert) {
    seen.set(alertKey(a), Date.now())
    alerts.update((items) => items.filter((i) => alertKey(i) !== alertKey(a)))
  }
  async function act(a: Alert, op: "view" | "snooze" | "done") {
    if (!api || blocked() || chat.busy() || !alerts().some((i) => alertKey(i) === alertKey(a))) return
    if (op === "view") {
      guard(() => {
        dismiss(a)
        if (opened()) {
          pick()
          void load(false, a)
        } else open(a)
      })
      return
    }
    if (!opened() && !enter()) return
    if (!opened() || busy() || needsRead() || dirty() || discard()) return
    const id = ++serial
    busy.set(true)
    resetNotice()
    try {
      const saved = await api.write(a, op === "done" ? { status: "done" } : { snooze_at: a.at })
      if (!opened() || serial !== id) return
      dismiss(a)
      busy.set(false)
      if (saved.synced) notify(op === "done" ? "ledger_done" : "ledger_synced")
      await load(false, a)
    } catch (error) {
      if (id === serial) fail(error, true)
    } finally {
      if (id === serial) busy.set(false)
    }
  }
  return {
    enabled, opened, open, leave, pending, alerts, act, dismiss, busy, loading, needsRead,
    problem, notice, undo, draft, selected, dirty, update, save, perform, blocked,
    items, groups, visible, index, name, title, activeProjects, projectKeys, matches,
    discard, cancelDiscard, acceptDiscard, query, scope, tab, sorted, folded,
    edit: (item?: Item) => guard(() => pick(item)),
    changeTab: (value: Tab) => navigate(() => { tab.set(value); query.set("") }),
    filter: (value: string) => navigate(() => scope.set(value)),
    search: (value: string) => navigate(() => query.set(value)),
    clearFilter: () => navigate(() => { scope.set("*"); query.set("") }),
    add: () => guard(() => {
      pick()
      initialProject = activeProjects().some((p) => p.id === scope()) ? scope() : ""
      draft.set(draftOf(undefined, initialProject))
    }),
    refresh: () => {
      const target = selected()?.record
      guard(() => {
        pick()
        resetNotice()
        void load(false, target)
      })
    },
    restore: () => {
      const action = undo()
      if (action) guard(() => void commit(action.saved, { status: action.before.record.status }))
    },
    fold: (name: string) => folded.update((current) =>
      current.includes(name) ? current.filter((k) => k !== name) : [...current, name]),
  }
}
export type Ledger = ReturnType<typeof createLedger>
