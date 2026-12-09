import { expect, test } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"

const externalUrl = "https://example.test/docs"
const openerName = "External link fixture"
const confirmation = '[data-streamdown="link-safety-modal"]'

for (const theme of ["light", "dark"] as const) {
  test(`the first Escape closes a Markdown link confirmation in ${theme}`, async ({ page }, info) => {
    test.skip(info.project.name !== "desktop-chromium", "desktop keyboard focus handoff")
    await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" })
    await page.addInitScript(({ mode, confirmation }) => {
      localStorage.setItem("bodhi_onboarded_v1", "1")
      localStorage.setItem("copilot_ui_theme_v1", mode)
      // Hold only the initial focus transfer to a control, not focus on the
      // panel itself. Release when the real first Escape has a target.
      const focus = HTMLElement.prototype.focus
      let holdInitialFocus = true
      const release = (event: KeyboardEvent) => {
        if (event.key !== "Escape") return
        holdInitialFocus = false
        document.removeEventListener("keydown", release, true)
      }
      document.addEventListener("keydown", release, true)
      HTMLElement.prototype.focus = function (...options) {
        const panel = this.closest(confirmation)
        if (holdInitialFocus && panel && this !== panel && !panel.contains(document.activeElement)) return
        return focus.apply(this, options)
      }
    }, { mode: theme, confirmation })

    const observation = await installArtifactRuntime(page, standaloneScenario, [{
      id: "external-link-escape", role: "assistant", content: `[${openerName}](${externalUrl})`,
      created_at: "2026-10-22T00:00:00Z",
    }])
    await page.goto(standaloneScenario.entryUrl)
    const opener = page.getByRole("link", { name: openerName, exact: true })
    const dialog = page.locator(confirmation)
    await opener.focus()
    await page.keyboard.press("Enter")
    await expect(dialog).toBeVisible()
    await expect(dialog).toContainText(externalUrl)
    await page.keyboard.press("Escape")
    await expect(dialog).toHaveCount(0, { timeout: 2_000 })
    await expect(opener).toBeFocused()

    // The nested menu keeps the first Escape for itself. The outer dialog
    // only takes the next key after keyboard focus returns from the menu.
    await page.keyboard.press("Enter")
    await dialog.getByRole("button", { name: /^(Open link|打开链接)$/i }).click()
    const menu = page.getByRole("menu")
    await expect(menu).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(menu).toHaveCount(0)
    await expect(dialog).toBeVisible()
    await expect.poll(() => dialog.evaluate(node => node.contains(document.activeElement))).toBe(true)
    await page.keyboard.press("Escape")
    await expect(dialog).toHaveCount(0)
    await expect(opener).toBeFocused()

    await expect(page).toHaveURL(standaloneScenario.entryUrl)
    expect(observation.httpRequests.some(({ url }) => url === externalUrl)).toBe(false)
  })
}
