import { expect, test } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"

for (const locale of ["en-US", "zh-CN"]) {
  test(`composer omits the standalone mode introduction and retains status announcements (${locale})`, async ({ page }, testInfo) => {
    await page.addInitScript((locale) => {
      localStorage.setItem("bodhi_onboarded_v1", "1")
      localStorage.setItem("lotus_ui_locale_v1", locale)
      localStorage.setItem("lotus_next_last_session", "all-surface-session")
    }, locale)
    const observation = await installArtifactRuntime(page, standaloneScenario)
    await page.goto(standaloneScenario.entryUrl)
    await expect(page.getByRole("banner")).toContainText("All-surface acceptance")
    const english = locale === "en-US"
    const permission = page.getByRole("combobox", { name: english ? /^Permission mode · .+$/ : /^权限模式 · .+$/ })
    await expect(permission).toBeEnabled()
    await expect(permission).toHaveAccessibleName(english ? "Permission mode · Use policy" : "权限模式 · 按需确认")
    await expect(permission).toHaveText(english ? "Use policy" : "按需确认")
    await expect(permission).toHaveAttribute("data-slot", "select-trigger")
    await expect(permission).toHaveAttribute("aria-haspopup", "listbox")
    await permission.focus()
    await page.keyboard.press("ArrowDown")
    const options = page.getByRole("listbox")
    await expect(options).toBeVisible()
    await expect(options.locator("..")).toHaveClass(/bg-popover/)
    await expect(options).toHaveAccessibleDescription(english ? "This session" : "当前会话")
    const labels = english ? ["Use policy", "Forced only", "Skip prompts"] : ["按需确认", "仅强制确认", "不再询问"]
    const hints = english ? [/approval policy/, /Mandatory confirmations/, /Hard denials/] : [/审批策略/, /强制确认规则/, /硬性拒绝/]
    await expect(options.getByRole("option")).toHaveCount(3)
    for (const [index, label] of labels.entries()) {
      const option = options.getByRole("option", { name: label, exact: true })
      await expect(option.getByText(hints[index])).toBeVisible()
      await expect(option).toHaveAccessibleDescription(hints[index])
    }
    await testInfo.attach(`permission-options-${locale}`, { body: await page.screenshot({ animations: "disabled", path: testInfo.outputPath(`permission-options-${locale}.png`) }), contentType: "image/png" })
    await page.keyboard.press("Escape")
    await expect(options).toHaveCount(0)
    await expect(permission).toBeFocused()
    await expect(permission).toHaveText(english ? "Use policy" : "按需确认")
    const icon = page.getByRole("button", { name: english ? "About Ultra orchestration" : "查看 Ultra 编排说明", exact: true })
    await expect(icon).toHaveCount(0)
    await expect(page.getByRole("status").filter({ hasText: english ? "Server confirmed standard mode" : "服务器已确认普通模式" })).toHaveCount(1)
    await testInfo.attach(`compact-${locale}`, { body: await page.screenshot({ animations: "disabled", path: testInfo.outputPath(`compact-${locale}.png`) }), contentType: "image/png" })
    await expect(page.getByRole("tooltip")).toHaveCount(0)
    expect(await page.evaluate(() => {
      const browser = globalThis as unknown as { document: { documentElement: { scrollWidth: number } }; innerWidth: number }
      return browser.document.documentElement.scrollWidth <= browser.innerWidth + 1
    })).toBe(true)
    expect(observation.pageErrors).toEqual([])
  })
}

test("keeps a pending submission distinct from a running generation", async ({ page }) => {
  const id = "all-surface-session"
  await page.addInitScript((sessionId) => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", "en-US")
    localStorage.setItem("lotus_next_last_session", sessionId)
  }, id)
  const observation = await installArtifactRuntime(page, standaloneScenario)
  let release!: () => void
  const receipt = new Promise<void>((resolve) => { release = resolve })
  const operations: string[] = []
  await page.route("**/api/v1/chat", async (route) => {
    expect(route.request().postDataJSON()).toMatchObject({ session_id: id, message: "An unacknowledged draft" })
    operations.push("submit")
    await receipt
    return route.fulfill({ json: { session_id: id, message_id: "pending-message", status: "started", run_id: "accepted-run" } })
  })
  await page.route(`**/api/v1/execute/${id}`, (route) => {
    operations.push("execute")
    return route.fulfill({ json: { session_id: id, status: "started", run_id: "accepted-run", events_url: "/v2/stream" } })
  })

  await page.goto(standaloneScenario.entryUrl)
  await expect(page.getByRole("banner")).toContainText("All-surface acceptance")
  const editor = page.getByRole("textbox", { name: "Messages", exact: true })
  const send = page.getByRole("button", { name: "Send message", exact: true })
  const stop = page.getByRole("button", { name: "Stop generation", exact: true })
  const pending = page.getByRole("button", { name: "Sending", exact: true })
  await editor.fill("An unacknowledged draft")
  await send.click()
  try {
    await expect(pending).toBeDisabled()
    await expect(send).toHaveCount(0)
    await expect(stop).toHaveCount(0)
    await expect(editor).toHaveAttribute("aria-busy", "true")
    await editor.press("Enter")
    await expect.poll(() => operations).toEqual(["submit"])
  } finally {
    release()
  }
  await expect.poll(() => operations).toEqual(["submit"])
  await expect(pending).toHaveCount(0)
  await expect(stop).toBeEnabled()

  const create = page.getByRole("button", { name: "New Session", exact: true })
  const menu = page.getByRole("button", { name: "Menu", exact: true })
  if (await menu.isVisible()) {
    const bounds = await create.boundingBox()
    if (!bounds || bounds.x < 0) await menu.click()
  }
  await create.click()
  await expect(page.getByRole("heading", { name: "What would you like to do?", exact: true })).toBeVisible()
  await expect(stop).toHaveCount(0)
  await expect(send).toBeVisible()
  expect(operations).toEqual(["submit"])
  expect(observation.errorResponses).toEqual([])
  expect(observation.pageErrors).toEqual([])
})
