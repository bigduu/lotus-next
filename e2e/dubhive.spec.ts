import { expect, test } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"

test("Dubhive opens independently and Lotus leaves the conversation and old ticket data alone", async ({ page, context }, info) => {
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_next_last_session", "all-surface-session")
  })
  await installArtifactRuntime(page, standaloneScenario, [], {
    bootstrapCapabilities: ["tickets.default_supervisor_ingress.v1", "projects.manager_goals.v1"],
    bootstrapRequestState: "local_bypass",
  })
  const legacy: string[] = []
  page.on("request", request => {
    const path = new URL(request.url()).pathname
    if (/\/api\/v1\/(tickets\/|projects\/[^/]+\/(manager|scan|goals)|personal\/project-reports)/.test(path)) legacy.push(path)
  })
  if (!process.env.LOTUS_E2E_REAL_DUBHIVE) await context.route("http://127.0.0.1:4317/**", route => route.fulfill({ contentType: "text/html", body: "<title>Dubhive</title>" }))
  await page.goto(standaloneScenario.entryUrl)
  const banner = page.getByRole("banner")
  await expect(banner).toContainText("All-surface acceptance")
  if (info.project.name === "phone-chromium") await page.getByRole("button", { name: "菜单", exact: true }).click()
  const link = page.getByTestId("dubhive-board")
  await expect(link).toHaveAttribute("href", "http://127.0.0.1:4317/")
  await expect(link).toHaveAttribute("rel", "noopener noreferrer")
  await expect(link).toContainText("Dubhive")
  await expect.poll(() => link.evaluate(node => node.getBoundingClientRect().left)).toBeGreaterThanOrEqual(0)
  await page.screenshot({ path: info.outputPath("dubhive.png"), animations: "disabled", scale: "css" })
  const [tab] = await Promise.all([context.waitForEvent("page"), link.click()])
  await expect(tab).toHaveTitle(process.env.LOTUS_E2E_REAL_DUBHIVE ? /Dubhive · 枢巢/ : "Dubhive")
  if (process.env.LOTUS_E2E_REAL_DUBHIVE) {
    await expect(tab.locator("body")).not.toBeEmpty()
    await tab.screenshot({ path: info.outputPath("dubhive-hub.png"), animations: "disabled", scale: "css" })
  }
  expect(await tab.evaluate(() => [window.opener, document.referrer])).toEqual([null, ""])
  await tab.close()
  await expect(banner).toContainText("All-surface acceptance")
  expect(legacy).toEqual([])
})
