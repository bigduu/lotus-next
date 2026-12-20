import { expect, test } from "nsh/test"
import { browserViewportForPane } from "../../src/lib/browserViewport"
import type { BrowserState } from "../../src/services/browser/types"
import { settledBrowserImage } from "./BrowserPresentation"

const page: BrowserState = {
  page_epoch: 29,
  active_tab_id: "local",
  profile_mode: "clean",
  storage_shared: false,
  url: "https://example.test/review",
  title: "Review",
  frame_seq: 4,
  viewport: { width: 480, height: 630 },
  can_go_back: false,
  can_go_forward: false,
}
const first = { seq: 4, width: 480, height: 630, epoch: 29, tab: "local" }
const capture = async (tab = "local") =>
  new Response(new Uint8Array([255, 216, 255, 211, 255, 217]), {
    headers: { "X-Tab-Id": tab, "X-Page-Epoch": "29", "Content-Type": "image/jpeg" },
  })
test("a stable first browser paint accepts a revalidated still without moving the stream cursor", async () => {
  const result = await settledBrowserImage(
    page,
    first,
    () => true,
    capture,
    async () => ({ ...page }),
  )
  expect(result?.type).toBe("image/jpeg")
  expect(result?.size).toBe(6)
  expect(first.seq).toBe(4)
})
test("never overwrite an advancing browser, a different profile, page or viewport", async () => {
  for (const change of [
    { frame_seq: 5 },
    { frame_seq: 3 },
    { page_epoch: 31 },
    { active_tab_id: "another" },
    { native_view_id: "new" },
    { url: "about:blank" },
    { profile_mode: "shared", storage_shared: true },
    { viewport: { width: 630, height: 480 } },
    { device_scale_factor: 2 },
    { pending_dialog: {} },
  ]) {
    const read = async () => ({ ...page, ...change }) as BrowserState
    expect(await settledBrowserImage(page, first, () => true, capture, read)).toBe(null)
  }
})
test("a switch during either read cancels first-paint recovery", async () => {
  let live = true,
    reads = 0
  const dead = async () => {
    live = false
    return capture()
  }
  const current = async () => {
    reads++
    live = false
    return page
  }
  expect(await settledBrowserImage(page, first, () => live, dead, current)).toBe(null)
  expect(reads).toBe(0)
  live = true
  expect(await settledBrowserImage(page, first, () => live, capture, current)).toBe(null)
  expect(reads).toBe(1)
})
test("an unsupported or no-longer-current first paint makes no additional request", async () => {
  let calls = 0
  const read = async () => {
    calls++
    return capture()
  }
  for (const change of [
    { url: "about:blank" },
    { frame_seq: 5 },
    { native_view_id: "bound" },
    { storage_shared: true },
    { active_tab_id: "other" },
  ]) {
    expect(
      await settledBrowserImage(
        { ...page, ...change },
        first,
        () => true,
        read,
        async () => page,
      ),
    ).toBe(null)
  }
  expect(
    await settledBrowserImage(
      page,
      first,
      () => false,
      read,
      async () => page,
    ),
  ).toBe(null)
  expect(calls).toBe(0)
})
test("fit uses the same viewport limits as Lotus with optional device density", () => {
  expect(browserViewportForPane({ width: 440, height: 602 })).toEqual({ width: 440, height: 602 })
  expect(browserViewportForPane({ width: 240, height: 450 }, 3)).toEqual({
    width: 320,
    height: 600,
    device_scale_factor: 2,
  })
  expect(browserViewportForPane({ width: 2400, height: 1600 })).toEqual({ width: 1200, height: 800 })
})

test("reject an incorrectly sized still from the same tab and epoch", async () => {
  for (const [key, value] of [
    ["X-Viewport-Width", "960"],
    ["X-Viewport-Height", "300"],
    ["X-Viewport-Height", ""],
  ]) {
    const frame = await capture()
    frame.headers.set(key, value)
    expect(
      await settledBrowserImage(
        page,
        first,
        () => true,
        async () => frame,
        async () => page,
      ),
    ).toBe(null)
  }
})
