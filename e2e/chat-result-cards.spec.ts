import { expect, test, type Page } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"

const root = "all-surface-session"
const created_at = "2026-12-01T00:00:00Z"
const preview = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a1K0AAAAASUVORK5CYII="
const edits = ["/work/a/app.tsx", "/work/b/app.tsx", "b/app.tsx", "/work/failed.tsx"]
const messages = [
  { id: "request", role: "user", content: "Show both edits and a preview", created_at },
  { id: "run", role: "assistant", content: "", created_at, tool_calls: [
    ...edits.map((path, i) => ({ id: "c" + i, type: "function", function: {
      name: "Edit", arguments: JSON.stringify({ file_path: path }),
    } })),
    { id: "preview", type: "function", function: { name: "view_image", arguments: '{"path":"/work/preview.png"}' } },
  ] },
  ...edits.map((file_path, i) => ({ id: "r" + i, role: "tool", tool_call_id: "c" + i, tool_success: i !== 3, created_at,
    content: JSON.stringify({ file_path, operation: "Edit", diff: { unified: "@@ -1 +1 @@\n-old\n+new-line-" + i } }) })),
  { id: "image", role: "tool", tool_call_id: "preview", content: "Opened", created_at,
    content_parts: [{ type: "image_url", image_url: { url: preview } }] },
  { id: "answer", role: "assistant", content: "See [notes](https://example.test/info).\n\n[Design guide](https://example.test/guide)",
    created_at, phase: "final_answer" },
  { id: "next", role: "user", content: "Thanks", created_at },
  { id: "plain", role: "assistant", content: "Any time.", created_at, phase: "final_answer" },
]

async function prepare(page: Page) {
  await page.addInitScript(id => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", "en-US")
    localStorage.setItem("lotus_next_last_session", id)
  }, root)
  const observation = await installArtifactRuntime(page, standaloneScenario, [], { sessionWorkspacePath: "/work" })
  await page.route("**/api/v1/history/" + root, route => route.fulfill({ json: {
    session_id: root, messages, gold_config: { enabled: true, goal: "Keep the layout usable" },
  } }))
  return observation
}

test("reply cards keep their own destinations, original activity and chat draft", async ({ page }, info) => {
  const observation = await prepare(page)
  const requests: string[] = []
  page.on("request", request => { if (request.url().includes("example.test")) requests.push(request.url()) })
  await page.goto(standaloneScenario.entryUrl)
  const reply = page.locator('[data-message-row="answer"]')
  const results = reply.locator(".turn-results")
  const files = results.locator('[data-result="file"]')
  const image = results.locator('[data-result="image"]')
  const more = results.getByRole("button", { name: /More/ })
  const panel = page.locator("#right-workbench")
  const close = panel.getByRole("button", { name: "Collapse workbench" })
  const editor = page.locator("#lotus-message-input")
  await expect(files).toHaveCount(1)
  await expect(image).toContainText("preview.png")
  await expect(page.locator('[data-message-row="plain"] [data-result]')).toHaveCount(0)
  await expect(page.locator("[data-turn-toggle]")).toHaveAttribute("aria-expanded", "false")
  await expect(reply.getByRole("link", { name: "notes" })).not.toHaveAttribute("data-result")
  const link = reply.getByRole("link", { name: "Design guide", exact: true })
  await expect(link).toContainText("example.test")
  await editor.fill("Draft pinned to this chat")
  await link.press("Enter")
  const dialog = page.locator('[data-streamdown="link-safety-modal"]')
  await expect(dialog).toContainText("https://example.test/guide")
  await page.keyboard.press("Escape")
  await expect(dialog).toHaveCount(0)
  await expect(link).toBeFocused()
  expect(requests).toEqual([])
  await image.press("Enter")
  await expect(page.getByRole("dialog").locator("img")).toHaveAttribute("src", preview)
  await expect(page.getByRole("dialog").getByRole("region")).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(page.getByRole("dialog")).toHaveCount(0)
  await expect(image).toBeFocused()
  await more.click()
  await expect(files).toHaveCount(2)
  await expect(files.last()).toContainText("+2")
  await expect(results).not.toContainText("failed.tsx")
  await expect(page.locator(".conversation-work")).toContainText("2 files")
  expect(await results.evaluate(el => [el, ...el.querySelectorAll(".turn-tiles")]
    .every(node => node.scrollWidth <= node.clientWidth))).toBe(true)
  // Group results and work by spacing, without drawing an outline around each action.
  for (const item of [files.first(), image, link, page.locator(".work-context")]) {
    await expect(item).toHaveCSS("border-top-width", "0px")
    await expect(item).toHaveCSS("border-left-width", "0px")
  }
  // Both groups still span the reading column at every width.
  const spans = await results.evaluate((element) => {
    const width = (node: Element) => node.getBoundingClientRect().width
    const column = element.closest("[data-message-list-content]")!.getBoundingClientRect().width
    return {
      column,
      tiles: width(element.querySelector(".turn-tiles")!),
      work: width(element.ownerDocument.querySelector(".work-context")!),
    }
  })
  expect(spans.column - spans.tiles).toBeCloseTo(20, 0)
  expect(spans.column - spans.work).toBeCloseTo(28, 0)
  await files.last().press("Enter")
  await expect(panel.locator("details[open] summary")).toContainText("b/app.tsx")
  await expect(panel.locator("[data-review-scroll]")).toContainText("new-line-2")
  await close.click()
  await expect(panel).toBeHidden()
  await results.getByRole("button", { name: "Collapse" }).click()
  await expect(files).toHaveCount(1)
  if (info.project.name === "phone-chromium") {
    // Reading an earlier card on a short screen requires leaving the live bottom pin.
    await page.locator("[data-history-viewport]").press("Home")
    await files.first().evaluate(element => element.scrollIntoView({ block: "center" }))
  }
  await expect(files.first()).toBeInViewport()
  await files.first().click()
  await expect(panel.locator("details[open] summary")).toContainText("a/app.tsx")
  await close.click()
  await expect(panel).toBeHidden()
  await page.locator("[data-session-feature-trigger]").click()
  await page.locator('[data-result="goal"]').click()
  await expect(panel.locator(".inspector-goal summary")).toBeFocused()
  await expect(panel.locator("[data-inspector]")).toContainText("Keep the layout usable")
  await close.click()
  await expect(panel).toBeHidden()
  await expect(editor).toContainText("Draft pinned to this chat")
  await page.locator("[data-turn-toggle]").click()
  await expect(page.locator("[data-process-toggle]").first()).toBeVisible()
  await expect(page.locator(".turn-results")).toHaveCount(1)
  if (info.project.name === "desktop-chromium") {
    await page.locator("#sidebar-new-session").click()
    await expect(page.locator("#chat-panel [data-result]")).toHaveCount(0)
    await page.getByRole("button", { name: "All-surface acceptance", exact: true }).click()
    await expect(files).toHaveCount(1)
    await expect(editor).toContainText("Draft pinned to this chat")
  }
  expect(observation.pageErrors).toEqual([])
})

test("a pending goal card keeps the dock available and respects resumed typing", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-chromium", "typing alongside a docked inspector")
  const observation = await prepare(page)
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  let requested = false
  await page.route("**/assets/Inspector-*.js", async route => {
    requested = true
    await pending
    await route.fallback()
  })
  await page.goto(standaloneScenario.entryUrl)
  const panel = page.locator("#right-workbench")
  const editor = page.locator("#lotus-message-input")
  const goal = page.locator('[data-result="goal"]')
  const heading = panel.locator(".inspector-goal summary")
  try {
    await page.locator("[data-session-feature-trigger]").click()
    await goal.click()
    await expect.poll(() => requested).toBe(true)
    await expect(panel.getByRole("button", { name: "Collapse workbench" })).toBeVisible()
    await expect(heading).toHaveCount(0)
    await editor.click()
    await page.keyboard.type("Keep writing")
  } finally {
    release()
  }
  await expect(heading).toBeVisible()
  await page.keyboard.type(" here")
  await expect(editor).toBeFocused()
  await expect(editor).toContainText("Keep writing here")
  await page.locator("[data-session-feature-trigger]").click()
  await goal.click()
  await expect(heading).toBeFocused()
  expect(observation.pageErrors).toEqual([])
})

test("the latest result links to its file and keeps the current draft across review", async ({ page }) => {
  const observation = await prepare(page)
  await page.route("**/api/v1/history/" + root, route => route.fulfill({ json: {
    session_id: root, messages: messages.slice(0, -2),
  } }))
  await page.goto(standaloneScenario.entryUrl)
  const editor = page.locator("#lotus-message-input")
  await editor.fill("Keep my notes")
  await page.getByRole("banner").getByRole("button", { name: "More", exact: true }).click()
  await page.getByRole("menuitem", { name: "Results", exact: true }).click()
  const panel = page.locator("#right-workbench")
  const result = panel.locator("[data-session-results]")
  await expect(result).toContainText("Design guide")
  await result.locator('[data-result="file"]').first().click()
  await expect(panel.locator("details[open] summary")).toContainText("a/app.tsx")
  await panel.getByRole("button", { name: "Add to draft" }).click()
  await expect(editor).toBeFocused()
  await expect(editor).toContainText("Keep my notes")
  await expect(editor).toContainText("/work/a/app.tsx")
  expect(observation.pageErrors).toEqual([])
})
