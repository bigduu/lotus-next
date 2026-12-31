import type { Delivery, WorkPosition } from "./SupervisorPreviews"
import type { HistoryWindow, TranscriptRow } from "./messageProjection"

// One admission at a time per owner orders these submissions. If a later
// user ID is already in a pane's history, retain that position on its older
// receipts before dropping the matching preview. Keep no transcript bodies.
export function rememberPositions(
  rows: Delivery[], pane: symbol, owner: string, read: ReadonlyMap<string, WorkPosition>,
) {
  const next = rows.slice()
  let following: WorkPosition | undefined
  for (let i = next.length - 1; i >= 0; i--) {
    const item = next[i]
    if (item.owner !== owner) continue
    const position = read.get(item.id)
    if (position) following = position
    else if (following && item.state === "saved" && !item.seen?.has(pane)) {
      const previous = item.before?.get(pane)
      if (previous?.index !== undefined && following.index !== undefined && previous.index <= following.index) continue
      next[i] = { ...item, before: new Map(item.before).set(pane, following) }
    }
  }
  return next
}

// Interleave only at render time. Search, selection, scrolling, citation,
// export and pagination continue to operate on the untouched Host rows.
export function timeline(
  history: TranscriptRow[], window: HistoryWindow | undefined, visible: Delivery[], pane: symbol,
): (TranscriptRow | Delivery)[] {
  if (!visible.length) return history
  const positions = new Map<string, number>()
  for (const row of visible) {
    const anchor = row.state === "saved" && row.before?.get(pane)
    if (anchor) positions.set(anchor.id, -1)
  }
  if (!positions.size) return [...history, ...visible]
  history.forEach((row, index) => {
    if (row.role === "user" && !row.isError && positions.has(row.id)) positions.set(row.id, index)
  })
  const result: (TranscriptRow | Delivery)[] = []
  let at = 0
  for (const item of visible) {
    let slot = history.length
    const anchor = item.state === "saved" && item.before?.get(pane)
    if (anchor) {
      const index = positions.get(anchor.id) ?? -1
      if (index >= 0 && (anchor.index === undefined || history[index].historyIndex === anchor.index)) slot = index
      else if (window?.before && anchor.index !== undefined && window.start > anchor.index) slot = 0
    }
    while (at < slot) result.push(history[at++])
    result.push(item)
  }
  while (at < history.length) result.push(history[at++])
  return result
}
