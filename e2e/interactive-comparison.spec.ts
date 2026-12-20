import { expect, test } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"

const usage = { version: 1, title: "Model usage", columns: ["Model", "Team", "Tokens", "Success"],
  rows: [["Orchid", "Dev", 180400, "98%"], ["Iris", "Ops", 75200, "95%"],
    ["Maple", "Dev", 125700, "99%"], ["Spruce", "Ops", 47100, "90%"]],
  filter: "Team", bars: "Tokens" }
const content = "Orchid used the most tokens.\n\n```lotus-ui\n" + JSON.stringify(usage) + "\n```"

test("interactive answers replay from Markdown and keep controls local", async ({ page }, info) => {
  test.skip(info.project.name === "tablet-chromium", "covered at desktop and phone widths")
  await page.addInitScript((theme) => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("copilot_ui_theme_v1", theme)
  }, info.project.name === "desktop-chromium" ? "light" : "dark")
  const observation = await installArtifactRuntime(page, standaloneScenario, [
    { role: "assistant", content, timestamp: "2026-09-03T00:00:00.000Z" },
  ])
  await page.goto(standaloneScenario.entryUrl)
  const panel = page.locator("[data-lotus-comparison]")
  await expect(panel).toBeVisible()
  await expect(panel.getByRole("status")).toHaveText("4 / 4")
  await panel.locator("select").selectOption({ index: 1 })
  await expect(panel.getByRole("status")).toHaveText("2 / 4")
  await panel.getByRole("button").nth(1).click()
  await panel.locator("th button").nth(2).click()
  await expect(panel.locator("tbody tr")).toHaveCount(2)
  await expect(panel.locator("tbody tr").first()).toContainText("Maple")
  expect(await panel.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1)
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1)
  await page.reload()
  await expect(panel.getByRole("status")).toHaveText("4 / 4")
  const editor = page.locator('[data-composer-editor][contenteditable="true"]').first()
  await editor.fill("/visual")
  await expect(page.getByRole("option").filter({ hasText: "/visual" })).toBeVisible()
  await editor.press("Enter")
  await expect(editor).toContainText("```lotus-ui")
  await page.keyboard.insertText("my comparison")
  await expect(editor).toHaveText(/my comparison$/)
  expect(observation.pageErrors).toEqual([])
  expect(observation.consoleErrors).toEqual([])
})
