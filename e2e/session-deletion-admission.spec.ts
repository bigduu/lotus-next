import { expect, test } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"
import { DEFAULT_SUPERVISOR_SESSION_ID } from "../src/lib/supervisor.js"

test("retains a Session and reports the error when the Host refuses deletion", async ({ page }) => {
  const id = "all-surface-session"
  const refusal = "The Host could not delete this fixture session"
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", "en-US")
  })
  await installArtifactRuntime(page, standaloneScenario)
  let attempts = 0
  await page.route(`**/api/v1/sessions/${id}`, (route) => {
    if (route.request().method() !== "DELETE") return route.fallback()
    attempts += 1
    return route.fulfill({ status: 409, json: { error: refusal } })
  })
  await page.goto(standaloneScenario.entryUrl)
  const banner = page.getByRole("banner")
  await expect(banner).toBeVisible()
  const menu = banner.getByRole("button", { name: "Menu", exact: true })
  if (await menu.isVisible()) await menu.click()
  const row = page.locator(`[data-sidebar-session="${id}"]`)
  await row.hover()
  await row.getByRole("button", { name: "Session actions", exact: true }).click()
  await page.getByRole("menuitem", { name: "Delete", exact: true }).click()
  await page.getByRole("dialog", { name: "Delete Session", exact: true }).getByRole("button", { name: "Delete", exact: true }).click()
  await expect.poll(() => attempts).toBe(1)
  await expect.poll(async () => ({
    retained: await row.isVisible(),
    error: await page.getByText(refusal, { exact: true }).isVisible(),
  })).toEqual({ retained: true, error: true })
})

test("confirms the exact selection and retries only the refused Session", async ({ page }, info) => {
  const at = "2026-12-05T00:00:00Z"
  const first = { id: "all-surface-session", title: "First selected Session" }
  const second = { id: "second-to-delete", title: "Second selected Session" }
  const unaffected = { id: "unselected-session", title: "Unselected Session" }
  const supervisor = { id: DEFAULT_SUPERVISOR_SESSION_ID, title: "Protected Supervisor" }
  const sessions = [first, second, unaffected, supervisor].map((session) => ({
    ...session, kind: "root", root_session_id: session.id, title_version: 1,
    model: "fixture-model", model_ref: { provider: "fixture-provider", model: "fixture-model" },
    created_at: at, updated_at: at, last_activity_at: at, message_count: 0,
    permission_mode: "default", root_orchestration_only: false, is_running: false,
  }))
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", "en-US")
  })
  const runtime = await installArtifactRuntime(page, standaloneScenario)
  const refusal = "The Host refused the second Session"
  const attempts: string[] = []
  const deleted = new Set<string>()
  let acknowledgeFirst!: () => void
  const firstReceipt = new Promise<void>((resolve) => { acknowledgeFirst = resolve })
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url())
    const method = route.request().method()
    if (method === "GET" && url.pathname === "/api/v1/sessions") {
      const visible = url.searchParams.get("kind") === "child" ? [] : sessions.filter((session) => !deleted.has(session.id))
      return route.fulfill({ json: { sessions: visible, total: visible.length, limit: 200, offset: 0 } })
    }
    const session = sessions.find((entry) => url.pathname === `/api/v1/sessions/${entry.id}`)
    if (session && method === "GET") return route.fulfill({ json: { session }, headers: { ETag: '"1"' } })
    if (session && method === "DELETE") {
      attempts.push(session.id)
      if (session.id === first.id) await firstReceipt
      if (session.id === second.id && attempts.filter((id) => id === second.id).length === 1) {
        return route.fulfill({ status: 409, json: { error: refusal } })
      }
      deleted.add(session.id)
      return route.fulfill({ status: 204 })
    }
    if (method === "GET" && sessions.some((entry) => url.pathname === `/api/v1/history/${entry.id}`)) {
      return route.fulfill({ json: { session_id: url.pathname.split("/").at(-1), messages: [] } })
    }
    return route.fallback()
  })

  await page.goto(standaloneScenario.entryUrl)
  const menu = page.getByRole("banner").getByRole("button", { name: "Menu", exact: true })
  const openSidebar = async () => {
    if (await menu.isVisible() && await menu.getAttribute("aria-expanded") === "false") await menu.click()
  }
  const sidebar = page.getByRole("complementary", { name: "Sessions", exact: true })
  const row = (id: string) => page.locator(`[data-sidebar-session="${id}"]`)
  await expect(row(first.id)).toBeAttached()
  await openSidebar()
  await sidebar.getByRole("button", { name: "Select sessions", exact: true }).click()
  const review = sidebar.getByRole("button", { name: "Review deletion (2)", exact: true })
  await sidebar.getByRole("checkbox", { name: first.title, exact: true }).press("Space")
  await sidebar.getByRole("checkbox", { name: second.title, exact: true }).click()
  await expect(sidebar.getByRole("checkbox", { name: unaffected.title, exact: true })).not.toBeChecked()
  await expect(sidebar.getByRole("checkbox")).toHaveCount(3)
  await review.press("Enter")
  const dialog = page.getByRole("dialog", { name: "Delete selected sessions", exact: true })
  const targets = dialog.getByRole("list", { name: "Sessions to delete", exact: true })
  await expect(targets.getByRole("listitem")).toHaveCount(2)
  await expect(targets).toContainText(first.title)
  await expect(targets).toContainText(second.title)
  await expect(targets).not.toContainText(unaffected.title)
  const confirmationScreenshot = info.outputPath("selected-sessions-confirmation.png")
  await dialog.screenshot({ path: confirmationScreenshot, animations: "disabled" })
  await info.attach("selected-sessions-confirmation", { path: confirmationScreenshot, contentType: "image/png" })
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click()
  await expect(dialog).toHaveCount(0)
  expect(attempts).toEqual([])

  await openSidebar()
  await expect(sidebar.getByRole("checkbox", { name: first.title, exact: true })).toBeChecked()
  await review.click()
  try {
    await dialog.getByRole("button", { name: "Delete", exact: true }).click()
    await expect.poll(() => attempts).toEqual([first.id])
    await expect(row(first.id)).toHaveCount(1)
    await expect(dialog.getByRole("button", { name: "Cancel", exact: true })).toBeDisabled()
  } finally {
    acknowledgeFirst()
  }
  await expect(dialog.getByRole("alert")).toHaveText(refusal)
  await expect(dialog.getByRole("status")).toHaveText("Deleted 1")
  await expect(targets.getByRole("listitem")).toHaveCount(1)
  await expect(targets).toContainText(second.title)
  await expect(row(first.id)).toHaveCount(0)
  await expect(row(second.id)).toHaveCount(1)
  await expect(row(unaffected.id)).toHaveCount(1)
  expect(attempts).toEqual([first.id, second.id])
  const failureScreenshot = info.outputPath("selected-sessions-partial-failure.png")
  await dialog.screenshot({ path: failureScreenshot, animations: "disabled" })
  await info.attach("selected-sessions-partial-failure", { path: failureScreenshot, contentType: "image/png" })
  await dialog.getByRole("button", { name: "Retry deletion", exact: true }).click()
  await expect(dialog).toHaveCount(0)
  expect(attempts).toEqual([first.id, second.id, second.id])
  await expect(row(second.id)).toHaveCount(0)
  await expect(row(unaffected.id)).toHaveCount(1)
  expect(runtime.pageErrors).toEqual([])
})
