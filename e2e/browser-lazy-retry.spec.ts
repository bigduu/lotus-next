import { expect, test } from "@playwright/test"
import { artifactFileForSource, installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"
import { workbenchPanel } from "./support/workbench.js"

for (const entry of ["launcher", "assistant link", "dismissed link"]) test(`Browser loads after a ${entry} without changing the remote session`, async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium", "desktop chunk recovery scenarios")
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_next_last_session", "all-surface-session")
  })
  await installArtifactRuntime(page, standaloneScenario, entry !== "launcher" ? [{
    id: "assistant-link", role: "assistant", content: "[Open issue](https://github.com/bigduu/lotus-next/issues/11)",
    created_at: "2026-09-25T00:00:00Z",
  }] : [])
  const original = await artifactFileForSource("src/solid/workbench/browser/BrowserPane.tsx")
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  const downloads = [original]
  if (entry !== "dismissed link") downloads.push(original + "?browser-retry=1")
  if (entry === "assistant link") downloads.push(original + "?browser-retry=2")
  const assetRequests: string[] = []
  const browserRequests: { method: string; path: string }[] = []
  let navigations = 0
  page.on("framenavigated", (frame) => { if (frame === page.mainFrame()) navigations += 1 })
  await page.route("**/assets/BrowserPane-*.js*", async (route) => {
    const url = new URL(route.request().url())
    const requested = url.pathname.slice(1) + url.search
    assetRequests.push(requested)
    if (entry === "dismissed link") await held
    return requested === downloads.at(-1) ? route.fallback() : route.abort("failed")
  })
  await page.route("**/api/v1/browser/sessions/all-surface-session**", (route) => {
    const { pathname: path } = new URL(route.request().url())
    const method = route.request().method()
    browserRequests.push({ method, path })
    if (method !== "GET" || path.endsWith("/frame")) return route.fulfill({ status: 405 })
    return route.fulfill({ json: {
      page_epoch: 2, frame_seq: 0, active_tab_id: null, tabs: [], url: "", title: "",
      viewport: { width: 640, height: 480 }, can_go_back: false, can_go_forward: false,
    } })
  })

  await page.goto(standaloneScenario.entryUrl, { waitUntil: "domcontentloaded" })
  await expect(page.getByRole("button", { name: "All-surface acceptance", exact: true })).toHaveAttribute("aria-current", "page")
  const panel = workbenchPanel(page)
  if (entry === "launcher") {
    await page.getByRole("button", { name: "打开侧边面板" }).click()
    await expect(panel.getByText("还没有打开内容")).toBeVisible()
    expect(assetRequests).toEqual([])
    expect(browserRequests).toEqual([])
    await panel.getByRole("button", { name: /浏览器.*输入网址后打开/ }).click()
  } else {
    await page.locator('[data-streamdown="link"]', { hasText: "Open issue" }).click()
    await page.getByRole("dialog", { name: "打开外部链接？" }).getByRole("button", { name: "打开链接" }).click()
    await page.getByRole("menuitem", { name: "在应用内打开" }).click()
  }
  if (entry === "dismissed link") {
    try {
      await expect.poll(() => assetRequests).toEqual([original])
      await panel.getByRole("button", { name: "收起工作面板" }).click()
      await expect(panel).toBeHidden()
    } finally {
      release()
    }
    await page.waitForLoadState("networkidle")
    await page.getByRole("button", { name: "打开侧边面板" }).click()
  }
  for (let i = 1; i < downloads.length; i++) {
    await expect(panel.getByRole("alert").filter({ hasText: "浏览器面板加载失败" })).toBeVisible()
    expect(assetRequests).toEqual(downloads.slice(0, i))
    expect(browserRequests).toEqual([])
    expect(navigations).toBe(1)
    await panel.getByRole("button", { name: "重试", exact: true }).click()
  }
  await expect(panel.getByText("还没有打开网页")).toBeVisible()
  expect(assetRequests).toEqual(downloads)
  expect(navigations).toBe(1)
  expect(browserRequests).not.toEqual([])
  expect(browserRequests.filter(({ method, path }) => method !== "GET" || path.endsWith("/frame"))).toEqual([])
})
