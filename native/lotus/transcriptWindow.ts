import { batch, cleanup, effect, screenReaderEnabled, signal } from "nsh"
import type { TranscriptRow } from "./messageProjection"

export function isPlainReply(row: TranscriptRow) {
  if (row.role !== "assistant" || !row.content || row.historyIndex === undefined || row.images?.length ||
      row.tools?.length || row.reasoning || row.reasoningRef || row.runtimeNotice) return false
  // A linked reply may own a modal. Keep it, images, diagrams and model-generated controls alive.
  return !/(lotus-|mermaid|!\[|\]\s*(?:\(|:)|:\/{2}|mailto:)/i.test(row.content)
}

type Body = { height: number; hidden: boolean }

export function transcriptWindow(
  rows: () => TranscriptRow[],
  key: (row: TranscriptRow) => string,
  bounds: Map<string, { top: number; height: number }>,
  at: (rows: TranscriptRow[], y: number) => number | undefined,
) {
  const cells = new Map<string, (value: number) => void>()
  let visible = new Set<string>()
  let frame: number | undefined
  let y = 0, height = 0, painted = 0
  let moved = false, full = false

  function register(id: string) {
    const state = signal<Body | null>(null)
    let resume: number | undefined
    function setHeight(height: number) {
      if (height) {
        if (resume !== undefined) cancelAnimationFrame(resume)
        state.set({ height, hidden: true })
        return
      }
      const old = state()
      if (!old?.hidden) return
      // Reserve the old height until the nested code blocks have measured themselves.
      state.set({ height: old.height, hidden: false })
      resume = requestAnimationFrame(() => {
        resume = requestAnimationFrame(() => {
          resume = undefined
          state.set(null)
        })
      })
    }
    cells.set(id, setHeight)
    visible.add(id)
    const pin = () => {
      if (cells.get(id) !== setHeight) return
      cells.delete(id)
      visible.delete(id)
      state.set(null)
    }
    cleanup(() => {
      if (resume !== undefined) cancelAnimationFrame(resume)
      if (cells.get(id) === setHeight) {
        cells.delete(id)
        visible.delete(id)
      }
    })
    return { state, pin }
  }

  function refresh() {
    frame = undefined
    if (!height) return
    // Reflow in the middle of PageDown can cancel AppKit's remaining animation.
    // Wait for a quiet frame unless a jump is about to cross the overscan.
    if (moved && Math.abs(y - painted) < 2 * height) {
      moved = false
      schedule()
      return
    }
    moved = false
    painted = y
    const items = rows()
    if (full || items.length <= 100) {
      if (visible.size !== cells.size) {
        visible = new Set(cells.keys())
        batch(() => { for (const show of cells.values()) show(0) })
      }
      return
    }
    const start = at(items, Math.max(0, y - 3 * height))
    const end = at(items, y + 4 * height)
    if (start === undefined || end === undefined) return
    const next = new Set<string>()
    function keep(i: number) {
      const id = key(items[i])
      if (cells.has(id)) next.add(id)
    }
    for (let i = start; i <= end; i++) keep(i)
    // Keep both ends available for direct Home and End jumps.
    for (let i = 0; i < 6; i++) {
      keep(i)
      keep(items.length - i - 1)
    }
    batch(() => {
      for (const id of visible) {
        if (next.has(id)) continue
        const rect = bounds.get(id)
        // Retire one screen past the mount boundary to avoid oscillating
        // between rounded native heights when a row sits on that boundary.
        if (!rect?.height || (rect.top + rect.height > y - 4 * height && rect.top < y + 5 * height)) {
          next.add(id)
        } else cells.get(id)?.(rect.height)
      }
      for (const id of next) if (!visible.has(id)) cells.get(id)?.(0)
      visible = next
    })
  }
  function schedule() {
    if (frame === undefined) frame = requestAnimationFrame(refresh)
  }
  function viewport(offset: number, size: number) {
    if (y !== offset) moved = true
    y = offset
    height = size
    schedule()
  }
  effect(() => {
    full = screenReaderEnabled()
    schedule()
  })
  cleanup(() => {
    if (frame !== undefined) cancelAnimationFrame(frame)
  })
  return { register, schedule, viewport }
}
