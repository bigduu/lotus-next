import { expect, test, type Page } from "@playwright/test"
import { jsPDF } from "jspdf"
import { installArtifactRuntime, secureRemoteScenario, standaloneScenario } from "./support/artifactRuntime.js"

const sid = "all-surface-session"
const workspace = "/work/session one"
const note = "./reports/本周 note.md"
const pdf = workspace + "/reports/报告 1.pdf"
const text = "# Notes\n\n<img src='https://example.test/no-fetch'>\n\nReview the workspace before the next run."
const links = [
  "[Notes](./reports/本周%20note.md)", "[Report](file:///work/session%20one/reports/报告%201.pdf)",
  "[Image](/work/session%20one/photo.png)", "[Missing](./missing.txt)", "[Denied](./other.md)",
  "[Archive](./archive.zip)", "[Docs](https://example.test/guide)", "[Section](#heading)",
].join(" · ")

async function fixture(page: Page, remote = false, supported = true) {
  const scenario = remote ? secureRemoteScenario : standaloneScenario
  await page.addInitScript(id => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", "en-US")
    localStorage.setItem("lotus_next_last_session", id)
  }, sid)
  const observation = await installArtifactRuntime(page, scenario, [
    { id: "question", role: "user", content: "Which files changed?", created_at: "2026-09-03T00:00:00.000Z" },
    { id: "answer", role: "assistant", content: "## Results\n\n" + links, created_at: "2026-09-03T00:00:01.000Z" },
  ], {
    sessionWorkspacePath: workspace,
    bootstrapRequestState: remote ? "authenticated" : "local_bypass",
    bootstrapCapabilities: supported ? ["sessions.file_preview.v1"] : [],
  })
  const reads: string[] = []
  const endpoint = "**/api/v1/sessions/" + sid + "/file-preview"
  await page.route(endpoint, async route => {
    const payload = route.request().postDataJSON()
    expect(route.request().method()).toBe("POST")
    expect(payload).toEqual({ expected_created_at: "2026-09-03T00:00:00.000Z", expected_workspace: workspace,
      expected_project_id: null, path: expect.any(String) })
    reads.push(payload.path)
    if (payload.path === note) return route.fulfill({ contentType: "text/plain", body: text })
    if (payload.path === pdf) {
      const doc = new jsPDF()
      doc.text("Preview page one", 20, 30)
      doc.addPage().text("Page two", 20, 30)
      return route.fulfill({ contentType: "application/pdf", body: Buffer.from(doc.output("arraybuffer")) })
    }
    if (payload.path === workspace + "/photo.png") return route.fulfill({ contentType: "image/png",
      body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a1K0AAAAASUVORK5CYII=", "base64") })
    return route.fulfill({ status: payload.path === "./other.md" ? 403 : payload.path === "./missing.txt" ? 404 : 415 })
  })
  await page.goto(scenario.entryUrl)
  const link = (name: string) => page.getByRole("link", { name, exact: true })
  const panel = page.locator("#right-workbench [data-file-preview]")
  const close = () => panel.getByRole("button", { name: "Close preview" }).click()
  await expect(link("Report")).toBeVisible()
  expect(reads).toEqual([])
  return { link, panel, close, reads, endpoint, observation }
}

for (const remote of [false, true]) {
  test("workspace preview stays read-only on the " + (remote ? "connected Host" : "local device"), async ({ page }, info) => {
    const { link, panel, close, reads, observation } = await fixture(page, remote)
    const editor = page.locator("#lotus-message-input")
    await editor.fill("Keep this draft")
    await expect(link("Section")).toHaveAttribute("href", "#heading")
    await link("Notes").press("Enter")
    await expect(panel).toContainText(remote ? "On the connected Host" : "On this device")
    await expect(panel.locator("pre")).toHaveText(text)
    await expect(panel.locator("img, a, textarea, input, [contenteditable=true]")).toHaveCount(0)
    await expect(panel.getByRole("button", { name: "Copy path" })).toBeVisible()
    expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
    if (info.project.name.startsWith("phone")) {
      await expect(page.locator("#right-workbench")).toHaveAttribute("aria-modal", "true")
      expect((await panel.boundingBox())!.width).toBeGreaterThanOrEqual(page.viewportSize()!.width - 2)
    }
    const screenshot = info.outputPath("file-preview.png")
    await page.screenshot({ path: screenshot, animations: "disabled", scale: "css" })
    await info.attach("Read-only workspace preview", { path: screenshot, contentType: "image/png" })
    await page.keyboard.press("Escape")
    await expect(panel).toHaveCount(0)
    await link("Report").click()
    await expect(panel.getByRole("status")).toHaveText("1 / 2")
    await panel.getByRole("button", { name: "Next page" }).click()
    await expect(panel.getByRole("status")).toHaveText("2 / 2")
    await expect(panel.locator("canvas")).toBeVisible()
    await close()
    await link("Image").click()
    await expect(panel.getByRole("img")).toHaveJSProperty("naturalWidth", 1)
    await close()
    for (const [name, reason] of [["Missing", "File not found"], ["Denied", "not allowed"], ["Archive", "cannot be previewed"]]) {
      await link(name).click()
      await expect(panel.getByRole("alert")).toContainText(reason)
      await close()
    }
    await link("Docs").click()
    await expect(page.locator('[data-streamdown="link-safety-modal"]')).toContainText("https://example.test/guide")
    expect(reads).toEqual([note, pdf, workspace + "/photo.png", "./missing.txt", "./other.md", "./archive.zip"])
    expect(observation.httpRequests.some(request => request.url.includes("example.test/no-fetch"))).toBe(false)
    await page.keyboard.press("Escape")
    await expect(editor).toContainText("Keep this draft")
    expect(observation.pageErrors).toEqual([])
  })
}

test("an older Host keeps the path available without probing for file contents", async ({ page }) => {
  const { link, panel, reads } = await fixture(page, true, false)
  await link("Notes").click()
  await expect(panel.getByRole("alert")).toContainText("Preview is unavailable")
  await expect(panel).toContainText(note)
  await expect(panel.getByRole("button", { name: "Copy path" })).toBeVisible()
  expect(reads).toEqual([])
})

test("opening the subagent tree replaces a docked file preview", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-chromium", "docked header action")
  await page.setViewportSize({ width: 1680, height: 960 })
  const { link, panel, reads } = await fixture(page)
  await link("Notes").click()
  await expect(panel.locator("pre")).toHaveText(text)
  await page.getByRole("button", { name: "Open subagent tree", exact: true }).click()
  await expect(panel).toHaveCount(0)
  await expect(page.locator("#right-workbench [data-subagents-pane]")).toBeVisible()
  expect(reads).toEqual([note])
})

test("leaving the originating session discards a late file response", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-chromium", "docked session switch")
  const { link, panel, endpoint } = await fixture(page)
  let release!: () => void
  const blocked = new Promise<void>(resolve => { release = resolve })
  await page.route(endpoint, async route => {
    await blocked
    await route.fulfill({ contentType: "text/plain", body: "late workspace content" }).catch(() => {})
  })
  const read = page.waitForRequest(endpoint)
  await link("Notes").click()
  await read
  await expect(panel).toBeVisible()
  await page.locator("#sidebar-new-session").click()
  await expect(panel).toHaveCount(0)
  release()
  await page.getByRole("button", { name: "All-surface acceptance", exact: true }).click()
  await expect(link("Notes")).toBeVisible()
  await expect(page.getByText("late workspace content")).toHaveCount(0)
  await expect(panel).toHaveCount(0)
})
