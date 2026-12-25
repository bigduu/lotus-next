import { expect, test, type Page } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"

async function omitModernStyles(page: Page) {
  await page.evaluate(() => {
    function visit(sheet: CSSStyleSheet | CSSGroupingRule) {
      for (const rule of Array.from(sheet.cssRules)) {
        if (rule instanceof CSSMediaRule && /width\s*[<>]/.test(rule.conditionText)) {
          rule.media.mediaText = "not all"
        } else if (rule instanceof CSSStyleRule) {
          rule.style.removeProperty("translate")
          for (const key of Array.from(rule.style)) {
            if (/dvh/.test(rule.style.getPropertyValue(key))) rule.style.removeProperty(key)
          }
        } else if (rule instanceof CSSGroupingRule) visit(rule)
      }
    }
    for (const sheet of Array.from(document.styleSheets)) visit(sheet)
  })
}

test("desktop navigation and diagram work without range queries, translate or dvh", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-chromium")
  await page.setViewportSize({ width: 1200, height: 830 })
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_next_last_session", "all-surface-session")
  })
  await installArtifactRuntime(page, standaloneScenario, [{
    id: "chart", role: "assistant", created_at: "2026-10-24T00:00:00Z",
    content: "```mermaid\nflowchart LR\nA[Start] --> B[Done]\n```",
  }])
  await page.goto(standaloneScenario.entryUrl)
  const sidebar = page.locator("#sidebar-navigation")
  const open = page.getByRole("button", { name: "展开查看", exact: true })
  const menu = page.getByRole("banner").getByRole("button", { name: "菜单", exact: true })
  await expect(open).toBeVisible()
  await expect(sidebar).toBeVisible()
  await omitModernStyles(page)
  await page.getByRole("separator", { name: "调整侧栏宽度" }).press("Home")
  await expect(sidebar).toHaveJSProperty("clientWidth", 220)
  await expect(menu).toBeHidden({ timeout: 1200 })
  await sidebar.getByRole("button", { name: "收起侧栏" }).press("Enter")
  await expect(sidebar).toBeHidden({ timeout: 1200 })
  await expect(sidebar).toHaveJSProperty("inert", true)
  await expect(menu).toBeFocused()
  await open.press("Enter")
  const dialog = page.getByRole("dialog", { name: "Mermaid 图表" })
  await expect(dialog).toBeInViewport({ ratio: 1 })
  await expect(dialog.getByRole("img")).toBeInViewport({ ratio: 1 })
  await page.keyboard.press("Escape")
  await expect(open).toBeFocused()
  await menu.click()
  await expect(sidebar).toHaveJSProperty("clientWidth", 220)
  await expect(open).toBeVisible()
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(sidebar).not.toBeInViewport()
  await expect(sidebar).toHaveJSProperty("inert", true)
  await menu.press("Enter")
  await expect(sidebar).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(sidebar).not.toBeInViewport()
  await expect(sidebar).toHaveJSProperty("inert", true)
  await expect(menu).toBeFocused()
})

test("first-run setup shares both composer edges with the guide", async ({ page }) => {
  await installArtifactRuntime(page, standaloneScenario, [], { providerInstancesResponse: { instances: [] } })
  await page.route("**/api/v1/bamboo/setup/status", (route) => route.fulfill({ json: {
    is_complete: false, model_setup_in_app: true, has_proxy_config: false, has_proxy_env: false, message: "",
  } }))
  await page.route("**/api/v1/sessions?*", (route) => route.fulfill({ json: { sessions: [], total: 0, limit: 200, offset: 0 } }))
  await page.goto(standaloneScenario.entryUrl)
  const setup = page.getByText("连接一个模型，即可发送首条消息。")
  const guide = page.getByRole("heading", { name: "找到消息输入框" })
  const composer = page.locator("[data-composer-surface]")
  const configure = page.getByRole("button", { name: "配置模型", exact: true })
  await expect(setup).toBeVisible()
  await expect(guide).toBeVisible()
  await expect(composer).toBeVisible()
  const bounds = (await composer.boundingBox())!
  expect((await guide.boundingBox())!.x).toBeCloseTo(bounds.x, 0)
  expect((await setup.boundingBox())!.x).toBeCloseTo(bounds.x, 0)
  const action = (await configure.boundingBox())!
  expect(action.x + action.width).toBeCloseTo(bounds.x + bounds.width, 0)
})

test("sidebar keyboard focus follows the active discussion and Ledger", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-chromium")
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", "en-US")
  })
  await installArtifactRuntime(page, standaloneScenario, [], {
    sessionFeatures: ["agent_discussions_v1"], bootstrapCapabilities: ["ledger.todos.v1"],
    bootstrapRequestState: "local_bypass",
  })
  const room = { group_id: "focus-room", title: "Focus", member: { id: "reader", name: "Lee", role: "" },
    local_members: [], can_add_members: false }
  await page.route("**/api/v1/discussions", route => route.fulfill({ json: [room] }))
  await page.route("**/api/v1/discussions/focus-room**", route => route.fulfill({ json: {
    ...room, members: [room.member], last_sequence: 0, messages: [],
  } }))
  await page.route("**/api/v1/ledger/**", route => route.fulfill({ json: { items: [], alerts: [], pending: 0 } }))
  await page.goto(standaloneScenario.entryUrl)
  const sidebar = page.locator("#sidebar-navigation")
  await sidebar.locator('[data-discussion-row="focus-room"]').click()
  await expect(page.locator("[data-discussion-channel]")).toBeVisible()
  await omitModernStyles(page)
  for (const label of ["Menu", "Open navigation"]) {
    if (label === "Open navigation") {
      await sidebar.getByRole("button", { name: /^Ledger/ }).click()
      await expect(page.getByRole("heading", { name: "Ledger" })).toBeVisible()
    }
    const menu = page.getByRole("button", { name: label, exact: true })
    await expect(menu).toBeHidden({ timeout: 1200 })
    await sidebar.getByRole("button", { name: "Collapse sidebar" }).press("Enter")
    await expect(menu).toBeFocused()
    await menu.press("Enter")
    await expect(sidebar).toBeFocused()
    await page.setViewportSize({ width: 390, height: 844 })
    await menu.press("Enter")
    await expect(sidebar).toBeFocused()
    await page.keyboard.press("Escape")
    await expect(menu).toBeFocused()
    await page.setViewportSize({ width: 1200, height: 830 })
    await expect(sidebar).toBeInViewport()
  }
})
