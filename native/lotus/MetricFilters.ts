import { cleanup, computed, effect, signal, untracked } from "nsh"
import type { MetricData, MetricScope } from "./MetricSource"

type Step<T> = { rows?: T[] | null; stale?: boolean }
type Query = { start: string; end: string; model?: string }

// Each endpoint owns a cancellation token. Changing a model must not restart
// the current day's model ranking or forward list.
function section<T>(
  data: () => MetricData, key: "sessions" | "requests" | "models",
  base: () => T[] | null, day: () => string, model: () => string,
  read: (q: Query, signal: AbortSignal, model?: string) => Promise<T[] | null>,
) {
  const result = signal<Step<T>>({})
  let lastKey = ""
  effect(() => {
    const range = data(), selected = day(), filter = model()
    const scoped = selected && (selected !== range.start || selected !== range.end)
    if (!scoped && !filter) {
      lastKey = ""
      result.set({ rows: base(), stale: range.stale.includes(key) })
      return
    }
    const query = { start: selected || range.start, end: selected || range.end }
    const identity = JSON.stringify([query, filter])
    const previous = lastKey === identity ? untracked(() => result().rows) : null
    lastKey = identity
    if (!previous) result.set({})
    const controller = new AbortController()
    cleanup(() => controller.abort())
    void read(query, controller.signal, filter || undefined).then(rows => {
      if (!controller.signal.aborted) result.set({ rows: rows ?? previous, stale: !rows && !!previous })
    })
  })
  return result
}

export function metricFilters(data: () => MetricData, scope: MetricScope) {
  const day = signal(""), model = signal(""), forward = signal(false)
  const noModel = () => ""
  const sessions = section(data, "sessions", () => data().sessions, day, model, scope.sessions)
  const requests = section(data, "requests", () => data().requests, day, noModel, scope.requests)
  const models = section(data, "models", () => data().models, day, noModel, scope.models)
  const period = computed(() => day() || (data().start === data().end ? data().start : data().start + " – " + data().end))
  const selectDay = (value: string) => {
    if (value && (value < data().start || value > data().end || !data().trend?.some(d => d.date === value))) return
    day.set(day() === value ? "" : value)
  }
  const selectKind = (next: boolean) => {
    if (next) model.set("")
    forward.set(next)
  }
  const selectModel = (value: string) => {
    selectKind(false)
    model.set(value)
  }
  return { day, model, forward, period, sessions, requests, models, selectDay, selectKind, selectModel }
}
export type MetricFilters = ReturnType<typeof metricFilters>

// Keep the exact row when selected. On refresh, follow one known identity
// across reordering. Missing or ambiguous matches end the selection for good.
export function metricSelection<T extends object>(
  rows: () => T[] | null | undefined, matches: (picked: T, candidate: T) => boolean,
) {
  const picked = signal<T | undefined>(undefined)
  const active = computed(() => {
    const item = picked()
    if (!item) return
    const current = rows() ?? []
    if (current.includes(item)) return item
    const found = current.filter(row => matches(item, row))
    if (found.length === 1) return found[0]
  })
  const close = () => picked.set(undefined)
  effect(() => { if (picked() && !active()) close() })
  return { active, close, select: (item: T) => picked.set(item) }
}
