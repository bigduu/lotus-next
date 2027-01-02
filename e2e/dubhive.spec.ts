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

test("Dubhive bindings isolate two targets on one Client and require a refresh after a stale save", async ({ page }, info) => {
  await page.addInitScript(() => localStorage.setItem("bodhi_onboarded_v1", "1"))
  await installArtifactRuntime(page, standaloneScenario, [], { bootstrapRequestState: "local_bypass" })
  const clients = ["alpha", "beta"].map(name => ({
    device_id: "station", name: "Station", profile: "", target_id: name, target_name: "Hub " + name,
    projects: [{ id: name, name: "Project " + name, key: name === "beta" ? "key-b" : null }],
  }))
  let stale = true
  await page.route("**/api/v1/dubhive/clients", async route => {
    if (route.request().method() === "GET") return route.fulfill({ json: { clients } })
    const data = route.request().postDataJSON()
    expect(data).toEqual({ device_id: "station", profile: "", target_id: "alpha", expected: clients[0].projects[0].key ?? "",
      project_id: "alpha" })
    if (stale) {
      stale = false
      return route.fulfill({ status: 409, json: { error: "conflict" } })
    }
    clients[0].projects[0].key = data.expected ? null : "key-a"
    await route.fulfill({ json: { key: clients[0].projects[0].key ?? "" } })
  })
  await page.goto(standaloneScenario.entryUrl)
  if (info.project.name === "phone-chromium") await page.getByRole("button", { name: "菜单", exact: true }).click()
  const project = page.getByTestId("dubhive-project")
  const client = page.getByTestId("dubhive-client")
  const save = page.getByTestId("dubhive-save")
  await page.getByTestId("dubhive-settings").click()
  await expect(project).toHaveValue("")
  await client.selectOption("1")
  await expect(project).toHaveValue("beta")
  await expect(save).toHaveText("撤销授权")
  await client.selectOption("0")
  await project.selectOption("alpha")
  await save.click()
  await expect(page.getByRole("alert").filter({ hasText: "未能确认" })).toBeVisible()
  await page.getByRole("button", { name: "重试", exact: true }).click()
  await expect(project).toHaveValue("")
  await project.selectOption("alpha")
  await save.click()
  await expect(page.getByText("已保存", { exact: true })).toBeVisible()
  await expect(client).toHaveValue("0")
  await expect(project).toHaveValue("alpha")
  await page.screenshot({ path: info.outputPath("binding.png"), animations: "disabled", scale: "css" })
  await client.selectOption("1")
  await client.selectOption("0")
  await expect(save).toHaveText("撤销授权")
  await save.click()
  await expect.poll(() => clients.map(c => c.projects[0].key)).toEqual([null, "key-b"])
})

test("the Dubhive workspace only trusts the embedded board and preserves the open chat", async ({ page, context }, info) => {
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_next_last_session", "all-surface-session")
  })
  await installArtifactRuntime(page, standaloneScenario, [], { bootstrapRequestState: "local_bypass" })
  await context.route("http://127.0.0.1:4317/**", route => route.fulfill({
    contentType: "text/html",
    body: "<title>Dubhive</title><p>Board</p>",
  }))
  await page.goto(standaloneScenario.entryUrl)
  const banner = page.getByRole("banner")
  await expect(banner).toContainText("All-surface acceptance")
  if (info.project.name === "phone-chromium") await page.getByRole("button", { name: "菜单", exact: true }).click()
  await page.getByTestId("dubhive-workspace-open").click()
  const sign = page.getByTestId("dubhive-login")
  await expect(sign).toBeVisible()
  const frame = page.getByTestId("dubhive-frame")
  await expect(frame).toHaveAttribute("src", /layout=board&lotusEmbed=1/)
  await page.evaluate(() => window.dispatchEvent(new MessageEvent("message", {
    origin: "http://127.0.0.1:4317", source: window, data: { type: "dubhive:workspace", status: "ready" },
  })))
  await expect(frame).toBeHidden()
  await frame.contentFrame().locator("body").evaluate(() => {
    window.parent.postMessage({ type: "dubhive:workspace", status: "ready" }, new URLSearchParams(location.search).get("lotusOrigin")!)
  })
  await expect(frame).toBeVisible()
  await expect(sign).toBeHidden()
  await page.getByTestId("dubhive-back").click()
  await expect(banner).toContainText("All-surface acceptance")
})
