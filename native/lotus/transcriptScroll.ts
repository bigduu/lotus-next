import { cleanup, effect, signal, untracked, type ScrollEvent, type ScrollRef, type ViewRef } from "nsh"
import { sideOccurrence } from "./SideReference"
import { matchesLifetime, type SessionLifetime } from "./BambooSession"
import type { Conversation } from "./conversation"
import type { TranscriptRow } from "./messageProjection"
import { transcriptWindow } from "./transcriptWindow"
import { text as localized, localize as l } from "./preferences"

export function rowKey(row: TranscriptRow) {
  return JSON.stringify([row.historyIndex ?? "live", row.id])
}

type Geometry = { y: number; content: number; viewport: number }
type RowBounds = { top: number; height: number }
type ReadingPosition = { row: string; offset: number; height?: number; lifetime?: SessionLifetime; index: number; context?: number; liveId?: string }
type Destination = NonNullable<ReturnType<Conversation["searchJump"]>>
const positions = new WeakMap<Conversation, Map<string, ReadingPosition>>()

// Only a live row can acquire an absolute index. A known occurrence must
// never move to a different message just because the server reused an ID.
export function committedPosition(mark: ReadingPosition, lifetime: SessionLifetime | undefined, rows: TranscriptRow[], ids?: string[]) {
  const id = mark.liveId
  if (!id || !mark.lifetime || !lifetime || !matchesLifetime(mark.lifetime, lifetime)) return mark
  if (ids && ids.indexOf(id) !== ids.lastIndexOf(id)) return mark
  let candidate: TranscriptRow | undefined
  for (const row of rows) {
    if (row.id !== id) continue
    if (candidate || row.role !== "assistant") return mark
    candidate = row
  }
  if (candidate?.historyIndex === undefined || candidate.historyIndex < mark.index) return mark
  // Keep the original geometry if the reply committed and reflowed while
  // the reader was away.
  return { row: rowKey(candidate), offset: mark.offset, height: mark.height, lifetime, index: candidate.historyIndex }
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
  // A native layout batch can omit an offscreen row. Search the measured
  // rows only, without a bridge call during scrolling.
  if (!bounds.size || !rows.length) return
  if (y <= 0 && bounds.has(rowKey(rows[0]))) return 0
  let low = 0,
    high = rows.length
  let next: number | undefined, last: number | undefined
  while (low < high) {
    const mid = (low + high) >>> 1
    let i = mid, rect = bounds.get(rowKey(rows[i]))
    while (!rect && i > low) rect = bounds.get(rowKey(rows[--i]))
    // Every skipped entry up to mid is unmeasured. Neither half of the
    // search visits this gap again.
    if (!rect || rect.top + rect.height <= y) {
      if (rect) last = i
      low = mid + 1
    } else {
      next = i
      high = i
    }
  }
  // Below the final row (e.g. the supervisor inbox) keep its relative offset.
  return next ?? last
}

// A lazy Each can leave a run of placeholders between two measured rows.
// Only estimate where to expose the target. Never save this as a position.
function placeholderCenter(rows: TranscriptRow[], bounds: Map<string, RowBounds>, index: number, content?: number) {
  if (index < 0 || !bounds.size) return
  let left = index - 1, right = index + 1
  const at = (i: number) => bounds.get(rowKey(rows[i]))
  while (left >= 0 && !at(left)) left--
  while (right < rows.length && !at(right)) right++
  const before = left >= 0 ? at(left) : undefined
  const after = right < rows.length ? at(right) : undefined
  if (!before && !after) return
  const start = before ? before.top + before.height : 0
  const count = right - left - 1
  const end = after?.top ?? content
  const step = end !== undefined ? (end - start) / count : start / (left + 1)
  if (step > 0 && Number.isFinite(step)) return start + (index - left - 0.5) * step
}

// Revalidate against the current projection after each asynchronous read.
// A reading mark names an occurrence. A search by id also needs uniqueness.
function targetIndex(c: Conversation, key: string, search?: Destination, original?: TranscriptRow) {
  const rows = c.rows()
  const i = rows.findIndex(row => search ? row.id === search.message : rowKey(row) === key)
  if (i < 0) return -1
  const row = rows[i], history = c.lines().window
  if (row.historyIndex !== undefined && history?.ids && history.ids[row.historyIndex - history.start] !== row.id) return -1
  if (!search) return i
  if (!original || rowKey(row) !== key || row.role !== original.role || row.created_at !== original.created_at ||
      rows.some((item, j) => i !== j && item.id === row.id)) return -1
  const ids = history?.ids
  const task = search.scheduled
  if (search.fromSide || task) {
    if (!sideOccurrence(row, ids) || (search.fromSide && !search.fromSide.matches(row))) return -1
  } else if (ids && ids.indexOf(row.id) !== ids.lastIndexOf(row.id)) return -1
  if (task) {
    const info = c.info()
    if (row.role !== "user" || row.historyIndex !== task.index || !c.owner() ||
        info?.created !== task.created || info.birth !== task.birth ||
        info.scheduleId !== task.schedule || info.projectId !== task.project) return -1
  }
  return i
}

export function createTranscriptScroll(c: Conversation) {
  const following = signal(true)
  const paging = signal(false)
  const anchors = new Map<string, ViewRef>()
  const bounds = new Map<string, RowBounds>()
  const windowing = transcriptWindow(c.rows, rowKey, bounds, (rows, y) => firstVisible(rows, bounds, y))
  const saved = positions.get(c) ?? new Map<string, ReadingPosition>()
  positions.set(c, saved)
  const session = () => JSON.stringify([c.base(), c.selected()])
  function lifetime(): SessionLifetime | undefined {
    const info = c.info()
    if (info && (info.birth !== undefined || info.created !== undefined))
      return { birth: info.birth, created: info.created }
  }
  let scroll: ScrollRef | undefined
  let previous: Geometry | undefined
  let pendingLayout: Geometry | undefined
  let reading: ReadingPosition | undefined
  let pending: ReadingPosition | undefined
  let frame: number | undefined,
    settling: number | undefined,
    inputFrame: number | undefined
  let interacting = false
  let prependAtEnd: (() => boolean) | undefined
  let approach: { key: string; y: number; acknowledged: boolean; ready: () => void } | undefined
  let visit = 0,
    revision = 0,
    current = ""

  // Keys and discrete wheel steps do not always start a drag. A key that
  // cannot move any further must not turn a later reflow into user input.
  function noteInput() {
    if (approach) interrupt()
    if (inputFrame !== undefined) cancelAnimationFrame(inputFrame)
    inputFrame = requestAnimationFrame(() => {
      inputFrame = undefined
    })
  }
  function cancelFrames() {
    prependAtEnd = undefined
    pendingLayout = undefined
    approach?.ready()
    approach = undefined
    if (frame !== undefined) cancelAnimationFrame(frame)
    if (settling !== undefined) cancelAnimationFrame(settling)
    if (inputFrame !== undefined) cancelAnimationFrame(inputFrame)
    frame = settling = inputFrame = undefined
  }
  // AppKit can lay out either view without sending an offset. Keep both
  // measurements together until alignment or an actual scroll supersedes them.
  function measureLayout(part: "viewport" | "content", height: number) {
    if (previous) pendingLayout = { ...(pendingLayout ?? previous), [part]: height }
  }
  function viewportLayout(height: number) {
    measureLayout("viewport", height)
    align()
  }
  function contentLayout(height: number) {
    measureLayout("content", height)
    // The host reports the new offset later. Park distant Markdown against
    // the new viewport now so the visible tail isn't torn down and rebuilt.
    if (prependAtEnd?.() && following() && !interacting && inputFrame === undefined && !approach) {
      if (previous) windowing.viewport(Math.max(0, height - previous.viewport), previous.viewport)
      scroll?.scrollToEnd({ animated: false })
    }
    align()
  }
  function align() {
    if (frame !== undefined || interacting || approach || (!following() && !reading)) return
    frame = requestAnimationFrame(() => {
      frame = undefined
      prependAtEnd = undefined
      const measured = pendingLayout
      pendingLayout = undefined
      if (interacting || approach || !scroll) return
      if (following()) scroll.scrollToEnd({ animated: false })
      else {
        if (!reading) return
        const rect = bounds.get(reading.row)
        if (!rect) return
        // A narrower window can leave a valid offset beyond the same reply
        // after it reflows. Keep the original offset if it still fits. A mark
        // below the final message belongs to the footer, not to its text.
        const { offset, height } = reading
        const inside = height && offset < height && offset >= rect.height
          ? Math.floor(rect.height * (offset / height))
          : offset
        const y = Math.max(0, rect.top + inside)
        if (previous && Math.abs(previous.y - y) < 0.5) {
          // The anchor hasn't moved. The next offset can already be a
          // keyboard jump. Leave pending scrolls and range clamps to the host.
          if (measured && measured.y <= Math.max(0, measured.content - measured.viewport)) {
            if (measured.viewport !== previous.viewport) windowing.viewport(measured.y, measured.viewport)
            previous = measured
          }
          return
        }
        if (previous) windowing.viewport(y, previous.viewport)
        scroll.scrollTo({ y, animated: false })
      }
      if (settling !== undefined) cancelAnimationFrame(settling)
      settling = requestAnimationFrame(() => {
        settling = undefined
      })
    })
  }
  function position(row: TranscriptRow, offset: number, top?: number): ReadingPosition {
    const window = c.lines().window
    // A centered result can sit just inside a page. Recover the actual
    // preceding row that was visible above it, so scrollTo is not clamped.
    const context = offset < 0 && top !== undefined ? firstVisible(c.rows(), bounds, top + offset) : undefined
    return {
      context: context === undefined ? undefined : c.rows()[context]?.historyIndex,
      row: rowKey(row),
      offset,
      height: offset > 0 ? bounds.get(rowKey(row))?.height : undefined,
      lifetime: lifetime(),
      index: row.historyIndex ?? (window ? window.start + window.ids.length : 0),
      liveId: row.historyIndex === undefined ? row.id : undefined,
    }
  }
  const committed = (mark: ReadingPosition) => committedPosition(mark, lifetime(), c.rows(), c.lines().window?.ids)
  function measure(key: string, rect: RowBounds, row: TranscriptRow) {
    const old = bounds.get(key)
    bounds.set(key, rect)
    windowing.schedule()
    if (reading?.liveId === row.id && row.historyIndex !== undefined) {
      const resolved = committed(reading)
      if (resolved !== reading) pin(resolved)
    }
    if (reading?.row === key && (old?.top !== rect.top || (reading.height && old?.height !== rect.height))) align()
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
    const index = firstVisible(c.rows(), bounds, y)
    const row = index === undefined ? undefined : c.rows()[index]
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
    pendingLayout = undefined
    const next = { y: e.offset.y, content: e.contentSize.height, viewport: e.size.height }
    const manual = interacting || inputFrame !== undefined
    const intent = scrollIntent(previous, next, manual, frame !== undefined || settling !== undefined)
    previous = next
    windowing.viewport(next.y, next.viewport)
    // AppKit may deliver offsets from layout of the previous viewport
    // before it acknowledges scrollTo. After that, even unreported motion
    // can be intentional: PageUp can scroll the pane under the mouse while
    // the focused view outside it receives the key.
    if (!manual && approach) {
      const end = Math.max(0, next.content - next.viewport)
      const expected = Math.min(approach.y, end)
      if (Math.abs(next.y - expected) <= 1) {
        approach.acknowledged = true
        return
      }
      if (!approach.acknowledged && next.y > 1 && next.y < end - 1) return
    }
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

  function pageRequest(initial: SessionLifetime | undefined) {
    const epoch = visit, token = revision
    const authorized = c.sidebarView?.(c.selected()).authorized
    const sameSession = () => session() === current && matchesLifetime(initial ?? {}, c.info() ?? {}) && authorized?.() !== false
    function published(start: number) {
      // Returning to latest cancels the reading position or search, but the
      // in-flight page is still prepended. Pin its new end in this commit,
      // before a frame can show the old scroll offset against the new rows.
      if (visit === epoch && revision !== token && following() && (c.lines().window?.start ?? start) < start)
        prependAtEnd = () => !c.loading() && !c.searchJump?.() && sameSession()
    }
    return { epoch, token, sameSession, published }
  }

  // Paging is single-flight. A switch invalidates the lock as well as the
  // result. Choosing a different reading position invalidates only the result.
  async function older() {
    const page = c.lines().window
    if (paging() || !c.loadOlder || !page?.before) return
    const wasFollowing = following()
    const initial = lifetime()
    const { epoch, token, published } = pageRequest(initial)
    const currentPage = () => visit === epoch && (!initial || matchesLifetime(initial, c.info() ?? {}))
    const active = () => currentPage() && revision === token
    async function refreshAnchor(key: string) {
      const ref = anchors.get(key)
      if (!ref) return
      try {
        const rect = (await ref.measure())?.bounds
        if (!rect || !active() || anchors.get(key) !== ref) return
        bounds.set(key, { top: rect.origin.y, height: rect.size.height })
        return rect.origin.y
      } catch {
        // A detached view can reject measurement. The page request is
        // independent and a later layout can still realign its anchor.
        return
      }
    }
    remember()
    paging.set(true)
    try {
      // The button can be pressed before even the first row's layout was
      // delivered. Read only the mounted anchor, never the entire transcript.
      const first = c.rows()[0]
      if (!reading && first) {
        const top = await refreshAnchor(rowKey(first))
        if (!currentPage()) return
        if (active() && top !== undefined) pin(position(first, (previous?.y ?? 0) - top))
      }
      const before = reading && bounds.get(reading.row)
      await c.loadOlder()
      published(page.start)
      if (active() && reading) {
        if (bounds.get(reading.row) === before) await refreshAnchor(reading.row)
        if (active()) align()
      }
    } catch {
      if (active()) {
        c.notice.set(localized("load_earlier_messages_failed"))
        if (wasFollowing) latest()
      }
    } finally {
      if (visit === epoch) paging.set(false)
    }
  }
  function expose(view: ScrollRef, key: string, y: number) {
    return new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 160)
      approach = { key, y, acknowledged: false, ready() { clearTimeout(timer); resolve() } }
      view.scrollTo({ y, animated: false })
    })
  }
  async function locate(target: ReadingPosition | Destination) {
    const mark = "row" in target ? target : undefined
    const search = "message" in target ? target : undefined
    const { epoch, token, sameSession, published } = pageRequest(mark ? mark.lifetime : lifetime())
    const currentRequest = () =>
      visit === epoch &&
      token === revision &&
      (mark ? !c.searchJump?.() : c.searchJump?.() === search)
    const active = () => currentRequest() && sameSession() && (!search?.fromSide || search.fromSide.current())
    const match = () => c.rows().find((row) => row.id === search?.message)
    const absent = () => search?.fromSide ? localized("side_chat_source_unavailable") : missingMessage()
    // A hidden record is already loaded. A known absolute occurrence
    // cannot be recovered by scanning pages before its original index.
    const needsEarlier = (history = c.lines().window) => {
      if (!history?.before) return false
      if (mark) return history.start > Math.min(mark.index, mark.context ?? mark.index)
      if (!search || match() || history.ids?.includes(search.message)) return false
      const index = search.scheduled?.index ?? search.fromSide?.index
      return index === undefined || history.start > index
    }
    async function measureTarget(key: string, row?: TranscriptRow) {
      let index = targetIndex(c, key, search, row)
      if (index < 0) return
      // In a packaged app the ref is registered only when the row reaches
      // the viewport. Re-estimate after layout changes, never request pages
      // to materialize rows whose data we already have.
      for (let attempt = 0; !anchors.has(key) && attempt < 3; attempt++) {
        const center = placeholderCenter(c.rows(), bounds, index, previous?.content)
        if (center === undefined || !scroll) break
        const y = Math.max(0, center - (previous?.viewport ?? 0) / 2)
        await expose(scroll, key, y)
        if (!active()) return
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
        if (!active()) return
        index = targetIndex(c, key, search, row)
        if (index < 0) break
      }
      const ref = index >= 0 ? anchors.get(key) : undefined
      const rect = (await ref?.measure().catch(() => undefined))?.bounds
      return { ref, rect }
    }
    const wasFollowing = following()
    paging.set(true)
    following.set(false)
    let found = false
    try {
      if (active() && needsEarlier()) {
        const start = c.lines().window!.start
        await c.loadOlder?.(edge => active() && needsEarlier(edge))
        published(start)
      }
      if (!active()) return
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
      if (!active()) return
      let resolved = mark && committed(mark)
      const row = search && match()
      let key = resolved?.row ?? (row && rowKey(row))
      if (!key) {
        c.notice.set(absent())
        return
      }
      let measured = await measureTarget(key, row)
      if (!active()) return
      // A live view can disappear while exposed or measured. Only this
      // one transition can change keys. Never reuse its detached geometry.
      if (resolved?.liveId) {
        const savedRow = committed(resolved)
        if (savedRow !== resolved) {
          approach = undefined
          resolved = savedRow
          key = resolved.row
          await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
          if (!active()) return
          measured = await measureTarget(key)
          if (!active()) return
        }
      }
      if (targetIndex(c, key, search, row) < 0 || (mark?.liveId && !resolved?.liveId && committed(mark).row !== key)) {
        c.notice.set(absent())
        return
      }
      if (!measured?.rect || anchors.get(key) !== measured.ref) throw Error("Missing message bounds")
      const { rect } = measured
      approach = undefined
      bounds.set(key, { top: rect.origin.y, height: rect.size.height })
      pin(resolved ?? position(row!, Math.min(0, (rect.size.height - (previous?.viewport ?? 0)) / 2), rect.origin.y))
      found = true
      align()
    } catch {
      if (active()) c.notice.set(search ? searchFailed() : restoreFailed())
    } finally {
      if (visit === epoch && revision === token) approach = undefined
      if (currentRequest() && search) c.searchJump.set(null)
      if (visit === epoch && revision === token && !found && !c.searchJump?.()) {
        if (wasFollowing || !reading || !sameSession()) latest()
        else align()
      }
      if (visit === epoch) paging.set(false)
    }
  }
  effect(() => {
    const id = session(), loading = c.loading()
    const info = !loading && c.info()
    if (!loading && id === current) {
      // The rows may have become readable before the parallel actor lookup
      // finished. Bind that gesture to this visit once its identity is known.
      if (info && reading) {
        if (!reading.lifetime) reading.lifetime = lifetime()
        else if (!matchesLifetime(reading.lifetime, info)) untracked(() => {
          reading = undefined
          saved.delete(current)
          if (!c.searchJump?.()) latest()
        })
      }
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
    viewportLayout,
    contentLayout,
    following,
    latest,
    paging,
    older,
    onScroll,
    endGesture,
    noteInput,
    measure,
    cell: windowing.register,
    bind(ref: ScrollRef) {
      scroll = ref
    },
    register(key: string, ref: ViewRef) {
      anchors.set(key, ref)
      if (approach?.key === key) approach.ready()
    },
    forget(key: string, ref: ViewRef) {
      if (anchors.get(key) !== ref) return
      anchors.delete(key)
      bounds.delete(key)
    },
    beginGesture() {
      if (approach) interrupt()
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
