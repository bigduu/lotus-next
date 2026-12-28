import { expect, test } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"

test.beforeEach(async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-chromium", "Starts with the desktop sidebar")
  await page.addInitScript(() => localStorage.setItem("bodhi_onboarded_v1", "1"))
  await installArtifactRuntime(page, standaloneScenario)
  await page.goto(standaloneScenario.entryUrl)
  await expect(page.getByRole("textbox", { name: "消息", exact: true })).toBeVisible()
})

test("restores collapsed and expanded desktop sidebars after reload", async ({ page }, info) => {
  const collapse = page.getByRole("button", { name: "收起侧栏", exact: true })
  const menu = page.getByRole("banner").getByRole("button", { name: "菜单", exact: true })

  await expect(collapse).toBeVisible()
  await collapse.click()
  await expect(menu).toBeVisible()
  await page.reload()
  await expect(menu).toBeVisible()
  await expect(collapse).toBeHidden()
  await info.attach("Desktop sidebar collapsed after reload", {
    body: await page.screenshot({ animations: "disabled" }), contentType: "image/png",
  })

  await menu.click()
  await expect(collapse).toBeVisible()
  await page.reload()
  await expect(collapse).toBeVisible()
  await expect(menu).toBeHidden()
  await info.attach("Desktop sidebar expanded after reload", {
    body: await page.screenshot({ animations: "disabled" }), contentType: "image/png",
  })
})

test("the mobile drawer can open without changing the desktop preference", async ({ page }) => {
  const collapse = page.getByRole("button", { name: "收起侧栏", exact: true })
  const menu = page.getByRole("banner").getByRole("button", { name: "菜单", exact: true })
  const sidebar = page.locator('[data-slot="sidebar"]')

  await collapse.click()
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(menu).toHaveAttribute("aria-expanded", "false")
  await menu.click()
  await expect(menu).toHaveAttribute("aria-expanded", "true")
  await expect(sidebar).toBeInViewport({ ratio: 0.99 })
  await page.reload()
  await expect(menu).toHaveAttribute("aria-expanded", "false")
  await expect(sidebar).toHaveJSProperty("inert", true)

  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(collapse).toBeHidden()
  await expect(menu).toBeVisible()
  await menu.click()
  await expect(collapse).toBeVisible()
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(menu).toHaveAttribute("aria-expanded", "false")
})

test("the narrow sidebar keeps creation, search and keyboard actions within reach", async ({ page }) => {
  await page.getByRole("separator", { name: "调整侧栏宽度" }).press("Home")
  const sidebar = page.getByRole("complementary", { name: "会话", exact: true })
  await expect(sidebar).toHaveJSProperty("clientWidth", 220)
  const create = sidebar.getByRole("button", { name: "新建会话", exact: true })
  const more = sidebar.getByRole("button", { name: "更多新建选项", exact: true })
  await create.press("Tab")
  await expect(more).toBeFocused()
  await more.press("Enter")
  await expect(page.getByRole("menuitem", { name: "新建项目" })).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(more).toBeFocused()

  const search = sidebar.getByPlaceholder("搜索会话")
  await search.fill("All-surface")
  const session = sidebar.getByRole("button", { name: "All-surface acceptance", exact: true })
  await expect(session).toBeInViewport({ ratio: 1 })
  // Measure the first paint after Tab even when the lazy trigger replaces the initial button.
  const firstFrame = await session.evaluateHandle((button) => ({
    opacity: new Promise<string | undefined>(resolve => {
      button.addEventListener("keydown", () => requestAnimationFrame(() => {
        const action = button.closest("[data-sidebar-session]")?.querySelector('[aria-haspopup="menu"]:focus-visible')
        resolve(action ? getComputedStyle(action).opacity : undefined)
      }), { once: true })
    }),
  }))
  await session.press("Tab")
  const menu = sidebar.getByRole("button", { name: "会话操作", exact: true }).last()
  await expect(menu).toBeFocused()
  await expect(menu).toHaveCSS("opacity", "1")
  await expect(sidebar).toHaveJSProperty("scrollWidth", 220)
  expect(await firstFrame.evaluate(frame => frame.opacity)).toBe("1")
  await page.keyboard.press("Enter")
  await expect(page.getByRole("menuitem", { name: "复制会话 ID", exact: true })).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(menu).toBeFocused()
  await expect(menu).toHaveCSS("opacity", "1")
})

test("compact navigation expands on desktop and yields to the mobile drawer", async ({ page }) => {
  const rail = page.locator("[data-compact-navigation]")
  const collapse = page.getByRole("button", { name: "收起侧栏", exact: true })
  await collapse.click()
  await expect(rail).toBeInViewport()
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(rail).toHaveCount(0)
  await page.setViewportSize({ width: 1440, height: 900 })
  await rail.getByRole("button", { name: "展开侧栏" }).click()
  await expect(collapse).toBeVisible()
  await expect(rail).toHaveCount(0)
})
