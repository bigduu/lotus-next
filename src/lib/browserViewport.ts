import type { BrowserViewport } from "../services/browser/types"

/** Fit both axes together so a capped viewport still has the pane's aspect ratio. */
export const browserViewportForPane = (
  pane: Pick<BrowserViewport, "width" | "height">,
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
