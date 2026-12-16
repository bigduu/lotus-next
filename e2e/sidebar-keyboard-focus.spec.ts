import { expect, test, type Page } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"

function focusedControl(page: Page) {
  return page.evaluate(() => {
    const active = document.activeElement
    const box = active?.getBoundingClientRect()
    return {
      text: active?.getAttribute("aria-label") ?? active?.textContent?.trim().slice(0, 80),
      inSidebar: Boolean(active?.closest('[data-slot="sidebar"]')),
      inViewport: Boolean(box && box.width > 0 && box.height > 0
        && box.right > 0 && box.bottom > 0 && box.left < innerWidth && box.top < innerHeight),
    }
  })
}

test("phone sidebar is skipped while closed and returns focus after keyboard dismissal", async ({ page }, info) => {
  test.skip(info.project.name !== "phone-chromium", "Phone sidebar keyboard order")
  await page.setViewportSize({ width: 390, height: 844 })
  await page.addInitScript(() => localStorage.setItem("bodhi_onboarded_v1", "1"))
  const observation = await installArtifactRuntime(page, standaloneScenario)
  await page.goto(standaloneScenario.entryUrl, { waitUntil: "domcontentloaded" })

  const menu = page.getByRole("button", { name: "菜单", exact: true })
  const sidebar = page.locator('[data-slot="sidebar"]')
  const newSession = sidebar.getByRole("button", { name: "新建会话", exact: true })
  await expect(page.getByRole("textbox", { name: "消息", exact: true })).toBeVisible()
  await expect(menu).toBeVisible()

  await page.keyboard.press("Tab")
  expect(await focusedControl(page)).toMatchObject({ inSidebar: false, inViewport: true })
  await expect(menu).toBeFocused()
  await expect(menu).toHaveAttribute("aria-expanded", "false")
  await expect(sidebar).toHaveJSProperty("inert", true)

  await menu.press("Enter")
  await expect(menu).toHaveAttribute("aria-expanded", "true")
  await expect(sidebar).toHaveJSProperty("inert", false)
  await expect(sidebar).toBeFocused()
  await expect(sidebar).toBeInViewport({ ratio: 0.99 })
  await expect(newSession).toBeInViewport()
  await page.keyboard.press("Tab")
  expect(await focusedControl(page)).toMatchObject({ inSidebar: true, inViewport: true })

  await page.keyboard.press("Escape")
  await expect(menu).toBeFocused()
  await expect(menu).toHaveAttribute("aria-expanded", "false")
  await expect(sidebar).toHaveJSProperty("inert", true)
  const screenshot = info.outputPath("menu-focus-after-close.png")
  await page.screenshot({ path: screenshot, animations: "disabled" })
  await info.attach("Menu focus after closing the phone sidebar", { path: screenshot, contentType: "image/png" })
  await page.keyboard.press("Tab")
  expect(await focusedControl(page)).toMatchObject({ inSidebar: false, inViewport: true })

  await menu.tap()
  await expect(sidebar).toBeInViewport({ ratio: 0.99 })
  const session = sidebar.getByRole("button", { name: "All-surface acceptance", exact: true })
  await session.press("Shift+F10")
  await page.getByRole("menuitem", { name: "重命名", exact: true }).press("Enter")
  const rename = sidebar.getByRole("textbox", { name: "重命名", exact: true })
  await expect(rename).toBeFocused()
  await rename.fill("Unsaved title")
  await rename.press("Escape")
  await expect(rename).toHaveCount(0)
  await expect(menu).toHaveAttribute("aria-expanded", "true")
  await expect(session).toBeInViewport()

  const backdrop = page.locator("#sidebar-panel").getByRole("button", { name: "关闭", exact: true })
  await backdrop.tap({ position: { x: 380, y: 50 } })
  await expect(menu).toBeFocused()
  await expect(sidebar).toHaveJSProperty("inert", true)
  expect(observation.pageErrors).toEqual([])
})
