import { expect, test } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"

test("phone touch menu opens the session rename editor and saves the title", async ({ page }, info) => {
  test.skip(info.project.name !== "phone-chromium", "Phone sidebar touch interaction")
  await page.setViewportSize({ width: 390, height: 844 })
  await page.addInitScript(() => localStorage.setItem("bodhi_onboarded_v1", "1"))
  const observation = await installArtifactRuntime(page, standaloneScenario)
  await page.goto(standaloneScenario.entryUrl, { waitUntil: "domcontentloaded" })
  await expect(page.getByRole("textbox", { name: "消息", exact: true })).toBeVisible()

  await page.getByRole("button", { name: "菜单", exact: true }).tap()
  const sidebar = page.locator('[data-slot="sidebar"]')
  await expect(sidebar).toBeInViewport({ ratio: 0.99 })
  const sessionId = "all-surface-session"
  const row = sidebar.locator(`[data-sidebar-session="${sessionId}"]`)
  await row.getByRole("button", { name: "会话操作", exact: true }).tap()
  await page.getByRole("menuitem", { name: "重命名", exact: true }).tap()

  const editor = sidebar.getByRole("textbox", { name: "重命名", exact: true })
  await expect(editor).toBeFocused()
  await expect(editor).toHaveValue("All-surface acceptance")
  const screenshot = info.outputPath("phone-session-rename.png")
  await page.screenshot({ path: screenshot, animations: "disabled" })
  await info.attach("Phone session rename editor", { path: screenshot, contentType: "image/png" })

  const title = "Renamed from the phone sidebar"
  await editor.fill(title)
  const [update] = await Promise.all([
    page.waitForRequest((request) => request.method() === "PATCH"
      && new URL(request.url()).pathname === `/api/v1/sessions/${sessionId}`),
    editor.press("Enter"),
  ])
  expect(update.postDataJSON()).toEqual({ title })
  await expect(row.getByRole("button", { name: title, exact: true })).toBeInViewport()
  expect(observation.pageErrors).toEqual([])
})
