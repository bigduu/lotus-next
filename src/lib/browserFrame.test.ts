import { expect, it } from "vitest"
import { browserViewportForPane, pointInBrowserFrame } from "./browserFrame"

const frame = {
  blob: new Blob(),
  frame_seq: 1,
  page_epoch: 1,
  viewport: { width: 800, height: 600 },
}

it("maps clicks through the letterboxed screenshot and ignores its margins", () => {
  const imageRect = { left: 10, top: 20, width: 400, height: 400 }
  expect(pointInBrowserFrame(110, 120, imageRect, frame)).toEqual({ x: 200, y: 100 })
  expect(pointInBrowserFrame(110, 40, imageRect, frame)).toBeNull()
  expect(pointInBrowserFrame(411, 120, imageRect, frame)).toBeNull()
})

it("fits large and small panes proportionally and keeps legacy requests compatible", () => {
  expect(browserViewportForPane({ width: 1100, height: 1300 }, 2)).toEqual({
    width: 1100, height: 1300, device_scale_factor: 2,
  })
  expect(browserViewportForPane({ width: 3000, height: 1500 }, 3)).toEqual({
    width: 2048, height: 1024, device_scale_factor: 2,
  })
  expect(browserViewportForPane({ width: 240, height: 600 }, 1.25)).toEqual({
    width: 320, height: 800, device_scale_factor: 1.25,
  })
  expect(browserViewportForPane({ width: 1100, height: 1300 })).toStrictEqual({ width: 846, height: 1000 })
})
