import { expect, test, type Page, type Request, type WebSocketRoute } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "../support/artifactRuntime.js"
import { expectComposerText } from "../support/composer.js"

const root = "all-surface-session"
const other = "environment-other-session"
const at = "2026-11-23T00:00:00Z"
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9EoAAAAASUVORK5CYII=", "base64")
const summary = (id: string, title: string, workspace: string) => ({
  id, title, kind: "root", title_version: 1, root_session_id: id, created_at: at, updated_at: at, last_activity_at: at,
  is_running: false, last_run_status: "completed", permission_mode: "default", workspace_path: workspace,
  model: "fixture-model", model_ref: { provider: "fixture-provider", model: "fixture-model" },
  root_orchestration_only: false, thinking_mode: "standard", root_mode_birth_token: "a".repeat(64),
  root_mode_transition_epoch: 1, session_version: 2, subagent_count: 0,
  execution_compatibility: { status: "compatible", session_version: 2, current_session_version: 2, execution_allowed: true, history_readable: true, conflicts: [] },
  placement: { kind: "local", host: "fixture" },
})
const first = summary(root, "Environment fixture", "/fixture/main")
const second = {
  ...summary(other, "Other environment", "/fixture/other"),
  placement: { kind: "ssh", host: "fixture-runner.example" },
}
const card = (page: Page) => page.getByRole("region", { name: "Environment", exact: true })
const floating = (page: Page) => page.locator("[data-environment-floating]")
const open = (page: Page) => page.getByRole("button", { name: "Open Environment", exact: true })
const close = (page: Page) => page.getByRole("button", { name: "Collapse Environment", exact: true })

async function installFixture(page: Page, baseURL: string | undefined, older?: Promise<void>, running = false, locale = "en-US") {
  const entryUrl = new URL("/", baseURL).href
  await page.addInitScript(({ id, locale }) => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", locale)
    localStorage.setItem("lotus_next_last_session", id)
  }, { id: root, locale })
  const observed = await installArtifactRuntime(page, {
    ...standaloneScenario, origin: new URL(entryUrl).origin, entryUrl,
  }, [], { serveStaticFromLocalServer: true })
  const active = running ? { ...first, is_running: true, last_run_status: "running" } : first
  let socket: WebSocketRoute | undefined
  let watching = false
  let sequence = 0
  if (running) await page.routeWebSocket(/.*/, (connection) => {
    socket = connection
    connection.onMessage((raw) => {
      const frame = JSON.parse(String(raw))
      if (frame.type === "hello") connection.send(JSON.stringify({ type: "welcome" }))
      if (frame.type === "ping") connection.send(JSON.stringify({ type: "pong" }))
      if (frame.type === "subscribe" && frame.ch === `agent.${root}`) watching = true
    })
  })
  await page.route((url) => url.pathname === "/api/v1/sessions", (route) => {
    const kind = new URL(route.request().url()).searchParams.get("kind")
    const sessions = kind === "child" ? [] : [active, second]
    return route.fulfill({ json: { sessions, total: sessions.length, limit: 200, offset: 0 } })
  })
  for (const session of [active, second]) {
    await page.route(`**/api/v1/sessions/${session.id}`, (route) => route.fulfill({ json: { session }, headers: { ETag: '"1"' } }))
  }
  const calls: Array<string | null> = []
  const rows = Array.from({ length: older ? 105 : 1 }, (_, index) => {
    const entry = { id: `environment-row-${index}`, role: "user", content: `Environment message ${index}`, created_at: at }
    if ((older || running) && index === 0) return { ...entry, content_parts: [
      { type: "image_url", image_url: { url: `bamboo-attachment://${root}/archived.png` } },
    ] }
    if (older && index === 1) return { ...entry, role: "assistant", content: "", tool_calls: [
      { id: "archived-edit", type: "function", function: { name: "Edit", arguments: "{}" } },
    ] }
    if (older && index === 2) return { ...entry, role: "tool", tool_call_id: "archived-edit", tool_success: true, content: JSON.stringify({
      operation: "edit", file_path: "/fixture/main/archived.ts",
      diff: { unified: "--- a\n+++ b\n@@ -1 +1 @@\n-before\n+after" },
    }) }
    return entry
  })
  await page.route(`**/api/v1/sessions/${root}/attachments/archived.png`, (route) =>
    route.fulfill({ contentType: "image/png", body: png }))
  await page.route((url) => url.pathname === `/api/v1/history/${root}`, async (route) => {
    const before = new URL(route.request().url()).searchParams.get("before_message_id")
    calls.push(before)
    if (!older) return route.fulfill({ json: { session_id: root, messages: rows } })
    if (before) await older
    return route.fulfill({ json: {
      session_id: root, messages: before ? rows.slice(0, 5) : rows.slice(5), is_delta: false,
      history_start_index: before ? 0 : 5, total_message_count: 105, next_before_message_id: before ? null : "environment/5",
    } })
  })
  await page.route((url) => url.pathname === `/api/v1/history/${other}`, (route) =>
    route.fulfill({ json: { session_id: other, messages: [{ id: "other-row", role: "user", content: "Other session message", created_at: at }] } }))
  await page.goto(entryUrl)
  await expect(page.getByRole("heading", { name: first.title, exact: true })).toBeVisible()
  if (running) await expect.poll(() => watching).toBe(true)
  return { calls, observed, emit(event: object) {
    if (!socket) throw new Error("Missing live Environment fixture socket")
    socket.send(JSON.stringify({ ch: `agent.${root}`, seq: ++sequence, event }))
  } }
}

async function selectSession(page: Page, title: string, mobile: boolean) {
  if (mobile) await page.getByRole("button", { name: "Menu", exact: true }).click()
  await page.getByRole("button", { name: title, exact: true }).click()
  await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible()
}

const inset = (page: Page) => page.locator("[data-chat-layout] > [data-chat-body]").evaluate((element) =>
  parseFloat(getComputedStyle(element).paddingInlineEnd))

for (const labels of [
  {
    locale: "zh-CN", environment: "环境", open: "打开环境", collapse: "收起环境",
    local: "本机", changes: "文件变更", sources: "来源", review: "审阅", empty: "当前会话还没有文件变更。",
    inspector: "检查器", addTab: "打开工作面板标签页", reorder: "调整审阅标签页顺序", closeTab: "关闭审阅标签页",
  },
  {
    locale: "en-US", environment: "Environment", open: "Open Environment", collapse: "Collapse Environment",
    local: "Local", changes: "Changes", sources: "Sources", review: "Review", empty: "This session has no file changes to review yet.",
    inspector: "Inspector", addTab: "Open workbench tab", reorder: "Reorder Review tab", closeTab: "Close Review tab",
  },
]) {
  test(`Environment and Review share localized controls in ${labels.locale}`, async ({ page, baseURL, isMobile }) => {
    if (!isMobile) await page.setViewportSize({ width: 1440, height: 900 })
    await installFixture(page, baseURL, undefined, false, labels.locale)
    const launcher = page.getByRole("button", { name: labels.open, exact: true })
    await expect(launcher).toHaveAttribute("title", labels.open)
    await launcher.click()
    await expect(page.getByRole("button", { name: labels.collapse, exact: true })).toBeVisible()
    const region = page.getByRole("region", { name: labels.environment, exact: true })
    for (const label of [labels.environment, labels.local, "fixture", "/fixture/main", labels.sources]) {
      await expect(region.getByText(label, { exact: true })).toBeVisible()
    }
    await region.getByText(labels.changes, { exact: true }).click()
    const panel = page.locator("#right-workbench")
    await expect(panel).toHaveAttribute("role", isMobile ? "dialog" : "complementary")
    await expect(panel.getByRole("tab", { name: labels.review, exact: true })).toHaveAttribute("aria-selected", "true")
    await expect(panel.getByRole("tabpanel", { name: labels.review, exact: true })).toContainText(labels.empty)
    await expect(panel.getByRole("button", { name: labels.closeTab, exact: true })).toBeVisible()
    if (isMobile) await expect(panel.getByRole("button", { name: labels.open, exact: true })).toHaveAttribute("title", labels.open)
    await panel.getByRole("button", { name: labels.addTab, exact: true }).click()
    await expect(page.getByRole("menuitem", { name: labels.review, exact: true })).toBeVisible()
    await page.getByRole("menuitem", { name: labels.inspector, exact: true }).click()
    await panel.getByRole("tab", { name: labels.review, exact: true }).click()
    await expect(panel.getByRole("button", { name: labels.reorder, exact: true })).toBeVisible()
  })
}

test("Environment follows the actual pane width, session visit and workbench visibility", async ({ page, baseURL, isMobile }) => {
  if (!isMobile) await page.setViewportSize({ width: 1900, height: 900 })
  const { observed } = await installFixture(page, baseURL)
  const placement = page.getByRole("banner").getByTitle("Running on ssh · fixture-runner.example", { exact: true })
  await expect(placement).toHaveCount(0)
  if (isMobile) {
    await expect(open(page)).toBeVisible()
  } else {
    await expect(close(page)).toBeVisible()
    await expect.poll(() => inset(page)).toBe(332)
    const layoutWidth = () => page.locator("[data-chat-layout]").evaluate((element) => Math.round(element.getBoundingClientRect().width))
    const sideWidth = page.viewportSize()!.width - await layoutWidth()
    for (const width of [1483, 1484, 1485]) {
      await page.setViewportSize({ width: sideWidth + width, height: 900 })
      await expect.poll(layoutWidth).toBe(width)
      const visible = width >= 1484
      await expect(floating(page)).toHaveAttribute("data-state", visible ? "open" : "closed")
      await expect(floating(page)).toHaveAttribute("aria-hidden", String(!visible))
      await expect(visible ? close(page) : open(page)).toHaveAttribute("aria-expanded", String(visible))
      const transitionCount = visible ? 2 : 3
      await expect(floating(page)).toHaveCSS("transition-timing-function", Array(transitionCount).fill("ease-out").join(", "))
      await expect(floating(page)).toHaveCSS("transition-duration", Array(transitionCount).fill("0.2s").join(", "))
      await expect.poll(() => inset(page)).toBe(visible ? 332 : 0)
    }
    await card(page).getByRole("button", { name: /^Changes/ }).focus()
    await page.keyboard.press("Escape")
    await expect(card(page)).toBeHidden()
    await expect(open(page)).toBeFocused()
    await page.setViewportSize({ width: sideWidth + 1090, height: 900 })
    await expect.poll(layoutWidth).toBe(1090)
  }
  await expect(open(page)).toHaveAttribute("aria-expanded", "false")
  await open(page).click()
  await expect(card(page)).toBeVisible()
  await expect(card(page).getByText("main", { exact: true })).toBeVisible()
  await expect.poll(() => inset(page)).toBe(isMobile ? 0 : 332)
  if (!isMobile) {
    await page.setViewportSize({ width: 1900, height: 900 })
    await expect.poll(() => inset(page)).toBe(332)
  }

  await page.getByRole("button", { name: "Open side panel", exact: true }).click()
  const workbench = page.locator("#right-workbench")
  await expect(workbench).toBeVisible()
  await expect(floating(page)).toHaveAttribute("data-state", "closed")
  // The disabled card must not reserve space while the workbench resizes chat.
  expect(await floating(page).evaluate((element) => element.getBoundingClientRect().height)).toBe(0)
  await expect.poll(() => inset(page)).toBe(0)
  const switchToEnvironment = isMobile
    ? workbench.getByRole("button", { name: "Open Environment", exact: true })
    : open(page)
  await expect(switchToEnvironment).toBeEnabled()
  await workbench.getByRole("button", { name: "Collapse workbench", exact: true }).click()
  await expect(card(page)).toBeVisible()
  if (!isMobile) await close(page).click()

  await selectSession(page, second.title, isMobile)
  await expect(placement).toBeVisible()
  await expect(placement.getByText("ssh · fixture-runner.example", { exact: true })).toHaveCSS("position", "static")
  if (isMobile) {
    await expect(open(page)).toHaveAttribute("aria-expanded", "false")
    await open(page).click()
  }
  await expect(card(page).getByText("other", { exact: true })).toBeVisible()
  await selectSession(page, first.title, isMobile)
  await expect(placement).toHaveCount(0)
  await expect(open(page)).toHaveAttribute("aria-expanded", "false")
  await open(page).click()
  await expect(card(page).getByText("main", { exact: true })).toBeVisible()

  await page.locator('input[type="file"][accept="image/*"]').setInputFiles({ name: "draft-environment.png", mimeType: "image/png", buffer: png })
  const draftPreview = card(page).getByRole("button", { name: "Preview draft-environment.png", exact: true })
  await expect(draftPreview).toBeVisible()
  await draftPreview.click()
  await expect(page.getByRole("dialog", { name: "Close preview", exact: true })).toBeVisible()
  expect(observed.pageErrors).toEqual([])
})

test("manual Environment shares the chat row whenever the minimum chat width fits", async ({ page, baseURL, isMobile }, info) => {
  test.skip(isMobile, "desktop sidebar geometry")
  await page.setViewportSize({ width: 1379, height: 900 })
  const { observed } = await installFixture(page, baseURL, Promise.resolve())
  await expect(page.getByText("Environment message 104", { exact: true })).toBeVisible()
  const layout = page.locator("[data-chat-layout]")
  const geometry = () => layout.evaluate((element) => {
    const pane = element.getBoundingClientRect()
    const history = element.querySelector("[data-history-viewport]")!.getBoundingClientRect()
    const panel = element.querySelector("[data-environment-floating]")!.getBoundingClientRect()
    return {
      width: pane.width,
      topGap: history.top - pane.top,
      historyWidth: history.width,
      sideGap: panel.left - history.right,
      panelWidth: panel.width,
    }
  })
  const before = await geometry()
  const sidebar = page.viewportSize()!.width - before.width
  await open(page).click()
  await expect(card(page)).toBeVisible()
  await expect.poll(() => inset(page)).toBe(332)
  const screenshot = info.outputPath("manual-environment.png")
  await page.screenshot({ path: screenshot, animations: "disabled" })
  await info.attach("Manual Environment beside chat", { path: screenshot, contentType: "image/png" })
  for (const width of [1090, 747, 748]) {
    await page.setViewportSize({ width: sidebar + width, height: 900 })
    await expect(floating(page)).toHaveAttribute("data-state", "open")
    if (width === 747) {
      await expect(floating(page)).toHaveAttribute("data-placement", "overlay")
      await expect.poll(geometry).toEqual({ width, topGap: before.topGap, historyWidth: width, panelWidth: 320, sideGap: -332 })
    } else {
      await expect.poll(geometry).toEqual({
        width, topGap: before.topGap, historyWidth: width - 332, sideGap: 0, panelWidth: 320,
      })
    }
  }
  await close(page).click()
  await expect.poll(geometry).toMatchObject({ topGap: before.topGap, historyWidth: 748 })
  expect(observed.pageErrors).toEqual([])
})

test("short windows overlay Environment on history without moving chat or covering the composer", async ({ page, baseURL }, info) => {
  await page.setViewportSize({ width: 390, height: 320 })
  await page.emulateMedia({ reducedMotion: "reduce" })
  const { observed } = await installFixture(page, baseURL, Promise.resolve())
  const latest = page.getByText("Environment message 104", { exact: true })
  await expect(latest).toBeInViewport()
  const editor = page.locator('[data-composer-editor][contenteditable="true"]')
  const send = page.getByRole("button", { name: "Send message", exact: true })
  const isUncovered = (node: Element) => {
    const rect = node.getBoundingClientRect()
    return node.contains(node.ownerDocument.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2))
  }
  await editor.fill("Draft retained across Environment layout changes")
  const history = page.locator("[data-history-viewport]")
  const bounds = (await history.boundingBox())!
  expect(bounds.height).toBeGreaterThan(0)
  await open(page).click()
  await expect(floating(page)).toHaveAttribute("data-placement", "overlay")
  await expect(floating(page)).toHaveCSS("transition-duration", "0s")
  await expect.poll(() => history.boundingBox()).toEqual(bounds)
  const panel = (await floating(page).boundingBox())!
  expect(panel.x + panel.width).toBe(bounds.x + bounds.width - 12)
  expect(panel.y).toBe(bounds.y + 12)
  expect(panel.height).toBeGreaterThan(0)
  expect(panel.y + panel.height).toBeLessThan(bounds.y + bounds.height)
  await expect.poll(() => editor.evaluate(isUncovered)).toBe(true)
  await expect.poll(() => send.evaluate(isUncovered)).toBe(true)

  await page.setViewportSize({ width: 390, height: 550 })
  // The archived image takes one of the five source slots.
  await expect(card(page).getByRole("button", { name: "Preview attachment-archived.png" })).toBeVisible()
  await page.locator('input[type="file"][accept="image/*"]').setInputFiles(
    Array.from({ length: 4 }, (_, index) => ({ name: `draft-${index}.png`, mimeType: "image/png", buffer: png })),
  )
  await expect(card(page).getByRole("button", { name: /^Preview draft-/ })).toHaveCount(4)
  await expect(history).toBeInViewport()
  await expect.poll(() => floating(page).evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true)
  await expect.poll(() => editor.evaluate(isUncovered)).toBe(true)
  await expect.poll(() => send.evaluate(isUncovered)).toBe(true)
  const screenshot = info.outputPath("overlay-environment.png")
  await page.screenshot({ path: screenshot, animations: "disabled" })
  await info.attach("Environment overlay above the draft composer", { path: screenshot, contentType: "image/png" })

  await card(page).getByRole("button", { name: "Preview draft-0.png", exact: true }).click()
  const preview = page.getByRole("dialog", { name: "Close preview", exact: true })
  await expect(preview).toBeVisible()
  await expect.poll(() => preview.evaluate((element) => element.contains(element.ownerDocument.activeElement))).toBe(true)
  await page.keyboard.press("Escape")
  await expect(preview).toBeHidden()
  await expect(card(page)).toBeVisible()

  await card(page).getByRole("button", { name: /^Changes/ }).focus()
  await page.keyboard.press("Escape")
  await expect(card(page)).toBeHidden()
  await expect(open(page)).toBeFocused()

  await open(page).click()
  await editor.click()
  await expect(card(page)).toBeHidden()
  await expect(editor).toBeFocused()
  expect(observed.pageErrors).toEqual([])
})

test("Environment summarizes live edits and opens the same saved source image", async ({ page, baseURL, isMobile }) => {
  if (!isMobile) await page.setViewportSize({ width: 1900, height: 900 })
  const { observed, emit } = await installFixture(page, baseURL, undefined, true)
  if (isMobile) await open(page).click()
  const changes = card(page).getByRole("button", { name: /^Changes/ })
  await expect(changes).toContainText("0 changed files")
  emit({ type: "tool_start", tool_call_id: "environment-edit", tool_name: "Edit", arguments: {} })
  emit({ type: "tool_complete", tool_call_id: "environment-edit", result: { success: true, result: JSON.stringify({
    operation: "edit", file_path: "/fixture/main/live.css",
    diff: { unified: "--- a/live.css\n+++ b/live.css\n@@ -1,2 +1,3 @@\n-old\n+new\n+more\n same" },
  }) } })
  await expect(changes).toContainText("1 changed file")
  await expect(changes).toContainText("+2")
  await expect(changes).toContainText("−1")

  const preview = card(page).getByRole("button", { name: "Preview attachment-archived.png", exact: true })
  const source = await preview.locator("img").getAttribute("src")
  expect(source).toContain(`/sessions/${root}/attachments/archived.png`)
  await preview.click()
  const dialog = page.getByRole("dialog", { name: "Close preview", exact: true })
  await expect(dialog).toBeVisible()
  await expect(dialog.locator("img")).toHaveAttribute("src", source!)
  expect(observed.pageErrors).toEqual([])
})

test("loads earlier sources on demand and shares one prefix with Review without expanding the transcript", async ({ page, baseURL, isMobile }) => {
  if (!isMobile) await page.setViewportSize({ width: 1900, height: 900 })
  let release!: () => void
  const pending = new Promise<void>((resolve) => { release = resolve })
  const { calls, observed } = await installFixture(page, baseURL, pending)
  const changes = card(page).getByRole("button", { name: /^Changes/ })
  await expect(page.getByText("Environment message 104", { exact: true })).toBeVisible()
  try {
    expect(calls.filter(Boolean)).toEqual([])
    if (isMobile) await open(page).click()
    else {
      await expect(changes).toHaveText("Changes")
      await card(page).getByRole("button", { name: "Load earlier sources", exact: true }).click()
    }
    await expect(card(page).getByText("Loading earlier conversation history…", { exact: true })).toBeVisible()
    await expect(changes).toHaveText("Changes")
    await expect.poll(() => calls.filter(Boolean)).toEqual(["environment/5"])
  } finally { release() }

  await expect(card(page).getByRole("button", { name: "Preview attachment-archived.png", exact: true })).toBeVisible()
  await expect(changes).toContainText("1 changed file")
  await changes.click()
  const review = page.locator("#right-workbench").getByRole("tabpanel", { name: "Review", exact: true })
  await expect(review.getByText("archived.ts", { exact: false }).first()).toBeVisible()
  if (!isMobile) await expect(page.locator("#right-workbench").getByRole("tab", { name: "Review", exact: true })).toBeFocused()
  expect(calls.filter(Boolean)).toEqual(["environment/5"])
  await expect(page.getByText("Environment message 0", { exact: true })).toHaveCount(0)
  expect(observed.pageErrors).toEqual([])
})

test("retries temporarily unavailable earlier sources inside Environment", async ({ page, baseURL, isMobile }, info) => {
  if (!isMobile) await page.setViewportSize({ width: 1900, height: 900 })
  const { observed } = await installFixture(page, baseURL, Promise.resolve())
  const earlierReads: Array<string | null> = []
  let unavailable = true
  let release!: () => void
  const pending = new Promise<void>((resolve) => { release = resolve })
  await page.route((url) => url.pathname === `/api/v1/history/${root}` && url.searchParams.has("before_message_id"), async (route) => {
    earlierReads.push(new URL(route.request().url()).searchParams.get("before_message_id"))
    if (unavailable) return route.fulfill({ status: 503, json: { error: { code: "temporarily_unavailable" } } })
    await pending
    return route.fallback()
  })
  const editor = page.locator('[data-composer-editor][contenteditable="true"]')
  await editor.fill("Keep this Environment draft")
  await expect(page.getByText("Environment message 104", { exact: true })).toBeVisible()
  expect(earlierReads).toEqual([])
  if (isMobile) await open(page).click()
  else await card(page).getByRole("button", { name: "Load earlier sources", exact: true }).click()
  await expect(card(page).getByRole("status")).toHaveText("Earlier conversation history is unavailable.")
  expect(earlierReads).toEqual(Array(3).fill("environment/5"))
  const changes = card(page).getByRole("button", { name: /^Changes/ })
  await expect(changes).toHaveText("Changes")
  await expect(card(page).getByText("Sources", { exact: true }).locator("..")).toHaveText("Sources")
  await expect(card(page).getByText("This session has no source files yet.")).toHaveCount(0)
  const retry = card(page).getByRole("button", { name: "Retry", exact: true })
  await expect(retry).toBeVisible()
  if (isMobile) {
    await editor.click()
    await expect(card(page)).toBeHidden()
    await open(page).click()
  } else {
    await page.setViewportSize({ width: 1400, height: 900 })
    await expect(card(page)).toBeHidden()
    await page.setViewportSize({ width: 1900, height: 900 })
  }
  await expect(retry).toBeVisible()
  expect(earlierReads).toEqual(Array(3).fill("environment/5"))
  if (!isMobile) {
    const screenshot = info.outputPath("environment-retry.png")
    await page.screenshot({ path: screenshot, animations: "disabled" })
    await info.attach("Environment retry after a temporary history failure", { path: screenshot, contentType: "image/png" })
  }
  try {
    unavailable = false
    if (isMobile) {
      await retry.press("Enter")
      await expect(card(page)).toBeFocused()
      await editor.focus()
    } else {
      await editor.focus()
      await retry.click()
      await expect(editor).toBeFocused()
    }
    await expect(card(page).getByRole("status")).toHaveText("Loading earlier conversation history…")
    await expect(changes).toHaveText("Changes")
    await expect.poll(() => earlierReads).toEqual(Array(4).fill("environment/5"))
  } finally { release() }

  await expect(card(page).getByRole("button", { name: "Preview attachment-archived.png", exact: true })).toBeVisible()
  await expect(changes).toContainText("1 changed file")
  await expect(card(page).getByText("Sources", { exact: true }).locator("..")).toHaveText(/Sources\s*1/)
  await expect(card(page).getByRole("button", { name: "Load earlier sources", exact: true })).toHaveCount(0)
  await expect(retry).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Load earlier messages", exact: true })).toHaveCount(1)
  await expect(page.getByText("Environment message 0", { exact: true })).toHaveCount(0)
  await expect(editor).toBeFocused()
  await expectComposerText(editor, "Keep this Environment draft")
  expect(earlierReads).toEqual(Array(4).fill("environment/5"))
  if (isMobile) {
    await changes.focus()
    await page.keyboard.press("Escape")
    await expect(card(page)).toBeHidden()
    await page.getByRole("button", { name: "Menu", exact: true }).click()
    await page.getByRole("button", { name: "System Settings", exact: true }).click()
    await page.getByRole("button", { name: "Back to chat", exact: true }).click()
    await expect(open(page)).toHaveAttribute("aria-expanded", "false")
    await open(page).click()
    const loadEarlier = card(page).getByRole("button", { name: "Load earlier sources", exact: true })
    await expect(loadEarlier).toBeVisible()
    await expect(changes).toHaveText("Changes")
    expect(earlierReads).toEqual(Array(4).fill("environment/5"))
    await loadEarlier.click()
    await expect(card(page).getByRole("button", { name: "Preview attachment-archived.png", exact: true })).toBeVisible()
    await expectComposerText(editor, "Keep this Environment draft")
    expect(earlierReads).toEqual(Array(5).fill("environment/5"))
  }
  expect(observed.pageErrors).toEqual([])
})

test("withholds counts and retry for a stale earlier-history cursor in Environment", async ({ page, baseURL, isMobile }) => {
  if (!isMobile) await page.setViewportSize({ width: 1900, height: 900 })
  const { observed } = await installFixture(page, baseURL, Promise.resolve())
  const earlierReads: Array<string | null> = []
  await page.route((url) => url.pathname === `/api/v1/history/${root}` && url.searchParams.has("before_message_id"), (route) => {
    earlierReads.push(new URL(route.request().url()).searchParams.get("before_message_id"))
    return route.fulfill({ status: 409, json: { error: { code: "history_cursor_stale" } } })
  })
  await expect(page.getByText("Environment message 104", { exact: true })).toBeVisible()
  if (isMobile) await open(page).click()
  else await card(page).getByRole("button", { name: "Load earlier sources", exact: true }).click()

  await expect(card(page).getByRole("status")).toHaveText("Earlier conversation history is unavailable.")
  await expect(card(page).getByRole("button", { name: /^Changes/ })).toHaveText("Changes")
  await expect(card(page).getByText("Sources", { exact: true }).locator("..")).toHaveText("Sources")
  await expect(card(page).getByText("This session has no source files yet.")).toHaveCount(0)
  await expect(card(page).getByRole("button", { name: "Retry", exact: true })).toHaveCount(0)
  expect(earlierReads).toEqual(["environment/5"])
  expect(observed.pageErrors).toEqual([])
})

test("remembers explicitly closed Environment in a wide chat across a revisit and reload", async ({ page, baseURL, isMobile }) => {
  test.skip(isMobile, "wide desktop layout")
  await page.setViewportSize({ width: 1900, height: 900 })
  const { calls, observed } = await installFixture(page, baseURL, Promise.resolve())
  await expect(page.getByText("Environment message 104", { exact: true })).toBeVisible()
  await card(page).getByRole("button", { name: "Load earlier sources", exact: true }).click()
  await expect(card(page).getByRole("button", { name: "Preview attachment-archived.png", exact: true })).toBeVisible()
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(card(page)).toBeHidden()
  await page.reload()
  await expect(page.getByText("Environment message 104", { exact: true })).toBeVisible()
  await expect(card(page)).toBeHidden()
  expect(calls.filter(Boolean)).toEqual(["environment/5"])
  await page.setViewportSize({ width: 1900, height: 900 })
  await expect(card(page)).toBeVisible()
  await close(page).click()
  await expect(card(page)).toBeHidden()

  await selectSession(page, second.title, isMobile)
  await expect(card(page).getByText("other", { exact: true })).toBeVisible()
  await selectSession(page, first.title, isMobile)
  await expect(floating(page)).toHaveAttribute("data-state", "closed")

  await page.reload()
  await expect(page.getByRole("heading", { name: first.title, exact: true })).toBeVisible()
  await expect(floating(page)).toHaveAttribute("data-state", "closed")
  await expect(open(page)).toHaveAttribute("aria-expanded", "false")
  expect(observed.pageErrors).toEqual([])
})

test("restores automatic Environment layout for only the current session", async ({ page, baseURL, isMobile }) => {
  test.skip(isMobile, "wide desktop layout")
  await page.setViewportSize({ width: 1440, height: 900 })
  const { calls, observed } = await installFixture(page, baseURL, Promise.resolve())
  await expect(page.getByText("Environment message 104", { exact: true })).toBeVisible()
  await expect(card(page)).toBeHidden()
  await open(page).click()
  await expect(card(page).getByRole("button", { name: "Preview attachment-archived.png", exact: true })).toBeVisible()
  await close(page).click()

  await page.setViewportSize({ width: 1900, height: 900 })
  await expect(floating(page)).toHaveAttribute("data-placement", "floating")
  await expect(card(page)).toBeHidden()
  await page.getByRole("button", { name: "Open side panel", exact: true }).click()
  await page.locator("#right-workbench").getByRole("button", { name: "Collapse workbench", exact: true }).click()
  await selectSession(page, second.title, isMobile)
  await expect(card(page)).toBeVisible()
  await close(page).click()
  await selectSession(page, first.title, isMobile)
  await expect(card(page)).toBeHidden()

  const layouts = () => page.evaluate(() => Object.fromEntries(Object.keys(localStorage)
    .filter((key) => key.startsWith("lotus-next.environment.v1:") || key.startsWith("lotus-next.workbench.v1:"))
    .map((key) => [key, localStorage.getItem(key)])))
  const stored = await layouts()
  const keyFor = (kind: string, id: string) => Object.keys(stored).find((key) =>
    key.startsWith(`lotus-next.${kind}.v1:`) && key.endsWith(`:${encodeURIComponent(id)}`))
  const firstLayout = keyFor("environment", root)!
  const secondLayout = keyFor("environment", other)!
  const workbenchLayout = keyFor("workbench", root)!
  expect(stored[firstLayout]).toBe("closed")
  expect(stored[secondLayout]).toBe("closed")
  expect(stored[workbenchLayout]).toBeTruthy()

  const more = page.getByRole("banner").getByRole("button", { name: "More", exact: true })
  const auto = page.getByRole("menuitem", { name: "Use automatic Environment layout", exact: true })
  const restoreAutomatic = async () => {
    await more.focus()
    await more.press("ArrowDown")
    await expect(auto).toBeFocused()
    await auto.press("Enter")
    await expect(more).toBeFocused()
  }
  await restoreAutomatic()
  await expect(card(page)).toBeVisible()
  const expected = { ...stored }
  delete expected[firstLayout]
  expect(await layouts()).toEqual(expected)

  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(card(page)).toBeHidden()
  await page.setViewportSize({ width: 1900, height: 900 })
  await expect(card(page)).toBeVisible()
  await selectSession(page, second.title, isMobile)
  await expect(card(page)).toBeHidden()
  await selectSession(page, first.title, isMobile)
  await expect(card(page)).toBeVisible()

  await page.setViewportSize({ width: 1440, height: 900 })
  await page.reload()
  await expect(page.getByText("Environment message 104", { exact: true })).toBeVisible()
  await expect(card(page)).toBeHidden()
  await page.setViewportSize({ width: 1900, height: 900 })
  await expect(card(page).getByRole("button", { name: "Load earlier sources", exact: true })).toBeVisible()
  expect(calls.filter(Boolean)).toEqual(["environment/5"])

  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(card(page)).toBeHidden()
  await open(page).click()
  await expect(card(page).getByRole("button", { name: "Preview attachment-archived.png", exact: true })).toBeVisible()
  const explicitReads = calls.filter(Boolean)
  await restoreAutomatic()
  await expect(card(page)).toBeHidden()
  await page.setViewportSize({ width: 1900, height: 900 })
  await expect(card(page).getByRole("button", { name: "Load earlier sources", exact: true })).toBeVisible()
  expect(calls.filter(Boolean)).toEqual(explicitReads)

  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(card(page)).toBeHidden()
  await open(page).click()
  await expect(card(page).getByRole("button", { name: "Preview attachment-archived.png", exact: true })).toBeVisible()
  const readsBeforeDetour = calls.filter(Boolean)
  await page.getByRole("button", { name: "Open side panel", exact: true }).click()
  await open(page).click()
  await expect(card(page)).toBeFocused()
  await restoreAutomatic()
  await expect(card(page)).toBeVisible()
  await page.getByRole("button", { name: "Return to workbench", exact: true }).click()
  await page.locator("#right-workbench").getByRole("button", { name: "Collapse workbench", exact: true }).click()
  await expect(card(page)).toBeHidden()
  expect(await layouts()).toEqual(expected)
  expect(calls.filter(Boolean)).toEqual(readsBeforeDetour)
  expect(observed.pageErrors).toEqual([])
})

test("restores the side panel but keeps the narrow overlay temporary without restoring a history read", async ({ page, baseURL, isMobile }, info) => {
  if (!isMobile) await page.setViewportSize({ width: 1440, height: 900 })
  const { calls, observed } = await installFixture(page, baseURL, Promise.resolve())
  const olderReads = () => calls.filter(Boolean)
  await expect(page.getByText("Environment message 104", { exact: true })).toBeVisible()
  const archive = card(page).getByRole("button", { name: "Preview attachment-archived.png", exact: true })
  await open(page).click()
  await expect(archive).toBeVisible()
  await page.locator("[data-composer-editor]").click()
  await expect(card(page)).toBeHidden()
  await open(page).click()
  await expect(archive).toBeVisible()
  expect(olderReads()).toEqual(["environment/5"])

  await selectSession(page, second.title, isMobile)
  await expect(open(page)).toHaveAttribute("aria-expanded", "false")
  await selectSession(page, first.title, isMobile)
  const loadEarlier = card(page).getByRole("button", { name: "Load earlier sources", exact: true })
  await expect(isMobile ? open(page) : loadEarlier).toBeVisible()
  expect(olderReads()).toEqual(["environment/5"])

  await page.reload()
  await expect(page.getByText("Environment message 104", { exact: true })).toBeVisible()
  await expect(isMobile ? open(page) : loadEarlier).toBeVisible()
  expect(olderReads()).toEqual(["environment/5"])
  if (!isMobile) {
    const screenshot = info.outputPath("restored-environment.png")
    await page.screenshot({ path: screenshot, animations: "disabled" })
    await info.attach("Restored Environment with Load earlier sources", { path: screenshot, contentType: "image/png" })
  }

  let release!: () => void
  const pending = new Promise<void>((resolve) => { release = resolve })
  const admitted: Array<string | null> = []
  const isEarlierRead = (url: URL) => url.pathname === `/api/v1/history/${root}` && url.searchParams.has("before_message_id")
  let readSettled = false
  const settleEarlierRead = (request: Request) => {
    if (isEarlierRead(new URL(request.url()))) readSettled = true
  }
  page.on("requestfinished", settleEarlierRead)
  page.on("requestfailed", settleEarlierRead)
  await page.route(isEarlierRead, async (route) => {
    admitted.push(new URL(route.request().url()).searchParams.get("before_message_id"))
    await pending
    return route.fallback()
  })
  try {
    await (isMobile ? open(page) : loadEarlier).click()
    await expect(card(page).getByText("Loading earlier conversation history…", { exact: true })).toBeVisible()
    await expect.poll(() => admitted).toEqual(["environment/5"])
    await selectSession(page, second.title, isMobile)
    await open(page).click()
    await expect(page.getByText("Other session message", { exact: true })).toBeVisible()
  } finally { release() }

  await expect.poll(() => readSettled).toBe(true)
  await expect(card(page).getByText("other", { exact: true })).toBeVisible()
  await expect(card(page).getByRole("button", { name: /^Changes/ })).toContainText("0 changed files")
  await expect(archive).toHaveCount(0)
  await selectSession(page, first.title, isMobile)
  await expect(isMobile ? open(page) : loadEarlier).toBeVisible()
  expect(admitted).toEqual(["environment/5"])
  expect(observed.pageErrors).toEqual([])
})

test("switches from an empty workbench directly to Environment", async ({ page, baseURL, isMobile }, info) => {
  if (!isMobile) await page.setViewportSize({ width: 1440, height: 900 })
  const { observed } = await installFixture(page, baseURL)
  await open(page).click()
  await expect(card(page)).toBeVisible()

  await page.getByRole("button", { name: "Open side panel", exact: true }).click()
  const workbench = page.locator("#right-workbench")
  await expect(workbench).toBeVisible()
  await expect(workbench.getByRole("tab")).toHaveCount(0)
  await expect(card(page)).toBeHidden()
  if (isMobile) await expect(workbench).toHaveAttribute("aria-modal", "true")

  const switchToEnvironment = isMobile
    ? workbench.getByRole("button", { name: "Open Environment", exact: true })
    : open(page)
  await expect(switchToEnvironment).toBeEnabled()
  if (isMobile) {
    await workbench.getByRole("button", { name: /^Task map/ }).focus()
    await page.keyboard.press("Tab")
    await expect(workbench.getByRole("button", { name: "Open workbench tab", exact: true })).toBeFocused()
    await page.keyboard.press("Tab")
    await expect(switchToEnvironment).toBeFocused()
    const screenshot = info.outputPath("mobile-environment-switch.png")
    await page.screenshot({ path: screenshot, animations: "disabled" })
    await info.attach("Environment action inside the narrow workbench", { path: screenshot, contentType: "image/png" })
  }
  await switchToEnvironment.click()
  await expect(workbench).toBeHidden()
  await expect(card(page)).toBeVisible()
  await expect(card(page)).toBeFocused()

  await page.getByRole("button", { name: "Return to workbench", exact: true }).click()
  await expect(workbench).toBeVisible()
  await expect(workbench).toBeFocused()
  await expect(workbench.getByRole("tab")).toHaveCount(0)
  await expect(card(page)).toBeHidden()
  await workbench.getByRole("button", { name: "Collapse workbench", exact: true }).click()
  await expect(card(page)).toBeVisible()
  expect(observed.pageErrors).toEqual([])
})

test("restores the chosen workbench tab, size and chat after detouring to Environment", async ({ page, baseURL, isMobile }, info) => {
  if (!isMobile) await page.setViewportSize({ width: 1440, height: 900 })
  const { calls, observed } = await installFixture(page, baseURL, Promise.resolve())
  await expect(page.getByText("Environment message 104", { exact: true })).toBeVisible()
  await open(page).click()
  await expect(card(page).getByRole("button", { name: "Preview attachment-archived.png", exact: true })).toBeVisible()
  await close(page).click()
  await expect(card(page)).toBeHidden()
  const draft = "Keep this draft while switching side panes"
  const editor = page.locator('[data-composer-editor][contenteditable="true"]')
  await editor.fill(draft)
  const viewport = page.locator("[data-history-viewport]")
  const scrollTop = () => viewport.evaluate((node) => node.scrollTop)
  await viewport.hover()
  await page.mouse.wheel(0, -100_000)
  await expect.poll(scrollTop).toBe(0)
  await expect(page.getByRole("button", { name: "Scroll to bottom", exact: true })).toBeVisible()

  await page.getByRole("button", { name: "Open side panel", exact: true }).click()
  const workbench = page.locator("#right-workbench")
  await workbench.getByRole("button", { name: /^Subagents/ }).click()
  const selected = workbench.getByRole("tab", { name: "Subagents", exact: true })
  await expect(selected).toHaveAttribute("aria-selected", "true")
  const width = () => workbench.evaluate((panel) => panel.getBoundingClientRect().width)
  if (!isMobile) {
    const initialWidth = await width()
    await page.getByRole("separator", { name: "Resize workbench" }).press("ArrowLeft")
    await expect.poll(width).toBeGreaterThan(initialWidth)
  }
  const preferredWidth = await width()
  await viewport.evaluate((node) => { node.scrollTop = 650 })
  await expect.poll(scrollTop).toBe(650)

  const switchToEnvironment = isMobile
    ? workbench.getByRole("button", { name: "Open Environment", exact: true })
    : open(page)
  await switchToEnvironment.press("Enter")
  await expect(card(page)).toBeFocused()
  await expect(workbench).toBeHidden()
  await expect(card(page).getByRole("button", { name: "Load earlier sources", exact: true })).toBeVisible()
  expect(calls.filter(Boolean)).toEqual(["environment/5"])
  await expectComposerText(editor, draft)
  await expect.poll(scrollTop).toBe(650)
  if (!isMobile) {
    const screenshot = info.outputPath("environment-handoff.png")
    await page.screenshot({ path: screenshot, animations: "disabled" })
    await info.attach("Environment after switching from a docked workbench", { path: screenshot, contentType: "image/png" })
  }

  await page.keyboard.press("Escape")
  await expect(card(page)).toBeHidden()
  await expect(selected).toHaveAttribute("aria-selected", "true")
  await expect(selected).toBeFocused()
  await expect.poll(width).toBeCloseTo(preferredWidth, 0)
  await expect.poll(scrollTop).toBe(650)
  if (!isMobile) {
    await page.route(`**/api/v1/browser/sessions/${root}`, (route) => route.fulfill({ json: {
      page_epoch: 1, frame_seq: 1, active_tab_id: null, tabs: [], url: "", title: "",
      viewport: { width: 640, height: 480 }, can_go_back: false, can_go_forward: false,
    } }))
    await workbench.getByRole("button", { name: "Open workbench tab", exact: true }).click()
    await page.getByRole("menuitem", { name: "Browser", exact: true }).click()
    const browser = workbench.getByRole("region", { name: "Built-in browser", exact: true })
    await expect(browser.getByRole("textbox", { name: "Page address", exact: true })).toBeVisible()
    await expect(selected).toHaveAttribute("aria-selected", "false")

    await open(page).click()
    await expect(card(page)).toBeFocused()
    await page.getByRole("button", { name: "Return to workbench", exact: true }).click()
    await expect(browser).toBeVisible()
    await expect(selected).toHaveAttribute("aria-selected", "false")
    await expect.poll(() => workbench.evaluate((panel) => panel.contains(panel.ownerDocument.activeElement))).toBe(true)
  }
  await workbench.getByRole("button", { name: "Collapse workbench", exact: true }).click()
  await expect(card(page)).toBeHidden()
  await expectComposerText(editor, draft)
  expect(calls.filter(Boolean)).toEqual(["environment/5"])
  expect(observed.pageErrors).toEqual([])
})
