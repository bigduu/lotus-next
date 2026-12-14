import { expect, test, type Page } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"

const root = "all-surface-session"
const at = "2026-09-03T00:00:00.000Z"

async function prepare(page: Page) {
  await page.addInitScript(id => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", "en-US")
    localStorage.setItem("lotus_next_last_session", id)
  }, root)
  const observation = await installArtifactRuntime(page, standaloneScenario, [
    { id: "user", role: "user", content: "Clarify the new chat button", created_at: at },
    { id: "assistant", role: "assistant", content: "", created_at: at, tool_calls: [
      { id: "call", type: "function", function: { name: "Edit", arguments: JSON.stringify({ file_path: "Sidebar.tsx" }) } },
    ] },
    { id: "result", role: "tool", tool_call_id: "call", tool_success: true, created_at: at,
      content: JSON.stringify({ operation: "Edit", file_path: "/project/Sidebar.tsx",
        diff: { unified: "@@ -7 +7 @@\n-<Button>New</Button>\n+<Button>New chat</Button>" } }) },
  ])
  await page.route("**/api/v1/task/" + root, route => route.fulfill({ json: { session_id: root, items: [
    { id: "start", description: "Outline the change", status: "completed", notes: "", depends_on: [] },
    { id: "test", description: "Check the menu", status: "in_progress", notes: "", depends_on: ["start"] },
  ] } }))
  await page.goto(standaloneScenario.entryUrl)
  const summary = page.getByRole("group", { name: "Session progress" })
  const map = summary.getByRole("button", { name: "Open task map" })
  await summary.locator(".progress-toggle").click()
  await expect(page.locator('[data-progress-task="test"]')).toContainText("Check the menu")
  await page.keyboard.press("Escape")
  const bar = (await summary.boundingBox())!, surface = (await page.locator("[data-composer-surface]").boundingBox())!
  expect(bar.x + bar.width / 2).toBeCloseTo(surface.x + surface.width / 2, 0)
  const editor = page.locator("#lotus-message-input")
  await editor.fill("Keep this draft")
  return { editor, map, panel: page.locator("#right-workbench"), observation,
    files: page.locator(".work-context").getByRole("button").filter({ hasText: "1 file" }) }
}

test("conversation actions share space and restore focus, selection and the draft", async ({ page }, info) => {
  const desktop = info.project.name === "desktop-chromium"
  if (desktop) await page.setViewportSize({ width: 1280, height: 800 })
  const { editor, map, panel, observation, files } = await prepare(page)
  const nav = page.locator("#sidebar-new-session")
  const exit = page.getByRole("button", { name: "Exit focus", exact: true })
  const enter = page.getByRole("button", { name: "Focus on conversation", exact: true })
  const fromToolbar = await enter.isVisible()
  if (fromToolbar) await enter.click()
  else {
    await page.getByRole("banner").getByRole("button", { name: "More", exact: true }).click()
    await page.getByRole("menuitem", { name: "Focus on conversation" }).click()
  }
  await expect(exit).toBeFocused()
  await expect(nav).not.toBeInViewport()
  await expect(page.getByRole("banner")).toHaveCount(0)
  await expect(editor).toHaveText("Keep this draft")
  await exit.press("Escape")
  await expect(exit).toHaveCount(0)
  const banner = page.getByRole("banner")
  await expect(banner).toBeVisible()
  if (fromToolbar) await expect(enter).toBeFocused()
  else await expect(banner.getByRole("heading")).toBeFocused()
  if (desktop) await expect(nav).toBeVisible()
  await map.click()
  const node = panel.locator('[data-task-id="test"]')
  await node.click()
  await expect(node).toHaveAttribute("aria-expanded", "true")
  if (info.project.name !== "phone-chromium") {
    await expect(nav).toBeHidden()
    await expect(panel).not.toHaveAttribute("aria-modal", "true")
    await expect(map).toHaveAttribute("aria-expanded", "true")
    if (desktop) {
      expect((await page.locator("#chat-panel").boundingBox())!.width).toBeGreaterThan(650)
      await enter.click()
      await expect(panel).toBeHidden()
      await exit.click()
      await expect(node).toHaveAttribute("aria-expanded", "true")
    } else {
      await banner.getByRole("button", { name: "More", exact: true }).click()
      await page.getByRole("menuitem", { name: "Focus on conversation" }).click()
      await expect(page.locator('[data-slot="dropdown-menu-content"]')).toHaveCount(0)
      await expect(exit).toBeFocused()
      await exit.click()
      await expect(node).toHaveAttribute("aria-expanded", "true")
      await expect(banner.getByRole("heading")).toBeFocused()
    }
  } else await expect(panel).toHaveAttribute("aria-modal", "true")
  const close = panel.getByRole("button", { name: "Collapse workbench" })
  await close.click()
  if (desktop) await expect(nav).toBeVisible()
  await files.click()
  const content = panel.locator("[data-review-scroll]")
  await expect(content).toContainText("New chat")
  await panel.getByRole("button", { name: "Before", exact: true }).click()
  await expect(content).not.toContainText("New chat")
  await panel.getByRole("button", { name: "Mark as reviewed" }).click()
  await expect(panel.getByText("Reviewed 1 / 1")).toBeVisible()
  await panel.getByRole("button", { name: "Add to draft" }).click()
  await expect(editor).toBeFocused()
  await expect(editor).toContainText("Keep this draft")
  await expect(editor).toContainText("/project/Sidebar.tsx")
  if (info.project.name === "phone-chromium") await expect(panel).toBeHidden()
  await map.click()
  await expect(node).toHaveAttribute("aria-expanded", "true")
  await close.click()
  if (desktop) await expect(nav).toBeVisible()
  expect(observation.pageErrors).toEqual([])
  expect(observation.httpRequests.filter(entry => entry.method === "POST" && entry.url.includes("/execute"))).toEqual([])
})

test("revealing navigation and resizing do not overwrite the saved sidebar preference", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-chromium")
  const { map, panel, observation } = await prepare(page)
  const nav = page.locator("#sidebar-new-session")
  await map.click()
  await expect(nav).toBeVisible()
  await page.setViewportSize({ width: 1280, height: 800 })
  await expect(nav).toBeHidden()
  await page.getByRole("banner").getByRole("button", { name: "Menu", exact: true }).click()
  await expect(nav).toBeVisible()
  await expect(panel).toBeVisible()
  const close = panel.getByRole("button", { name: "Collapse workbench" })
  await close.click()
  await map.click()
  await expect(nav).toBeHidden()
  await page.setViewportSize({ width: 1024, height: 768 })
  await page.getByRole("banner").getByRole("button", { name: "Menu", exact: true }).click()
  await expect(panel).toBeHidden()
  await expect(nav).toBeVisible()
  await page.getByRole("button", { name: "Collapse sidebar", exact: true }).click()
  await map.click()
  await close.click()
  await expect(nav).toBeHidden()
  expect(observation.pageErrors).toEqual([])
})

test("focus mode keeps the same passage in view when long messages reflow", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-chromium")
  await page.addInitScript(id => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", "en-US")
    localStorage.setItem("lotus_next_last_session", id)
  }, root)
  const observation = await installArtifactRuntime(page, standaloneScenario, Array.from({ length: 50 }, (_, index) => ({
    id: "message-" + index, role: "user", created_at: at,
    content: "Paragraph " + index + " " + "Reading longer passages across layout changes. ".repeat(10),
  })))
  await page.goto(standaloneScenario.entryUrl)
  const history = page.locator("[data-chat-body] [data-history-viewport]")
  await expect(history.getByText(/^Paragraph 49 /)).toBeVisible()
  await history.hover()
  await page.mouse.wheel(0, -1600)
  await expect(history.getByText(/^Paragraph 49 /)).not.toBeInViewport()
  const anchor = () => history.evaluate(el => {
    const top = el.getBoundingClientRect().top
    const row = [...el.querySelectorAll<HTMLElement>("[data-history-entry-key]")].find(item => item.getBoundingClientRect().bottom > top)
    return { key: row?.dataset.historyEntryKey, offset: (row?.getBoundingClientRect().top ?? 0) - top }
  })
  const before = await anchor()
  expect(before.key).toBeTruthy()
  for (const name of ["Focus on conversation", "Exit focus"]) {
    await page.getByRole("button", { name, exact: true }).click()
    await expect(page.locator("[data-conversation-focus]")).toHaveCount(name === "Exit focus" ? 0 : 1)
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    await expect.poll(async () => (await anchor()).key).toBe(before.key)
    await expect.poll(async () => Math.abs((await anchor()).offset - before.offset)).toBeLessThan(4)
  }
  expect(observation.pageErrors).toEqual([])
})
