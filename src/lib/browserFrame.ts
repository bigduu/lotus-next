import type { BrowserFrame, BrowserState, BrowserViewport } from "@services/browser/types"

/** Old single-page Bamboo responses omit both tab IDs. New responses must agree. */
export const matchesActiveBrowserPage = (
  candidate: Pick<BrowserState, "page_epoch" | "active_tab_id">,
  state: BrowserState | null,
): boolean => Boolean(
  state && candidate.page_epoch === state.page_epoch &&
  candidate.active_tab_id === state.active_tab_id,
)

/** Fit both axes together so a capped viewport still has the pane's aspect ratio. */
export const browserViewportForPane = (
  pane: Pick<DOMRect, "width" | "height">,
  density?: number,
): BrowserViewport => {
  const maxWidth = density === undefined ? 1200 : 2048
  const maxHeight = density === undefined ? 1000 : 2048
  const scale = Math.min(maxWidth / pane.width, maxHeight / pane.height,
    Math.max(1, 320 / pane.width, 240 / pane.height))
  return {
    width: Math.max(320, Math.round(pane.width * scale)),
    height: Math.max(240, Math.round(pane.height * scale)),
    ...(density === undefined ? {} : { device_scale_factor: Math.min(2, Math.max(1, density)) }),
  }
}

/** Coordinates inside an object-contained frame, in the browser's CSS pixels. */
export const pointInBrowserFrame = (
  clientX: number,
  clientY: number,
  imageRect: Pick<DOMRect, "left" | "top" | "width" | "height">,
  frame: BrowserFrame,
): { x: number; y: number } | null => {
  const scale = Math.min(
    imageRect.width / frame.viewport.width,
    imageRect.height / frame.viewport.height,
  )
  if (!Number.isFinite(scale) || scale <= 0) return null
  const drawnWidth = frame.viewport.width * scale
  const drawnHeight = frame.viewport.height * scale
  const left = imageRect.left + (imageRect.width - drawnWidth) / 2
  const top = imageRect.top + (imageRect.height - drawnHeight) / 2
  const x = (clientX - left) / scale
  const y = (clientY - top) / scale
  if (x < 0 || y < 0 || x >= frame.viewport.width || y >= frame.viewport.height) return null
  return { x: Math.floor(x), y: Math.floor(y) }
}
