import { expect, test, type Locator, type Page } from "@playwright/test"
import { actorSnapshotFixture } from "../src/test/fixtures/actorSnapshot.js"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"
import { openProcessActivities } from "./support/processActivity.js"

const mainId = "all-surface-session"
const sideId = "layout-side"
const childId = "layout-child"
const at = "2026-10-06T00:00:00.000Z"

function session(id: string, title: string, child = false) {
  return {
    id, title, title_version: 1, kind: child ? "child" : "root", pinned: false,
    parent_session_id: child ? mainId : null, root_session_id: child ? mainId : id,
    spawn_depth: child ? 1 : 0, model: "fixture-model",
    model_ref: { provider: "fixture-provider", model: "fixture-model" },
    created_at: at, updated_at: at, last_activity_at: at, message_count: 4,
    subagent_count: id === mainId ? 1 : 0, is_running: false,
    last_run_status: "stopped", permission_mode: "default", bypass_permissions: false,
    root_orchestration_only: false, thinking_mode: "standard", reasoning_effort: "medium",
    root_mode_transition_epoch: 0, root_mode_birth_token: "a".repeat(64),
  }
}

const sessions = [session(mainId, "Layout main"), session(sideId, "Layout side"), session(childId, "Layout child", true)]

function history(id: string) {
  return [
    { id: `${id}-user`, role: "user", content: "A quiet, aligned conversation.", created_at: at },
    { id: `${id}-answer`, role: "assistant", content: "Assistant baseline.", reasoning: "Check the same reading column.", metadata: { reasoning: "Check the same reading column." }, created_at: at },
    {
      id: `${id}-call`, role: "assistant", content: "", created_at: at,
      tool_calls: [{ id: `${id}-read`, function: { name: "Read", arguments: JSON.stringify({ file_path: "/tmp/layout.md" }) } }],
    },
    { id: `${id}-result`, role: "tool", tool_call_id: `${id}-read`, content: "Read complete.", created_at: at },
  ]
}

async function openLayout(page: Page, childTitle = "Layout child") {
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_next_last_session", "all-surface-session")
  })
  const observation = await installArtifactRuntime(page, standaloneScenario)
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url())
    const path = url.pathname
    if (path === "/api/v1/sessions") {
      const kind = url.searchParams.get("kind")
      const root = url.searchParams.get("root_session_id")
      const selected = sessions.filter((item) => (!kind || item.kind === kind) && (!root || item.root_session_id === root))
      return route.fulfill({ json: { sessions: selected, total: selected.length, limit: 200, offset: 0 } })
    }
    const selected = sessions.find((item) => path === `/api/v1/sessions/${item.id}`)
    if (selected) return route.fulfill({ json: { session: selected }, headers: { ETag: '"1"' } })
    const historySession = sessions.find((item) => path === `/api/v1/history/${item.id}`)
    if (historySession) return route.fulfill({ json: { session_id: historySession.id, messages: history(historySession.id) } })
    if (path === `/api/v1/sessions/${childId}/history`) {
      expect(url.searchParams.get("projection")).toBe("messages")
      const messages = history(childId).slice(0, 2).map(({ id, role, content, created_at }) => ({ id, role, content, created_at }))
      return route.fulfill({ json: { session_id: childId, projection: "messages", is_delta: false, truncated: true, total_message_count: messages.length + 1, messages } })
    }
    const actor = sessions.find((item) => path === "/api/v1/actors/" + item.id + "/snapshot")
    if (actor) {
      const snapshot = actorSnapshotFixture(actor.id, actor.id === mainId ? 1 : 0)
      if (snapshot.nodes[1]) Object.assign(snapshot.nodes[1], { actor_id: childId, title: childTitle })
      return route.fulfill({ json: snapshot })
    }
    if (sessions.some((item) => path === `/api/v1/task/${item.id}`)) return route.fulfill({ json: { items: [] } })
    if (sessions.some((item) => path === `/api/v1/respond/${item.id}/pending`)) return route.fulfill({ json: { has_pending_question: false } })
    await route.fallback()
  })
  await page.goto(standaloneScenario.entryUrl)
  await expect(page.locator("[data-message-list-content]").first()).toContainText("Assistant baseline.")
  return observation
}

async function expectDisclosureAlignment(scope: Locator) {
  await openProcessActivities(scope)
  const tool = scope.locator("[data-tool-call-entry-heading]").first()
  const reasoning = scope.locator("[data-reasoning-toggle]").first()
  await expect(tool).toBeVisible()
  await expect(scope.locator("[data-tool-call-toggle], [data-tool-call-entry-toggle]")).toHaveCount(0)
  await expect(scope.locator("[data-tool-call-entry-detail]")).toBeVisible()
  await expect(scope.locator("[data-tool-call-entry-detail]")).toContainText("Read complete.")
  await expect(reasoning).toBeVisible()
  await expect(scope.locator('[data-message-role="assistant"] p').first()).toBeVisible()
  // Rotating the square icon temporarily expands its bounding box. Measure
  // settled alignment after the real CSS rotation, without timing sleeps.
  await expect(scope.locator("[data-process-toggle] .process-activity-icon").first()).toHaveCSS("rotate", "90deg")
  const edges = await scope.evaluate((element) => {
    const tool = element.querySelector("[data-tool-call-entry-heading]")!
    const reasoning = element.querySelector("[data-reasoning-toggle]")!
    return {
      processIcon: element.querySelector("[data-process-toggle] svg")!.getBoundingClientRect().left,
      toolIcon: tool.querySelector("svg")!.getBoundingClientRect().left,
      reasoningIcon: reasoning.querySelector("svg")!.getBoundingClientRect().left,
      toolLabel: tool.querySelector("span")!.getBoundingClientRect().left,
      reasoningLabel: reasoning.querySelector("span")!.getBoundingClientRect().left,
      body: element.querySelector('[data-message-role="assistant"] p')!.getBoundingClientRect().left,
    }
  })
  expect(Math.abs(edges.processIcon - edges.body)).toBeLessThanOrEqual(1)
  expect(Math.abs(edges.toolIcon - edges.reasoningIcon)).toBeLessThanOrEqual(1)
  expect(Math.abs(edges.toolLabel - edges.reasoningLabel)).toBeLessThanOrEqual(1)
  expect(Math.abs(edges.toolIcon - edges.body)).toBeLessThanOrEqual(1)
}

function composerColumnShift(main: Locator) {
  return main.locator("[data-composer-column]").evaluate((element) => {
    const transform = element.ownerDocument.defaultView!.getComputedStyle(element).transform
    const Matrix = (element.ownerDocument.defaultView as unknown as {
      DOMMatrixReadOnly: new (value: string) => { m41: number }
    }).DOMMatrixReadOnly
    return transform === "none" ? 0 : new Matrix(transform).m41
  })
}

async function expectComposerAlignment(scope: Locator) {
  // Read one browser frame so an in-progress shared transition cannot be
  // mistaken for misalignment by sampling the two columns at different times.
  const edges = await scope.evaluate((element) => {
    const transcript = element.querySelector("[data-message-list-content]")!.getBoundingClientRect()
    const composer = element.querySelector("[data-composer-surface]")!.getBoundingClientRect()
    const input = element.querySelector('[data-composer-editor]')!
    const view = element.ownerDocument.defaultView!
    const style = view.getComputedStyle(input)
    const body = element.querySelector("[data-chat-body]")!
    const paneWidth = body.getBoundingClientRect().width - parseFloat(view.getComputedStyle(body).paddingInlineEnd)
    const rem = parseFloat(view.getComputedStyle(element.ownerDocument.documentElement).fontSize)
    return {
      transcriptWidth: transcript.width, composerWidth: composer.width,
      transcriptLeft: transcript.left, composerLeft: composer.left,
      expectedWidth: Math.min(paneWidth - 1.5 * rem, Math.max(paneWidth * 0.9, 52 * rem)),
      textLeft: input.getBoundingClientRect().left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft),
      bodyLeft: element.querySelector('[data-message-role="assistant"] p')!.getBoundingClientRect().left,
    }
  })
  expect(Math.abs(edges.transcriptWidth - edges.composerWidth)).toBeLessThanOrEqual(1)
  expect(Math.abs(edges.transcriptLeft - edges.composerLeft)).toBeLessThanOrEqual(1)
  expect(Math.abs(edges.transcriptWidth - edges.expectedWidth)).toBeLessThanOrEqual(1)
  expect(Math.abs(edges.textLeft - edges.bodyLeft)).toBeLessThanOrEqual(1.1)
  return edges.composerLeft + edges.composerWidth / 2
}

test("chat tools, reasoning, body, and composer share reading edges on every viewport", async ({ page }, testInfo) => {
  const observation = await openLayout(page)
  // Close the phone drawer before measuring the underlying conversation.
  if (testInfo.project.name === "phone-chromium") await page.keyboard.press("Escape")
  const main = page.locator("[data-chat-layout]").first()
  await expectDisclosureAlignment(main)
  await expectComposerAlignment(main)
  await expect(main.locator('[data-message-role="user"]')).toHaveClass(/user-message-surface/)
  const screenshot = testInfo.outputPath("aligned-conversation.png")
  await page.screenshot({ path: screenshot, animations: "disabled" })
  await testInfo.attach("Aligned conversation", { path: screenshot, contentType: "image/png" })
  expect(observation.pageErrors).toEqual([])
})

test("the wide new-session composer aligns with the home column", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium", "wide home geometry")
  await page.setViewportSize({ width: 2300, height: 900 })
  const observation = await openLayout(page)
  await page.getByRole("button", { name: "新建会话", exact: true }).click()
  const main = page.locator("[data-chat-layout]")
  await expect(main.getByTestId("home-dashboard")).toBeVisible()
  await expect(main.locator("[data-chat-body]")).toHaveCSS("padding-inline-end", "0px")
  const checkAlignment = async () => {
    const alignment = await main.evaluate((element) => {
      const home = element.querySelector('[data-testid="home-dashboard"] > div')!.getBoundingClientRect()
      const composer = element.querySelector("[data-composer-surface]")!.getBoundingClientRect()
      const pane = element.querySelector("[data-chat-body]")!.getBoundingClientRect()
      return {
        leftDifference: Math.abs(home.left - composer.left),
        widthDifference: Math.abs(home.width - composer.width),
        centerDifference: Math.abs(composer.x + composer.width / 2 - pane.x - pane.width / 2),
        composerWidth: composer.width,
      }
    })
    expect(alignment.leftDifference).toBeLessThanOrEqual(1)
    expect(alignment.widthDifference).toBeLessThanOrEqual(1)
    expect(alignment.centerDifference).toBeLessThanOrEqual(1)
    expect(alignment.composerWidth).toBe(640)
  }
  await checkAlignment()
  // Reproduce space reserved by classic scrollbars even on hosts with overlay scrollbars.
  await main.getByTestId("home-dashboard").evaluate((node) => { node.style.paddingInline = "10px" })
  await checkAlignment()
  expect(observation.pageErrors).toEqual([])
})

async function expectWindowFit(page: Page, bottomInset = 0) {
  const shell = page.locator('[data-slot="chat-shell"]')
  await expect.poll(() => shell.evaluate((element) => {
    const rect = element.getBoundingClientRect()
    const gap = (selector: string) => innerHeight - element.querySelector(selector)!.getBoundingClientRect().bottom
    return {
      top: rect.top, bottomGap: innerHeight - rect.bottom,
      columnGap: gap("[data-chat-body] [data-composer-column]"),
      surfaceGap: gap("[data-chat-body] [data-composer-surface]"),
      scrollY, overflow: document.documentElement.scrollHeight - document.documentElement.clientHeight,
    }
  })).toEqual({ top: 0, bottomGap: bottomInset, columnGap: bottomInset, surfaceGap: bottomInset + 12, scrollY: 0, overflow: 0 })
}

for (const docked of [false, true]) {
  test(`chat shell tracks the window across focus, send and resize (Environment docked: ${docked})`, async ({ page }, testInfo) => {
    test.skip(!testInfo.project.name.startsWith("desktop-"), "desktop window geometry")
    const small = { width: 1213, height: 643 }
    const large = { width: 2427, height: 1286 }
    const initial = docked ? large : small
    await page.setViewportSize(initial)
    const observation = await openLayout(page)
    const editor = page.locator('[data-chat-body] [data-composer-editor][contenteditable="true"]').first()
    const panel = page.locator("[data-environment-floating]").first()
    await expect(editor).toBeVisible()
    await expect(panel).toHaveAttribute("data-state", docked ? "open" : "closed")
    await expectWindowFit(page)
    // Simulate an obsolete inset and a root that keeps its pre-resize height.
    await page.addStyleTag({ content: `#root { padding-bottom: 64px; height: ${initial.height}px }` })
    await editor.click()
    await expect(editor).toBeFocused()
    await expectWindowFit(page)
    await page.route("**/api/v1/chat", (route) => route.fulfill({ json: { session_id: mainId, status: "started" } }))
    await page.keyboard.insertText("Keep the composer anchored")
    const sent = page.waitForResponse((res) => res.url().endsWith("/api/v1/chat") && res.request().method() === "POST")
    await editor.press("Enter")
    expect((await sent).ok()).toBe(true)
    await expect(editor).toHaveText("")
    await expectWindowFit(page)
    await page.setViewportSize(docked ? small : large)
    await expect(panel).toHaveAttribute("data-state", docked ? "closed" : "open")
    await expectWindowFit(page)
    await page.setViewportSize({ width: 1440, height: 900 })
    await expect(panel).toHaveAttribute("data-state", "closed")
    await expectWindowFit(page)
    expect(observation.pageErrors).toEqual([])
  })
}

test("touch chat keeps the bottom safe area", async ({ page }, testInfo) => {
  test.skip(!testInfo.project.use.hasTouch, "touch layout")
  await openLayout(page)
  await page.addStyleTag({ content: "#root { padding-bottom: 34px }" })
  await expectWindowFit(page, 34)
})

test("Environment reserves shared pane space for the transcript, composer, and reading control", async ({ page }, testInfo) => {
  test.skip(!testInfo.project.name.startsWith("desktop-"), "wide and constrained desktop Environment geometry")
  await page.setViewportSize({ width: 2320, height: 900 })
  await openLayout(page)
  const main = page.locator("[data-chat-layout]").first()
  const floating = main.locator("[data-environment-floating]")
  const transcriptViewport = main.locator("[data-history-viewport]")
  const body = main.locator("[data-chat-body]")
  const inset = () => body.evaluate((element) => parseFloat(element.ownerDocument.defaultView!.getComputedStyle(element).paddingInlineEnd))
  await expect(floating).toHaveAttribute("data-state", "open")
  await expect.poll(inset).toBe(332)
  await expectComposerAlignment(main)
  const { viewportRight, panelLeft } = await main.evaluate((element) => ({
    viewportRight: element.querySelector("[data-history-viewport]")!.getBoundingClientRect().right,
    panelLeft: element.querySelector("[data-environment-floating]")!.getBoundingClientRect().left,
  }))
  expect(Math.abs(viewportRight - panelLeft)).toBeLessThanOrEqual(1)

  await page.setViewportSize({ width: 1772, height: 900 })
  await expect(floating).toHaveAttribute("data-state", "closed")
  await expect.poll(inset).toBe(0)
  await expectComposerAlignment(main)
  await page.setViewportSize({ width: 1773, height: 900 })
  await expect(floating).toHaveAttribute("data-state", "open")
  await expect.poll(inset).toBe(332)
  await expectComposerAlignment(main)
  // Keep the manual preference stable during the following resizes.
  await page.getByRole("button", { name: "收起环境", exact: true }).click()
  for (const width of [1900, 1440]) {
    await page.setViewportSize({ width, height: 900 })
    await page.getByRole("button", { name: "打开环境", exact: true }).click()
    await expect(floating).toHaveAttribute("data-state", "open")
    const expectedInset = await main.evaluate((element) => element.getBoundingClientRect().width >= 1484 ? 332 : 0)
    await expect.poll(inset).toBe(expectedInset)
    await expect.poll(() => composerColumnShift(main)).toBe(0)
    await expect(transcriptViewport).toHaveCSS("transform", "none")
    const reservedCenter = await expectComposerAlignment(main)
    await expectDisclosureAlignment(main)
    await page.getByRole("button", { name: "收起环境", exact: true }).click()
    await expect(floating).toHaveAttribute("data-state", "closed")
    await expect.poll(inset).toBe(0)
    await expect.poll(() => composerColumnShift(main)).toBe(0)
    await expect(transcriptViewport).toHaveCSS("transform", "none")
    const centered = await expectComposerAlignment(main)
    expect(Math.abs(centered - reservedCenter - expectedInset / 2)).toBeLessThanOrEqual(1)
  }
  // Grow the transcript while pinned, then perform actual reader input.
  await page.setViewportSize({ width: 1900, height: 900 })
  await main.locator("[data-message-list-content]").evaluate((element) => {
    const spacer = element.ownerDocument.createElement("div")
    spacer.style.height = "1200px"
    element.append(spacer)
  })
  const viewport = main.locator("[data-message-list-content]").locator("..")
  await expect.poll(() => viewport.evaluate((element) => element.scrollHeight - element.scrollTop - element.clientHeight)).toBeLessThanOrEqual(2)
  await viewport.hover()
  await page.mouse.wheel(0, -240)
  const jump = main.getByRole("button", { name: "滚动到底部", exact: true })
  await expect(jump).toBeVisible()
  await page.getByRole("button", { name: "打开环境", exact: true }).click()
  await expect.poll(async () => {
    const control = (await jump.boundingBox())!
    const input = (await main.locator("[data-composer-surface]").boundingBox())!
    return Math.abs(control.x + control.width / 2 - input.x - input.width / 2)
  }).toBeLessThanOrEqual(1)
  const screenshot = testInfo.outputPath("environment-reading-column.png")
  await page.screenshot({ path: screenshot, animations: "disabled" })
  await testInfo.attach("Environment reading column", { path: screenshot, contentType: "image/png" })
})

test("the child transcript uses the shared reading column", async ({ page }, testInfo) => {
  const observation = await openLayout(page)
  const workbench = page.locator("#right-workbench")
  const childCard = page.locator(`[data-subagent-id="${childId}"]`)
  await childCard.getByRole("button", { name: "打开 Layout child 的会话", exact: true }).click()
  const child = workbench.locator("[data-subagent-transcript-pane]")
  await expect(child.locator('[data-message-role="assistant"] p')).toHaveText("Assistant baseline.")
  await expect(child.getByRole("status")).toContainText("较早的子代理消息已省略")
  const childTextInset = await child.evaluate((element) =>
    element.querySelector('[data-message-role="assistant"] p')!.getBoundingClientRect().left
    - element.querySelector("[data-message-list-content]")!.getBoundingClientRect().left,
  )
  expect(childTextInset).toBe(14)
  await expect(child.locator('[data-message-role="user"]')).toHaveClass(/user-message-surface/)
  await expect(child.locator('[data-message-role="user"]')).toHaveText("A quiet, aligned conversation.")
  await expect(child.locator("[data-process-toggle], [data-tool-call-toggle], [data-tool-call-entry], [data-reasoning-toggle]")).toHaveCount(0)
  await expect(child.locator("[data-message-actions], [data-pending-user-message], [data-runtime-notice]")).toHaveCount(0)
  await expect(child.getByRole("textbox", { name: "消息", exact: true })).toHaveCount(0)
  expect(observation.httpRequests.some(({ url }) => new URL(url).pathname === `/api/v1/history/${childId}`)).toBe(false)
  const screenshot = testInfo.outputPath("child-transcript-baseline.png")
  await page.screenshot({ path: screenshot, animations: "disabled" })
  await testInfo.attach("Child transcript baseline", { path: screenshot, contentType: "image/png" })
  expect(observation.pageErrors).toEqual([])
})

test("a narrow agent card gives the title a line above its status", async ({ page }, info) => {
  test.skip(info.project.name !== "phone-chromium", "narrow phone layout")
  const title = "Task: build a dedupe index of existing issues before reviewing them"
  await openLayout(page, title)
  await page.keyboard.press("Escape")
  const card = page.locator('[data-subagent-id="layout-child"]')
  await expect(card.getByTitle(title)).toBeVisible()
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 })
    const layout = await card.evaluate((element) => {
      const heading = element.querySelector(".actor-title")!.getBoundingClientRect()
      const meta = element.querySelector(".actor-meta")!.getBoundingClientRect()
      return { width: heading.width, after: meta.top >= heading.bottom, overflow: element.scrollWidth - element.clientWidth }
    })
    expect(layout.width).toBeGreaterThan(105)
    expect(layout.after).toBe(true)
    expect(layout.overflow).toBeLessThanOrEqual(1)
  }
})
