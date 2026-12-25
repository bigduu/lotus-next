import { createEffect, createMemo, createSignal, onSettled } from "solid-js"
import { ledgerApi, type Item, type Alert, type Edit } from "@services/ledger"
import { isApiError } from "@services/api/errors"
import { createUiText } from "../shell/uiText"
import { bucket, changes, draftOf, keyOf, priorities, tabOf, type Draft, type Tab } from "./model"

export function createLedger(
  props: {
    open: boolean
    onOpen: () => void
    onPending: (count: number) => void
    sessionTitle: (id: string) => string | undefined
  },
  compact: () => boolean,
) {
  const text = createUiText()
  const [items, setItems] = createSignal<Item[]>([])
  const [selected, setSelected] = createSignal<Item | undefined>(undefined)
  const [draft, setDraft] = createSignal<Draft | null>(null)
  const [tab, setTab] = createSignal<Tab>("pending")
  const [scope, setScope] = createSignal("*")
  const [query, setQuery] = createSignal("")
  const [folded, setFolded] = createSignal<string[]>([])
  const [sorted, setSorted] = createSignal(false)
  const [error, setError] = createSignal("")
  const [loading, setLoading] = createSignal(false)
  const [busy, setBusy] = createSignal(false)
  const [now, setNow] = createSignal(Date.now())
  const [alerts, setAlerts] = createSignal<Alert[]>([])
  const [message, setMessage] = createSignal<{ label: string; undo?: () => void; next?: Item } | null>(null)
  const [discard, setDiscard] = createSignal(false)
  const dirty = () =>
    !!draft() &&
    JSON.stringify(draft()) !== JSON.stringify(draftOf(selected(), selected() ? "" : scope() === "*" ? "" : scope()))
  const inScope = (item: Item) => scope() === "*" || scope() === (item.record.project_key ?? "")
  const matches = (item: Item) => {
    const r = item.record
    return (
      inScope(item) &&
      [r.title, item.body, r.source?.excerpt, r.source?.session_id && props.sessionTitle(r.source.session_id)].some((s) =>
        s?.toLowerCase().includes(query().toLowerCase().trim()),
      )
    )
  }
  const groups = createMemo(() => {
    const active = tab() === "active"
    const grouped = new Map<string, Item[]>()
    if (active) for (const name of ["overdue", "today", "upcoming", "undated"]) grouped.set(name, [])
    for (const item of items()) {
      if (tabOf(item.record) !== tab() || !matches(item)) continue
      const name = active ? bucket(item.record, now()) : (item.record.project_key ?? "")
      if (!grouped.has(name)) grouped.set(name, [])
      grouped.get(name)!.push(item)
    }
    return [...grouped]
      .filter(([, list]) => list.length)
      .map(([name, list]) => ({
        name,
        list: list.sort(
          (a, b) =>
            (sorted() && priorities.indexOf(b.record.priority) - priorities.indexOf(a.record.priority)) ||
            (active ? Date.parse(a.record.time?.due_at ?? "") - Date.parse(b.record.time?.due_at ?? "") : 0) ||
            Date.parse(b.record.updated_at) - Date.parse(a.record.updated_at),
        ),
      }))
  })
  const ordered = () => groups().flatMap((g) => (folded().includes(g.name) ? [] : g.list))
  const index = () => (selected() ? ordered().findIndex((x) => keyOf(x.record) === keyOf(selected()!.record)) : -1)
  function pick(item?: Item) {
    setSelected(item)
    setDraft(item ? draftOf(item) : null)
    setError("")
  }
  function first() {
    // Solid batches writes. Resolve the selection against the new tab and
    // items, including when the last row just moved to a different tab.
    queueMicrotask(() => {
      if (!disposed) pick(compact() ? undefined : ordered()[0])
    })
  }
  function reveal(item: Item) {
    if (!inScope(item)) setScope("*")
    if (!matches(item)) setQuery("")
    setFolded([])
    setMessage(null)
    setTab(tabOf(item.record))
    pick(item)
    requestAnimationFrame(() => document.querySelector(".ledger .chosen")?.scrollIntoView({ block: "nearest" }))
  }
  let pending: () => void
  function guard(action: () => void) {
    if (busy()) return
    if (!dirty()) {
      action()
      return
    }
    pending = action
    setDiscard(true)
  }
  function navigate(action: () => void) {
    guard(() => {
      action()
      setFolded([])
      first()
    })
  }

  let version = 0,
    disposed = false,
    timer: number | undefined
  const seen = new Map<string, number>()
  const alertKey = (a: Alert) => keyOf(a) + a.at
  function dismiss(a: Alert) {
    seen.set(alertKey(a), Date.now())
    setAlerts((prev) => prev.filter((v) => alertKey(v) !== alertKey(a)))
  }
  async function load(summary = false, target?: Alert, quiet = false) {
    if (disposed) return
    if (quiet && dirty()) summary = true
    const v = ++version
    setLoading(!summary && !quiet)
    try {
      const snap = await ledgerApi.list(summary)
      if (disposed || v !== version) return
      props.onPending(snap.pending)
      setNow(Date.now())
      for (const [key, t] of seen) if (Date.now() - t > 180000) seen.delete(key)
      setAlerts(snap.alerts.filter((a) => !seen.has(alertKey(a))))
      if (summary) return
      setItems(snap.items)
      if (target) {
        const item = snap.items.find((x) => keyOf(x.record) === keyOf(target))
        if (item) reveal(item)
        else first()
      } else if (!dirty() && (!draft() || selected())) {
        const current = selected()
        const match = current && snap.items.find((x) => keyOf(x.record) === keyOf(current.record))
        if (match && tabOf(match.record) === tab() && matches(match)) pick(match)
        else if (!quiet || current) first()
      }
    } catch {
      if (!disposed && v === version && !summary) setError(text("ledger_error"))
    } finally {
      if (!disposed && v === version) setLoading(false)
    }
  }
  createEffect(
    () => props.open,
    (open) => {
      if (!busy()) void load(!open)
    },
  )
  onSettled(() => {
    const refresh = () => {
      if (!document.hidden && !loading() && !busy()) void load(!props.open, undefined, true)
    }
    const interval = window.setInterval(refresh, 45000)
    document.addEventListener("visibilitychange", refresh)
    return () => {
      disposed = true
      window.clearInterval(interval)
      window.clearTimeout(timer)
      document.removeEventListener("visibilitychange", refresh)
    }
  })

  function notify(label: string, undo?: () => void, next?: Item) {
    window.clearTimeout(timer)
    setMessage({ label, undo, next })
    timer = window.setTimeout(() => setMessage(null), 6500)
  }
  async function commit(original: Item | undefined, fields: Edit, project = "", move = false) {
    if (busy()) return
    ++version
    setLoading(false)
    setBusy(true)
    setError("")
    setMessage(null)
    const order = ordered(),
      next = order[order.findIndex((i) => original && keyOf(i.record) === keyOf(original.record)) + 1]
    try {
      const saved = original ? await ledgerApi.patch(original.record, fields) : await ledgerApi.create(project, fields)
      if (disposed) return
      const all = [saved, ...items().filter((i) => keyOf(i.record) !== keyOf(saved.record))]
      setItems(all)
      setNow(Date.now())
      props.onPending(all.filter((item) => tabOf(item.record) === "pending").length)
      setAlerts((prev) => prev.filter((a) => keyOf(a) !== keyOf(saved.record)))
      if (move && saved.synced) {
        if (selected() && original && keyOf(selected()!.record) === keyOf(original.record)) {
          if (next && !compact()) pick(next)
          else first()
        }
        notify(text(fields.status === "done" ? "ledger_done" : "ledger_ignored"), () =>
          guard(() => {
            void commit(saved, { status: original!.record.status })
          }),
        )
      } else {
        reveal(saved)
        if (saved.synced)
          notify(text(fields.confirm ? "ledger_added" : "ledger_updated"), undefined, fields.confirm ? next : undefined)
      }
    } catch (e) {
      if (!disposed) setError(text(isApiError(e) && e.status === 409 ? "ledger_conflict" : "ledger_error"))
    } finally {
      if (!disposed) setBusy(false)
    }
  }
  function save(complete = false) {
    const d = draft()
    if (!d) return
    const fields = changes(d, selected())
    if (typeof fields === "string") {
      setError(text(fields === "title" ? "ledger_title_error" : "ledger_time_error"))
      return
    }
    if (complete) fields.status = "done"
    void commit(selected(), fields, d.project, complete)
  }
  function action(a: Alert, op: "view" | "snooze" | "done") {
    guard(() => {
      pick()
      props.onOpen()
      // Keep the editor locked until the target has been reloaded. Otherwise a
      // delayed response could replace a draft started after the action.
      setBusy(true)
      ++version
      void (async () => {
        try {
          if (op === "view") {
            dismiss(a)
            await load(false, a)
            return
          }
          const updated = await ledgerApi.patch(a, op === "done" ? { status: "done" } : { snooze_at: a.at })
          dismiss(a)
          await load(false, a)
          if (!disposed && updated.synced) notify(text(op === "done" ? "ledger_done" : "ledger_synced"))
        } catch (e) {
          await load(false, a)
          if (!disposed) setError(text(isApiError(e) && e.status === 409 ? "ledger_conflict" : "ledger_error"))
        } finally {
          if (!disposed) setBusy(false)
        }
      })()
    })
  }
  return {
    items,
    selected,
    draft,
    tab,
    scope,
    query,
    folded,
    sorted,
    error,
    loading,
    busy,
    now,
    alerts,
    message,
    discard,
    setError,
    dirty,
    inScope,
    groups,
    ordered,
    index,
    guard,
    pick,
    reveal,
    save,
    commit,
    action,
    dismiss,
    update: (fields: Partial<Draft>) => {
      setDraft((old) => (old ? { ...old, ...fields } : null))
      setError("")
    },
    closeDiscard: () => setDiscard(false),
    acceptDiscard: () => {
      setDiscard(false)
      pick(selected())
      pending()
    },
    refresh: () =>
      guard(() => {
        pick()
        void load()
      }),
    add: (activeProjects: string[]) =>
      guard(() => {
        pick()
        const project = activeProjects.includes(scope()) ? scope() : ""
        if (!project && scope()) setScope("*")
        setDraft(draftOf(undefined, project))
      }),
    changeTab: (v: Tab) =>
      navigate(() => {
        setQuery("")
        setTab(v)
      }),
    filter: (v: string) => navigate(() => setScope(v)),
    search: (v: string) => navigate(() => setQuery(v)),
    clear: () =>
      navigate(() => {
        setQuery("")
        setScope("*")
      }),
    toggleSort: () => setSorted((v) => !v),
    fold: (group: string) => setFolded((old) => (old.includes(group) ? old.filter((v) => v !== group) : [...old, group])),
    ignore: (item: Item) =>
      guard(() => {
        void commit(item, { status: "cancelled" }, "", true)
      }),
    finish: (item: Item) =>
      selected() === item
        ? save(true)
        : guard(() => {
            void commit(item, { status: "done" }, "", true)
          }),
  }
}
export type Ledger = ReturnType<typeof createLedger>
