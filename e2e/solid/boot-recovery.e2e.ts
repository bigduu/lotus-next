import { expect, test, type Page } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "../support/artifactRuntime.js"

const endpoint = encodeURIComponent(standaloneScenario.origin + "/api/v1")
const workbench = "lotus-next.workbench.v1:" + endpoint + ":session%3Aone"
const environment = "lotus-next.environment.v1:" + endpoint + ":session-2"
const otherBackend = "lotus-next.workbench.v1:" + encodeURIComponent("https://other.example/api/v1") + ":session"
const layout = { [workbench]: "saved workbench", [environment]: "closed" }
const saved = { [otherBackend]: "other workbench", [workbench + ":draft"]: "keep", lotus_ui_locale_v1: "zh-CN" }

async function failUI(page: Page, blocked = false) {
  await installArtifactRuntime(page, standaloneScenario)
  await page.addInitScript(({ data, blocked, workbench }) => {
    if (!sessionStorage.getItem("seeded")) {
      sessionStorage.setItem("seeded", "1")
      sessionStorage.setItem(workbench + ":side-chat-draft", "unsent")
      for (const [key, value] of Object.entries(data)) localStorage.setItem(key, value)
    }
    localStorage.setItem("bodhi_onboarded_v1", "1")
    if (blocked) Storage.prototype.removeItem = () => { throw new Error("Storage blocked") }
  }, { data: { ...layout, ...saved }, blocked, workbench })
  await page.route("**/SolidApp-*.js", route => route.fulfill({
    contentType: "text/javascript",
    body: 'export function SolidApp() { throw new Error("fixture render failure") }',
  }), { times: 1 })
  await page.goto(standaloneScenario.entryUrl)
  await expect(page.getByRole("alert")).toContainText("Lotus Next 无法启动")
}

for (const reset of [false, true]) {
  test(reset ? "reset layout recovers this backend without clearing drafts" : "reload retries the app without deleting layout", async ({ page }, info) => {
    await failUI(page)
    if (reset) await info.attach("Startup recovery", { body: await page.screenshot(), contentType: "image/png" })
    await page.getByRole("button", { name: reset ? "重置布局" : "重新加载", exact: true }).click()
    await expect(page.getByRole("textbox", { name: "消息", exact: true })).toBeVisible()
    expect(await page.evaluate(keys => Object.fromEntries(keys.map(key => [key, localStorage.getItem(key)])),
      Object.keys({ ...layout, ...saved }))).toEqual({
      ...saved, ...(reset ? { [workbench]: null, [environment]: null } : layout),
    })
    expect(await page.evaluate(key => sessionStorage.getItem(key + ":side-chat-draft"), workbench)).toBe("unsent")
  })
}

test("a blocked layout reset leaves manual reload available", async ({ page }) => {
  await failUI(page, true)
  await page.getByRole("button", { name: "重置布局" }).click()
  await expect(page.getByRole("alert")).toContainText("无法重置布局")
  await page.getByRole("button", { name: "重新加载" }).click()
  await expect(page.getByRole("textbox", { name: "消息", exact: true })).toBeVisible()
})
