import { isLocalTextChatId } from "./LocalChat"
import { cleanup, signal, Storage } from "nsh"
import type { InspectorTab } from "./conversation"

const available: InspectorTab[] = [
  "details",
  "files",
  "actors",
  "side",
  "browser",
  "workflows",
  "review",
  "work",
  "tasks",
]
interface State {
  tabs: InspectorTab[]
  active: InspectorTab
  expanded: boolean
  open: boolean
}
const initial = (): State => ({ tabs: ["details"], active: "details", expanded: false, open: false })
const allowed = (item: unknown): item is InspectorTab => available.some((id) => id === item)
export function parseDock(data: string | null): State {
  try {
    const saved = JSON.parse(data ?? "null")
    if (
      !saved ||
      !Array.isArray(saved.tabs) ||
      !saved.tabs.length ||
      saved.tabs.length > available.length ||
      !saved.tabs.every(allowed) ||
      new Set(saved.tabs).size !== saved.tabs.length ||
      !saved.tabs.includes(saved.active)
    )
      return initial()
    return { tabs: saved.tabs, active: saved.active, expanded: saved.expanded === true, open: saved.open === true }
  } catch {
    return initial()
  }
}
export function clampWidth(value: number, min: number, max: number) {
  return Math.max(0, Math.min(max, Math.max(min, Math.round(value))))
}
export function panelPreferences() {
  const left = signal(289),
    right = signal(0),
    collapsed = signal(false)
  let touched = false
  const key = "lotus.layout.v1"
  void Storage.getItem(key)
    .then((raw) => {
      if (!raw || touched) return
      const value = JSON.parse(raw)
      if (Number.isSafeInteger(value.left)) left.set(clampWidth(value.left, 208, 560))
      if (Number.isSafeInteger(value.right) && value.right > 0) right.set(clampWidth(value.right, 340, 3200))
      collapsed.set(value.collapsed === true)
    })
    .catch(() => {})
  function commit() {
    touched = true
    void Storage.setItem(key, JSON.stringify({ left: left(), right: right(), collapsed: collapsed() })).catch(() => {})
  }
  return { left, right, collapsed, commit }
}

type Writable<T> = { (): T; set: (value: T) => void }
export function createDock(
  base: () => string,
  sid: () => string,
  tab: Writable<InspectorTab>,
  panel: { (): string | null; set: (value: "session" | null) => void },
  secondary: boolean,
  mayPersist: () => boolean,
  onRestore?: () => void,
) {
  const state = signal<State>(initial())
  let generation = 0
  const cache = new Map<string, State>()
  const key = () => JSON.stringify(["lotus.workbench.v1", secondary, base(), sid()])
  const update = (next: State) => {
    generation++
    state.set(next)
    if (base() && sid()) {
      cache.set(key(), next)
      if (mayPersist()) void Storage.setItem(key(), JSON.stringify(next)).catch(() => {})
    }
  }
  function activate(value: InspectorTab) {
    const old = state()
    update({ ...old, open: true, active: value, tabs: old.tabs.includes(value) ? old.tabs : [...old.tabs, value] })
  }
  function close() {
    update({ ...state(), open: false })
    panel.set(null)
  }
  function restore() {
    const id = key(),
      g = ++generation
    const valid = !!base() && !!sid() && !isLocalTextChatId(sid())
    // Carry an open tool into a session without prior layout; drop its previous contents.
    const keep = valid && panel() === "session" && (tab() === "files" || tab() === "details")
    const fallback = keep ? { tabs: [tab()], active: tab(), expanded: false, open: true } : initial()
    state.set(fallback)
    tab.set(fallback.active)
    if (panel() === "session" && !keep) panel.set(null)
    if (!valid) {
      if (!base()) cache.clear()
      return
    }
    const apply = (next: State) => {
      if (generation !== g || id !== key() || (panel() !== null && panel() !== "session")) return
      state.set(next)
      tab.set(next.active)
      panel.set(next.open ? "session" : null)
      if (next.open && (next.active === "details" || next.active === "tasks")) onRestore?.()
    }
    const cached = cache.get(id)
    if (cached) apply(cached)
    else if (mayPersist())
      void Storage.getItem(id)
        .then((raw) => {
          if (mayPersist() && raw !== null) apply(parseDock(raw))
        })
        .catch(() => {})
  }
  cleanup(() => {
    generation++
  })
  function remove(id: string) {
    const old = state(),
      tabs = old.tabs.filter((t) => t !== id)
    if (!tabs.length) {
      update(initial())
      panel.set(null)
      tab.set("details")
      return
    }
    const active = tabs.includes(old.active) ? old.active : tabs[Math.max(0, old.tabs.indexOf(old.active) - 1)]
    update({ ...old, tabs, active })
    tab.set(active)
    if (old.active !== active && (active === "details" || active === "tasks")) onRestore?.()
  }
  function reorder(ids: string[]) {
    const tabs = state().tabs
    if (
      ids.length === tabs.length &&
      new Set(ids).size === tabs.length &&
      ids.every((id) => allowed(id) && tabs.includes(id))
    )
      update({ ...state(), tabs: ids as InspectorTab[] })
  }
  return {
    state,
    restore,
    activate,
    close,
    remove,
    reorder,
    current: () => state().active,
    toggle: () => update({ ...state(), expanded: !state().expanded }),
  }
}
