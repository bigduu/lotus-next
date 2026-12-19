import type { BrowserState } from "../../src/services/browser/types"
import { readBrowserProfileReport } from "../../src/services/browser/profileMode"
import { readPageImage, samePage } from "./BrowserTools"

type ViewedFrame = { seq: number; width: number; height: number; epoch: number; tab: string }

// The host can coalesce a static page's last paint with its initial blank JPEG.
// Correct only the first, still unchanged projection. An independent still has
// no frame cursor and must never move the stream's watermark or write to disk.
export async function settledBrowserImage(
  page: BrowserState,
  first: ViewedFrame,
  active: () => boolean,
  capture: () => Promise<Response>,
  current: () => Promise<BrowserState>,
): Promise<Blob | null> {
  const matches = (s: BrowserState) =>
    samePage(page, s) &&
    !s.pending_dialog &&
    s.url === page.url &&
    s.page_epoch === first.epoch &&
    s.active_tab_id === first.tab &&
    s.viewport?.width === first.width &&
    s.viewport?.height === first.height &&
    s.device_scale_factor === page.device_scale_factor
  if (
    !active() ||
    !first.tab ||
    !/^https?:\/\//i.test(page.url) ||
    page.native_view_id ||
    readBrowserProfileReport(page).kind !== "reported" ||
    !matches(page) ||
    page.frame_seq > first.seq
  )
    return null
  const response = await capture()
  if (!active()) return null
  // Older hosts do not report image dimensions. Verify each reported axis.
  const width = response.headers.get("X-Viewport-Width")
  const height = response.headers.get("X-Viewport-Height")
  if ((width !== null && width !== String(first.width)) || (height !== null && height !== String(first.height)))
    return null
  const { blob } = await readPageImage(page, response)
  if (!active()) return null
  const latest = await current()
  return active() && matches(latest) && latest.frame_seq === first.seq ? blob : null
}
