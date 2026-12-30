import { cleanup, effect, signal, untracked, type ScrollEvent, type ScrollRef, type ViewRef } from "nsh"
import type { Conversation } from "./conversation"
import type { TranscriptRow } from "./messageProjection"
import { text as localized, localize as l } from "./preferences"

export function rowKey(row: TranscriptRow) {
  return JSON.stringify([row.historyIndex ?? "live", row.id])
}

type Geometry = { y: number; content: number; viewport: number }
type RowBounds = { top: number; height: number }
type ReadingPosition = { row: string; offset: number; lifetime?: string; index: number; liveId?: string }
type Destination = { session: string; message: string }
const positions = new WeakMap<Conversation, Map<string, ReadingPosition>>()

// Only a live row can acquire an absolute index. A known occurrence must
// never move to a different message just because the server reused an ID.
export function committedPosition(mark: ReadingPosition, lifetime: string | undefined, rows: TranscriptRow[], ids?: string[]) {
  const id = mark.liveId
  if (!id || !mark.lifetime || mark.lifetime !== lifetime) return mark
  if (ids && ids.indexOf(id) !== ids.lastIndexOf(id)) return mark
  let candidate: TranscriptRow | undefined
  for (const row of rows) {
    if (row.id !== id) continue
    if (candidate || row.role !== "assistant") return mark
    candidate = row
  }
  if (candidate?.historyIndex === undefined || candidate.historyIndex < mark.index) return mark
  return { row: rowKey(candidate), offset: mark.offset, lifetime, index: candidate.historyIndex }
}

// AppKit can emit multiple backwards offsets during one Markdown reflow, even
// after the new dimensions have arrived. Don't infer a gesture from those.
export function scrollIntent(previous: Geometry | undefined, next: Geometry, input: boolean, settling: boolean) {
  if (!previous || next.y === previous.y) return "layout"
  const resized = next.content !== previous.content || next.viewport !== previous.viewport
  if (!input && resized) return "layout"

  const end = Math.max(0, next.content - next.viewport)
  // During a reflow only a step away from the actual end is evidence of
  // scrolling. AppKit can report an offset past the new limit and rebound
  // before the next layout. Do not turn that rebound into a reading mark.
  if (!input && settling && (Math.abs(previous.y - end) > 1 || next.y > end + 1)) return "layout"
  if (end - next.y <= 1) return "latest"
  return "reading"
}

function firstVisible(rows: TranscriptRow[], bounds: Map<string, RowBounds>, y: number) {
  // During a scroll, only read the measured bounds. Never measure every row
  // across the native bridge or stringify every message in a long history.
  let low = 0,
    high = rows.length
  while (low < high) {
    const mid = (low + high) >>> 1
    const rect = bounds.get(rowKey(rows[mid]))
    if (!rect) return
    if (rect.top + rect.height <= y) low = mid + 1
    else high = mid
  }
  // Below the final row (e.g. the supervisor inbox) keep its relative offset.
  return rows[Math.min(low, rows.length - 1)]
}

export function createTranscriptScroll(c: Conversation) {
  const following = signal(true)
  const paging = signal(false)
  const anchors = new Map<string, ViewRef>()
  const bounds = new Map<string, RowBounds>()
  const saved = positions.get(c) ?? new Map<string, ReadingPosition>()
  positions.set(c, saved)
  const session = () => JSON.stringify([c.base(), c.selected()])
  const lifetime = () => c.info()?.birth ?? c.info()?.created
  let scroll: ScrollRef | undefined
  let previous: Geometry | undefined
  let reading: ReadingPosition | undefined
  let pending: ReadingPosition | undefined
  let frame: number | undefined,
    settling: number | undefined,
    inputFrame: number | undefined
  let interacting = false
  let visit = 0,
    revision = 0,
    current = ""

  // Keys and discrete wheel steps do not always start a drag. A key that
  // cannot move any further must not turn a later reflow into user input.
  function noteInput() {
    if (inputFrame !== undefined) cancelAnimationFrame(inputFrame)
    inputFrame = requestAnimationFrame(() => {
      inputFrame = undefined
    })
  }
  function cancelFrames() {
    if (frame !== undefined) cancelAnimationFrame(frame)
    if (settling !== undefined) cancelAnimationFrame(settling)
    if (inputFrame !== undefined) cancelAnimationFrame(inputFrame)
    frame = settling = inputFrame = undefined
  }
  function align() {
    if (frame !== undefined || interacting || (!following() && !reading)) return
    frame = requestAnimationFrame(() => {
      frame = undefined
      if (interacting || !scroll) return
      if (following()) scroll.scrollToEnd({ animated: false })
      else {
        if (!reading) return
        const rect = bounds.get(reading.row)
        if (!rect) return
        const y = Math.max(0, rect.top + reading.offset)
        if (previous && Math.abs(previous.y - y) < 0.5) return
        scroll.scrollTo({ y, animated: false })
      }
      if (settling !== undefined) cancelAnimationFrame(settling)
      settling = requestAnimationFrame(() => {
        settling = undefined
      })
    })
  }
  function position(row: TranscriptRow, offset: number): ReadingPosition {
    const window = c.lines().window
    return {
      row: rowKey(row),
      offset,
      lifetime: lifetime(),
      index: row.historyIndex ?? (window ? window.start + window.ids.length : 0),
      liveId: row.historyIndex === undefined ? row.id : undefined,
    }
  }
  const committed = (mark: ReadingPosition) => committedPosition(mark, lifetime(), c.rows(), c.lines().window?.ids)
  function measure(key: string, rect: RowBounds, row: TranscriptRow) {
    const old = bounds.get(key)
    bounds.set(key, rect)
    if (reading?.liveId === row.id && row.historyIndex !== undefined) {
      const resolved = committed(reading)
      if (resolved !== reading) pin(resolved)
    }
    if (reading?.row === key && old?.top !== rect.top) align()
  }
  function pin(mark: ReadingPosition) {
    following.set(false)
    reading = mark
    saved.delete(current)
    saved.set(current, mark)
    if (saved.size > 96) saved.delete(saved.keys().next().value!)
  }
  function remember() {
    const y = previous?.y ?? 0
    const row = firstVisible(c.rows(), bounds, y)
    if (!row) {
      // Do not pull a reader back while a new batch of rows is still measuring.
      following.set(false)
      reading = undefined
      return
    }
    pin(position(row, y - bounds.get(rowKey(row))!.top))
  }
  function interrupt() {
    revision++
    pending = undefined
    if (c.searchJump?.()) c.searchJump.set(null)
    cancelFrames()
  }
  function latest() {
    interrupt()
    saved.delete(current)
    reading = undefined
    following.set(true)
    align()
  }
  function onScroll(e: ScrollEvent) {
    const next = { y: e.offset.y, content: e.contentSize.height, viewport: e.size.height }
    const manual = interacting || inputFrame !== undefined
    const intent = scrollIntent(previous, next, manual, frame !== undefined || settling !== undefined)
    previous = next
    // Rows can be interactive before metadata arrives. AppKit also delivers
    // the last offset after drag-end, without an active gesture flag.
    if (intent === "layout" || !c.rows().length) return
    if (intent === "latest") {
      if (!following()) latest()
    } else {
      interrupt()
      remember()
    }
  }
  function endGesture() {
    if (!interacting) return
    interacting = false
    if (following()) align()
  }

  // Paging is single-flight. A switch invalidates the lock as well as the
  // result. Choosing a different reading position invalidates only the result.
  async function older() {
    if (paging() || !c.loadOlder || !c.lines().window?.before) return
    const epoch = visit,
      token = revision,
      wasFollowing = following()
    remember()
    paging.set(true)
    try {
      await c.loadOlder()
      if (visit === epoch && revision === token) align()
    } catch {
      if (visit === epoch && revision === token) {
        c.notice.set(localized("load_earlier_messages_failed"))
        if (wasFollowing) latest()
      }
    } finally {
      if (visit === epoch) paging.set(false)
    }
  }
  async function locate(target: ReadingPosition | Destination) {
    const epoch = visit,
      token = revision
    const mark = "row" in target ? target : undefined
    const search = "message" in target ? target : undefined
    const active = () =>
      visit === epoch &&
      token === revision &&
      (mark ? !c.searchJump?.() && lifetime() === mark.lifetime : c.searchJump?.() === search)
    const match = () => c.rows().find((row) => row.id === search?.message)
    // An absolute occurrence identifies the one page to recover. A reader
    // near the end needn't fetch all the pages visited earlier in the session.
    const needsEarlier = () => (mark ? (c.lines().window?.start ?? 0) > mark.index : !match())
    const seen = new Set<string>()
    const wasFollowing = following()
    paging.set(true)
    following.set(false)
    let found = false
    try {
      while (active() && needsEarlier()) {
        const before = c.lines().window?.before
        if (!before || seen.has(before) || !c.loadOlder) break
        seen.add(before)
        await c.loadOlder()
      }
      if (!active()) return
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
      if (!active()) return
      const row = search && match()
      const resolved = mark && committed(mark)
      const key = resolved?.row ?? (row && rowKey(row))
      if (!key) {
        c.notice.set(missingMessage())
        return
      }
      const rect = (await anchors.get(key)?.measure())?.bounds
      if (!active()) return
      if (!rect) throw Error("Missing message bounds")
      pin(resolved ?? position(row!, Math.min(0, (rect.size.height - (previous?.viewport ?? 0)) / 2)))
      bounds.set(key, { top: rect.origin.y, height: rect.size.height })
      found = true
      align()
    } catch {
      if (active()) c.notice.set(search ? searchFailed() : restoreFailed())
    } finally {
      if (active() && search) c.searchJump.set(null)
      if (visit === epoch && revision === token && !found && !c.searchJump?.()) {
        if (wasFollowing || !reading) latest()
        else align()
      }
      if (visit === epoch) paging.set(false)
    }
  }
  effect(() => {
    const id = session()
    if (!c.loading() && id === current) {
      // The rows may have become readable before the parallel actor lookup
      // finished. Bind that gesture to this visit once its identity is known.
      if (reading && !reading.lifetime) reading.lifetime = lifetime()
      return
    }
    current = id
    visit++
    cancelFrames()
    interacting = false
    previous = reading = undefined
    pending = saved.get(id)
    paging.set(false)
    following.set(!pending)
    untracked(align)
  })
  effect(() => {
    const destination = c.searchJump?.()
    if (c.loading() || paging()) return
    const target = destination?.session === c.selected() ? destination : pending
    pending = undefined
    if (target) untracked(() => void locate(target))
  })
  cleanup(() => {
    visit++
    cancelFrames()
  })
  return {
    align,
    following,
    latest,
    paging,
    older,
    onScroll,
    endGesture,
    noteInput,
    measure,
    bind(ref: ScrollRef) {
      scroll = ref
    },
    register(key: string, ref: ViewRef) {
      anchors.set(key, ref)
    },
    forget(key: string) {
      anchors.delete(key)
      bounds.delete(key)
    },
    beginGesture() {
      interacting = true
    },
  }
}

const restoreFailed = () =>
  l(
    "无法恢复上次阅读位置，请重新加载历史",
    "Couldn’t restore your reading position. Reload the history.",
    "無法還原上次閱讀位置，請重新載入記錄。",
    "前回の閲覧位置を復元できません。履歴を再読み込みしてください。",
    "Impossible de rétablir votre position de lecture. Rechargez l’historique.",
    "आपकी पिछली पढ़ने की जगह नहीं मिली। इतिहास फिर से लोड करें।",
  )
const missingMessage = () =>
  l(
    "未找到对应的历史消息，请刷新搜索结果",
    "Message not found. Refresh the search results.",
    "找不到對應訊息，請重新整理搜尋結果。",
    "該当するメッセージが見つかりません。検索結果を更新してください。",
    "Message introuvable. Actualisez les résultats de recherche.",
    "संदेश नहीं मिला। खोज नतीजे रीफ़्रेश करें।",
  )
const searchFailed = () =>
  l(
    "无法定位历史消息，请重新搜索",
    "Couldn’t locate the message. Search again.",
    "無法找到歷史訊息，請重新搜尋。",
    "メッセージを特定できません。再検索してください。",
    "Impossible de retrouver le message. Relancez la recherche.",
    "संदेश नहीं मिल सका। फिर से खोजें।",
  )
