import { readFileSync } from "node:fs"
import { expect, test } from "@playwright/test"
import { embeddedScenario, installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"

for (const mode of ["light", "dark"] as const) {
  for (const scenario of [standaloneScenario, embeddedScenario]) {
    test(`Settings utilities load once on ${scenario.name} open in ${mode}`, async ({ page }) => {
      const manifest = JSON.parse(readFileSync("dist/asset-manifest.json", "utf8"))
      const styles = manifest["src/solid/settings/SettingsPage.tsx"].css as string[]
      expect(styles).toHaveLength(1)
      const sheet = styles[0]!
      const css = readFileSync("dist/" + sheet, "utf8")
      expect(css).toContain(".settings-layout")
      expect(css).toContain(".md\\:flex")
      const startup = manifest["index.html"].css.map((path: string) => readFileSync("dist/" + path, "utf8")).join("")
      expect(startup).not.toContain(".md\\:flex")
      for (const shared of [".flex{", ".py-0{", ".max-w-xl{"]) {
        expect(css).not.toContain(shared)
        expect(startup).toContain(shared)
      }
      await page.addInitScript(theme => {
        localStorage.setItem("bodhi_onboarded_v1", "1")
        localStorage.setItem("lotus_ui_locale_v1", "zh-CN")
        localStorage.setItem("copilot_ui_theme_v1", theme)
      }, mode)
      const observation = await installArtifactRuntime(page, scenario)
      const requests = () => observation.staticUrls.filter(url => url.endsWith("/" + sheet))
      const surface = scenario.embedded ? page.frameLocator('iframe[title="Lotus Next embedded surface"]') : page
      const title = surface.getByRole("heading", { name: "系统设置", exact: true })
      const composer = surface.getByRole("textbox", { name: "消息", exact: true })
      const phone = (page.viewportSize()?.width ?? 0) < 768
      const menu = surface.getByRole("button", { name: "菜单", exact: true })
      const settings = surface.getByRole("button", { name: "系统设置", exact: true })
      const open = async () => {
        if (phone && scenario.embedded) {
          // Enter can arrive after a control takes focus but before the drawer's
          // opening frame finishes. Put focus first in that frame and send the
          // key to the active element without Locator.press refocusing it.
          await surface.locator("#sidebar-navigation button").filter({ hasText: "系统设置" }).evaluate(button => {
            window.addEventListener("click", () => requestAnimationFrame(() => button.focus()), { capture: true, once: true })
          })
          await menu.click()
          await expect(settings).toBeFocused()
          await page.keyboard.press("Enter")
        } else {
          if (phone) await menu.click()
          await settings.press("Enter")
        }
      }
      await page.goto(scenario.entryUrl + (scenario.embedded ? "" : "#settings/general"))
      if (scenario.embedded) {
        await expect(composer).toBeVisible()
        expect(requests()).toEqual([])
        await open()
      }
      await expect(title).toBeFocused()
      const search = surface.getByRole("textbox", { name: "搜索设置" })
      await expect(search).toBeVisible()
      await expect(surface.locator("html")).toHaveClass(mode === "dark" ? /\bdark\b/ : /^(?!.*\bdark\b)/)
      await expect(surface.locator(".settings-search button")).toHaveCSS("display",
        (page.viewportSize()?.width ?? 0) >= 768 ? "flex" : "none")
      await search.press("Tab")
      await page.keyboard.press("Shift+Tab")
      await expect(search).toBeFocused()
      await expect(surface.locator(".settings-search")).not.toHaveCSS("box-shadow", "none")
      const back = surface.getByRole("button", { name: "返回聊天", exact: true })
      await back.click()
      await expect(composer).toBeVisible()
      if (phone && scenario.embedded) await expect(menu).toBeFocused()
      await open()
      await expect(title).toBeFocused()
      await expect(search).toBeVisible()
      if (phone && scenario.embedded) {
        // Reopen before the pending Settings return-focus callback runs.
        await back.evaluate(async button => {
          // Let Solid commit each inert change before the next action, all
          // before the browser runs the queued animation frame.
          if (!(button instanceof HTMLButtonElement)) throw new Error("Expected the return-to-chat button")
          button.click()
          await Promise.resolve()
          document.querySelector<HTMLButtonElement>('button[aria-controls="sidebar-panel"]')!.click()
          await Promise.resolve()
          document.getElementById("sidebar-new-session")!.focus()
          await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
        })
        await expect(surface.locator("#sidebar-new-session")).toBeFocused()
        await page.keyboard.press("Escape")
        await expect(menu).toBeFocused()
      }
      expect(requests()).toEqual([scenario.origin + scenario.appPath + sheet])
      expect(observation.pageErrors).toEqual([])
      expect(observation.errorResponses).toEqual([])
    })
  }
}
