import { expect, test, type Locator, type Page } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"
import { expectComposerText } from "./support/composer.js"

const workspace = "/srv/lotus/checkout"
const editor = (page: Page) => page.getByRole("textbox", { name: "消息", exact: true })
const drawer = (page: Page) => page.getByRole("banner").getByRole("button", { name: "菜单", exact: true })

async function openHistory(page: Page, length = 4) {
  await page.addInitScript(() => {
    localStorage.setItem("lotus_next_last_session", "all-surface-session")
    localStorage.setItem("lotus_ui_locale_v1", "zh-CN")
    localStorage.removeItem("bodhi_onboarded_v1")
  })
  const messages = Array.from({ length }, (_, i) => ({
    id: "item-" + i, role: i % 2 ? "assistant" : "user",
    content: "第 " + i + " 条消息，检查阅读位置和草稿。", created_at: "2026-10-01T00:00:00Z",
  }))
  const observation = await installArtifactRuntime(page, standaloneScenario, messages, { sessionWorkspacePath: workspace })
  await page.goto(standaloneScenario.entryUrl)
  await expect(editor(page)).toBeVisible()
  await expect(page.locator('[data-message-row="item-' + (length - 1) + '"]')).toBeVisible()
  await expect(page.locator("#first-conversation-guide-title")).toHaveCount(0)
  return observation
}

async function moveUp(history: Locator, page: Page) {
  const bottomGap = () => history.evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop)
  await expect.poll(bottomGap).toBeLessThanOrEqual(2)
  await history.hover()
  await page.mouse.wheel(0, -320)
  // A trackpad scroll can take several frames, even after the last item leaves the viewport.
  await expect.poll(bottomGap).toBeGreaterThanOrEqual(318)
  // A virtualized list can still adjust its scroll origin while measuring newly visible rows.
  await expect.poll(() => history.evaluate(async (element) => {
    const top = element.scrollTop
    const view = element.ownerDocument.defaultView!
    for (let frame = 0; frame < 3; frame++) {
      await new Promise<void>((resolve) => view.requestAnimationFrame(() => resolve()))
      if (element.scrollTop !== top) return false
    }
    return element.scrollHeight - element.clientHeight - top >= 318
  })).toBe(true)
}

test("manual onboarding stays available in an established conversation and Settings restores its opener", async ({ page }, info) => {
  if (info.project.name === "tablet-chromium") await page.setViewportSize({ width: 744, height: 980 })
  const observation = await openHistory(page, 120)
  await expect(page.getByRole("banner")).toHaveCSS("border-bottom-width", "1px")
  await expect(page.locator("#sidebar-navigation > footer")).toHaveCSS("border-top-width", "1px")
  const mobile = info.project.name !== "desktop-chromium"
  const sidebar = page.locator('[data-slot="sidebar"]')
  const settings = sidebar.getByRole("button", { name: "系统设置", exact: true })
  const history = page.locator("[data-chat-layout] [data-history-viewport]")
  await moveUp(history, page)
  const scroll = () => history.evaluate((element) => element.scrollTop)
  const initial = await scroll()
  for (const back of [true, false]) {
    if (mobile) await drawer(page).click()
    else if (back) {
      // A pointer click need not move focus to the button (for example in WebKit).
      await editor(page).focus()
      await settings.evaluate((el) => el.addEventListener("mousedown", (event) => event.preventDefault(), { once: true }))
    }
    await settings.click()
    const title = page.getByRole("heading", { name: "系统设置", exact: true })
    await expect(title).toBeVisible()
    if (back) await page.getByRole("button", { name: "返回聊天", exact: true }).click()
    else await title.press("Escape")
    await expect(mobile ? drawer(page) : settings).toBeFocused()
    await expect(editor(page)).not.toBeFocused()
    await expect.poll(async () => Math.abs(await scroll() - initial)).toBeLessThanOrEqual(2)
  }
  if (mobile) await drawer(page).click()
  await sidebar.getByRole("button", { name: "首次对话引导" }).click()
  await expect(page.locator("#first-conversation-guide-title")).toHaveText("找到消息输入框")
  await page.getByRole("button", { name: "定位输入框" }).click()
  await expect(editor(page)).toBeFocused()
  expect(observation.pageErrors).toEqual([])
})

test("command palette returns to the editor across a long docked transcript without changing the draft", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-chromium", "desktop keyboard")
  const observation = await openHistory(page, 120)
  const shortcut = page.getByRole("button", { name: "搜索会话或操作…", exact: true })
  await shortcut.click()
  await page.getByPlaceholder("搜索会话或操作…").press("Escape")
  await expect(shortcut).toBeFocused()
  const input = editor(page)
  await input.fill("保留草稿")
  const open = page.getByRole("button", { name: "打开侧边面板", exact: true })
  await open.click()
  await expect(page.locator("#right-workbench")).toBeVisible()
  const history = page.locator("[data-chat-layout] [data-history-viewport]")
  await moveUp(history, page)
  const initial = await history.evaluate((element) => element.scrollTop)
  await page.getByRole("banner").getByRole("button", { name: "更多", exact: true }).press("Control+k")
  const search = page.getByPlaceholder("搜索会话或操作…")
  await search.fill("定位输入框")
  await search.press("Enter")
  await expect(input).toBeFocused()
  await expectComposerText(input, "保留草稿")
  await expect(page.locator("#right-workbench")).toBeVisible()
  await expect.poll(() => history.evaluate((element) => element.scrollTop)).toBeCloseTo(initial, 0)
  expect(observation.pageErrors).toEqual([])
  const screenshot = info.outputPath("docked-reading-position.png")
  await page.screenshot({ path: screenshot, animations: "disabled", scale: "css" })
  await info.attach("Docked reading position and retained draft", { path: screenshot, contentType: "image/png" })
})

async function checkTouchTarget(button: Locator) {
  await button.scrollIntoViewIfNeeded()
  const hits = await button.evaluate((element) => {
    const rect = element.getBoundingClientRect()
    const x = rect.left + rect.width / 2
    const y = rect.top + rect.height / 2
    return [-21, 21].every((dx) => [-21, 21].every((dy) =>
      element.contains(element.ownerDocument.elementFromPoint(x + dx, y + dy))))
  })
  expect(hits).toBe(true)
}

test("touch targets include the edges without obscuring the directory or adjacent controls", async ({ page }, info) => {
  test.skip(info.project.name === "desktop-chromium", "touch layouts")
  const observation = await openHistory(page)
  const phone = info.project.name === "phone-chromium"
  for (const width of phone ? [320, 390] : [820]) {
    await page.setViewportSize({ width, height: 900 })
    if (phone) {
      const directory = page.getByRole("banner").getByTitle(workspace)
      await expect(directory).toHaveText("checkout")
      await checkTouchTarget(drawer(page))
      await drawer(page).tap({ position: { x: 2, y: 2 } })
      await expect(page.locator("#sidebar-new-session")).toBeInViewport()
      await page.keyboard.press("Escape")
    }
    await editor(page).fill("检查触控范围")
    const send = page.getByRole("button", { name: "发送消息", exact: true })
    await expect(send).toBeEnabled()
    const bounds = await send.boundingBox()
    expect(bounds!.width).toBeGreaterThanOrEqual(44)
    expect(bounds!.height).toBeGreaterThanOrEqual(44)
    await checkTouchTarget(send)
    const more = page.locator('[data-message-actions="item-3"]').getByRole("button", { name: "更多消息操作" })
    await checkTouchTarget(more)
    await more.tap({ position: { x: 2, y: 2 } })
    await expect(page.getByRole("menu")).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(page.getByRole("menu")).toHaveCount(0)
    await expect(more).toBeFocused()
    await checkTouchTarget(send)
    await expectComposerText(editor(page), "检查触控范围")
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1)
  }
  let sends = 0
  await page.route("**/api/v1/chat", (route) => {
    sends++
    return route.fulfill({ status: 400, json: { message: "Fixture rejection" } })
  })
  const send = await page.getByRole("button", { name: "发送消息", exact: true }).boundingBox()
  await page.touchscreen.tap(send!.x + send!.width / 2 - 20, send!.y + send!.height / 2 - 20)
  await expect.poll(() => sends).toBe(1)
  expect(observation.pageErrors).toEqual([])
})

test("sidebar selection stays put and reduced motion and graphics compatibility suppress sliding", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-chromium", "paired motion and focus checks")
  await openHistory(page)
  const view = page.locator(".sidebar-view")
  const slider = () => view.evaluate((element) => getComputedStyle(element, "::before").transitionDuration)
  await page.emulateMedia({ reducedMotion: "no-preference" })
  await expect.poll(slider).toBe("0.22s")
  // Measure selection movement only after the drawer's own entrance ends.
  await page.locator(".sidebar-drawer").evaluate(async drawer => {
    await Promise.all(drawer.getAnimations().map(animation => animation.finished))
  })
  const box = await view.boundingBox()
  const project = view.getByRole("button").last()
  await project.press("Enter")
  await expect(project).toHaveAttribute("aria-pressed", "true")
  await expect(project).toBeFocused()
  expect(await view.boundingBox()).toEqual(box)
  await page.emulateMedia({ reducedMotion: "reduce" })
  await expect.poll(slider).toBe("0s")
  await page.emulateMedia({ reducedMotion: "no-preference" })
  await page.evaluate(() => { document.body.dataset.vdiSafe = "true" })
  await expect.poll(slider).toBe("0s")
})

test("static startup mark survives a stalled shell import, then yields to the application", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-chromium", "entry module lifecycle")
  await page.emulateMedia({ reducedMotion: "reduce" })
  const observation = await installArtifactRuntime(page, standaloneScenario)
  let release!: () => void
  const pending = new Promise<void>((resolve) => { release = resolve })
  await page.route("**/assets/SolidApp-*.js", async (route) => {
    await pending
    await route.fallback()
  })
  try {
    await page.goto(standaloneScenario.entryUrl, { waitUntil: "domcontentloaded" })
    await expect(page.locator("#boot")).toBeVisible()
    const hint = page.locator("#boot-help")
    await expect(hint).toContainText("重新加载窗口")
    await expect(hint).toBeHidden()
    await hint.evaluate((element) => element.getAnimations().forEach((animation) => animation.finish()))
    await expect(hint).toBeVisible()
  } finally {
    release()
  }
  await expect(editor(page)).toBeVisible()
  await expect(page.locator("#boot")).toHaveCount(0)
  expect(observation.pageErrors).toEqual([])
})
