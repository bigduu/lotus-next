import type { JSX } from "@solidjs/web"
import { createEffect, createSignal, For, onSettled, untrack, type Accessor } from "solid-js"
import { elementScroll, measureElement, observeElementOffset, observeElementRect, type VirtualItem } from "@tanstack/virtual-core"
import { cn } from "../../lib/utils"
import { createElementVirtualizer } from "./createElementVirtualizer"

const INITIAL_RECT = { width: 1024, height: 720 }
export const HISTORY_ROW_GAP = 8
const STABLE_LAYOUT_FRAMES = 3

export interface HistoryReadingAnchor {
  key: string
  offset: number
}

type HistoryEntry = { key: string }
export type ScrollToHistoryEntry = (key: string, align?: "start" | "center" | "end") => boolean

export interface VirtualHistoryProps<T extends HistoryEntry> {
  /** Ordered history entries with distinct keys stable across page loads. */
  entries: readonly T[]
  estimateSize: (entry: T) => number
  renderEntry: (entry: Accessor<T>) => JSX.Element
  class?: string
  tabIndex?: number
  contentClass?: string
  before?: JSX.Element
  after?: JSX.Element
  preserveOnPrepend?: boolean
  /** Keep the first visible row stationary when its own content reflows. */
  keepVisibleRowPosition?: boolean
  followingLatest?: boolean
  /** Prepare the initial bottom position offscreen until the content is ready. */
  initialContentReady?: (viewport: HTMLDivElement) => boolean
  initialReadingAnchor?: HistoryReadingAnchor | null
  onReadingAnchor?: (anchor: HistoryReadingAnchor | null) => void
  /** Recover a saved position that no longer exists when opening a transcript. */
  onMissingReadingAnchor?: () => void
  onScrollElement?: (element: HTMLDivElement | null) => void
  registerScrollToEntry?: (scrollToEntry: ScrollToHistoryEntry | null) => void
  registerCaptureBeforePrepend?: (capture: (() => void) | null) => void
  onScroll?: () => void
}

function readingBounds(row: HTMLElement) {
  return (row.querySelector("[data-history-reading-content]") ?? row).getBoundingClientRect()
}

/** Shared viewport for visible history rows, with app-owned message rendering. */
export function VirtualHistory<T extends HistoryEntry>(props: VirtualHistoryProps<T>) {
  const [viewport, setViewport] = createSignal<HTMLDivElement | null>(null)
  const [scrollMargin, setScrollMargin] = createSignal(0)
  const [outsideHistory, setOutsideHistory] = createSignal(0)
  const [prepend, setPrepend] = createSignal<{ entries: readonly T[]; anchors: HistoryReadingAnchor[] } | null>(null)
  const [initialAnchorRestored, setInitialAnchorRestored] = createSignal(false)
  const restoringInitialAnchor = () => !!props.initialReadingAnchor && !initialAnchorRestored()
  const [initialBottom, setInitialBottom] = createSignal<"pending" | "aligning" | "ready">(
    untrack(() => props.initialContentReady && props.followingLatest && !props.initialReadingAnchor ? "pending" : "ready"),
  )
  const preparingInitialHistory = () => (initialBottom() === "aligning" && !!props.initialContentReady && props.followingLatest)
    || (restoringInitialAnchor() && props.entries.length > 0 && !props.followingLatest)
  let scroller!: HTMLDivElement
  let prefix!: HTMLDivElement
  let history!: HTMLDivElement
  let suffix!: HTMLDivElement
  const hasSuffix = "after" in props
  const preserveReading = () => props.preserveOnPrepend && !props.followingLatest
  const endPadding = () => preserveReading() ? outsideHistory() : 0

  const virtualizer = createElementVirtualizer<HTMLDivElement, HTMLDivElement>(() => {
    // A snapshot lets TanStack resolve the previous key through a prepend.
    const entries = props.entries
    const estimate = props.estimateSize
    const element = viewport()
    return {
      count: entries.length,
      getScrollElement: () => element,
      // Seed the first virtual window at the reading destination. A cached
      // visit can render its rows before TanStack binds the scroll element.
      initialOffset: () => {
        const initialAnchor = props.initialReadingAnchor
        const target = initialAnchor ? entries.findIndex((entry) => entry.key === initialAnchor.key) : -1
        if (target < 0 && !props.followingLatest) return 0
        const end = target < 0 ? entries.length : target
        let offset = target >= 0 && initialAnchor ? initialAnchor.offset : 0
        for (let i = 0; i < end; i++) offset += estimate(entries[i]) + HISTORY_ROW_GAP
        return offset
      },
      getItemKey: (index) => entries[index]?.key ?? index,
      estimateSize: (index) => entries[index] ? estimate(entries[index]) : 0,
      scrollMargin: scrollMargin(),
      paddingEnd: endPadding(),
      anchorTo: preserveReading() ? "end" : "start",
      // Keep keyed prepend anchoring but leave bottom pinning to the caller.
      // A stale suffix measurement can make the virtual distance zero even
      // while a detached reader is thousands of pixels from the actual end.
      scrollEndThreshold: preserveReading() ? -1 : undefined,
      gap: HISTORY_ROW_GAP,
      overscan: 6,
      initialRect: INITIAL_RECT,
      scrollToFn: (offset, options, instance) => {
        // Touch scrolling can defer row corrections until scrollend. At the
        // start no row remains above the reader. A skipped write produces no
        // scroll event to clear the accumulated adjustment.
        if (offset === 0 && options.adjustments && instance.scrollElement?.scrollTop === 0 && !untrack(prepend)) {
          instance.scrollAdjustments = 0
          return
        }
        elementScroll(offset, options, instance)
      },
      observeElementOffset: (instance, update) => {
        const element = instance.scrollElement
        const stop = observeElementOffset(instance, update)
        // TanStack writes the initial offset just after subscribing. A
        // clamped write can leave scrollTop unchanged and emit no event.
        // Reconcile after that write, before paint, without losing a valid
        // cached reading position or touching a detached viewport.
        queueMicrotask(() => {
          if (element && instance.scrollElement === element && instance.scrollOffset !== element.scrollTop) {
            update(element.scrollTop, false)
          }
        })
        return stop
      },
      observeElementRect: (instance, update) => observeElementRect(instance, (rect) => {
        update({ width: rect.width || INITIAL_RECT.width, height: rect.height || INITIAL_RECT.height })
      }),
      measureElement: (element, entry, instance) => {
        const size = measureElement(element, entry, instance)
        if (size > 0) return size
        // A mounted transcript hidden behind Settings can report zero.
        const index = instance.indexFromElement(element)
        return instance.itemSizeCache.get(instance.options.getItemKey(index)) ?? instance.options.estimateSize(index)
      },
      // Finish a wheel gesture at the browser's scrollend. During the
      // debounce window, touch devices can defer corrections for rewrapped
      // rows until the shrinking spacer has already clamped us to the end.
      useScrollendEvent: true,
      useAnimationFrameWithResizeObserver: true,
    }
  })

  createEffect(
    () => [props.followingLatest || restoringInitialAnchor(), props.keepVisibleRowPosition] as const,
    ([aligning, keepVisibleRow]) => {
      // While aligning, the bottom follower or initial anchor restorer owns scrollTop.
      if (aligning) {
        virtualizer.instance.shouldAdjustScrollPositionOnItemSizeChange = () => false
        return
      }
      virtualizer.instance.shouldAdjustScrollPositionOnItemSizeChange = keepVisibleRow ? (item, delta, instance) => {
        // The captured reading anchor already accounts for row reflow during a prepend.
        if (untrack(prepend)) return false
        const readingOffset = (instance.scrollOffset ?? 0) + instance.scrollAdjustments
        // The live reply sits below the virtual rows. When it becomes the
        // last saved row, its estimate can end above a reader who is already
        // inside that reply. Its first measurement replaces existing space.
        if (hasSuffix && item.index === instance.options.count - 1 && !instance.itemSizeCache.has(item.key)
          && item.end + delta > readingOffset) return false
        return item.end <= readingOffset
      } : undefined
    },
  )

  const measureRow = (element: HTMLDivElement | null) => {
    virtualizer.measureRow(element)
    const instance = virtualizer.instance
    // Measure a replacement tail before the live suffix disappears, even
    // during a wheel gesture. Otherwise the short estimate can temporarily
    // put a detached reader at the virtual end and trigger end anchoring.
    if (!element || !instance.isScrolling) return
    const index = instance.indexFromElement(element)
    if (!props.followingLatest && (!hasSuffix || index !== instance.options.count - 1)) return
    if (!instance.itemSizeCache.has(instance.options.getItemKey(index))) {
      instance.resizeItem(index, instance.options.measureElement(element, undefined, instance))
    }
  }

  onSettled(() => {
    const reportElement = props.onScrollElement
    const registerScroll = props.registerScrollToEntry
    const registerCapture = props.registerCaptureBeforePrepend
    setViewport(scroller)
    reportElement?.(scroller)
    registerScroll?.((key, align = "center") => {
      const index = props.entries.findIndex((entry) => entry.key === key)
      if (index < 0) return false
      virtualizer.instance.scrollToIndex(index, { align })
      return true
    })
    registerCapture?.(() => {
      const entries = props.entries
      if (!entries.length) return
      // Completing a partial turn can fold or rekey the first visible row.
      const anchors = [...readingAnchors()]
      setPrepend(anchors.length ? { entries, anchors } : null)
    })
    const measureLayout = () => {
      const offset = Math.max(0, Math.round(history.getBoundingClientRect().top -
        scroller.getBoundingClientRect().top + scroller.scrollTop - scroller.clientTop))
      setScrollMargin(offset)
      // Pending messages and live output are below the measured rows. Include
      // their space in end-anchor calculations without enlarging the DOM spacer.
      const trailing = suffix.parentElement!.getBoundingClientRect().bottom - suffix.getBoundingClientRect().top
      setOutsideHistory(offset + Math.max(0, Math.round(trailing)))
    }
    measureLayout()
    const Observer = scroller.ownerDocument.defaultView?.ResizeObserver
    const observer = Observer ? new Observer(measureLayout) : undefined
    observer?.observe(prefix)
    observer?.observe(suffix)
    return () => {
      if (scroller.isConnected && scroller.clientHeight) reportReadingAnchor()
      observer?.disconnect()
      registerScroll?.(null)
      registerCapture?.(null)
      reportElement?.(null)
    }
  })

  createEffect(
    () => [viewport(), initialBottom(), props.entries.length > 0, props.followingLatest, props.initialContentReady] as const,
    ([element, phase, hasHistory, following, contentReady]) => {
      if (phase === "ready") return
      if (!following || !contentReady) {
        setInitialBottom("ready")
        return
      }
      const view = element?.ownerDocument.defaultView
      if (!element || !view || !hasHistory) return
      if (phase === "pending") {
        // A transcript that fits can show its Markdown fallback immediately.
        setInitialBottom(element.scrollHeight > element.clientHeight ? "aligning" : "ready")
        return
      }
      let frame: number
      let previousHeight: number | undefined
      let stableFrames = 0
      const check = () => {
        const bounds = history.getBoundingClientRect()
        const lastRow = history.lastElementChild as HTMLElement | null
        const lastBounds = lastRow?.getBoundingClientRect()
        const atBottom = element.clientHeight > 0 &&
          Math.abs(element.scrollHeight - element.clientHeight - element.scrollTop) <= 2
        const lastRowMeasured = lastRow?.dataset.historyEntryKey === props.entries.at(-1)?.key &&
          lastBounds && (!lastBounds.height || Math.abs(bounds.bottom - lastBounds.bottom) <= 2)
        // Row measurements and the sticky bottom correction can land in
        // different frames. Present them only once both agree.
        if (atBottom && lastRowMeasured && bounds.height === previousHeight && contentReady(element)) {
          stableFrames += 1
          if (stableFrames >= STABLE_LAYOUT_FRAMES) {
            setInitialBottom("ready")
            return
          }
        } else stableFrames = 0
        previousHeight = bounds.height
        frame = view.requestAnimationFrame(check)
      }
      frame = view.requestAnimationFrame(check)
      return () => view.cancelAnimationFrame(frame)
    },
  )

  createEffect(
    () => {
      const entries = props.entries
      const pending = prepend()
      const rebasing = pending && entries !== pending.entries ? pending : null
      return { entries, viewport: viewport(), rebasing, initialAnchor: props.initialReadingAnchor }
    },
    ({ entries, viewport, rebasing, initialAnchor }) => {
      if (!viewport || (!rebasing && (!initialAnchor || !entries.length || initialAnchorRestored()))) return
      const view = viewport.ownerDocument.defaultView
      if (!view) return
      const indexes = new Map(entries.map((entry, index) => [entry.key, index]))
      const anchor = rebasing ? rebasing.anchors.find(({ key }) => indexes.has(key)) : initialAnchor
      const index = anchor && indexes.get(anchor.key)
      if (!anchor || index == null) {
        setInitialAnchorRestored(true)
        if (rebasing) setPrepend(null)
        else props.onMissingReadingAnchor?.()
        return
      }
      const listeners = new AbortController()
      let frame: number
      let attempts = 0
      let stableFrames = 0
      const finish = () => {
        setInitialAnchorRestored(true)
        if (rebasing) setPrepend(null)
        listeners.abort()
        view.cancelAnimationFrame(frame)
      }
      const correct = () => {
        const position = virtualizer.instance.getOffsetForIndex(index, "start")
        if (!position) {
          finish()
          if (!rebasing) props.onMissingReadingAnchor?.()
          return
        }
        const row = history.querySelector<HTMLElement>(`[data-index="${index}"]`)
        if (row?.dataset.historyEntryKey === anchor.key) {
          const top = readingBounds(row).top - viewport.getBoundingClientRect().top - viewport.clientTop
          const delta = top + anchor.offset
          // A fresh virtualizer has estimates for off-screen rows. Reconcile
          // the measured anchor after they mount instead of retaining the
          // absolute target calculated from their estimates.
          const target = Math.max(0, Math.min(viewport.scrollHeight - viewport.clientHeight, viewport.scrollTop + delta))
          if (Math.abs(target - viewport.scrollTop) > 1) {
            viewport.scrollTo({ top: target, behavior: "instant" })
            stableFrames = 0
          } else stableFrames += 1
        } else {
          viewport.scrollTo({ top: position[0] + anchor.offset, behavior: "instant" })
          stableFrames = 0
        }
        attempts += 1
        if (stableFrames >= STABLE_LAYOUT_FRAMES || attempts >= 12) {
          finish()
          if (rebasing) reportReadingAnchor()
          return
        }
        frame = view.requestAnimationFrame(correct)
      }
      // A new reader gesture (including the adjacent jump-to-latest button)
      // takes over immediately.
      const controls = viewport.parentElement ?? viewport
      for (const event of ["wheel", "touchstart", "pointerdown", "keydown"]) {
        controls.addEventListener(event, finish, { capture: true, passive: true, signal: listeners.signal })
      }
      frame = view.requestAnimationFrame(correct)
      return () => {
        listeners.abort()
        view.cancelAnimationFrame(frame)
      }
    },
  )

  function* readingAnchors(): Generator<HistoryReadingAnchor> {
    const top = scroller.getBoundingClientRect().top + scroller.clientTop
    for (const row of history.querySelectorAll<HTMLElement>("[data-history-entry-key]")) {
      const bounds = readingBounds(row)
      const key = row.dataset.historyEntryKey
      if (key && bounds.bottom > top) yield { key, offset: top - bounds.top }
    }
  }

  const reportReadingAnchor = () => {
    const report = props.onReadingAnchor
    if (!report || preparingInitialHistory() || restoringInitialAnchor() || prepend()) return
    if (props.followingLatest || scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop <= 2) {
      report(null)
      return
    }
    const anchor = readingAnchors().next().value
    if (anchor) report(anchor)
  }

  return (
    <div
      ref={(element) => { scroller = element }}
      class={cn("min-h-0 min-w-0 flex-1 overflow-y-auto [overflow-anchor:none] [scrollbar-gutter:stable_both-edges]", props.class)}
      data-history-viewport=""
      tabindex={props.tabIndex}
      aria-busy={preparingInitialHistory() ? "true" : undefined}
      onScroll={() => {
        props.onScroll?.()
        reportReadingAnchor()
      }}
    >
      <div data-message-list-content="" class={cn(props.contentClass ?? "chat-column", "relative flex min-w-0 flex-col py-4")}
        style={{ visibility: preparingInitialHistory() ? "hidden" : undefined }}
      >
        <div ref={(element) => { prefix = element }} class="flex flex-col gap-2 empty:hidden">{props.before}</div>
        <div
          ref={(element) => { history = element }}
          class="relative w-full"
          data-virtual-history=""
          style={{ height: `${Math.max(0, virtualizer.totalSize() - endPadding())}px` }}
        >
          <For each={virtualizer.items()} keyed={(row) => row.key}>{(row) => (
            <HistoryRow row={row} scrollMargin={scrollMargin} measure={measureRow}>
              {props.renderEntry(() => props.entries[row().index])}
            </HistoryRow>
          )}</For>
        </div>
        <div ref={(element) => { suffix = element }}>{props.after}</div>
      </div>
    </div>
  )
}

function HistoryRow(props: {
  row: Accessor<VirtualItem>
  scrollMargin: Accessor<number>
  measure: (element: HTMLDivElement | null) => void
  children: JSX.Element
}) {
  let row!: HTMLDivElement

  createEffect(() => props.row().index, () => props.measure(row))
  onSettled(() => {
    const measure = props.measure
    // DOM removals happen after owner disposal. Let TanStack drop inactive
    // ResizeObserver targets once the old rows are actually disconnected.
    return () => queueMicrotask(() => measure(null))
  })

  return (
    <div
      ref={(element) => { row = element }}
      class="absolute left-0 top-0 w-full"
      data-history-entry-key={props.row().key}
      data-index={props.row().index}
      style={{ transform: `translateY(${props.row().start - props.scrollMargin()}px)` }}
    >
      {props.children}
    </div>
  )
}
