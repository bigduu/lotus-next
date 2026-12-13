import { expect, type Locator, type Page } from "@playwright/test"

export async function revealSidebar(page: Page, menuLabel = "菜单") {
  // A closing drawer can still have in-viewport bounds for several frames.
  const menu = page.getByRole("button", { name: menuLabel, exact: true })
  if (await menu.isVisible() && await menu.getAttribute("aria-expanded") !== "true") await menu.click()
}

export async function sidebarAction(page: Page, label: string, menuLabel = "菜单") {
  await revealSidebar(page, menuLabel)
  const button = page.getByRole("button", { name: label, exact: true })
  await button.click()
  return button
}

export async function expectManagementLayout(dialog: Locator) {
  await expect(dialog).toBeVisible()
  await dialog.evaluate(async (element) => {
    await Promise.allSettled(element.getAnimations().map((animation) => animation.finished))
  })
  const metrics = await dialog.evaluate((element) => {
    const box = element.getBoundingClientRect()
    const overflow = [element, ...element.querySelectorAll("*")].filter((child) =>
      child.clientWidth && child.scrollWidth > child.clientWidth + 1 &&
      (child === element || ["auto", "scroll"].includes(getComputedStyle(child).overflowX)))
    return {
      width: box.width, height: box.height, viewport: innerWidth,
      gutter: Math.min(box.left, innerWidth - box.right),
      inside: box.top >= -1 && box.bottom <= innerHeight + 1,
      overflow: overflow.map((child) => child.className),
    }
  })
  expect(metrics.inside).toBe(true)
  expect(metrics.overflow).toEqual([])
  if (metrics.viewport >= 640) expect(metrics.gutter).toBeGreaterThanOrEqual(16)
  if (metrics.viewport === 1440) {
    expect(metrics.width).toBeGreaterThan(960)
    expect(metrics.height).toBeGreaterThanOrEqual(600)
  }
}

export async function expectTargetInDialog(dialog: Locator, target: Locator) {
  await target.scrollIntoViewIfNeeded()
  await expect(target).toBeInViewport({ ratio: 0.99 })
  const outer = (await dialog.boundingBox())!
  const box = (await target.boundingBox())!
  expect(box.x).toBeGreaterThanOrEqual(outer.x - 1)
  expect(box.y).toBeGreaterThanOrEqual(outer.y - 1)
  expect(box.x + box.width).toBeLessThanOrEqual(outer.x + outer.width + 1)
  expect(box.y + box.height).toBeLessThanOrEqual(outer.y + outer.height + 1)
}
