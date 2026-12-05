import { expect, test, type Page } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"

const sessionId = "all-surface-session"
const sessionTitle = "All-surface acceptance"
const action = (page: Page, name: string) => page.getByRole("button", { name, exact: true })
const heading = (page: Page, name: string) => page.getByRole("heading", { name, exact: true })
const composer = (page: Page) => page.getByRole("textbox", { name: "Messages", exact: true })
const sidebar = (page: Page) => page.getByRole("complementary", { name: "Sessions", exact: true })

async function installFirstRun(page: Page, { restored = false, modelReady = true } = {}) {
  await page.addInitScript(({ restore, id }) => {
    localStorage.setItem("lotus_ui_locale_v1", "en-US")
    if (restore) localStorage.setItem("lotus_next_last_session", id)
  }, { restore: restored, id: sessionId })
  const runtime = await installArtifactRuntime(page, standaloneScenario, [], {
    providerInstancesResponse: modelReady ? undefined : {
      default_provider_instance_id: null,
      instances: [],
      defaults: null,
      features: { provider_model_ref: true },
    },
  })
  let sessionPresent = restored
  await page.route(/\/api\/v1\/sessions(?:\?|$)/, (route) => {
    if (sessionPresent || route.request().method() !== "GET") return route.fallback()
    return route.fulfill({ json: { sessions: [], total: 0, limit: 200, offset: 0 } })
  })
  return { runtime, acknowledgeSession: () => { sessionPresent = true } }
}

for (const mode of ["using the guide", "directly", "with Settings open"] as const) {
  test(`advances to Session navigation after the first send ${mode}`, async ({ page }, info) => {
    const { runtime, acknowledgeSession } = await installFirstRun(page)
    let received: unknown
    let acknowledge!: () => void
    const receipt = new Promise<void>((resolve) => { acknowledge = resolve })
    await page.route("**/api/v1/chat", async (route) => {
      received = route.request().postDataJSON()
      await receipt
      acknowledgeSession()
      return route.fulfill({ json: { session_id: sessionId, message_id: "first-message", status: "success" } })
    })
    await page.route(`**/api/v1/execute/${sessionId}`, (route) =>
      route.fulfill({ json: { session_id: sessionId, status: "started", events_url: "/v2/stream" } }),
    )
    await page.goto(standaloneScenario.entryUrl)
    await expect(heading(page, "Find the composer")).toBeVisible()
    const showComposer = action(page, "Show composer")
    await expect(showComposer).toBeEnabled()
    if (mode === "using the guide") {
      await info.attach("first-conversation-guide", {
        body: await page.screenshot({ animations: "disabled" }),
        contentType: "image/png",
      })
    }
    if (mode !== "directly") {
      await showComposer.press("Enter")
      await expect(composer(page)).toBeFocused()
      await expect(heading(page, "Start a conversation")).toBeVisible()
    }
    await composer(page).fill("Hello from the first conversation guide")
    try {
      await composer(page).press("Enter")
      await expect.poll(() => received).toMatchObject({ message: "Hello from the first conversation guide" })
      expect(received).not.toHaveProperty("session_id")
      const beforeAcknowledgement = mode === "directly" ? "Find the composer" : "Start a conversation"
      await expect(heading(page, beforeAcknowledgement)).toBeVisible()
      if (mode === "with Settings open") {
        const menu = action(page, "Menu")
        if (await menu.isVisible()) await menu.click()
        await sidebar(page).getByRole("button", { name: "System Settings", exact: true }).click()
        await expect(heading(page, "System Settings")).toBeVisible()
      }
    } finally {
      acknowledge()
    }
    if (mode === "with Settings open") {
      await expect.poll(() => page.evaluate(() => localStorage.getItem("lotus_next_last_session"))).toBe(sessionId)
      await action(page, "Back to chat").click()
    }
    await expect(heading(page, "Find your sessions")).toBeVisible()
    await expect(page.getByRole("banner").getByRole("heading", { name: sessionTitle })).toBeVisible()
    await action(page, "Show sessions").press("Enter")
    await expect(sidebar(page)).toBeFocused()
    await expect(sidebar(page).getByRole("button", { name: sessionTitle, exact: true })).toBeInViewport()
    await expect(heading(page, "Find your sessions")).toHaveCount(0)
    expect(runtime.pageErrors).toEqual([])
  })
}

test("shows the existing New Session control without leaving a restored session", async ({ page }, info) => {
  const { runtime } = await installFirstRun(page, { restored: true })
  await page.goto(standaloneScenario.entryUrl)
  const title = page.getByRole("banner").getByRole("heading", { name: sessionTitle, exact: true })
  await expect(title).toBeVisible()
  await action(page, "Show composer").click()
  await expect(composer(page)).toBeFocused()
  await info.attach("restored-session-guide", {
    body: await page.screenshot({ animations: "disabled" }),
    contentType: "image/png",
  })
  await action(page, "Show New Session").press("Enter")
  const newSession = sidebar(page).getByRole("button", { name: "New Session", exact: true })
  await expect(newSession).toBeFocused()
  await expect(newSession).toBeInViewport()
  await expect(title).toBeVisible()
  expect(runtime.httpRequests.some((request) => request.method === "POST" && request.url.endsWith("/api/v1/chat"))).toBe(false)

  await newSession.press("Enter")
  await expect(page.getByRole("banner").getByRole("heading", { name: "New session", exact: true })).toBeVisible()
  await action(page, "Next").press("Enter")
  await expect(heading(page, "Find your sessions")).toBeFocused()
  await page.keyboard.press("Tab")
  await expect(action(page, "Show sessions")).toBeFocused()
  await page.keyboard.press("Enter")
  await expect(sidebar(page)).toBeFocused()
  await sidebar(page).getByRole("button", { name: sessionTitle, exact: true }).press("Enter")
  await expect(title).toBeVisible()
  expect(runtime.pageErrors).toEqual([])
})

test("keeps a skipped guide dismissed after reload and reopens it from the sidebar", async ({ page }) => {
  await installFirstRun(page)
  await page.goto(standaloneScenario.entryUrl)
  await action(page, "Skip guide").press("Enter")
  await expect(heading(page, "Find the composer")).toHaveCount(0)
  await expect(page.getByRole("banner").getByRole("heading", { name: "New session", exact: true })).toBeFocused()
  expect(await page.evaluate(() => localStorage.getItem("bodhi_onboarded_v1"))).toBe("1")

  await page.reload()
  await expect(composer(page)).toBeVisible()
  await expect(heading(page, "Find the composer")).toHaveCount(0)
  const menu = action(page, "Menu")
  if (await menu.isVisible()) await menu.click()
  await sidebar(page).getByRole("button", { name: "First conversation guide", exact: true }).press("Enter")
  await expect(heading(page, "Find the composer")).toBeFocused()
  await page.keyboard.press("Tab")
  await expect(action(page, "Show composer")).toBeFocused()
})

test("uses the existing provider setup when the first message has no model", async ({ page }) => {
  await installFirstRun(page, { modelReady: false })
  await page.goto(standaloneScenario.entryUrl)
  await action(page, "Show composer").click()
  const guide = page.getByRole("region", { name: "Start a conversation", exact: true })
  await expect(guide.getByText("Connect a model to send your first message.")).toBeVisible()
  await composer(page).fill("Wait for model configuration")
  await expect(action(page, "Send message")).toBeDisabled()
  await guide.getByRole("button", { name: "Set up model", exact: true }).click()
  await expect(page.locator('[data-slot="settings-page"]')).toBeVisible()
  await expect(heading(page, "Provider")).toBeVisible()
  await expect(guide).toBeHidden()
})
