import { readFile } from "node:fs/promises"
import { expect, test, type Locator, type Page } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"
import { openProcessActivities } from "./support/processActivity.js"

async function openImageHistory(page: Page, dimensions?: { width: number; height: number }) {
  const id = "preview-zoom-session"
  const title = "Preview zoom fixture"
  const at = "2026-12-10T00:00:00Z"
  const bytes = dimensions
    ? Buffer.from(await page.evaluate(({ width, height }) => {
        const canvas = document.createElement("canvas")
        canvas.width = width
        canvas.height = height
        const context = canvas.getContext("2d")!
        context.fillStyle = "#246b8a"
        context.fillRect(0, 0, width, height)
        return canvas.toDataURL().split(",")[1]!
      }, dimensions), "base64")
    : await readFile(new URL("../src/assets/hero.png", import.meta.url))
  const dataUrl = `data:image/png;base64,${bytes.toString("base64")}`
  await page.addInitScript((sessionId) => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_next_last_session", sessionId)
  }, id)
  const observation = await installArtifactRuntime(page, standaloneScenario)
  const session = {
    id, title, kind: "root", model: "fixture-model",
    model_ref: { provider: "fixture-provider", model: "fixture-model" },
    created_at: at, updated_at: at, permission_mode: "default",
    is_running: false, last_run_status: "completed",
  }
  const messages = [
    ...Array.from({ length: 14 }, (_, index) => ({
      id: `earlier-${index}`,
      role: index % 2 === 0 ? "user" : "assistant",
      content: `Earlier transcript row ${index + 1}\nPreview navigation test history.`,
      created_at: at,
    })),
    {
      id: "attached-image", role: "user", content: "Inspect the attachment", created_at: at,
      content_parts: [
        { type: "text", text: "Inspect the attachment" },
        { type: "image_url", image_url: { url: `bamboo-attachment://${id}/attachment.png` } },
      ],
    },
    {
      id: "tool-call", role: "assistant", content: "", created_at: at,
      tool_calls: [{ id: "image-call", type: "function", function: { name: "view_image", arguments: '{"path":"/tmp/diagram.png"}' } }],
    },
    {
      id: "tool-image", role: "tool", tool_call_id: "image-call", content: "Image opened", created_at: at,
      content_parts: [{ type: "image_url", image_url: { url: dataUrl } }],
    },
  ]
  await page.route("**/api/v1/sessions?*", (route) => route.fulfill({
    json: { sessions: [session], total: 1, limit: 200, offset: 0 },
  }))
  await page.route(`**/api/v1/sessions/${id}`, (route) => route.fulfill({ json: { session }, headers: { ETag: '"1"' } }))
  await page.route(`**/api/v1/sessions/${id}/attachments/attachment.png`, (route) => route.fulfill({
    body: bytes, contentType: "image/png",
  }))
  await page.route(`**/api/v1/history/${id}`, (route) => route.fulfill({ json: { session_id: id, messages } }))
  await page.route(`**/api/v1/task/${id}`, (route) => route.fulfill({ json: { items: [] } }))
  await page.route(`**/api/v1/respond/${id}/pending`, (route) => route.fulfill({ json: { has_pending_question: false } }))
  await page.goto(standaloneScenario.entryUrl)
  await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible()
  await openProcessActivities(page)
  return observation
}

async function pinchOut(page: Page, image: Locator) {
  const bounds = await image.boundingBox()
  expect(bounds).not.toBeNull()
  const { x, y, width, height } = bounds!
  const center = { x: x + width / 2, y: y + height / 2 }
  const touches = (halfWidth: number) => [
    { id: 1, x: center.x - halfWidth, y: center.y },
    { id: 2, x: center.x + halfWidth, y: center.y },
  ]
  const session = await page.context().newCDPSession(page)
  try {
    await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: touches(18) })
    for (const halfWidth of [28, 40, 56]) {
      await session.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: touches(halfWidth) })
    }
    await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
  } finally {
    await session.detach()
  }
}

async function dragPreview(page: Page, viewport: Locator, touch: boolean) {
  const box = (await viewport.boundingBox())!
  const y = box.y + box.height / 2
  const from = box.x + box.width / 2
  const to = from - Math.min(120, box.width / 3)
  if (!touch) {
    await page.mouse.move(from, y)
    await page.mouse.down()
    await page.mouse.move(to, y, { steps: 4 })
    await page.mouse.up()
    return
  }
  const session = await page.context().newCDPSession(page)
  try {
    await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: from, y }] })
    await session.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: (from + to) / 2, y }] })
    await session.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: to, y }] })
    await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
  } finally {
    await session.detach()
  }
}

async function finishOpening(dialog: Locator) {
  await dialog.evaluate(async (element) => {
    await Promise.all(element.getAnimations().map((animation) => animation.finished.catch(() => undefined)))
  })
}

async function openVisiblePreview(page: Page, opener: Locator, touch: boolean) {
  const point = await opener.evaluate((element) => {
    const history = element.closest("[data-history-viewport]")!.getBoundingClientRect()
    const bounds = element.getBoundingClientRect()
    const top = Math.max(history.top, bounds.top, 0)
    const bottom = Math.min(history.bottom, bounds.bottom, innerHeight)
    if (bottom <= top) return null
    return { x: bounds.left + bounds.width / 2, y: (top + bottom) / 2 }
  })
  expect(point).not.toBeNull()
  if (touch) await page.touchscreen.tap(point!.x, point!.y)
  else await page.mouse.click(point!.x, point!.y)
}

async function settleTranscript(transcript: Locator) {
  await expect(transcript).not.toHaveAttribute("aria-busy", "true")
  await transcript.evaluate(async (element) => {
    const measure = () => [element.scrollHeight, element.clientHeight, element.scrollTop].join(":")
    let previous = measure()
    let stableSince = performance.now()
    // Allow deferred virtual row adjustments to finish before recording the
    // position to preserve through the preview.
    while (performance.now() - stableSince < 250) {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
      const next = measure()
      if (next !== previous) {
        previous = next
        stableSince = performance.now()
      }
    }
  })
}

test("dismissing a delayed image preview restores focus and keeps the late viewer closed", async ({ page }) => {
  const chunk = "**/assets/ImagePreviewDialog-*.js"
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const observation = await openImageHistory(page)
  await page.route(chunk, async route => {
    await gate
    await route.fallback()
  })
  const loaded = page.waitForResponse(chunk)
  const opener = page.locator('[data-message-row="attached-image"] img').locator("..")
  const dialog = page.getByRole("dialog")
  try {
    await opener.press("Enter")
    await expect(dialog.getByRole("status")).toHaveText("加载中…")
    await expect(dialog.getByRole("button", { name: "关闭", exact: true })).toBeFocused()
    await page.keyboard.press("Escape")
    await expect(dialog).toHaveCount(0)
    await expect(opener).toBeFocused()
  } finally {
    release()
  }
  await loaded
  await expect(dialog).toHaveCount(0)
  await opener.press("Enter")
  await expect(dialog.getByRole("button", { name: "放大", exact: true })).toBeEnabled()
  await page.keyboard.press("Escape")
  await expect(opener).toBeFocused()
  expect(observation.pageErrors).toEqual([])
})

test("a failed viewer download leaves the original chat and thumbnail usable", async ({ page }) => {
  const observation = await openImageHistory(page)
  const navigations: string[] = []
  page.on("framenavigated", frame => { if (frame === page.mainFrame()) navigations.push(frame.url()) })
  await page.route("**/assets/ImagePreviewDialog-*.js", route => route.abort("failed"))
  const opener = page.locator('[data-message-row="attached-image"] img').locator("..")
  await opener.press("Enter")
  const dialog = page.getByRole("dialog")
  await expect(dialog.getByRole("alert")).toContainText("图片查看区")
  await dialog.getByRole("button", { name: "关闭", exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await expect(opener).toBeFocused()
  await expect(page.getByRole("textbox", { name: "消息", exact: true })).toBeVisible()
  expect(navigations).toEqual([])
  expect(observation.pageErrors).toEqual([])
})

for (const natural of [
  { width: 1616, height: 1085, minimum: [0.6, 0.75] },
  { width: 343, height: 180, minimum: [0.8, 0.8] },
  { width: 32, height: 24 },
] as const) {
  test(`fits a ${natural.width} × ${natural.height} attachment to the desktop dialog without drift`, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium", "desktop fit and resize")
    await page.setViewportSize({ width: 1259, height: 700 })
    const observation = await openImageHistory(page, natural)
    const thumbnail = page.locator('[data-message-row="attached-image"] img')
    await thumbnail.evaluate((image: HTMLImageElement) => image.decode())
    await settleTranscript(page.locator("[data-history-viewport]").first())
    await thumbnail.locator("..").press("Enter")
    const dialog = page.getByRole("dialog")
    const viewport = dialog.getByRole("region", { name: "图片查看区" })
    const image = dialog.locator("img")
    const zoomIn = dialog.getByRole("button", { name: "放大", exact: true })
    const fit = dialog.getByRole("button", { name: "适应窗口" })
    const readout = dialog.locator('[aria-live="polite"]')
    await expect(zoomIn).toBeEnabled()
    await finishOpening(dialog)
    await expect(image).toHaveJSProperty("naturalWidth", natural.width)
    await expect(image).toHaveJSProperty("naturalHeight", natural.height)
    for (const [index, screen] of [{ width: 1259, height: 700 }, { width: 2560, height: 1440 }].entries()) {
      await page.setViewportSize(screen)
      await expect.poll(async () => (await dialog.boundingBox())!.height).toBeCloseTo(screen.height * 0.85, 0)
      const box = (await dialog.boundingBox())!
      const frame = (await viewport.boundingBox())!
      const scale = Math.min(4, frame.width / natural.width, frame.height / natural.height)
      const fittedWidth = () => image.evaluate((element) => element.getBoundingClientRect().width)
      expect(box.width).toBeGreaterThanOrEqual(1000)
      await expect.poll(fittedWidth).toBeCloseTo(natural.width * scale, 0)
      const fitted = (await image.boundingBox())!
      if (natural.minimum) expect(fitted.width).toBeGreaterThanOrEqual(box.width * natural.minimum[index]!)
      else expect(fitted.width).toBe(128)
      expect(fitted.height).toBeCloseTo(natural.height * scale, 0)
      expect(fitted.x).toBeCloseTo(frame.x + (frame.width - fitted.width) / 2, 0)
      expect(fitted.y).toBeCloseTo(frame.y + (frame.height - fitted.height) / 2, 0)
      await expect(readout).toHaveText(`${Math.round(scale * 100)}%`)
      await zoomIn.click()
      await expect.poll(fittedWidth).toBeCloseTo(fitted.width * 1.25, 0)
      await expect(readout).toHaveText(`${Math.round(scale * 125)}%`)
      expect(await dialog.boundingBox()).toEqual(box)
      await fit.click()
      await expect.poll(fittedWidth).toBeCloseTo(fitted.width, 0)
      await expect(readout).toHaveText(`${Math.round(scale * 100)}%`)
      expect(await dialog.boundingBox()).toEqual(box)
    }
    if (natural.width === 343) {
      await page.setViewportSize({ width: 345, height: 700 })
      await expect(readout).toHaveText("100%")
      await expect.poll(async () => (await image.boundingBox())!.width).toBeCloseTo(343, 0)
    }
    expect(observation.pageErrors).toEqual([])
  })
}

test("chat image gestures enlarge the preview without scaling the page", async ({ page }, testInfo) => {
  const observation = await openImageHistory(page)
  const pageSize = () => page.evaluate(() => ({
    width: innerWidth, ratio: devicePixelRatio, zoom: visualViewport?.scale,
  }))
  const originalViewport = await pageSize()
  const transcript = page.locator("[data-history-viewport]").first()
  const scrollTop = () => transcript.evaluate((element) => element.scrollTop)
  const dialog = page.getByRole("dialog")
  const viewport = dialog.getByRole("region", { name: "图片查看区", exact: true })
  const preview = dialog.locator("img")
  const width = () => preview.evaluate((element) => element.getBoundingClientRect().width)
  const zoomIn = dialog.getByRole("button", { name: "放大", exact: true })
  const zoomOut = dialog.getByRole("button", { name: "缩小", exact: true })
  const fit = dialog.getByRole("button", { name: "适应窗口", exact: true })
  const hasTouch = Boolean(testInfo.project.use.hasTouch)
  const thumbnails = [
    ["attachment", page.locator('[data-message-row="attached-image"] img')],
    ["ViewImage", page.locator("[data-tool-call-entry-detail] img")],
  ] as const
  for (const [, thumbnail] of thumbnails) await thumbnail.evaluate((element: HTMLImageElement) => element.decode())
  await expect.poll(scrollTop).toBeGreaterThan(100)
  await expect.poll(() => transcript.evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop))
    .toBeLessThanOrEqual(1)

  for (const [kind, thumbnail] of thumbnails) {
    const opener = thumbnail.locator("..")
    await settleTranscript(transcript)
    const readingPosition = await scrollTop()
    await openVisiblePreview(page, opener, hasTouch)
    await expect.poll(() => preview.evaluate((element: HTMLImageElement) => element.naturalWidth)).toBeGreaterThan(0)
    await finishOpening(dialog)
    const fitWidth = await width()
    await expect(zoomOut).toBeDisabled()
    if (hasTouch) await pinchOut(page, preview)
    else await preview.dblclick()
    await expect.poll(width, { message: `${kind} enlarges from its fit width` }).toBeGreaterThan(fitWidth * 1.15)
    const gestureWidth = await width()
    await zoomIn.click()
    await expect.poll(width).toBeGreaterThan(gestureWidth)
    await zoomOut.click()
    await expect.poll(width).toBeCloseTo(gestureWidth, 0)
    if (kind === "ViewImage") {
      for (let step = 0; step < 3; step += 1) await zoomIn.click()
      const frame = (await viewport.boundingBox())!
      const beforePan = (await preview.boundingBox())!
      expect(beforePan.width).toBeGreaterThan(frame.width)
      await dragPreview(page, viewport, hasTouch)
      const afterPan = (await preview.boundingBox())!
      expect(afterPan.x).toBeLessThan(beforePan.x)
      expect(afterPan.x + afterPan.width).toBeGreaterThanOrEqual(frame.x + frame.width - 1)
    }
    await fit.click()
    await expect.poll(width).toBeCloseTo(fitWidth, 0)
    await zoomIn.click()
    await expect.poll(width).toBeGreaterThan(fitWidth)
    if (kind === "ViewImage") {
      const screenshot = testInfo.outputPath("zoomed-chat-image.png")
      await page.screenshot({ path: screenshot, animations: "disabled" })
      await testInfo.attach("Zoomed chat image", { path: screenshot, contentType: "image/png" })
    }
    expect(await pageSize()).toEqual(originalViewport)
    if (hasTouch) await dialog.getByRole("button", { name: "关闭预览", exact: true }).click()
    else await page.keyboard.press("Escape")
    await expect(dialog).toBeHidden()
    if (!hasTouch) await expect(opener).toBeFocused()
    await expect.poll(scrollTop, { message: `${kind} preserves the transcript position` })
      .toBeCloseTo(readingPosition, 0)
    await openVisiblePreview(page, opener, hasTouch)
    await expect.poll(width).toBeCloseTo(fitWidth, 0)
    await dialog.getByRole("button", { name: "关闭预览", exact: true }).click()
    await expect(dialog).toBeHidden()
  }
  expect(observation.pageErrors).toEqual([])
})

test("preview wheel and keyboard gestures stay inside the dialog with native zoom listeners", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium", "desktop WebView zoom shortcuts")
  await page.addInitScript(() => {
    const calls: string[] = []
    Object.defineProperty(window, "__previewZoomCalls", { value: calls })
    // Bodhi's pinned Tauri script observes both events at window level.
    window.addEventListener("keydown", (event) => {
      if (event.metaKey && ["=", "+", "-", "0"].includes(event.key)) calls.push(event.key)
    })
    window.addEventListener("mousewheel", (event) => {
      if (event instanceof MouseEvent && event.ctrlKey) calls.push("mousewheel")
    })
  })
  const calls = () => page.evaluate(() => Reflect.get(window, "__previewZoomCalls"))
  await openImageHistory(page)
  const opener = page.locator('[data-message-row="attached-image"] img').locator("..")
  await opener.click()
  const dialog = page.getByRole("dialog")
  const viewport = dialog.getByRole("region", { name: "图片查看区", exact: true })
  const image = dialog.locator("img")
  const width = () => image.evaluate((element) => element.getBoundingClientRect().width)
  await expect(dialog.getByRole("button", { name: "放大", exact: true })).toBeEnabled()
  await finishOpening(dialog)
  const fitWidth = await width()
  await viewport.press("Meta+=")
  await expect.poll(width).toBeGreaterThan(fitWidth)
  const keyboardWidth = await width()
  await viewport.hover()
  await page.keyboard.down("Control")
  try {
    await page.mouse.wheel(0, -120)
  } finally {
    await page.keyboard.up("Control")
  }
  await expect.poll(width).toBeGreaterThan(keyboardWidth)
  await viewport.evaluate((element) => {
    element.dispatchEvent(new WheelEvent("mousewheel", { bubbles: true, cancelable: true, ctrlKey: true, deltaY: -120 }))
  })
  await viewport.press("Meta+0")
  await expect.poll(width).toBeCloseTo(fitWidth, 0)
  expect(await calls()).toEqual([])
  await viewport.press("Escape")
  await expect(dialog).toBeHidden()
  await expect(opener).toBeFocused()
  await opener.press("Meta+=")
  await opener.evaluate((element) => {
    element.dispatchEvent(new WheelEvent("mousewheel", { bubbles: true, cancelable: true, ctrlKey: true, deltaY: -120 }))
  })
  expect(await calls()).toEqual(["=", "mousewheel"])
})

const previewLocales = [
  {
    locale: "zh-TW", close: "關閉預覽", zoomIn: "放大", zoomOut: "縮小",
    fit: "適應視窗", viewport: "圖片檢視區",
  },
  {
    locale: "fr-FR", close: "Fermer l’aperçu", zoomIn: "Agrandir", zoomOut: "Réduire",
    fit: "Ajuster à la fenêtre", viewport: "Zone de visualisation de l’image",
  },
  {
    locale: "ja-JP", close: "プレビューを閉じる", zoomIn: "拡大", zoomOut: "縮小",
    fit: "ウィンドウに合わせる", viewport: "画像表示領域",
  },
  {
    locale: "hi-IN", close: "प्रीव्यू बंद करें", zoomIn: "ज़ूम इन", zoomOut: "ज़ूम आउट",
    fit: "विंडो में फ़िट करें", viewport: "चित्र देखने का क्षेत्र",
  },
] as const

for (const labels of previewLocales) {
  test(`image preview uses ${labels.locale} controls in a narrow chat`, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "phone-chromium", "Check translated controls in the narrow layout")
    await page.setViewportSize({ width: 320, height: 700 })
    await page.addInitScript((locale) => localStorage.setItem("lotus_ui_locale_v1", locale), labels.locale)
    const observation = await openImageHistory(page)
    await expect(page.locator("html")).toHaveAttribute("lang", labels.locale)

    await page.locator('[data-message-row="attached-image"] img').locator("..").click()
    const dialog = page.getByRole("dialog")
    await expect(dialog).toHaveAccessibleName(labels.close)
    await finishOpening(dialog)
    await expect(dialog.getByRole("region", { name: labels.viewport, exact: true })).toBeVisible()
    const zoomIn = dialog.getByRole("button", { name: labels.zoomIn, exact: true })
    const zoomOut = dialog.getByRole("button", { name: labels.zoomOut, exact: true })
    const fit = dialog.getByRole("button", { name: labels.fit, exact: true })
    const close = dialog.getByRole("button", { name: labels.close, exact: true })
    await expect(zoomOut).toBeDisabled()
    await zoomIn.click()
    await expect(zoomOut).toBeEnabled()
    await testInfo.attach(`Image preview in ${labels.locale}`, {
      body: await page.screenshot({ animations: "disabled" }),
      contentType: "image/png",
    })
    await fit.click()
    await expect(zoomOut).toBeDisabled()
    await close.click()
    await expect(dialog).toBeHidden()
    expect(observation.pageErrors).toEqual([])
  })
}
