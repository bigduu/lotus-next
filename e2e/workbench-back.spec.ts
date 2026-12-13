import { expect, test, type Page } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"
import { expectComposerText } from "./support/composer.js"

const originPage = new URL("/workbench-back-origin", standaloneScenario.origin).href
const sessionTitle = "All-surface acceptance"
const draft = "Draft kept in the chat after closing the workbench"
const workbench = (page: Page) => page.locator("#right-workbench")
const openWorkbench = (page: Page) => page.getByRole("button", { name: "Open side panel", exact: true })

async function enterChatFromAnotherPage(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", "en-US")
    localStorage.setItem("lotus_next_last_session", "all-surface-session")
  })
  const observation = await installArtifactRuntime(page, standaloneScenario, Array.from({ length: 30 }, (_, index) => ({
    id: `history-${index}`, role: "user", content: `Saved message ${index}`, created_at: "2026-12-08T00:00:00.000Z",
  })))
  await page.route(originPage, (route) => route.fulfill({
    contentType: "text/html; charset=utf-8",
    body: '<!doctype html><h1>Previous page</h1><a href="/">Open Lotus</a>',
  }))
  await page.goto(originPage)
  await page.getByRole("link", { name: "Open Lotus" }).click()
  await expect(page.getByRole("heading", { name: sessionTitle })).toBeVisible()
  await expect(page.getByText("Saved message 29", { exact: true })).toBeVisible()
  return observation
}

test("browser Back dismisses the narrow workbench and preserves the active chat, reading position, and draft", async ({ page }, info) => {
  test.skip(info.project.name === "desktop-chromium", "narrow workbench overlay")
  const observation = await enterChatFromAnotherPage(page)
  const editor = page.locator("#lotus-message-input")
  await editor.fill(draft)
  await expectComposerText(editor, draft)
  const history = page.locator("[data-chat-body] [data-history-viewport]")
  const bottom = await history.evaluate((element) => element.scrollHeight - element.clientHeight)
  await history.hover()
  await page.mouse.wheel(0, -Math.floor(bottom / 2))
  const readPosition = () => history.evaluate((element) => element.scrollTop)
  await expect.poll(readPosition).toBeLessThan(bottom - 100)
  const readingPosition = await readPosition()
  expect(readingPosition).toBeGreaterThan(0)
  await openWorkbench(page).click()
  await expect(workbench(page)).toHaveAttribute("aria-modal", "true")
  expect(await readPosition()).toBe(readingPosition)
  const openedScreenshot = info.outputPath("workbench-before-back.png")
  await page.screenshot({ path: openedScreenshot, animations: "disabled" })
  await info.attach("Narrow workbench before Back", { path: openedScreenshot, contentType: "image/png" })

  await page.goBack()
  await expect(page).toHaveURL(standaloneScenario.entryUrl)
  await expect(workbench(page)).toBeHidden()
  await expect(page.getByRole("heading", { name: sessionTitle })).toBeVisible()
  await expectComposerText(editor, draft)
  await expect.poll(readPosition).toBe(readingPosition)
  const chatScreenshot = info.outputPath("chat-after-back.png")
  await page.screenshot({ path: chatScreenshot, animations: "disabled" })
  await info.attach("Same chat after Back", { path: chatScreenshot, contentType: "image/png" })

  await page.goForward()
  await expect(workbench(page)).toHaveAttribute("aria-modal", "true")
  await page.goBack()
  await expect(workbench(page)).toBeHidden()
  await expectComposerText(editor, draft)
  await expect.poll(readPosition).toBe(readingPosition)

  await page.goBack()
  await expect(page).toHaveURL(originPage)
  await expect(page.getByRole("heading", { name: "Previous page" })).toBeVisible()
  expect(observation.pageErrors).toEqual([])
  expect(observation.errorResponses).toEqual([])
})

test("closing the narrow workbench explicitly leaves the next Back available for browser navigation", async ({ page }, info) => {
  test.skip(info.project.name === "desktop-chromium", "narrow workbench overlay")
  await enterChatFromAnotherPage(page)
  const originalEntry = { page: "chat" }
  await page.evaluate((state) => history.replaceState(state, ""), originalEntry)
  for (const close of ["button", "Escape"]) {
    await openWorkbench(page).click()
    await expect(workbench(page)).toHaveAttribute("aria-modal", "true")
    if (close === "button") await workbench(page).getByRole("button", { name: "Collapse workbench", exact: true }).click()
    else await page.keyboard.press("Escape")
    await expect(workbench(page)).toBeHidden()
  }
  await page.goBack()
  await expect(page).toHaveURL(originPage)
  await page.goForward()
  await expect(page.getByRole("heading", { name: sessionTitle })).toBeVisible()
  await page.goForward()
  await expect.poll(() => page.evaluate(() => history.state)).toEqual(originalEntry)
  await expect(workbench(page)).toBeHidden()
  await page.goBack()
  await expect(page).toHaveURL(originPage)
})

test("restoring an open workbench on reload keeps a single overlay history entry", async ({ page }, info) => {
  test.skip(info.project.name !== "phone-chromium", "reload the phone overlay")
  await enterChatFromAnotherPage(page)
  await openWorkbench(page).click()
  await expect(workbench(page)).toHaveAttribute("aria-modal", "true")
  await page.reload()
  await expect(workbench(page)).toHaveAttribute("aria-modal", "true")
  await page.goBack()
  await expect(page).toHaveURL(standaloneScenario.entryUrl)
  await expect(workbench(page)).toBeHidden()
  await page.goBack()
  await expect(page).toHaveURL(originPage)
})

test("moving a narrow workbench into the desktop dock releases its overlay history entry", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-chromium", "desktop window resize")
  await page.setViewportSize({ width: 390, height: 844 })
  await enterChatFromAnotherPage(page)
  await openWorkbench(page).click()
  await expect(workbench(page)).toHaveAttribute("aria-modal", "true")
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(workbench(page)).toHaveRole("complementary")
  await expect(workbench(page)).toBeVisible()
  await page.goBack()
  await expect(page).toHaveURL(originPage)
})

test("opening the desktop dock keeps ordinary browser Back navigation", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-chromium", "desktop dock")
  await enterChatFromAnotherPage(page)
  const historyLength = await page.evaluate(() => history.length)
  await openWorkbench(page).click()
  await expect(workbench(page)).toHaveRole("complementary")
  await expect(workbench(page)).toBeVisible()
  expect(await page.evaluate(() => history.length)).toBe(historyLength)
  await page.goBack()
  await expect(page).toHaveURL(originPage)
})

test("Back and Forward keep Settings and the narrow workbench on separate entries", async ({ page }, info) => {
  test.skip(info.project.name !== "phone-chromium", "narrow workbench overlay")
  const observation = await enterChatFromAnotherPage(page)
  await openWorkbench(page).click()
  await expect(workbench(page)).toHaveAttribute("aria-modal", "true")
  await page.keyboard.press("Control+k")
  const search = page.getByPlaceholder("Search sessions or actions…")
  await search.fill("System Settings")
  await search.press("Enter")
  const settings = page.locator('[data-slot="settings-page"]')
  await expect(settings).toBeVisible()
  await page.goBack()
  await expect(workbench(page)).toBeVisible()
  await page.goForward()
  await expect(settings).toBeVisible()
  await settings.getByRole("button", { name: "Back to chat" }).click()
  await expect(workbench(page)).toBeVisible()
  await expect(page).toHaveURL(standaloneScenario.entryUrl)
  await page.goBack()
  await expect(workbench(page)).toBeHidden()
  await expect(page.getByRole("heading", { name: sessionTitle })).toBeVisible()
  await page.goBack()
  await expect(page).toHaveURL(originPage)
  expect(observation.pageErrors).toEqual([])
})

test("leaving a pasted Settings link restores the saved narrow workbench Back entry", async ({ page }, info) => {
  test.skip(info.project.name !== "phone-chromium", "narrow workbench overlay")
  await enterChatFromAnotherPage(page)
  await openWorkbench(page).click()
  await expect(workbench(page)).toHaveAttribute("aria-modal", "true")
  await page.goto(originPage)
  await page.goto(standaloneScenario.entryUrl + "#settings/general")
  await expect(page.locator('[data-slot="chat-shell"]')).toContainText(sessionTitle)
  await page.getByRole("button", { name: "Back to chat", exact: true }).click()
  await expect(workbench(page)).toBeVisible()
  await expect(page).toHaveURL(standaloneScenario.entryUrl)
  await page.goBack()
  await expect(workbench(page)).toBeHidden()
  await expect(page.getByRole("heading", { name: sessionTitle })).toBeVisible()
  await page.goBack()
  await expect(page).toHaveURL(originPage)
})
