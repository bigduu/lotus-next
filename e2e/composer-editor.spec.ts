import { expect, test, type Locator, type Page } from "@playwright/test"
import { actorSnapshotFixture } from "../src/test/fixtures/actorSnapshot.js"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"
import { clearComposerDraft, composerText, expectComposerText, revealComposerSettings } from "./support/composer.js"
import { omitColorMixAndHas } from "./support/legacyWebview.js"

const mainId = "all-surface-session"
const sideId = "composer-other-session"
const workspace = "/workspace/lotus-next"
const at = "2026-10-06T00:00:00.000Z"
const filePaths = ["README.md", "src/alpha.ts", "docs/设计 文档@v2.md", "packages/@scope/a b.ts"]
const pixel = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
type ChatRequest = { session_id?: string; message: string; images?: Array<{ base64: string; name: string; type: string }> }

async function openComposer(
  page: Page,
  history: readonly unknown[] = [],
  options?: { selectRoot?: boolean; otherHistory?: readonly unknown[]; scheduled?: boolean; createdAt?: string; local?: boolean; folders?: boolean },
) {
  await page.addInitScript((id) => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", "en-US")
    localStorage.setItem("lotus_next_last_session", id)
  }, mainId)
  const observation = await installArtifactRuntime(page, standaloneScenario, [], {
    providerInstancesResponse: options?.local ? {
      default_provider_instance_id: "fixture-provider",
      instances: [{ id: "fixture-provider", type: "openai", label: "Fixture provider", enabled: true, config: { model: "fixture-model" } }],
      defaults: { chat: { provider: "fixture-provider", model: "fixture-model", reasoning_effort: "high" } },
      features: { provider_model_ref: true },
    } : undefined,
  })
  const sessions = [mainId, sideId].map((id, index) => ({
    id, title: index ? "Other composer draft" : "Composer editor acceptance", kind: "root", title_version: 1,
    root_session_id: id, parent_session_id: null, spawn_depth: 0, pinned: false,
    ...(id === mainId && options?.scheduled ? { created_by_schedule_id: "fixture-schedule" } : {}),
    model: "fixture-model", model_ref: { provider: "fixture-provider", model: "fixture-model" },
    created_at: id === mainId ? options?.createdAt ?? at : at,
    updated_at: at, last_activity_at: at, message_count: 0,
    workspace_path: workspace, permission_mode: "default", bypass_permissions: false,
    is_running: false, last_run_status: "completed", subagent_count: 0,
    root_orchestration_only: false, thinking_mode: "standard",
    ...(options?.local && id === mainId ? { chat_transport: "local-jsonl", live_model_selection: false }
      : { root_mode_transition_epoch: 0, root_mode_birth_token: "a".repeat(64) }),
  }))
  const chats: ChatRequest[] = []
  const workspaceReads: unknown[] = []
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname
    if (path === "/api/v1/sessions") {
      const visible = url.searchParams.get("kind") === "child" ? [] : sessions
      return route.fulfill({ json: { sessions: visible, total: visible.length, limit: 200, offset: 0,
        features: options?.folders ? ["workspace_folder_picker"] : undefined } })
    }
    if (path === "/api/v1/workspace/files") {
      workspaceReads.push(request.postDataJSON())
      return route.fulfill({ json: filePaths.map((path) => ({ path, name: path.split("/").at(-1), is_directory: false })) })
    }
    if (path === "/api/v1/chat" && request.method() === "POST") {
      chats.push(request.postDataJSON() as ChatRequest)
      return route.fulfill({ json: { session_id: mainId, status: "started" } })
    }
    for (const session of sessions) {
      if (path === `/api/v1/sessions/${session.id}`) return route.fulfill({ json: { session }, headers: { ETag: '"1"' } })
      if (path === `/api/v1/history/${session.id}`) return route.fulfill({ json: {
        session_id: session.id, messages: session.id === mainId ? history : options?.otherHistory ?? [],
      } })
      if (path === `/api/v1/task/${session.id}`) return route.fulfill({ json: { session_id: session.id, items: [] } })
      if (path === `/api/v1/respond/${session.id}/pending`) return route.fulfill({ json: { has_pending_question: false } })
      if (path === `/api/v1/actors/${session.id}/snapshot`) return route.fulfill({ json: actorSnapshotFixture(session.id, 0) })
    }
    return route.fallback()
  })
  await page.goto(standaloneScenario.entryUrl)
  await page.keyboard.press("Escape")
  if (options?.selectRoot) await selectSession(page, "Composer editor acceptance")
  const editor = page.getByRole("textbox", { name: "Messages", exact: true }).first()
  await expect(editor).toBeVisible()
  await expect(editor).toHaveAttribute("contenteditable", "true")
  await expect(editor).toHaveAttribute("aria-multiline", "true")
  await expect(editor).toHaveAttribute("data-composer-editor")
  return { editor, chats, observation, workspaceReads }
}

test("predicts a follow-up or draft continuation and accepts it with Right Arrow or Tab", async ({ page }, testInfo) => {
  const userMessage = "Compare these two approaches."
  const assistantMessage = "Either approach works. The second one takes less time to assemble."
  const { editor, chats, observation } = await openComposer(page, [
    { id: "prediction-user", role: "user", content: userMessage, created_at: at },
    { id: "prediction-assistant", role: "assistant", content: assistantMessage, created_at: at },
  ])
  const followUp = "Let's try the second approach first."
  const prefix = "再帮我"
  const suffix = "确认一下第二种方案的风险。"
  const predictions: unknown[] = []
  await page.route("**/api/v1/chat/draft-completion", async (route) => {
    const request = route.request().postDataJSON()
    predictions.push(request)
    await route.fulfill({ json: { suffix: request.draft === "" ? followUp : suffix } })
  })

  await openSettings(page)
  const preference = page.getByRole("switch", { name: "Predict chat messages" })
  await expect(preference).not.toBeChecked()
  await page.getByText("Predict chat messages", { exact: true }).click()
  await expect(preference).toBeChecked()
  await page.getByRole("button", { name: "Back to chat", exact: true }).click()

  const ghost = editor.locator("[data-draft-completion]")
  await editor.focus()
  await expect(ghost).toHaveText(followUp)
  await expect(ghost).toHaveAttribute("aria-hidden", "true")
  await expect.poll(() => editor.locator("p").first().evaluate((p) =>
    p.ownerDocument.defaultView!.getComputedStyle(p, "::before").content)).toBe("none")
  await expectComposerText(editor, "")
  await testInfo.attach("Empty composer follow-up", { body: await page.screenshot({ animations: "disabled" }), contentType: "image/png" })
  await editor.press("ArrowRight")
  await expect(ghost).toHaveCount(0)
  await expectComposerText(editor, followUp)
  expect(chats).toHaveLength(0)

  await editor.fill(prefix)
  await expect(ghost).toHaveText(suffix)
  await expectComposerText(editor, prefix)
  await testInfo.attach("Chinese draft continuation", { body: await page.screenshot({ animations: "disabled" }), contentType: "image/png" })
  await editor.dispatchEvent("keydown", { key: "Tab", bubbles: true, cancelable: true, isComposing: true })
  await expectComposerText(editor, prefix)
  await editor.press("Tab")
  await expectComposerText(editor, prefix + suffix)
  await expect(editor).toBeFocused()
  expect(chats).toHaveLength(0)

  await editor.press("Enter")
  await expect.poll(() => chats.map((chat) => chat.message)).toEqual([prefix + suffix])
  expect(predictions).toEqual([
    { draft: "", session_id: mainId, expected_assistant_message_id: "prediction-assistant" },
    { draft: prefix, session_id: mainId },
  ])
  expect(observation.pageErrors).toEqual([])
})

test("reuses a draft prediction across blur and session switches without saving ghost text", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("lotus_draft_completion", "true"))
  const { editor, chats, observation } = await openComposer(page)
  const ghost = editor.locator("[data-draft-completion]")
  const draft = "请检查"
  const suffix = "这个回归测试。"
  const predictions: unknown[] = []
  await page.route("**/api/v1/chat/draft-completion", async (route) => {
    predictions.push(route.request().postDataJSON())
    await route.fulfill({ json: { suffix } })
  })
  await page.clock.install()
  await page.clock.pauseAt(Date.now() + 1_000)
  await editor.fill(draft)
  await page.clock.runFor(800)
  await expect(ghost).toHaveText(suffix)
  await editor.blur()
  await expect(ghost).toHaveCount(0)
  await expectComposerText(editor, draft)
  await editor.focus()
  await page.clock.runFor(900)
  await expect(ghost).toHaveText(suffix)
  expect.soft(predictions).toEqual([{ session_id: mainId, draft }])

  await selectSession(page, "Other composer draft")
  await expectComposerText(editor, "")
  await expect(ghost).toHaveCount(0)
  await selectSession(page, "Composer editor acceptance")
  await expectComposerText(editor, draft)
  await editor.focus()
  await page.clock.runFor(900)
  await expect(ghost).toHaveText(suffix)
  expect.soft(predictions).toEqual([{ session_id: mainId, draft }])
  await editor.press("Tab")
  await expectComposerText(editor, draft + suffix)
  await page.clock.runFor(900)
  await expect(ghost).toHaveCount(0)
  expect(predictions).toEqual([{ session_id: mainId, draft }])
  await selectSession(page, "Other composer draft")
  await selectSession(page, "Composer editor acceptance")
  await expectComposerText(editor, draft + suffix)
  expect(chats).toHaveLength(0)
  expect(observation.pageErrors).toEqual([])
})

test("shares a running prediction, respects dismissal and stops when switched off", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("lotus_draft_completion", "true"))
  const { editor, observation } = await openComposer(page)
  const ghost = editor.locator("[data-draft-completion]")
  const predictions: unknown[] = []
  let release!: () => void
  const ready = new Promise<void>(resolve => { release = resolve })
  await page.route("**/api/v1/chat/draft-completion", async (route) => {
    predictions.push(route.request().postDataJSON())
    await ready
    await route.fulfill({ json: { suffix: " the results" } })
  })
  await page.clock.install()
  await page.clock.pauseAt(Date.now() + 1_000)
  await editor.fill("Compare")
  await page.clock.runFor(800)
  await expect.poll(() => predictions.length).toBe(1)
  await editor.blur()
  await editor.focus()
  await page.clock.runFor(900)
  await expect(ghost).toHaveCount(0)
  release()
  await expect(ghost).toHaveText(" the results", { useInnerText: false })
  await editor.press("Escape")
  await editor.blur()
  await editor.focus()
  await page.clock.runFor(900)
  await expect(ghost).toHaveCount(0)
  await openSettings(page)
  await page.getByText("Predict chat messages", { exact: true }).click()
  await expect(page.getByRole("switch", { name: "Predict chat messages" })).not.toBeChecked()
  await page.getByRole("button", { name: "Back to chat", exact: true }).click()
  await editor.fill("A different draft")
  await page.clock.runFor(900)
  await expect(ghost).toHaveCount(0)
  expect(predictions).toEqual([{ draft: "Compare", session_id: mainId }])
  expect(observation.pageErrors).toEqual([])
})

test("deleting an earlier turn invalidates a prediction even before the history reload", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("lotus_draft_completion", "true"))
  const history = [
    { id: "old", role: "user", content: "Previous constraint", created_at: at },
    { id: "old-reply", role: "assistant", content: "Acknowledged.", created_at: at },
    { id: "recent", role: "user", content: "Review the release", created_at: at },
    { id: "recent-reply", role: "assistant", content: "Review complete.", created_at: at },
  ]
  const { editor, observation } = await openComposer(page, history)
  const ghost = editor.locator("[data-draft-completion]")
  const drafts: string[] = []
  await page.route("**/api/v1/chat/draft-completion", async route => {
    const { draft } = route.request().postDataJSON()
    if (draft) drafts.push(draft)
    await route.fulfill({ json: { suffix: !draft ? null : history.length === 4 ? " the previous constraint" : " the release" } })
  })
  await editor.fill("Check")
  await expect(ghost).toHaveText(" the previous constraint")
  let reload!: () => void
  const held = new Promise<void>(resolve => { reload = resolve })
  await page.route(`**/api/v1/history/${mainId}*`, async route => {
    await held
    await route.fallback()
  })
  await page.route(`**/api/v1/sessions/${mainId}/messages/old`, async route => {
    history.shift()
    await route.fulfill({ status: 204 })
  })
  try {
    await page.locator('[data-message-actions="old"]').getByRole("button", { name: "More message actions" }).click()
    await page.getByRole("menuitem", { name: "Delete", exact: true }).click()
    await page.getByRole("dialog", { name: "Delete this message?" }).getByRole("button", { name: "Delete message" }).click()
    await expect(page.locator('[data-message-row="old"]')).toHaveCount(0)
  } finally {
    reload()
  }
  await expect(page.getByRole("dialog", { name: "Delete this message?" })).toBeHidden()
  await editor.focus()
  await expect(ghost).toHaveText(" the release")
  expect(drafts).toEqual(["Check", "Check"])
  expect(observation.pageErrors).toEqual([])
})

async function pasteText(editor: Locator, plain: string, html?: string) {
  await editor.focus()
  await editor.evaluate((element, data) => {
    const browser = element.ownerDocument.defaultView!
    const clipboardData = new browser.DataTransfer()
    clipboardData.setData("text/plain", data.plain)
    if (data.html) clipboardData.setData("text/html", data.html)
    element.dispatchEvent(new browser.ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }))
  }, { plain, html })
}

async function chooseFile(page: Page, editor: Locator, query: string, path: string) {
  await editor.pressSequentially(`@${query}`)
  await page.getByRole("option", { name: path, exact: true }).click()
  const mention = editor.locator('[data-type="mention"]')
  await expect(mention).toHaveText(`@${path}`)
  await expect(mention).toHaveAttribute("contenteditable", "false")
  await expect(editor).toBeFocused()
  return mention
}

async function revealSidebar(page: Page) {
  const sidebar = page.locator('[data-slot="sidebar"]')
  const menu = page.getByRole("button", { name: "Menu", exact: true })
  const sidebarClosed = /(?:^|\s)-translate-x-full(?:\s|$)/
  await sidebar.waitFor({ state: "attached" })
  if (await menu.isVisible() && sidebarClosed.test(await sidebar.getAttribute("class") ?? "")) {
    await menu.click()
  }
  return { sidebar, menu, sidebarClosed }
}

async function openSettings(page: Page) {
  await revealSidebar(page)
  await page.getByRole("button", { name: "System Settings", exact: true }).click()
}

async function selectSession(page: Page, title: string) {
  const { sidebar, menu, sidebarClosed } = await revealSidebar(page)
  await sidebar.getByRole("button", { name: title, exact: true }).click()
  if (await menu.isVisible()) await expect(sidebar).toHaveClass(sidebarClosed)
}

test("command suggestions enter once and keep the editor focused through keyboard changes", async ({ page }) => {
  const { editor } = await openComposer(page)
  await page.emulateMedia({ reducedMotion: "no-preference" })
  await page.evaluate(() => {
    document.addEventListener("transitionrun", event => {
      if (event.target instanceof HTMLElement && event.target.matches(".chat-options") && event.propertyName === "opacity") {
        const data = event.target.dataset
        data.entries = String(Number(data.entries ?? 0) + 1)
      }
    })
  })
  await editor.pressSequentially("/")
  const menu = page.locator(".chat-options").filter({ has: page.getByRole("listbox") })
  await expect(menu).toHaveAttribute("data-entries", "1")
  await expect(menu).toHaveCSS("transition-duration", "0.14s, 0.22s")
  await editor.pressSequentially("co")
  await editor.press("ArrowDown")
  await expect(editor).toBeFocused()
  await expect(menu).toHaveAttribute("data-entries", "1")
  await editor.press("Escape")
  await expect(menu).toHaveCount(0)

  await editor.fill("")
  await page.emulateMedia({ reducedMotion: "reduce" })
  await editor.pressSequentially("@")
  await expect(menu).toHaveCSS("transition-duration", "0s")
  await page.emulateMedia({ reducedMotion: "no-preference", forcedColors: "active" })
  await expect(menu).toHaveCSS("transition-duration", "0s")
  await page.emulateMedia({ forcedColors: "none" })
  await expect(menu).toHaveCSS("transition-duration", "0.14s, 0.22s")
  for (const attribute of ["data-vdi-safe", "data-motion-paused"]) {
    await page.evaluate(name => document.body.setAttribute(name, "true"), attribute)
    await expect(menu).toHaveCSS("transition-duration", "0s")
    await page.evaluate(name => document.body.removeAttribute(name), attribute)
  }
  await expect(menu).not.toHaveAttribute("data-entries")
  await expect(editor).toBeFocused()
})

test("file suggestions expose keyboard selection without submitting or stealing focus", async ({ page }) => {
  const { editor, chats, observation, workspaceReads } = await openComposer(page)
  await editor.pressSequentially("@")
  const list = page.getByRole("listbox")
  const options = list.getByRole("option")
  await expect(options).toHaveCount(filePaths.length)
  await expect(editor).toHaveAttribute("aria-controls", await list.getAttribute("id") as string)
  await expect(options.nth(0)).toHaveAttribute("aria-selected", "true")
  await editor.press("ArrowDown")
  await expect(options.nth(1)).toHaveAttribute("aria-selected", "true")
  await expect.poll(() => options.nth(1).evaluate(el => getComputedStyle(el, "::before").transitionDuration)).toBe("0.14s")
  await expect(editor).toHaveAttribute("aria-activedescendant", await options.nth(1).getAttribute("id") as string)
  await editor.press("Enter")
  await expect(editor.locator('[data-type="mention"]')).toHaveText("@src/alpha.ts")
  await expectComposerText(editor, "@src/alpha.ts ")
  await expect(list).toHaveCount(0)
  await expect(editor).toBeFocused()
  expect(chats).toHaveLength(0)
  expect(workspaceReads).toEqual([{ path: workspace, max_depth: 3, max_entries: 500, include_hidden: false }])

  await editor.fill("@read")
  await expect(page.getByRole("option", { name: "README.md", exact: true })).toBeVisible()
  await editor.press("Escape")
  await expect(list).toHaveCount(0)
  await expectComposerText(editor, "@read")
  expect(chats).toHaveLength(0)
  await editor.pressSequentially("m")
  await expect(page.getByRole("option", { name: "README.md", exact: true })).toBeVisible()
  await editor.press("Tab")
  await expectComposerText(editor, "@README.md ")
  expect(chats).toHaveLength(0)
  await editor.pressSequentially("please")
  await editor.press("Enter")
  await expect.poll(() => chats.length).toBe(1)
  expect(chats[0].message).toBe("@README.md please")
  await expectComposerText(editor, "")
  expect(observation.pageErrors).toEqual([])
})

for (const [query, path] of [["read", "README.md"], ["docs", "docs/设计 文档@v2.md"], ["packages", "packages/@scope/a b.ts"]]) {
  test(`a file picked in the middle of a sentence submits its exact path: ${path}`, async ({ page }) => {
    const { editor, chats, observation } = await openComposer(page)
    await editor.fill("Before  after")
    await expectComposerText(editor, "Before  after")
    // Establish native selection explicitly: this is an insertion-at-caret
    // contract, not an assertion about platform-specific Ctrl+Home behavior.
    await editor.evaluate((element, offset) => {
      const document = element.ownerDocument
      const text = element.querySelector("p")?.firstChild
      if (!text || text.nodeType !== 3 || text.textContent !== "Before  after") throw new Error("Expected the initial plain-text paragraph")
      const range = document.createRange()
      range.setStart(text, offset)
      range.collapse(true)
      const selection = document.defaultView!.getSelection()!
      selection.removeAllRanges()
      selection.addRange(range)
      document.dispatchEvent(new document.defaultView!.Event("selectionchange"))
    }, "Before ".length)
    await expect.poll(() => editor.evaluate((element) => {
      const selection = element.ownerDocument.defaultView!.getSelection()
      const text = element.querySelector("p")?.firstChild
      return {
        focused: element.ownerDocument.activeElement === element,
        anchorInText: selection?.anchorNode === text,
        focusInText: selection?.focusNode === text,
        anchor: selection?.anchorOffset,
        focus: selection?.focusOffset,
        collapsed: selection?.isCollapsed,
      }
    })).toEqual({ focused: true, anchorInText: true, focusInText: true, anchor: 7, focus: 7, collapsed: true })
    // Type into the positioned selection without refocusing the locator.
    await page.keyboard.type(`@${query}`)
    await expectComposerText(editor, `Before @${query} after`)
    await page.getByRole("option", { name: path, exact: true }).click()
    const mention = editor.locator('[data-type="mention"]')
    await expect(mention).toHaveText(`@${path}`)
    await expect(mention).toHaveAttribute("contenteditable", "false")
    await expect(editor).toBeFocused()
    await expectComposerText(editor, `Before @${path} after`)
    expect(chats).toHaveLength(0)
    await editor.press("Enter")
    await expect.poll(() => chats.length).toBe(1)
    expect(chats[0].message).toBe(`Before @${path} after`)
    expect(chats[0].message).not.toMatch(/<span|data-type|\[.*\]\(/)
    expect(observation.pageErrors).toEqual([])
  })
}

for (const direction of ["Backspace", "Delete"]) {
  test(`a mention deletes as one atom with ${direction}`, async ({ page }) => {
    const { editor, chats } = await openComposer(page)
    await editor.fill("Review ")
    await chooseFile(page, editor, "docs", "docs/设计 文档@v2.md")
    if (direction === "Backspace") {
      await editor.press("End")
      await editor.press("Backspace") // The insertion's trailing space.
      await expect(editor.locator('[data-type="mention"]')).toHaveCount(1)
      await editor.press("Backspace")
    } else {
      // Test atomic forward deletion from an established caret, independently
      // of platform-specific Home-key navigation and locator refocusing.
      await editor.evaluate((element) => {
        const document = element.ownerDocument
        const mention = element.querySelector('[data-type="mention"]')
        if (!mention) throw new Error("Expected the selected file mention")
        const range = document.createRange()
        range.setStartBefore(mention)
        range.collapse(true)
        const selection = document.defaultView!.getSelection()!
        selection.removeAllRanges()
        selection.addRange(range)
        document.dispatchEvent(new document.defaultView!.Event("selectionchange"))
      })
      await expect.poll(() => editor.evaluate((element) => {
        const document = element.ownerDocument
        const selection = document.defaultView!.getSelection()
        const anchor = selection?.anchorNode
        const mention = element.querySelector('[data-type="mention"]')
        if (!anchor || !element.contains(anchor) || !mention) return null
        // Browsers may normalize the point to the preceding text node's end.
        // Its exact prefix and position outside the atom must remain the same.
        const prefix = document.createRange()
        prefix.selectNodeContents(element)
        prefix.setEnd(anchor, selection!.anchorOffset)
        return {
          collapsed: selection?.isCollapsed,
          outsideMention: !mention.contains(anchor),
          prefix: prefix.toString(),
        }
      })).toEqual({ collapsed: true, outsideMention: true, prefix: "Review " })
      await expect(editor).toBeFocused()
      await page.keyboard.press("Delete")
    }
    await expect(editor.locator('[data-type="mention"]')).toHaveCount(0)
    await expectComposerText(editor, direction === "Backspace" ? "Review " : "Review  ")
    await expect(page.getByRole("listbox")).toHaveCount(0)
    expect(chats).toHaveLength(0)
    await editor.pressSequentially("done")
    await editor.press("Enter")
    await expect.poll(() => chats.length).toBe(1)
    expect(chats[0].message).toBe("Review done")
  })
}

test("typed HTTP links stay editable and clicking never navigates away", async ({ page }) => {
  const { editor, chats, observation } = await openComposer(page)
  const originalUrl = page.url()
  const originalPages = page.context().pages().length
  await editor.pressSequentially("See https://example.test/guide and http://example.test/help ")
  const links = editor.locator("a")
  await expect(links).toHaveCount(2)
  await expect(links.nth(0)).toHaveAttribute("href", "https://example.test/guide")
  await expect(links.nth(1)).toHaveAttribute("href", "http://example.test/help")
  await links.nth(0).click()
  expect(page.url()).toBe(originalUrl)
  expect(page.context().pages()).toHaveLength(originalPages)
  await editor.press(process.platform === "darwin" ? "Meta+ArrowDown" : "Control+End")
  await editor.pressSequentially("then reply")
  await editor.press("Enter")
  await expect.poll(() => chats.length).toBe(1)
  expect(chats[0].message).toBe("See https://example.test/guide and http://example.test/help then reply")
  expect(observation.httpRequests.some(({ url }) => url.startsWith("https://example.test/"))).toBe(false)
  expect(observation.pageErrors).toEqual([])
})

test("inline references and links fit the composer at every supported viewport", async ({ page }, testInfo) => {
  const { editor } = await openComposer(page)
  await editor.fill("Review ")
  await chooseFile(page, editor, "docs", "docs/设计 文档@v2.md")
  await pasteText(editor, "with https://example.test/guide")
  await expectComposerText(editor, "Review @docs/设计 文档@v2.md with https://example.test/guide")
  await expect(editor.locator('[data-type="mention"]')).toHaveCount(1)
  await expect(editor.locator('a[href="https://example.test/guide"]')).toBeVisible()
  const dimensions = await editor.evaluate((element) => ({ width: element.clientWidth, scroll: element.scrollWidth }))
  expect(dimensions.scroll).toBeLessThanOrEqual(dimensions.width + 1)
  const screenshot = testInfo.outputPath("composer-mentions-links.png")
  await page.screenshot({ path: screenshot })
  await testInfo.attach("Composer mentions and links", { path: screenshot, contentType: "image/png" })
})

test("rich clipboard HTML stays plain text and only HTTP(S) text becomes links", async ({ page }) => {
  const { editor, chats, observation } = await openComposer(page)
  const text = '标题 <b>literal</b>\nhttps://example.test/pasted\nhttp://example.test/help\njavascript:alert(1) data:text/html,unsafe file:///tmp/private mailto:person@example.test'
  await pasteText(editor, text, '<h1>INJECTED</h1><a href="javascript:alert(1)">unsafe</a><img src="https://example.test/tracker" onerror="alert(1)"><strong>rich text</strong><span data-type="mention" data-id="forged/private">forged</span>')
  await expectComposerText(editor, text)
  await expect(editor.locator('h1, strong, b, img, script, [data-type="mention"]')).toHaveCount(0)
  await expect(editor.locator("a")).toHaveCount(2)
  await expect(editor.locator('a[href="https://example.test/pasted"]')).toBeVisible()
  await expect(editor.locator('a[href="http://example.test/help"]')).toBeVisible()
  await expect(editor.locator('a[href^="javascript:"], a[href^="data:"], a[href^="file:"], a[href^="mailto:"]')).toHaveCount(0)
  expect(observation.httpRequests.some(({ url }) => url.includes("example.test/tracker"))).toBe(false)
  await editor.press("Enter")
  await expect.poll(() => chats.length).toBe(1)
  expect(chats[0].message).toBe(text)
  expect(observation.pageErrors).toEqual([])
})

test("copying a file mention and multiline text exports literal plain text for paste and send", async ({ page }) => {
  const { editor, chats } = await openComposer(page)
  await editor.fill("Review ")
  await chooseFile(page, editor, "packages", "packages/@scope/a b.ts")
  await editor.press("Shift+Enter")
  await editor.pressSequentially("https://example.test/guide")
  const expected = "Review @packages/@scope/a b.ts \nhttps://example.test/guide"
  await expectComposerText(editor, expected)
  await editor.press("ControlOrMeta+a")
  const copied = await editor.evaluate((element) => {
    const browser = element.ownerDocument.defaultView!
    const clipboardData = new browser.DataTransfer()
    element.dispatchEvent(new browser.ClipboardEvent("copy", { bubbles: true, cancelable: true, clipboardData }))
    return clipboardData.getData("text/plain")
  })
  expect(copied).toBe(expected)
  await editor.fill("")
  await pasteText(editor, copied)
  await expectComposerText(editor, expected)
  await editor.press("Enter")
  await expect.poll(() => chats.length).toBe(1)
  expect(chats[0].message).toBe(expected)
})

test("Chinese composition Enter never sends or selects a file; Shift+Enter remains a newline", async ({ page }) => {
  const { editor, chats, observation } = await openComposer(page)
  await editor.fill("@docs")
  await expect(page.getByRole("option", { name: "docs/设计 文档@v2.md", exact: true })).toBeVisible()
  await editor.dispatchEvent("compositionstart", { data: "中" })
  for (const composition of [{ isComposing: true }, { keyCode: 229 }]) {
    await editor.dispatchEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...composition })
  }
  await expectComposerText(editor, "@docs")
  await expect(editor.locator('[data-type="mention"]')).toHaveCount(0)
  expect(chats).toHaveLength(0)
  await editor.dispatchEvent("compositionend", { data: "中" })
  // The editor releases its IME guard on the next frame. Start a fresh edit after that.
  await expect(editor).not.toHaveAttribute("data-composing", "true")
  await editor.press("Escape")
  await editor.fill("检查中文输入法")
  await editor.press("Shift+Enter")
  await editor.pressSequentially("第二行")
  await expectComposerText(editor, "检查中文输入法\n第二行")
  expect(chats).toHaveLength(0)
  await editor.press("Enter")
  await expect.poll(() => chats.length).toBe(1)
  expect(chats[0].message).toBe("检查中文输入法\n第二行")
  expect(observation.pageErrors).toEqual([])
})

test("session changes and settings remount preserve exact plain-text drafts without inventing markup", async ({ page }) => {
  const { editor, chats, observation } = await openComposer(page)
  const prefix = "  中文草稿\n\n@unknown/path with spaces\n<code>literal</code> https://example.test/a\n"
  await pasteText(editor, prefix)
  await chooseFile(page, editor, "docs", "docs/设计 文档@v2.md")
  const original = `${prefix}@docs/设计 文档@v2.md `
  await expectComposerText(editor, original)
  await selectSession(page, "Other composer draft")
  await expectComposerText(editor, "")
  await editor.fill("Separate draft @README.md")
  const column = page.locator("[data-composer-column]")
  await column.evaluate((element) => { element.style.maxWidth = "420px" })
  await expect(column).toHaveAttribute("data-composer-compact", "true")
  await column.getByRole("button", { name: "More", exact: true }).click()
  const more = page.getByRole("dialog", { name: "More", exact: true })
  await expect(more).toBeVisible()
  await selectSession(page, "Composer editor acceptance")
  await expect(more).toHaveCount(0)
  await expectComposerText(editor, original)
  // Plain-text state restores exact paths; it never guesses atomic spans.
  await expect(editor.locator('code, [data-type="mention"]')).toHaveCount(0)
  await openSettings(page)
  await page.getByRole("button", { name: "Back to chat", exact: true }).click()
  await expectComposerText(editor, original)
  await selectSession(page, "Other composer draft")
  await expectComposerText(editor, "Separate draft @README.md")
  expect(chats).toHaveLength(0)
  expect(observation.pageErrors).toEqual([])
})

async function installBodhiComposerHost(page: Page) {
  await page.addInitScript((port) => {
    Object.assign(window, {
      __TAURI_INTERNALS__: { invoke: async () => null },
      __BAMBOO_BACKEND_PORT__: port,
    })
  }, Number(new URL(standaloneScenario.origin).port))
}

test("unsent root drafts recover only in the same tab after reload and workspace parking", async ({ page, context }) => {
  await installBodhiComposerHost(page)
  const { editor, chats, observation } = await openComposer(page, [], { selectRoot: true })
  const mainDraft = "Draft kept across Bamboo switching"
  const otherDraft = "Independent draft in another Root session"
  await editor.fill(mainDraft)
  await selectSession(page, "Other composer draft")
  await expectComposerText(editor, "")
  await editor.fill(otherDraft)
  await page.reload()
  await selectSession(page, "Composer editor acceptance")
  await expectComposerText(editor, mainDraft)
  await selectSession(page, "Other composer draft")
  await expectComposerText(editor, otherDraft)

  const parkedUrl = "http://127.0.0.1:4179/bodhi-kernel-transition"
  await page.route(parkedUrl, (route) => route.fulfill({
    contentType: "text/html",
    body: "<!doctype html><h1>Restarting Bamboo</h1>",
  }))
  await page.goto(parkedUrl)
  await expect(page.getByRole("heading", { name: "Restarting Bamboo" })).toBeVisible()
  await page.goto(standaloneScenario.entryUrl)
  await selectSession(page, "Composer editor acceptance")
  await expectComposerText(editor, mainDraft)

  // Tabs opened by an existing document receive a clone of sessionStorage.
  // The cloned receipt must remain confined to its original workspace.
  const [popup] = await Promise.all([page.waitForEvent("popup"), page.evaluate(() => { window.open("about:blank") })])
  try {
    await installBodhiComposerHost(popup)
    const otherTab = await openComposer(popup, [], { selectRoot: true })
    await expectComposerText(otherTab.editor, "")
  } finally {
    await popup.close()
  }
  expect(context.pages()).toContain(page)
  await expectComposerText(editor, mainDraft)
  await editor.press("Enter")
  await expect.poll(() => chats.map((chat) => chat.message)).toEqual([mainDraft])
  await page.reload()
  await selectSession(page, "Composer editor acceptance")
  await expectComposerText(editor, "")
  await selectSession(page, "Other composer draft")
  await expectComposerText(editor, otherDraft)
  expect(observation.pageErrors).toEqual([])
})

test("losing local owner access discards saved drafts before another admission", async ({ page }) => {
  await installBodhiComposerHost(page)
  const { editor, observation } = await openComposer(page, [], { selectRoot: true })
  await editor.fill("Private local draft")
  await page.reload()
  await selectSession(page, "Composer editor acceptance")
  await expectComposerText(editor, "Private local draft")
  const original = observation.bootstrapDocuments.at(-1) as { auth: Record<string, unknown> }
  const denied = {
    ...original,
    auth: { ...original.auth, request_state: "unauthenticated", policy: "credential_required", password_enabled: true },
  }
  let document = denied
  await page.route("**/api/v1/bootstrap", (route) => route.fulfill({ json: document }))
  await page.reload()
  await expect(page.getByRole("heading", { name: "Enter access password" })).toBeVisible()

  document = { ...denied, auth: { ...denied.auth, request_state: "authenticated" } }
  await page.reload()
  await selectSession(page, "Composer editor acceptance")
  await expectComposerText(editor, "")
  await editor.fill("An unrelated identity has no locally admitted draft")
  await page.reload()
  await selectSession(page, "Composer editor acceptance")
  await expectComposerText(editor, "")

  await page.unroute("**/api/v1/bootstrap")
  await page.reload()
  await selectSession(page, "Composer editor acceptance")
  await expectComposerText(editor, "")
})

test("a late image read belongs only to its original new draft", async ({ page }) => {
  await openComposer(page)
  await selectSession(page, "New Session")
  const release = await page.evaluateHandle(() => {
    const read = FileReader.prototype.readAsDataURL
    let resume: () => void
    const done = new Promise<void>(resolve => {
      FileReader.prototype.readAsDataURL = function (file) {
        FileReader.prototype.readAsDataURL = read
        this.addEventListener("loadend", () => resolve(), { once: true })
        resume = () => read.call(this, file)
      }
    })
    return () => { resume(); return done }
  })
  const picker = page.locator('input[type="file"]')
  await picker.setInputFiles({ name: "late.png", mimeType: "image/png", buffer: Buffer.from(pixel, "base64") })
  await selectSession(page, "New Session")
  await release.evaluate(run => run())
  await picker.setInputFiles({ name: "current.png", mimeType: "image/png", buffer: Buffer.from(pixel, "base64") })
  await expect(page.locator("[data-composer-attachments] img")).toHaveAttribute("alt", "current.png")
})

test("duplicate images keep independent previews and restored drafts do not replay arrivals", async ({ page }) => {
  await openComposer(page)
  await page.emulateMedia({ reducedMotion: "no-preference" })
  const arrivals = await page.evaluateHandle(() => {
    const results: number[] = []
    const animate = Element.prototype.animate
    Element.prototype.animate = function (...args) {
      const animation = animate.apply(this, args)
      if (this.matches("[data-composer-attachments] img")) results.push(Number(animation.effect?.getTiming().duration))
      return animation
    }
    return results
  })
  const picker = page.locator('input[type="file"]')
  const images = page.locator("[data-composer-attachments] img")
  const file = { name: "same.png", mimeType: "image/png", buffer: Buffer.from(pixel, "base64") }
  await picker.setInputFiles([file])
  await expect(images).toHaveCount(1)
  await images.first().evaluate(img => img.setAttribute("data-original", ""))
  await picker.setInputFiles(Array(6).fill(file))
  await expect(images).toHaveCount(7)
  await expect(images.first()).toHaveAttribute("data-original", "")
  await expect.poll(() => arrivals.jsonValue()).toEqual([220, 220, 220, 220, 220])
  await openSettings(page)
  await page.getByRole("button", { name: "Back to chat", exact: true }).click()
  await expect(images.first()).toBeVisible()
  expect(await arrivals.jsonValue()).toHaveLength(5)
  await page.locator("[data-composer-attachments]").getByRole("button", { name: "Remove image" }).nth(1).click()
  await expect(images).toHaveCount(6)
  await selectSession(page, "Other composer draft")
  await expect(images).toHaveCount(0)
  await selectSession(page, "Composer editor acceptance")
  await expect(images).toHaveCount(6)
  await expect(images.first()).toBeVisible()
  await page.emulateMedia({ reducedMotion: "reduce" })
  await picker.setInputFiles([file])
  await expect(images).toHaveCount(7)
  await page.emulateMedia({ reducedMotion: "no-preference" })
  expect(await arrivals.jsonValue()).toHaveLength(5)
})

test("local image drafts move only on request and return without replacing New Session", async ({ page }) => {
  const { editor, chats, observation } = await openComposer(page, [
    { id: "earlier", role: "user", content: "Original history", created_at: at },
  ], { local: true, selectRoot: true })
  const picker = page.locator('input[type="file"][accept="image/*"]')
  const add = (name: string) => picker.setInputFiles({ name, mimeType: "image/png", buffer: Buffer.from(pixel, "base64") })
  const move = page.getByRole("button", { name: "Start a new chat with draft" })
  const send = page.getByRole("button", { name: "Send message", exact: true })
  const previews = page.locator("[data-composer-attachments] img")
  await selectSession(page, "New Session")
  await editor.fill("Unrelated draft")
  await add("unrelated.png")
  await expect(previews).toHaveAttribute("alt", "unrelated.png")
  await selectSession(page, "Composer editor acceptance")
  await editor.fill("Compare")
  await add("picked.png")
  await expect(move).toBeVisible()
  await expect(send).toBeDisabled()
  await editor.press("Enter")
  await expectComposerText(editor, "Compare")
  await page.getByRole("button", { name: "Remove image" }).click()
  await expect(move).toBeHidden()
  await expect(send).toBeEnabled()
  for (const kind of ["paste", "drop"]) {
    await editor.evaluate((element, { kind, pixel }) => {
      const data = new DataTransfer()
      const bytes = Uint8Array.from(atob(pixel), c => c.charCodeAt(0))
      data.items.add(new File([bytes], kind + ".png", { type: "image/png" }))
      const box = element.getBoundingClientRect()
      element.dispatchEvent(kind === "paste"
        ? new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data })
        : new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: data, clientX: box.x + 8, clientY: box.y + 8 }))
    }, { kind, pixel })
    await expect(page.getByAltText(kind + ".png")).toBeVisible()
    await expect(move).toBeVisible()
  }
  await move.press("Enter")
  const back = page.getByRole("button", { name: "Return with draft" })
  await expect(back).toBeVisible()
  await expect(editor).toBeFocused()
  await expect(page.getByText("Draft ready for review · Not sent")).toBeVisible()
  await expect(page.getByTestId("home-dashboard")).toHaveCount(0)
  const column = page.locator("[data-composer-column]")
  await column.evaluate(element => { element.style.maxWidth = "420px" })
  await expect(column).toHaveAttribute("data-composer-compact", "true")
  await column.getByRole("button", { name: "More", exact: true }).click()
  await expect(page.getByRole("dialog", { name: "More", exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: "Templates", exact: true })).toHaveCount(0)
  await page.keyboard.press("Escape")
  await expect(page.getByText("Original history", { exact: true })).toBeHidden()
  await expectComposerText(editor, "Compare")
  await editor.fill("Compare both")
  await back.press("Enter")
  await expect(move).toBeVisible()
  await expect(editor).toBeFocused()
  await expect(page.getByText("Original history", { exact: true })).toBeVisible()
  await expectComposerText(editor, "Compare both")
  await move.click()
  await expect(back).toBeVisible()
  await expect(send).toBeEnabled()
  expect(chats).toEqual([])
  await send.click()
  await expect.poll(() => chats.length).toBe(1)
  expect(chats[0].session_id).toBeUndefined()
  expect(chats[0]).not.toHaveProperty("workspace_path")
  expect(chats[0].message).toBe("Compare both")
  expect(chats[0]).toMatchObject({ reasoning_effort: "high", execution: { reasoning_effort: "high" } })
  expect(chats[0].images?.map(item => item.name)).toEqual(["paste.png", "drop.png"])
  await expect(back).toBeHidden()
  await selectSession(page, "New Session")
  await expectComposerText(editor, "Unrelated draft")
  await expect(previews).toHaveAttribute("alt", "unrelated.png")
  expect(observation.pageErrors).toEqual([])
})

test("a structured text-only rejection offers the same handoff and preserves the images", async ({ page }) => {
  const { editor } = await openComposer(page)
  let attempts = 0
  await page.route("**/api/v1/chat", route => {
    attempts++
    return route.fulfill({ status: 400, json: { error: { code: "local_chat_unsupported_input", message: "Unsupported" } } })
  })
  await editor.fill("Look here")
  await page.locator('input[type="file"]').setInputFiles({ name: "photo.png", mimeType: "image/png", buffer: Buffer.from(pixel, "base64") })
  await expect(page.getByAltText("photo.png")).toBeVisible()
  await editor.press("Enter")
  await expect(page.getByRole("button", { name: "Start a new chat with draft" })).toBeVisible()
  await expect(page.getByRole("button", { name: "Send message", exact: true })).toBeDisabled()
  await editor.press("Enter")
  await expectComposerText(editor, "Look here")
  await expect(page.getByAltText("photo.png")).toBeVisible()
  expect(attempts).toBe(1)
})

test("file picker and image paste retain the draft, remove safely, and submit the remaining attachment", async ({ page }) => {
  const { editor, chats, observation } = await openComposer(page)
  const composer = page.locator("[data-composer-surface]")
  const removeAttachment = (name: string) => composer.getByRole("button", { name, exact: true }).locator("..")
    .getByRole("button", { name: "Remove image", exact: true })
  await editor.fill("Review image with ")
  await chooseFile(page, editor, "read", "README.md")
  const expected = await composerText(editor)
  await page.locator('input[type="file"]').setInputFiles({ name: "picked.png", mimeType: "image/png", buffer: Buffer.from(pixel, "base64") })
  await expect(composer.getByAltText("picked.png", { exact: true })).toBeVisible()
  await editor.evaluate((element, base64) => {
    const browser = element.ownerDocument.defaultView!
    const clipboardData = new browser.DataTransfer()
    const decoded = browser.atob(base64) as string
    const bytes = Uint8Array.from(decoded, (character) => character.charCodeAt(0))
    clipboardData.items.add(new browser.File([bytes], "pasted.png", { type: "image/png" }))
    clipboardData.setData("text/plain", "/tmp/screenshot-must-not-enter-draft.png")
    element.dispatchEvent(new browser.ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }))
  }, pixel)
  await expect(composer.getByAltText("pasted.png", { exact: true })).toBeVisible()
  await expectComposerText(editor, expected)
  await removeAttachment("picked.png").click()
  await expect(composer.getByAltText("picked.png", { exact: true })).toHaveCount(0)
  await expect(composer.getByAltText("pasted.png", { exact: true })).toBeVisible()
  await editor.evaluate((element, base64) => {
    const browser = element.ownerDocument.defaultView!
    const dataTransfer = new browser.DataTransfer()
    const decoded = browser.atob(base64) as string
    const bytes = Uint8Array.from(decoded, (character) => character.charCodeAt(0))
    dataTransfer.items.add(new browser.File([bytes], "dropped.png", { type: "image/png" }))
    dataTransfer.setData("text/plain", "/tmp/dropped-must-not-enter-draft.png")
    const box = element.getBoundingClientRect()
    element.dispatchEvent(new browser.DragEvent("drop", {
      bubbles: true, cancelable: true, dataTransfer, clientX: box.left + 12, clientY: box.top + 12,
    }))
  }, pixel)
  await expect(composer.getByAltText("dropped.png", { exact: true })).toBeVisible()
  await expectComposerText(editor, expected)
  await removeAttachment("dropped.png").click()
  await expect(composer.getByAltText("dropped.png", { exact: true })).toHaveCount(0)
  await editor.press("Enter")
  await expect.poll(() => chats.length).toBe(1)
  expect(chats[0].message).toBe(expected.trim())
  expect(chats[0].images).toEqual([expect.objectContaining({ name: "pasted.png", base64: pixel, type: "image/png" })])
  await expectComposerText(editor, "")
  await expect(composer.getByAltText("pasted.png", { exact: true })).toHaveCount(0)
  const posted = page.getByRole("article").filter({ hasText: expected.trim() })
  await expect(posted.getByRole("img", { name: "pasted.png", exact: true })).toBeVisible()
  expect(observation.pageErrors).toEqual([])
})

test("dropping an image over history adds it once and Enter submits the image-only draft", async ({ page }) => {
  const { editor, chats, observation } = await openComposer(page)
  await expect(page.getByRole("banner")).toContainText("Composer editor acceptance")
  await expect(editor).toHaveAttribute("aria-busy", "false")
  const send = page.getByRole("button", { name: "Send message", exact: true })
  await editor.fill("  \n ")
  await expect(send).toBeDisabled()
  await editor.press("Enter")
  expect(chats).toHaveLength(0)
  await editor.fill("")
  const history = page.locator("[data-chat-body] [data-history-viewport]")
  const transfer = await page.evaluateHandle((base64) => {
    const data = new DataTransfer()
    const bytes = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0))
    data.items.add(new File([bytes], "only-image.png", { type: "image/png" }))
    return data
  }, pixel)
  const feedback = page.getByText("Drop to add images", { exact: true })
  await history.dispatchEvent("dragover", { dataTransfer: transfer })
  await expect(feedback).toBeVisible()
  await expect(feedback).toHaveCSS("transition-duration", "0.14s, 0.22s")
  await history.dispatchEvent("drop", { dataTransfer: transfer })
  await expect(feedback).toHaveCount(0)
  const draftImage = page.locator("[data-composer-surface]").getByAltText("only-image.png", { exact: true })
  await expect(draftImage).toHaveCount(1)
  await expect(draftImage).toBeVisible()
  await expect(send).toBeEnabled()
  await editor.press("Enter")
  await expect.poll(() => chats).toEqual([expect.objectContaining({
    session_id: mainId,
    message: "",
    images: [expect.objectContaining({ name: "only-image.png", base64: pixel, type: "image/png" })],
  })])
  await expect(draftImage).toHaveCount(0)
  await expect(page.getByRole("article").getByRole("img", { name: "only-image.png", exact: true })).toBeVisible()
  expect(observation.errorResponses).toEqual([])
  expect(observation.pageErrors).toEqual([])
})

test("recalls bounded sent text by keyboard, restores the exact draft, and sends only on request", async ({ page, isMobile }, testInfo) => {
  const sent = (id: string, content: string, role = "user") => ({ id, content, role, created_at: at })
  const previous = "Keep the previous line\n  and its indentation."
  const latest = "The latest submitted text"
  const draft = "  An unfinished draft\nsecond line  "
  const imagePart = { type: "image_url", image_url: { url: `data:image/png;base64,${pixel}` } }
  const { editor, chats, observation } = await openComposer(page, [
    ...Array.from({ length: 24 }, (_, index) => sent(`old-${index}`, `Older request ${index}`)),
    sent("previous", previous),
    { ...sent("latest", latest), content_parts: [imagePart] },
    { ...sent("only-image", ""), content_parts: [imagePart] },
    sent("assistant", "An assistant reply", "assistant"),
    { ...sent("incoming", "Text from a peer"), metadata: { session_message: {
      id: "incoming", kind: "peer_message", source: { type: "session", session_id: sideId },
      body: { type: "content", text: "Text from a peer" },
    } } },
  ])
  const trigger = page.getByRole("button", { name: "Sent text history", exact: true })
  const menu = page.getByRole("menu", { name: "Sent text history", exact: true })
  const items = menu.getByRole("menuitem")
  const composer = page.locator("[data-composer-surface]")
  const liveImage = composer.getByAltText("current-draft.png", { exact: true })
  await editor.fill(draft)
  await editor.press("ArrowUp")
  await editor.dispatchEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, isComposing: true })
  await page.locator('input[type="file"]').setInputFiles({
    name: "current-draft.png", mimeType: "image/png", buffer: Buffer.from(pixel, "base64"),
  })
  await expect(liveImage).toBeVisible()
  await expect(trigger).toBeEnabled()
  await trigger.press("ArrowDown")
  await expect(menu).toBeVisible()
  await expect(items).toHaveCount(20)
  await expect(items.nth(0)).toHaveText(latest)
  await expect(items.nth(1)).toHaveText("Keep the previous line and its indentation.")
  await expect(items.last()).toHaveText("Older request 6")
  await expect(items.first()).toBeFocused()
  await testInfo.attach("sent-text-history", { body: await page.screenshot({ animations: "disabled" }), contentType: "image/png" })
  await page.keyboard.press("Escape")
  await expect(menu).toHaveCount(0)
  await expect(trigger).toBeFocused()
  await expectComposerText(editor, draft)

  await trigger.press("ArrowDown")
  await expect(items.first()).toBeFocused()
  await page.keyboard.press("ArrowDown")
  await expect(items.nth(1)).toBeFocused()
  await page.keyboard.press("Enter")
  await expect(editor).toBeFocused()
  await expectComposerText(editor, previous)
  await editor.fill("An edit to the recalled message")
  const choose = isMobile ? "tap" : "click"
  await trigger[choose]()
  await menu.getByRole("menuitem", { name: latest, exact: true })[choose]()
  await expectComposerText(editor, latest)
  await expect(liveImage).toBeVisible()
  await expect(composer.locator("[data-composer-attachments] img")).toHaveCount(1)
  await trigger.click()
  await menu.getByRole("menuitem", { name: "Restore previous draft", exact: true }).click()
  await expectComposerText(editor, draft)
  await expect(liveImage).toBeVisible()
  expect(chats).toHaveLength(0)

  await trigger.click()
  await menu.getByRole("menuitem", { name: latest, exact: true }).click()
  await expect(editor).toBeFocused()
  await expectComposerText(editor, latest)
  await page.keyboard.press("Shift+Enter")
  await page.keyboard.insertText("An explicit follow-up")
  await expectComposerText(editor, `${latest}\nAn explicit follow-up`)
  await editor.press("Enter")
  await expect.poll(() => chats).toEqual([expect.objectContaining({
    session_id: mainId,
    message: `${latest}\nAn explicit follow-up`,
    images: [expect.objectContaining({ name: "current-draft.png", base64: pixel })],
  })])
  await expectComposerText(editor, "")
  await trigger.click()
  await expect(menu.getByRole("menuitem", { name: "Restore previous draft", exact: true })).toHaveCount(0)
  expect(observation.pageErrors).toEqual([])
})

test("keeps sent text and the restorable draft in their active session", async ({ page }) => {
  const { editor, chats } = await openComposer(page,
    [{ id: "main-sent", role: "user", content: "Sent in the first session", created_at: at }],
    { otherHistory: [{ id: "other-sent", role: "user", content: "Sent in the other session", created_at: at }] },
  )
  const trigger = page.getByRole("button", { name: "Sent text history", exact: true })
  const menu = page.getByRole("menu", { name: "Sent text history", exact: true })
  const items = menu.getByRole("menuitem")
  await editor.fill("Draft in the first session")
  await trigger.click()
  await expect(items).toHaveText(["Sent in the first session"])
  await items.first().click()
  await expectComposerText(editor, "Sent in the first session")
  await selectSession(page, "Other composer draft")
  await expectComposerText(editor, "")
  await editor.fill("Draft in the other session")
  await trigger.click()
  await expect(items).toHaveText(["Sent in the other session"])
  await items.first().click()
  await expectComposerText(editor, "Sent in the other session")
  await selectSession(page, "Composer editor acceptance")
  await expectComposerText(editor, "Sent in the first session")
  await trigger.click()
  await expect(items).toHaveText(["Restore previous draft", "Sent in the first session"])
  await menu.getByRole("menuitem", { name: "Restore previous draft", exact: true }).click()
  await expectComposerText(editor, "Draft in the first session")
  await selectSession(page, "Other composer draft")
  await expectComposerText(editor, "Sent in the other session")
  await trigger.click()
  await expect(items).toHaveText(["Restore previous draft", "Sent in the other session"])
  await menu.getByRole("menuitem", { name: "Restore previous draft", exact: true }).click()
  await expectComposerText(editor, "Draft in the other session")
  expect(chats).toHaveLength(0)
})

test("recovers the original local draft after reloading a recalled edit", async ({ page }) => {
  await installBodhiComposerHost(page)
  const sent = "A previously sent request"
  const original = "  Unsent work\nwith its original spacing  "
  const { editor, chats } = await openComposer(page,
    [{ id: "sent-before-reload", role: "user", content: sent, created_at: at }], { selectRoot: true },
  )
  const trigger = page.getByRole("button", { name: "Sent text history", exact: true })
  const entry = page.getByRole("menuitem", { name: sent, exact: true })
  await editor.fill(original)
  for (const edit of [null, ""]) {
    await trigger.click()
    await entry.click()
    await expectComposerText(editor, sent)
    if (edit !== null) await editor.fill(edit)
    await page.reload()
    await selectSession(page, "Composer editor acceptance")
    await expectComposerText(editor, original)
  }
  expect(chats).toHaveLength(0)
  await trigger.click()
  await entry.click()
  await expectComposerText(editor, sent)
  await editor.press("Enter")
  await expect.poll(() => chats.map((message) => message.message)).toEqual([sent])
  await expectComposerText(editor, "")
  await page.reload()
  await selectSession(page, "Composer editor acceptance")
  await expectComposerText(editor, "")
})

test("scheduled sessions offer submitted follow-ups and omit the automatic task text", async ({ page }) => {
  const task = { id: "scheduled-task", role: "user", content: "Automatically started task", created_at: at }
  const sent = (id: string, content: string, rootChat = false) => ({
    id, role: "user", content, created_at: at,
    metadata: { session_message: {
      id, target_session_id: mainId,
      ...(rootChat ? {
        kind: "runtime_instruction", source: { type: "runtime", subsystem: "chat" },
        body: { type: "runtime_instruction", instruction: "root_chat_turn_v1", content: { text: content } },
      } : { kind: "user_input", source: { type: "user" }, body: { type: "content", text: content } }),
    } },
  })
  const history = [task]
  const { editor, chats } = await openComposer(page, history, { scheduled: true })
  const trigger = page.getByRole("button", { name: "Sent text history", exact: true })
  await expect(page.locator('[data-message-row="scheduled-task"]')).toBeVisible()
  await expect(trigger).toBeDisabled()
  history.push(sent("follow-up", "A follow-up from the user"), sent("new-system-prompt", "A follow-up with a custom prompt", true))
  await page.reload()
  await expect(trigger).toBeEnabled()
  await trigger.click()
  const items = page.getByRole("menu", { name: "Sent text history" }).getByRole("menuitem")
  await expect(items).toHaveText(["A follow-up with a custom prompt", "A follow-up from the user"])
  await items.last().click()
  await expectComposerText(editor, "A follow-up from the user")
  expect(chats).toHaveLength(0)
})

test("recalls only this session's text after copying earlier conversation history", async ({ page }) => {
  const sent = (id: string, content: string, fraction: string) => ({
    id, content, role: "user", created_at: `2026-10-06T00:00:00.${fraction}Z`,
  })
  const { editor, chats } = await openComposer(page, [
    sent("inherited-scheduled-task", "Copied scheduled task", "000000001"),
    sent("inherited-user", "Copied follow-up", "000000002"),
    sent("submitted-after-copy", "Follow-up sent here", "000000004"),
  ], { createdAt: "2026-10-06T00:00:00.000000003Z" })
  await page.getByRole("button", { name: "Sent text history", exact: true }).click()
  const items = page.getByRole("menu", { name: "Sent text history" }).getByRole("menuitem")
  await expect(items).toHaveText(["Follow-up sent here"])
  await items.first().click()
  await expectComposerText(editor, "Follow-up sent here")
  expect(chats).toHaveLength(0)
})

for (const home of [true, false]) {
  test(`protects the unsaved ${home ? "New Session" : "local Standard Chat"} draft on reload without storing it`, async ({ page }) => {
    await installBodhiComposerHost(page)
    const sent = "Earlier local request"
    const { editor, chats, observation } = await openComposer(page,
      [{ id: "earlier-local", role: "user", content: sent, created_at: at }], { local: true, selectRoot: true },
    )
    const owner = home ? "New Session" : "Composer editor acceptance"
    if (home) await selectSession(page, owner)
    const warning = page.getByText("Reloading or closing this page will discard this draft.", { exact: true })
    const draft = "  private draft for " + owner + "  "
    const dialogs: string[] = []
    page.on("dialog", async dialog => {
      dialogs.push(dialog.type())
      await dialog.dismiss()
    })
    const cancelReload = async () => {
      const before = dialogs.length
      // A cancelled reload never emits the load event that page.reload awaits.
      await page.evaluate(() => location.reload())
      await expect.poll(() => dialogs.slice(before)).toEqual(["beforeunload"])
    }
    await editor.click()
    await editor.fill(draft)
    await expect(warning).toBeVisible()
    await cancelReload()
    await expectComposerText(editor, draft)
    const history = page.getByRole("button", { name: "Sent text history", exact: true })
    if (!home) {
      await history.click()
      await page.getByRole("menuitem", { name: sent, exact: true }).click()
      await expectComposerText(editor, sent)
      await clearComposerDraft(editor, sent)
      await expect(warning).toBeVisible()
    }
    await selectSession(page, "Other composer draft")
    await expect(warning).toHaveCount(0)
    await expectComposerText(editor, "")
    await cancelReload()
    await selectSession(page, owner)
    if (!home) {
      await history.click()
      await page.getByRole("menuitem", { name: "Restore previous draft", exact: true }).click()
    }
    await expectComposerText(editor, draft)
    expect(chats).toEqual([])
    expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain(draft.trim())

    await clearComposerDraft(editor, draft)
    await expect(warning).toHaveCount(0)
    await page.reload()
    await selectSession(page, owner)
    await expectComposerText(editor, "")
    await editor.fill("Send once")
    await editor.press("Enter")
    await expect.poll(() => chats.map(chat => chat.message)).toEqual(["Send once"])
    await expectComposerText(editor, "")
    await page.reload()
    await selectSession(page, owner)
    await expectComposerText(editor, "")
    expect(dialogs).toEqual(["beforeunload", "beforeunload"])
    expect(chats).toHaveLength(1)
    expect(observation.pageErrors).toEqual([])
  })
}

async function installBodhiDrops(page: Page, read: (path: string) => Promise<string>) {
  await page.exposeFunction("readDroppedImage", read)
  await page.addInitScript((port) => {
    const callbacks = new Map<number, (event: unknown) => void>()
    const listeners = new Map<string, number>()
    Object.assign(window, {
      __BAMBOO_BACKEND_PORT__: port,
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: "main" } },
        transformCallback(callback: (event: unknown) => void) {
          const id = callbacks.size + 1
          callbacks.set(id, callback)
          return id
        },
        async invoke(command: string, args: { event: string; handler: number; path: string }) {
          if (command === "read_local_image") {
            return (window as typeof window & { readDroppedImage: typeof read }).readDroppedImage(args.path)
          }
          if (command === "plugin:window|scale_factor") return devicePixelRatio
          if (command === "plugin:window|inner_size") return { width: innerWidth * 1.2 * devicePixelRatio, height: innerHeight * 1.2 * devicePixelRatio }
          if (command === "plugin:event|listen") {
            listeners.set(args.event, args.handler)
            return args.handler
          }
          return null
        },
      },
      __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: (event: string) => listeners.delete(event) },
    })
    window.addEventListener("fixture-drag", (event) => {
      const { type, ...payload } = (event as CustomEvent).detail
      const id = listeners.get("tauri://drag-" + type)
      if (id) callbacks.get(id)?.({ payload })
    })
  }, Number(new URL(standaloneScenario.origin).port))
}

function dragFiles(editor: Locator, paths: string[]) {
  return (type: string, inside = true) => editor.evaluate((element, data) => {
    const box = element.getBoundingClientRect()
    const scale = navigator.userAgent.includes("Windows") ? devicePixelRatio : 1.2
    const position = data.inside ? { x: (box.right - 16) * scale, y: (box.top + 16) * scale } : { x: 1, y: 1 }
    window.dispatchEvent(new CustomEvent("fixture-drag", { detail: { ...data, position } }))
  }, { type, paths, inside })
}

test("Bodhi drops file references only inside the composer and sends the exact paths", async ({ page }) => {
  const reads: string[] = []
  await installBodhiDrops(page, async path => { reads.push(path); return "" })
  const { editor, chats, observation } = await openComposer(page, [], { selectRoot: true })
  const paths = [
    workspace + "/Demo Space/资料/note.md",
    workspace + "/docs/设计 文档@v2.md",
    workspace + "-other/Demo Space/资料/note.md",
    "https://example.org/",
    "/tmp/line\nbreak",
  ]
  const drag = dragFiles(editor, paths)
  await omitColorMixAndHas(page)
  expect(await editor.locator("p").first().evaluate(node => getComputedStyle(node, "::before").content)).not.toBe("none")
  await editor.fill("Check")
  const hint = page.getByText("Drop to reference files", { exact: true })
  await expect(async () => {
    await drag("enter")
    await expect(hint).toBeVisible({ timeout: 300 })
  }).toPass({ timeout: 4000 })
  await expect(hint.locator("..")).toHaveCSS("background-color", /^rgba\(.*, 0\.\d+\)$/)
  await drag("over", false)
  await expect(hint).toHaveCount(0)
  await drag("drop", false)
  await expectComposerText(editor, "Check")
  await drag("enter")
  await drag("leave")
  await expect(hint).toHaveCount(0)
  await drag("enter")
  await drag("drop")
  await expect(hint).toHaveCount(0)
  const mentions = editor.locator('[data-type="mention"][contenteditable="false"]')
  // The Host checks the leading folder in the bare mention. Keep the local
  // reference intact, including when another root shares the workspace prefix.
  await expect(mentions).toHaveText(["@Demo Space/资料/note.md", "@docs/设计 文档@v2.md", "@" + paths[2]])
  expect(await mentions.first().evaluate(node => getComputedStyle(node).backgroundColor !== getComputedStyle(node).color)).toBe(true)
  await expect(editor).toBeFocused()
  await expect(editor).toHaveCSS("box-shadow", "none")
  await page.keyboard.insertText("please")
  const message = "Check @Demo Space/资料/note.md @docs/设计 文档@v2.md @" + paths[2] + " please"
  await expectComposerText(editor, message)
  expect(chats).toHaveLength(0)
  await selectSession(page, "Other composer draft")
  await expectComposerText(editor, "")
  await selectSession(page, "Composer editor acceptance")
  await expectComposerText(editor, message)
  await editor.press("Enter")
  await expect.poll(() => chats.map((request) => request.message)).toEqual([message])
  expect(chats[0].images ?? []).toHaveLength(0)
  expect(reads).toEqual([])
  expect(observation.pageErrors).toEqual([])
})

test("Bodhi drops images as attachments, keeps other references and never sends a local image path", async ({ page }) => {
  const reads: string[] = []
  const url = "data:image/png;base64," + pixel
  await installBodhiDrops(page, async path => {
    reads.push(path)
    if (path.endsWith("missing.jpg")) throw new Error("Image could not be opened")
    return url
  })
  const { editor, chats, observation } = await openComposer(page, [], { selectRoot: true })
  await editor.fill("Check")
  const path = "/tmp/private/截图 1.PNG"
  const drag = dragFiles(editor, [path])
  const hint = page.getByText("Drop to add images", { exact: true })
  await expect(async () => {
    await drag("enter")
    await expect(hint).toBeVisible({ timeout: 300 })
  }).toPass({ timeout: 4000 })
  const surface = page.locator("[data-composer-surface]")
  await expect(surface).toHaveCSS("box-shadow", "none")
  await drag("leave")
  await expect(hint).toHaveCount(0)
  await expect(surface).not.toHaveCSS("box-shadow", "none")
  await drag("drop", false)
  expect(reads).toEqual([])
  await drag("drop")
  const previews = page.locator("[data-composer-attachments] img")
  await expect(previews).toHaveAttribute("src", url)
  await expect(previews).toHaveAttribute("alt", "截图 1.PNG")
  await expect(previews).toHaveCSS("object-fit", "contain")
  await expectComposerText(editor, "Check")
  await page.getByRole("button", { name: "Remove image" }).click()
  await expect(previews).toHaveCount(0)

  const paths = [workspace + "/README.md", "C:\\private\\image.jpg", "/tmp/missing.jpg", path]
  const mixed = dragFiles(editor, paths)
  await mixed("enter")
  await expect(page.getByText("Drop to attach images and reference files")).toBeVisible()
  await mixed("drop")
  await expect(page.getByRole("alert").filter({ hasText: "missing.jpg" })).toBeVisible()
  await expect(previews).toHaveCount(2)
  await expect(editor.locator('[data-type="mention"]')).toHaveText(["@README.md"])
  expect(reads).toEqual([path, ...paths.slice(1)])
  await drag("drop")
  await expect(previews).toHaveCount(3)
  await expect(page.getByRole("alert").filter({ hasText: "missing.jpg" })).toHaveCount(0)
  await page.getByRole("button", { name: "Remove image" }).last().click()
  await expect(previews).toHaveCount(2)
  expect(chats).toHaveLength(0)
  await editor.press("Enter")
  await expect.poll(() => chats.length).toBe(1)
  expect(chats[0].message.trim()).toBe("Check @README.md")
  expect(chats[0].images).toEqual(["image.jpg", "截图 1.PNG"].map(name => expect.objectContaining({
    name, type: "image/png", base64: pixel, size: Buffer.from(pixel, "base64").length,
  })))
  expect(JSON.stringify(chats)).not.toContain("private")
  expect(observation.pageErrors).toEqual([])
})

test("Bodhi drops explain desktop access, size and format errors without exposing paths", async ({ page }) => {
  await installBodhiDrops(page, async path => {
    if (path.endsWith("frame_85s_menu.png")) throw new Error("Command read_local_image not allowed by ACL")
    if (path.endsWith("large.jpg")) throw new Error("preview_large")
    if (path.endsWith("invalid.webp")) throw new Error("preview_unsupported")
    throw new Error("Could not open " + path)
  })
  const { editor, chats } = await openComposer(page, [], { selectRoot: true })
  await editor.fill("Keep this draft")
  await dragFiles(editor, ["C:\\private\\frame_85s_menu.png", "/private/large.jpg", "/private/invalid.webp", "/private/missing.png"])("drop")
  const alert = page.getByRole("alert").filter({ hasText: "frame_85s_menu.png" })
  await expect(alert).toContainText("Update the desktop app")
  await expect(alert).toContainText("large.jpg: 10 MiB limit exceeded")
  await expect(alert).toContainText("Could not recognize invalid.webp")
  await expect(alert).toContainText("Could not read missing.png")
  await expect(alert).not.toContainText("private")
  await expectComposerText(editor, "Keep this draft")
  await expect(page.locator("[data-composer-attachments] img")).toHaveCount(0)
  expect(chats).toHaveLength(0)
})

test("Bodhi holds submission while reading and discards late images after a draft switch", async ({ page }) => {
  let finish!: (url: string) => void
  const pending = new Promise<string>(resolve => { finish = resolve })
  const reads: string[] = []
  await installBodhiDrops(page, async path => { reads.push(path); return pending })
  const { editor, chats } = await openComposer(page, [], { selectRoot: true })
  await editor.fill("Keep")
  await dragFiles(editor, ["/tmp/late.png"])("drop")
  await expect.poll(() => reads).toEqual(["/tmp/late.png"])
  await expect(editor).toHaveAttribute("aria-busy", "true")
  await editor.press("Enter")
  await selectSession(page, "Other composer draft")
  finish("data:image/png;base64," + pixel)
  await page.locator('input[type="file"]').setInputFiles({ name: "other.png", mimeType: "image/png", buffer: Buffer.from(pixel, "base64") })
  await expect(page.locator("[data-composer-attachments] img")).toHaveAttribute("alt", "other.png")
  await selectSession(page, "Composer editor acceptance")
  await expectComposerText(editor, "Keep")
  await expect(page.locator("[data-composer-attachments] img")).toHaveCount(0)
  expect(chats).toHaveLength(0)
})

test("a rejected image request keeps the draft and compresses only on request", async ({ page }) => {
  const { editor, chats } = await openComposer(page)
  const original = Buffer.concat([Buffer.from(pixel, "base64"), Buffer.alloc(4096)])
  let attempts = 0
  await page.route("**/api/v1/chat", route => {
    if (attempts++ === 0) return route.fulfill({ status: 413, body: "too large" })
    return route.fallback()
  })
  await editor.fill("Keep this question")
  await page.locator('input[type="file"]').setInputFiles({ name: "photo.png", mimeType: "image/png", buffer: original })
  await expect(page.getByAltText("photo.png")).toBeVisible()
  await editor.press("Enter")
  const compress = page.getByRole("button", { name: /Compress JPEG/ })
  await expect(compress).toBeVisible()
  await expectComposerText(editor, "Keep this question")
  await compress.click()
  await expect(page.getByAltText("photo.jpg")).toBeVisible()
  await page.getByRole("button", { name: "Restore originals" }).click()
  await expect(page.getByAltText("photo.png")).toHaveAttribute("src", "data:image/png;base64," + original.toString("base64"))
  expect(attempts).toBe(1)
  await editor.press("Enter")
  await expect.poll(() => chats.length).toBe(1)
  expect(chats[0].images?.[0].base64).toBe(original.toString("base64"))
})

test("file analysis checks the extracted folder, preserves the draft on denial and rechecks at send", async ({ page }, info) => {
  const checks: unknown[] = []
  const { editor, chats, workspaceReads, observation } = await openComposer(page, [], { selectRoot: true, local: true, folders: true })
  const question = "Review C:\\docs\\report.zip"
  let status = 403
  let tools = ["Read"]
  await page.route("**/api/v1/bamboo/tools", route => route.fulfill({ json: { tools } }))
  await page.route("**/api/v1/workspace/validate", route => {
    checks.push(route.request().postDataJSON())
    return route.fulfill({ status, json: status === 200 ? { path: "/host/extracted", is_valid: true } : { error: "unavailable" } })
  })
  await pasteText(editor, question)
  const analyze = page.getByRole("button", { name: "Analyze files" })
  await analyze.click()
  const dialog = page.getByRole("dialog", { name: "Analyze files" })
  await expect(dialog).toContainText("Tools run on")
  await expect(dialog.getByRole("textbox")).toHaveValue("")
  expect(checks).toEqual([])
  expect(workspaceReads).toEqual([])
  await dialog.getByRole("textbox").fill("/host/extracted")
  const check = dialog.getByRole("button", { name: "Check folder and tools" })
  await check.click()
  await expect(dialog.getByRole("alert")).toContainText("Folder access denied")
  await expectComposerText(page.locator("#lotus-message-input"), question)
  status = 404
  await check.click()
  await expect(dialog.getByRole("alert")).toContainText("Folder not found")
  tools = []
  await check.click()
  await expect(dialog.getByRole("alert")).toContainText("Cannot confirm the Read tool")
  tools = ["Read"]
  status = 200
  await check.click()
  await expect(dialog).toContainText("whole folder")
  await expect(dialog).toContainText("/host/extracted")
  await info.attach("Folder review", {body: await page.screenshot(), contentType: "image/png"})
  await dialog.getByRole("button", { name: "Prepare tool chat" }).click()
  const back = page.getByRole("button", { name: "Return with draft" })
  await expect(back).toBeVisible()
  await expectComposerText(editor, question)
  await back.click()
  await expectComposerText(editor, question)
  await analyze.click()
  await dialog.getByRole("textbox").fill("/host/extracted")
  await check.click()
  await dialog.getByRole("button", { name: "Prepare tool chat" }).click()
  await expect(back).toBeVisible()
  expect(chats).toEqual([])
  status = 403
  await editor.press("Enter")
  await expect(page.getByRole("alert").filter({hasText: "Folder access denied"})).toBeVisible()
  await expectComposerText(editor, question)
  expect(chats).toEqual([])
  status = 200
  await editor.press("Enter")
  await expect.poll(() => chats.length).toBe(1)
  expect(chats[0]).toMatchObject({ message: question, workspace_path: "/host/extracted", permission_mode: "default" })
  expect(chats[0].session_id).toBeUndefined()
  expect(checks).toEqual(Array(6).fill({ path: "/host/extracted", scope: "workspace" }))
  expect(observation.pageErrors).toEqual([])
})

test("file analysis inserts only approved ZIP entries and plain text without sending or granting access", async ({ page }, info) => {
  const calls: unknown[] = []
  await page.exposeFunction("recordAnalysis", (data: unknown) => calls.push(data))
  await page.addInitScript(port => {
    const record = (window as unknown as { recordAnalysis: (data: unknown) => Promise<void> }).recordAnalysis
    const paths = ["/private/x.zip", "/private/notes.txt"]
    let denied = true
    Object.assign(window, {
      __BAMBOO_BACKEND_PORT__: port,
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: "main" } },
        transformCallback() { return 1 },
        async invoke(command: string, args: { path: string; entries: string[] }) {
          if (command === "plugin:dialog|open") return paths.shift()
          if (command === "read_picked_zip_text") {
            await record(args)
            if (denied) { denied = false; throw "preview_denied" }
            if (!args.entries.length) return { entries: [{ name: "docs/a.txt", size: 5 }, { name: "b.txt", size: 8 }] }
            return { entries: [{ name: "docs/a.txt", size: 5, text: "hello" }] }
          }
          if (command === "read_picked_file_preview") {
            await record(args)
            return { mime: "text/plain", base64: btoa("notes") }
          }
          return null
        },
      },
      __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => {} },
    })
  }, Number(new URL(standaloneScenario.origin).port))
  const { editor, chats, workspaceReads, observation } = await openComposer(page, [], { selectRoot: true, local: true, folders: true })
  const question = "Review /docs/x.zip"
  await pasteText(editor, question)
  const analyze = page.getByRole("button", {name:"Analyze files"})
  await analyze.click()
  const dialog = page.getByRole("dialog", {name:"Analyze files"})
  const choose = dialog.getByRole("button", {name:"Choose text file or ZIP"})
  const insert = dialog.getByRole("button", {name:"Insert text into draft"})
  await choose.click()
  const list = dialog.getByRole("button", {name:"List available text files"})
  await expect(list).toBeVisible()
  expect(calls).toEqual([])
  await list.click()
  await expect(dialog.getByRole("alert")).toContainText("File access denied")
  await expectComposerText(page.locator("#lotus-message-input"), question)
  await list.click()
  await expect(insert).toBeDisabled()
  await dialog.getByRole("checkbox", {name:/docs\/a.txt/}).check()
  await info.attach("ZIP selection", {body: await page.screenshot(), contentType: "image/png"})
  await insert.click()
  const snapshot = question + '\n\n[File] "x.zip/docs/a.txt"\n```text\nhello\n```'
  await expectComposerText(editor, snapshot)
  await analyze.click()
  await choose.click()
  await insert.click()
  await expectComposerText(editor, snapshot + '\n\n[File] "notes.txt"\n```text\nnotes\n```')
  expect(calls).toEqual([{path:"/private/x.zip",entries:[]}, {path:"/private/x.zip",entries:[]},
    {path:"/private/x.zip",entries:["docs/a.txt"]}, {path:"/private/notes.txt"}])
  expect(chats).toEqual([])
  expect(workspaceReads).toEqual([])
  expect(observation.pageErrors).toEqual([])
})

test("file analysis keeps pasted paths as text on a legacy host and checks no folder", async ({ page }) => {
  const { editor, chats, workspaceReads } = await openComposer(page)
  const probes: string[] = []
  page.on("request", request => {
    if (/\/(workspace\/(validate|browse-folder)|bamboo\/tools|file-preview)$/.test(request.url())) probes.push(request.url())
  })
  const question = "Discuss /host/private/records.txt"
  await pasteText(editor, question)
  const open = page.getByRole("button", { name: "Analyze files" })
  await open.click()
  const dialog = page.getByRole("dialog", { name: "Analyze files" })
  await expect(dialog).toContainText("Update Bamboo")
  await expect(dialog.getByRole("button", { name: "Choose text file or ZIP" })).toHaveCount(0)
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(dialog).toBeHidden()
  await page.getByRole("button", { name: "Keep as text" }).click()
  await expect(open).toBeHidden()
  await expectComposerText(editor, question)
  expect(chats).toEqual([])
  await editor.press("Enter")
  await expect.poll(() => chats.length).toBe(1)
  expect(chats[0]).toMatchObject({ message: question, session_id: mainId })
  expect(chats[0]).not.toHaveProperty("workspace_path")
  expect(chats[0]).not.toHaveProperty("permission_mode")
  expect(workspaceReads).toEqual([])
  expect(probes).toEqual([])
})

test("file analysis retains the image and question when a new chat reviews a selected folder", async ({ page }) => {
  const { editor, chats } = await openComposer(page, [], { folders: true })
  await selectSession(page, "New Session")
  await page.route("**/api/v1/bamboo/tools", route => route.fulfill({ json: { tools: ["Read"] } }))
  await page.route("**/api/v1/workspace/validate", route =>
    route.fulfill({ json: { path: "/host/project", is_valid: true } }))
  const question = "Review /host/project with this image"
  await pasteText(editor, question)
  await page.locator('input[type="file"][accept="image/*"]').setInputFiles({
    name: "test.png", mimeType: "image/png", buffer: Buffer.from(pixel, "base64"),
  })
  const photo = page.locator("[data-composer-attachments] img")
  await expect(photo).toBeVisible()
  await page.getByRole("button", { name: "Analyze files" }).click()
  const dialog = page.getByRole("dialog", { name: "Analyze files" })
  await dialog.getByRole("textbox").fill("/host/project")
  await dialog.getByRole("button", { name: "Check folder and tools" }).click()
  await dialog.getByRole("button", { name: "Prepare tool chat" }).click()
  await expect(photo).toHaveAttribute("alt", "test.png")
  await expectComposerText(editor, question)
  await page.getByRole("button", { name: "Return with draft" }).click()
  await expectComposerText(editor, question)
  await expect(photo).toHaveAttribute("alt", "test.png")
  expect(chats).toEqual([])
})

async function transferDialog(page: Page) {
  await revealComposerSettings(page)
  await page.getByRole("button", { name: "Transfer draft", exact: true }).click()
  const dialog = page.getByRole("dialog", { name: "Transfer draft" })
  await expect(dialog).toBeVisible()
  return dialog
}

async function recordDraftFiles(page: Page) {
  const exports: string[] = []
  await page.exposeFunction("saveTransfer", (json: string) => exports.push(json))
  await page.addInitScript(port => {
    const record = (window as unknown as { saveTransfer: (data: string) => Promise<void> }).saveTransfer
    Object.assign(window, {
      __BAMBOO_BACKEND_PORT__: port,
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: "main" } },
        transformCallback() { return 1 },
        async invoke(command: string, args: Uint8Array) {
          if (command === "plugin:dialog|save") return "/private/chosen.json"
          if (command === "plugin:fs|write_text_file") return record(new TextDecoder().decode(args))
          return null
        },
      },
      __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => {} },
    })
  }, Number(new URL(standaloneScenario.origin).port))
  return exports
}

test("draft transfer exports only the current input and requires confirmation in an empty editor", async ({ page }) => {
  const exports = await recordDraftFiles(page)
  const { editor, chats, observation } = await openComposer(page, [], { selectRoot: true })
  await editor.fill("Review this")
  await attachDesktopImages(page, ["item.png"])
  const saving = await transferDialog(page)
  await expect(saving.getByRole("button", { name: "Choose draft file" })).toHaveCount(0)
  expect(exports).toEqual([])
  await saving.getByRole("button", { name: "Export JSON" }).click()
  await expect(saving.getByText("Draft exported.")).toBeVisible()
  expect(exports).toHaveLength(1)
  expect(JSON.parse(exports[0])).toEqual({
    format: "lotus-draft", version: 1, status: "draft", text: "Review this",
    images: [{ name: "item.png", type: "image/png", size: 68, base64: pixel }], files: [],
  })
  await saving.getByRole("button", { name: "Export JSON" }).press("Escape")
  await expect(saving).toHaveCount(0)
  await expectComposerText(editor, "Review this")
  await selectSession(page, "Other composer draft")
  const dialog = await transferDialog(page)
  const fill = dialog.getByRole("button", { name: "Fill empty draft" })
  const select = async (json: string) => {
    const chooser = page.waitForEvent("filechooser")
    await dialog.getByRole("button", { name: "Choose draft file" }).click()
    await (await chooser).setFiles({ name: "draft.json", mimeType: "application/json", buffer: Buffer.from(json) })
  }
  await select(exports[0].replace('"draft"', '"unconfirmed"'))
  await expect(dialog.getByText(/file is read-only/)).toBeVisible()
  await expect(dialog.getByText("Review this")).toBeVisible()
  await expect(fill).toHaveCount(0)
  const corrupted = Buffer.from(pixel, "base64")
  corrupted[41] ^= 1
  await select(exports[0].replace(pixel, corrupted.toString("base64")))
  await expect(dialog.getByText(/Could not open/)).toBeVisible()
  await expect(fill).toHaveCount(0)
  const imported = { ...JSON.parse(exports[0]), files: [{ name: "notes.md", parts: [{ path: "", text: "Prepared locally" }] }] }
  imported.images.push(await page.evaluate(() => {
    const canvas = document.createElement("canvas")
    canvas.width = 3
    canvas.height = 2
    const base64 = canvas.toDataURL("image/jpeg").split(",")[1]
    return { name: "photo.jpg", type: "image/jpeg", size: atob(base64).length, base64 }
  }))
  await select(JSON.stringify(imported))
  await expect(dialog.getByText(/Prepared locally/)).toBeVisible()
  await expect(dialog.getByText("item.png")).toBeVisible()
  await expectComposerText(page.locator("[data-composer-editor]").first(), "")
  await fill.click()
  await expect(dialog).toHaveCount(0)
  await expectComposerText(editor, 'Review this\n\n[File] "notes.md"\n' + "\x60\x60\x60text\nPrepared locally\n\x60\x60\x60")
  await expect(page.getByAltText("item.png")).toBeVisible()
  await expect(page.getByAltText("photo.jpg")).toBeVisible()
  expect(chats).toEqual([])
  expect(observation.pageErrors).toEqual([])
})

test("draft transfer stays hidden without a local owner and cancellation leaves the editor empty", async ({ page }) => {
  const { editor, chats } = await openComposer(page, [], { selectRoot: true })
  await expect(page.getByRole("button", { name: "Transfer draft" })).toHaveCount(0)
  await installBodhiComposerHost(page)
  await page.reload()
  await selectSession(page, "Composer editor acceptance")
  const dialog = await transferDialog(page)
  const json = { format: "lotus-draft", version: 1, status: "draft", text: "preview only", images: [], files: [] }
  await dialog.locator('input[type="file"]').setInputFiles({
    name: "Lotus-draft.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(json)),
  })
  await expect(dialog.getByText("preview only")).toBeVisible()
  await dialog.getByRole("button", { name: "Close", exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await expectComposerText(editor, "")
  const again = await transferDialog(page)
  await again.locator('input[type="file"]').setInputFiles({
    name: "Lotus-draft.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(json)),
  })
  await expect(again.getByRole("button", { name: "Fill empty draft" })).toBeVisible()
  // Revoking local ownership must invalidate even an already decoded preview.
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide")))
  await expect(again.getByRole("alert")).toHaveText(/draft or chat changed/)
  await expect(again.getByText("preview only")).toHaveCount(0)
  await expect(again.getByRole("button", { name: "Fill empty draft" })).toHaveCount(0)
  await expectComposerText(page.locator("[data-composer-editor]").first(), "")
  expect(chats).toEqual([])
})

test("draft transfer never predicts imported text or captions and resumes for a fresh input", async ({ page }) => {
  await installBodhiComposerHost(page)
  await page.addInitScript(() => localStorage.setItem("lotus_draft_completion", "true"))
  const { editor, chats } = await openComposer(page, [], { selectRoot: true })
  const predictions: string[] = []
  await page.route("**/api/v1/chat/draft-completion", async route => {
    predictions.push(route.request().postDataJSON().draft)
    await route.fulfill({ json: { suffix: " complete" } })
  })
  const choose = async (text: string, image = false) => {
    const dialog = await transferDialog(page)
    const images = image ? [{ name: "photo.png", type: "image/png", size: 68, base64: pixel }] : []
    const json = { format: "lotus-draft", version: 1, status: "draft", text, images, files: [] }
    await dialog.locator('input[type="file"]').setInputFiles({
      name: "Lotus-draft.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(json)),
    })
    await dialog.getByRole("button", { name: "Fill empty draft" }).click()
    await expect(dialog).toHaveCount(0)
    await expectComposerText(editor, text)
  }
  await choose("Private text")
  await page.clock.install()
  await page.clock.pauseAt(Date.now() + 1_000)
  await editor.fill("Edited private text")
  await page.clock.runFor(900)
  expect.soft(predictions).toEqual([])
  // Two fills can become a single protected replacement. Confirm that
  // ProseMirror received the deletion before starting an ordinary draft.
  await clearComposerDraft(editor, "Edited private text")
  await editor.fill("Ordinary again")
  await page.clock.runFor(900)
  await expect.poll(() => predictions).toContain("Ordinary again")
  await page.clock.resume()
  await selectSession(page, "Other composer draft")
  await choose("Private caption", true)
  await page.clock.pauseAt(Date.now() + 5_000)
  await editor.fill("[File] Private caption")
  await editor.fill("Edited private caption")
  await page.clock.runFor(900)
  expect(predictions).toEqual(["Ordinary again"])
  expect(chats).toEqual([])
})

const savedDraft = "Saved on this device for 24 hours."
const saveDraft = "Save this draft locally for 24 hours"
const restoreDraft = "Restore saved draft"

test("draft transfer keeps a saved message read-only when edits restore the original text before a restart", async ({ page }) => {
  const exports = await recordDraftFiles(page)
  const { editor, observation } = await openComposer(page, [], { selectRoot: true })
  const posts: Array<{ body: ChatRequest; key?: string }> = []
  await page.route("**/api/v1/chat", route => {
    posts.push({ body: route.request().postDataJSON(), key: route.request().headers()["idempotency-key"] })
    return route.abort("failed")
  })
  const incoming = { format: "lotus-draft", version: 1, status: "draft", text: "保留的草稿 🌿", images: [], files: [] }
  const dialog = await transferDialog(page)
  await dialog.locator('input[type="file"]').setInputFiles({
    name: "Lotus-draft.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(incoming)),
  })
  await dialog.getByRole("button", { name: "Fill empty draft" }).click()
  await expectComposerText(editor, incoming.text)
  await page.getByRole("button", { name: saveDraft }).click()
  await expect(page.getByText(savedDraft)).toBeVisible()
  await editor.press("Enter")
  await expect.poll(() => posts.length).toBe(1)
  await expect(page.getByText("Delivery unconfirmed. Check before resending.", { exact: true })).toBeVisible()
  expect(posts[0].key).toBeTruthy()
  expect(posts[0].body).toMatchObject({ message: incoming.text, session_id: mainId })

  await editor.press("End")
  await editor.press("x")
  await expectComposerText(editor, incoming.text + "x")
  await editor.press("Backspace")
  await expectComposerText(editor, incoming.text)
  await expect(page.getByText(savedDraft)).toBeVisible()
  await page.reload()
  await selectSession(page, "Composer editor acceptance")
  await page.getByRole("button", { name: restoreDraft }).click()
  await expectComposerText(editor, incoming.text)
  const fresh = page.getByRole("button", { name: "Treat as a new draft" })
  await expect(fresh).toBeVisible()
  await editor.press("Enter")
  await expectComposerText(editor, incoming.text)
  const saving = await transferDialog(page)
  const save = saving.getByRole("button", { name: "Export JSON" })
  await save.click()
  await expect(saving.getByText("Draft exported.")).toBeVisible()
  expect(exports).toHaveLength(1)
  expect(JSON.parse(exports[0])).toEqual({ ...incoming, status: "unconfirmed" })
  await save.press("Escape")
  await fresh.click()
  await expect(fresh).toHaveCount(0)
  await expect(page.getByText(savedDraft)).toBeVisible()
  expect(posts).toHaveLength(1)
  expect(observation.pageErrors).toEqual([])
})

async function attachDesktopImages(page: Page, names = ["second.png", "first.png"]) {
  const input = page.locator('input[type="file"][accept="image/*"]')
  await input.setInputFiles(names.map(name => ({ name, mimeType: "image/png", buffer: Buffer.from(pixel, "base64") })))
  await expect(page.getByAltText(names.at(-1)!, { exact: true })).toBeVisible()
}

test("desktop draft reopens a handoff after window close, preserving image order and unrelated drafts", async ({ page, context }) => {
  await installBodhiComposerHost(page)
  const { editor, chats } = await openComposer(page, [], { local: true, selectRoot: true })
  await editor.fill("Compare both")
  await attachDesktopImages(page)
  await page.getByRole("button", { name: saveDraft }).click()
  await expect(page.getByText(savedDraft)).toBeVisible()
  await page.getByRole("button", { name: "Start a new chat with draft" }).click()
  await expect(page.getByRole("button", { name: "Return with draft" })).toBeVisible()
  await editor.fill("Compare both in order")
  await expect(page.getByText(savedDraft)).toBeVisible()
  const second = await context.newPage()
  await installBodhiComposerHost(second)
  await openComposer(second, [], { local: true, selectRoot: true })
  await expect(second.getByRole("button", { name: restoreDraft })).toHaveCount(0)
  await page.close()
  await second.reload()
  await selectSession(second, "New Session")
  const next = second.getByRole("textbox", { name: "Messages", exact: true }).first()
  await next.fill("Unrelated")
  await selectSession(second, "Composer editor acceptance")
  await expectComposerText(next, "")
  await second.getByRole("button", { name: restoreDraft }).click()
  await expect(second.getByRole("button", { name: "Return with draft" })).toBeVisible()
  await expectComposerText(next, "Compare both in order")
  expect(await second.locator("[data-composer-attachments] img").evaluateAll(images => images.map(img => img.getAttribute("alt"))))
    .toEqual(["second.png", "first.png"])
  await second.getByRole("button", { name: "Delete local copy" }).click()
  await expect(second.getByRole("button", { name: saveDraft })).toBeVisible()
  await second.getByRole("button", { name: "Return with draft" }).click()
  await selectSession(second, "New Session")
  await expectComposerText(next, "Unrelated")
  await second.reload()
  await selectSession(second, "Composer editor acceptance")
  await expect(second.getByRole("button", { name: restoreDraft })).toHaveCount(0)
  expect(chats).toEqual([])
})

test("desktop draft checks the original lost first image receipt without replaying after restart", async ({ page }) => {
  await installBodhiComposerHost(page)
  const { editor, observation } = await openComposer(page, [{ id: "received", role: "user", content: "Original", created_at: at }])
  const posts: Array<{ key?: string; body: string | null }> = []
  await page.route("**/api/v1/chat", route => {
    posts.push({ key: route.request().headers()["idempotency-key"], body: route.request().postData() })
    return route.abort("failed")
  })
  const checks: typeof posts = []
  await page.route("**/api/v1/chat/recover", route => {
    checks.push({ key: route.request().headers()["idempotency-key"], body: route.request().postData() })
    return checks.length === 1 ? route.fulfill({ status: 503, json: {} })
      : route.fulfill({ json: { status: "committed", session_id: mainId, message_id: "received", ingress_seq: 1 } })
  })
  await selectSession(page, "New Session")
  await editor.fill("Original")
  await attachDesktopImages(page)
  await page.getByRole("button", { name: saveDraft }).click()
  await expect(page.getByText(savedDraft)).toBeVisible()
  await editor.press("Enter")
  const check = page.getByRole("button", { name: "Check delivery" })
  await expect(check).toBeVisible()
  await editor.press("Enter")
  await page.reload()
  await selectSession(page, "New Session")
  await expect(check).toBeVisible()
  await expectComposerText(editor, "")
  expect(checks).toHaveLength(0)
  await check.click()
  await expect(page.getByText("Delivery is still unknown.", { exact: false })).toBeVisible()
  await check.click()
  await expect(page.getByText("Original", { exact: true })).toBeVisible()
  expect(posts).toHaveLength(1)
  expect(posts[0].key).toBeTruthy()
  expect(checks).toEqual([posts[0], posts[0]])
  await selectSession(page, "New Session")
  await expect(check).toHaveCount(0)
  await expect(page.getByRole("button", { name: restoreDraft })).toHaveCount(0)
  expect(observation.pageErrors).toEqual([])
})

test("desktop draft keeps edits made after submission and uses a fresh key only on explicit resubmit", async ({ page }) => {
  await installBodhiComposerHost(page)
  const { editor } = await openComposer(page)
  const keys: string[] = []
  await page.route("**/api/v1/chat", route => {
    keys.push(route.request().headers()["idempotency-key"])
    return keys.length === 1 ? route.abort("failed")
      : route.fulfill({ status: 400, json: { error: { code: "first_chat_rejected", message: "Rejected image" } } })
  })
  const checks: ChatRequest[] = []
  await page.route("**/api/v1/chat/recover", route => {
    checks.push(route.request().postDataJSON())
    return route.fulfill({ json: { status: "not_admitted" } })
  })
  await selectSession(page, "New Session")
  await editor.fill("Original")
  await attachDesktopImages(page)
  await page.getByRole("button", { name: saveDraft }).click()
  await expect(page.getByText(savedDraft)).toBeVisible()
  await editor.press("Enter")
  const check = page.getByRole("button", { name: "Check delivery" })
  await expect(check).toBeVisible()
  await editor.fill("Updated")
  await page.getByRole("button", { name: "Remove image" }).first().click()
  await check.click()
  await expect(page.getByText("Message not received.", { exact: false })).toBeVisible()
  await expect(page.getByText(savedDraft)).toBeVisible()
  expect(checks[0].message).toBe("Original")
  expect(checks[0].images?.map(image => image.name)).toEqual(["second.png", "first.png"])
  expect(keys).toHaveLength(1)
  await editor.press("Enter")
  await expect.poll(() => keys.length).toBe(2)
  expect(keys[0]).not.toBe(keys[1])
  await expect(page.getByText(savedDraft)).toBeVisible()
  await expect(check).toHaveCount(0)
  await page.reload()
  await selectSession(page, "New Session")
  await page.getByRole("button", { name: restoreDraft }).click()
  await expectComposerText(editor, "Updated")
  await expect(page.locator("[data-composer-attachments] img")).toHaveAttribute("alt", "first.png")
})

test("desktop draft retains the live input on storage failure and forgets saved content after owner access changes", async ({ page }) => {
  await installBodhiComposerHost(page)
  const { editor, observation } = await openComposer(page, [], { local: true, selectRoot: true })
  await editor.fill("private local")
  await attachDesktopImages(page)
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === "drafts") {
        IDBObjectStore.prototype.put = put
        throw new DOMException("Full", "QuotaExceededError")
      }
      return put.apply(this, args)
    }
  })
  await page.getByRole("button", { name: saveDraft }).click()
  await expect(page.getByText("Local save failed.", { exact: false })).toBeVisible()
  await expectComposerText(editor, "private local")
  await page.getByRole("button", { name: "Retry save" }).click()
  await expect(page.getByText(savedDraft)).toBeVisible()
  await page.evaluate(() => { sessionStorage.setItem("simulate-failed-clear", "yes") })
  await page.addInitScript(() => {
    const clear = IDBObjectStore.prototype.clear
    IDBObjectStore.prototype.clear = function () {
      if (this.name === "drafts" && sessionStorage.getItem("simulate-failed-clear")) throw new DOMException("Aborted", "AbortError")
      return clear.call(this)
    }
  })
  const original = observation.bootstrapDocuments.at(-1) as { auth: Record<string, unknown> }
  await page.route("**/api/v1/bootstrap", route => route.fulfill({ json: {
    ...original, auth: { ...original.auth, request_state: "authenticated", policy: "credential_required", password_enabled: true },
  } }))
  await page.reload()
  await selectSession(page, "Composer editor acceptance")
  await expectComposerText(editor, "")
  await expect(page.getByRole("button", { name: restoreDraft })).toHaveCount(0)
  await page.unroute("**/api/v1/bootstrap")
  await page.reload()
  await selectSession(page, "Composer editor acceptance")
  await editor.fill("new draft")
  await expect(page.getByText("Local save failed.", { exact: false })).toBeVisible()
  await expect(page.getByRole("button", { name: restoreDraft })).toHaveCount(0)
  await page.evaluate(() => { sessionStorage.removeItem("simulate-failed-clear") })
  await page.reload()
  await selectSession(page, "Composer editor acceptance")
  await editor.fill("new draft")
  await expect(page.getByRole("button", { name: saveDraft })).toBeVisible()
  await expect(page.getByRole("button", { name: restoreDraft })).toHaveCount(0)
})

test("desktop draft keeps image-only edits across a late acknowledgement", async ({ page }) => {
  await installBodhiComposerHost(page)
  const { editor } = await openComposer(page)
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  let received = false
  await page.route("**/api/v1/chat", async route => {
    received = true
    await pending
    return route.fulfill({ json: { session_id: mainId, message_id: "confirmed", status: "started" } })
  })
  await selectSession(page, "New Session")
  await editor.fill("Compare")
  await attachDesktopImages(page)
  await page.getByRole("button", { name: saveDraft }).click()
  await expect(page.getByText(savedDraft)).toBeVisible()
  await editor.press("Enter")
  await expect.poll(() => received).toBe(true)
  await page.getByRole("button", { name: "Remove image" }).first().click()
  await expect(page.locator("[data-composer-attachments] img")).toHaveAttribute("alt", "first.png")
  release()
  await expectComposerText(editor, "")
  await selectSession(page, "New Session")
  await expectComposerText(editor, "Compare")
  await expect(page.getByText(savedDraft)).toBeVisible()
  await page.reload()
  await selectSession(page, "New Session")
  await page.getByRole("button", { name: restoreDraft }).click()
  await expectComposerText(editor, "Compare")
  await expect(page.locator("[data-composer-attachments] img")).toHaveAttribute("alt", "first.png")
})

test("desktop draft remains the only owner during a quick Root reload after switching away", async ({ page }) => {
  await installBodhiComposerHost(page)
  const { editor } = await openComposer(page, [], { selectRoot: true })
  await editor.fill("Private text")
  await attachDesktopImages(page)
  await page.getByRole("button", { name: saveDraft }).click()
  await expect(page.getByText(savedDraft)).toBeVisible()
  await selectSession(page, "Other composer draft")
  await expectComposerText(editor, "")
  await selectSession(page, "Composer editor acceptance")
  await expectComposerText(editor, "Private text")
  await editor.fill("Latest revision")
  await expect(page.getByText(savedDraft)).toBeVisible()
  await page.reload()
  await selectSession(page, "Composer editor acceptance")
  await expectComposerText(editor, "")
  await page.getByRole("button", { name: restoreDraft }).click()
  await expectComposerText(editor, "Latest revision")
  await expect(page.locator("[data-composer-attachments] img")).toHaveCount(2)
})

test("desktop draft requires an explicit choice after an unconfirmed receipt expires", async ({ page }) => {
  await installBodhiComposerHost(page)
  await page.clock.install()
  const { editor } = await openComposer(page)
  const keys: string[] = []
  await page.route("**/api/v1/chat", route => {
    keys.push(route.request().headers()["idempotency-key"])
    return route.abort("failed")
  })
  await selectSession(page, "New Session")
  await editor.fill("Pending")
  await attachDesktopImages(page)
  await page.getByRole("button", { name: saveDraft }).click()
  await expect(page.getByText(savedDraft)).toBeVisible()
  await editor.press("Enter")
  await expect(page.getByRole("button", { name: "Check delivery" })).toBeVisible()
  await page.clock.fastForward(86_500_000)
  const fresh = page.getByRole("button", { name: "Treat as a new draft" })
  await expect(fresh).toBeVisible()
  await expectComposerText(editor, "Pending")
  await expect(page.getByRole("button", { name: "Send message", exact: true })).toBeDisabled()
  await editor.press("Enter")
  await expect(fresh).toBeVisible()
  await fresh.click()
  await expect(page.getByRole("button", { name: "Send message", exact: true })).toBeEnabled()
  expect(keys).toHaveLength(1)
  await editor.press("Enter")
  await expect.poll(() => keys.length).toBe(2)
  expect(keys[0]).not.toBe(keys[1])
})

test("desktop draft clears the returned local input after confirming its original image handoff", async ({ page }) => {
  await installBodhiComposerHost(page)
  const { editor } = await openComposer(page, [], { local: true, selectRoot: true })
  await page.route("**/api/v1/chat", route => route.abort("failed"))
  await page.route("**/api/v1/chat/recover", route => route.fulfill({
    json: { status: "committed", session_id: sideId, message_id: "received" },
  }))
  await editor.fill("Pending")
  await attachDesktopImages(page)
  await page.getByRole("button", { name: saveDraft }).click()
  await expect(page.getByText(savedDraft)).toBeVisible()
  await page.getByRole("button", { name: "Start a new chat with draft" }).click()
  await editor.press("Enter")
  const check = page.getByRole("button", { name: "Check delivery" })
  await expect(check).toBeVisible()
  await page.getByRole("button", { name: "Return with draft" }).click()
  await expect(page.getByRole("button", { name: "Start a new chat with draft" })).toBeVisible()
  await check.click()
  await expect(check).toHaveCount(0)
  await selectSession(page, "Composer editor acceptance")
  await expectComposerText(editor, "")
  await expect(page.locator("[data-composer-attachments] img")).toHaveCount(0)
})

test("desktop draft keeps the Root identity during a structured text-only rejection and successful handoff", async ({ page }) => {
  await installBodhiComposerHost(page)
  const { editor } = await openComposer(page, [], { selectRoot: true })
  let posts = 0
  await page.route("**/api/v1/chat", route => ++posts === 1
    ? route.fulfill({ status: 400, json: { error: { code: "local_chat_unsupported_input", message: "Text only" } } })
    : route.fulfill({ json: { session_id: sideId, message_id: "received", status: "started" } }))
  await editor.fill("Compare")
  await attachDesktopImages(page)
  await page.getByRole("button", { name: saveDraft }).click()
  await expect(page.getByText(savedDraft)).toBeVisible()
  await editor.press("Enter")
  await page.getByRole("button", { name: "Start a new chat with draft" }).click()
  await expect(page.getByRole("button", { name: "Return with draft" })).toBeVisible()
  await editor.press("Enter")
  await expect.poll(() => posts).toBe(2)
  await expect(page.getByRole("button", { name: "Return with draft" })).toHaveCount(0)
  await page.reload()
  await selectSession(page, "Composer editor acceptance")
  await expectComposerText(editor, "")
  await attachDesktopImages(page)
  await expect(page.getByRole("button", { name: saveDraft })).toBeVisible()
  await expect(page.getByRole("button", { name: restoreDraft })).toHaveCount(0)
})

test("desktop draft reopens only the resized copy after a definite size rejection", async ({ page }) => {
  await installBodhiComposerHost(page)
  const { editor } = await openComposer(page)
  await selectSession(page, "New Session")
  let sends = 0
  await page.route("**/api/v1/chat", route => {
    sends++
    return route.fulfill({ status: 413, body: "too large" })
  })
  await editor.fill("Keep this question")
  const buffer = Buffer.concat([Buffer.from(pixel, "base64"), Buffer.alloc(4096)])
  await page.locator('input[type="file"]').setInputFiles({ name: "photo.png", mimeType: "image/png", buffer })
  await expect(page.getByAltText("photo.png")).toBeVisible()
  await page.getByRole("button", { name: saveDraft }).click()
  await expect(page.getByText(savedDraft)).toBeVisible()
  await editor.press("Enter")
  await page.getByRole("button", { name: /Compress JPEG/ }).click()
  await expect(page.getByAltText("photo.jpg")).toBeVisible()
  await expect(page.getByText(savedDraft)).toBeVisible()
  await page.reload()
  await selectSession(page, "New Session")
  await page.getByRole("button", { name: restoreDraft }).click()
  await expectComposerText(editor, "Keep this question")
  await expect(page.getByAltText("photo.jpg")).toBeVisible()
  expect(sends).toBe(1)
})

test("desktop draft restores a question and image without restoring folder access", async ({ page }) => {
  await installBodhiComposerHost(page)
  const { editor, chats } = await openComposer(page, [], { folders: true })
  await selectSession(page, "New Session")
  let validations = 0
  await page.route("**/api/v1/bamboo/tools", route => route.fulfill({ json: { tools: ["Read"] } }))
  await page.route("**/api/v1/workspace/validate", route => {
    validations++
    return route.fulfill({ json: { path: "/host/project", is_valid: true } })
  })
  await editor.fill("Check /host/project")
  await attachDesktopImages(page, ["test.png"])
  await page.getByRole("button", { name: saveDraft }).click()
  await expect(page.getByText(savedDraft)).toBeVisible()
  await page.getByRole("button", { name: "Analyze files" }).click()
  const dialog = page.getByRole("dialog", { name: "Analyze files" })
  await dialog.getByRole("textbox").fill("/host/project")
  await dialog.getByRole("button", { name: "Check folder and tools" }).click()
  await dialog.getByRole("button", { name: "Prepare tool chat" }).click()
  await expect(page.getByRole("button", { name: "Return with draft" })).toBeVisible()
  await expect(page.getByText(savedDraft)).toBeVisible()
  const before = validations
  await page.reload()
  await selectSession(page, "New Session")
  await page.getByRole("button", { name: restoreDraft }).click()
  await expectComposerText(editor, "Check /host/project")
  await expect(page.getByAltText("test.png")).toBeVisible()
  await expect(page.getByRole("button", { name: "Return with draft" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Analyze files" })).toBeVisible()
  expect(validations).toBe(before)
  expect(chats).toEqual([])
})

test("image-drop recovery remains visible for long and batched basenames", async ({ page }, info) => {
  const reads: string[] = []
  await installBodhiDrops(page, async path => {
    reads.push(path)
    if (path.endsWith("allowed.png")) return "data:image/png;base64," + pixel
    if (path.endsWith("large.png")) throw new Error("preview_large")
    if (path.endsWith("bad.png")) throw new Error("preview_unsupported")
    if (path.endsWith("denied.png")) throw new Error("preview_denied")
    throw new Error("Command read_local_image not allowed by ACL")
  })
  const { editor, chats, observation } = await openComposer(page, [], { selectRoot: true })
  await editor.fill("Keep")
  const shots = Array.from({ length: 3 }, (_, i) =>
    "Screen Recording 2026-12-30 at 09.28.15 - project notes and session workflow " + i + ".png")
  const paths = [workspace + "/README.md", ...shots.map(name => "/tmp/synthetic/" + name),
    "/tmp/large.png", "/tmp/bad.png", "/tmp/denied.png", "/tmp/allowed.png"]
  const drag = dragFiles(editor, paths)
  await drag("enter")
  await expect(page.getByText("Drop to attach images and reference files")).toBeVisible()
  expect(reads).toEqual([])
  await drag("drop")
  const warning = page.getByRole("alert").filter({ hasText: "Update the desktop app" })
  const remedy = "Update the desktop app or use the attachment button."
  const line = warning.locator("p").filter({ hasText: remedy })
  await expect(line).toBeVisible()
  const visible = () => line.evaluate((node, phrase) => {
    const box = node.getBoundingClientRect()
    const text = node.firstChild
    const start = node.textContent?.indexOf(phrase) ?? -1
    if (!text || text.nodeType !== Node.TEXT_NODE || start < 0) return false
    const range = document.createRange()
    range.setStart(text, start)
    range.setEnd(text, start + phrase.length)
    const rects = Array.from(range.getClientRects())
    return rects.length > 0 && rects.every(r => r.bottom <= box.bottom + 1 && r.top >= box.top - 1)
      && node.scrollHeight <= node.clientHeight + 1
  }, remedy)
  expect(await visible()).toBe(true)
  await expect(line).toContainText("3 files")
  await expect(warning).toContainText("large.png: 10 MiB limit exceeded")
  await expect(warning).toContainText("Could not recognize bad.png")
  await expect(warning).toContainText("Could not read denied.png")
  await expect(warning).not.toContainText("/tmp/")
  const names = warning.locator("details")
  await expect(names).toHaveCount(1)
  const summary = names.locator("summary")
  await expect(summary).toHaveText("Affected filenames")
  const entries = names.locator("li")
  await expect(entries).toHaveText(shots)
  await expect(entries.first()).not.toBeVisible()
  if (info.project.name === "phone-chromium") await summary.click()
  else { await summary.focus(); await summary.press("Enter") }
  await expect(entries.first()).toBeVisible()
  await expect(entries.last()).toBeVisible()
  await summary.click()
  await expect(entries.first()).not.toBeVisible()

  // A single long basename gets the same recoverable presentation.
  await dragFiles(editor, ["/tmp/synthetic/" + shots[0]])("drop")
  await expect(line).toContainText("1 file")
  expect(await visible()).toBe(true)
  await expect(names.locator("li")).toHaveText([shots[0]])
  await expect(editor.locator('[data-type="mention"]')).toHaveText(["@README.md"])
  const previews = page.locator("[data-composer-attachments] img")
  await expect(previews).toHaveCount(1)
  await expect(previews).toHaveAttribute("alt", "allowed.png")
  expect(chats).toHaveLength(0)
  await editor.press("Enter")
  await expect.poll(() => chats.length).toBe(1)
  expect(chats[0].message.trim()).toBe("Keep @README.md")
  expect(chats[0].images).toEqual([expect.objectContaining({ name: "allowed.png", type: "image/png", base64: pixel })])
  expect(JSON.stringify(chats)).not.toContain("/tmp/")
  expect(observation.pageErrors).toEqual([])
})
