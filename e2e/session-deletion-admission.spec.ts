import { expect, test, type Page, type TestInfo } from "@playwright/test"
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
  const openConfirmation = async () => {
    await row.hover()
    await row.getByRole("button", { name: "Session actions", exact: true }).click()
    await page.getByRole("menuitem", { name: "Delete", exact: true }).click()
  }
  await openConfirmation()
  const dialog = page.getByRole("dialog", { name: "Delete Session", exact: true })
  await expect(dialog.getByRole("button", { name: "Cancel", exact: true })).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(dialog).toBeHidden()
  expect(attempts).toBe(0)
  await openConfirmation()
  const confirm = dialog.getByRole("button", { name: "Delete Session", exact: true })
  await expect(confirm).toBeInViewport({ ratio: 1 })
  await confirm.click()
  await expect.poll(() => attempts).toBe(1)
  await expect.poll(async () => ({
    retained: await row.isVisible(),
    error: await page.getByText(refusal, { exact: true }).isVisible(),
  })).toEqual({ retained: true, error: true })
})

const verifyBatchDeletion = async (page: Page, info: TestInfo, secondOutcome: "refused" | "disappeared" | "cleanup-pending") => {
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
  const cleanupPending = "Session removed; browser data cleanup incomplete. Retry deletion for the listed session IDs."
  const attempts: string[] = []
  const deleted = new Set<string>()
  let sendDeletion: (() => void) | undefined
  if (secondOutcome !== "refused") {
    await page.routeWebSocket(/.*/, (socket) => {
      socket.onMessage((raw) => {
        const frame = JSON.parse(String(raw)) as { type?: string; ch?: string; since?: number }
        if (frame.type === "hello") socket.send(JSON.stringify({ type: "welcome" }))
        if (frame.type === "ping") socket.send(JSON.stringify({ type: "pong" }))
        if (frame.type === "subscribe" && frame.ch === "feed") {
          sendDeletion = () => {
            deleted.add(second.id)
            const seq = (frame.since ?? 0) + 1
            socket.send(JSON.stringify({ ch: "feed", seq, delivery: "live", event: {
              seq, ts: at, session_id: second.id, event: { type: "session_deleted" },
            } }))
          }
        }
      })
    })
  }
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
      if (secondOutcome === "refused" && session.id === second.id && attempts.filter((id) => id === second.id).length === 1) {
        return route.fulfill({ status: 503, json: { error: refusal } })
      }
      if (secondOutcome === "cleanup-pending" && session.id === second.id) {
        return route.fulfill({ status: 500, json: {
          error: { message: cleanupPending }, browser_cleanup_pending_session_ids: [session.id],
        } })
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
  if (secondOutcome === "refused") {
    const screenshot = info.outputPath("selected-sessions-confirmation.png")
    await dialog.screenshot({ path: screenshot, animations: "disabled" })
    await info.attach("selected-sessions-confirmation", { path: screenshot, contentType: "image/png" })
  }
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
    if (secondOutcome === "disappeared") {
      await expect.poll(() => sendDeletion !== undefined).toBe(true)
      sendDeletion?.()
      await expect(row(second.id)).toHaveCount(0)
    }
  } finally {
    acknowledgeFirst()
  }
  const failure = {
    refused: refusal,
    disappeared: "This session or connection changed after selection.",
    "cleanup-pending": cleanupPending,
  }[secondOutcome]
  await expect(dialog.getByRole("alert")).toHaveText(failure)
  await expect(dialog.getByRole("status")).toHaveText("Deleted 1")
  await expect(targets.getByRole("listitem")).toHaveCount(1)
  await expect(targets).toContainText(second.title)
  await expect(row(first.id)).toHaveCount(0)
  await expect(row(unaffected.id)).toHaveCount(1)
  const retry = dialog.getByRole("button", { name: "Retry deletion", exact: true })
  if (secondOutcome !== "refused") {
    await expect(retry).toHaveCount(0)
    if (secondOutcome === "cleanup-pending") {
      await expect(row(second.id)).toHaveCount(1)
      await expect.poll(() => sendDeletion !== undefined).toBe(true)
      sendDeletion?.()
      await expect(row(second.id)).toHaveCount(0)
    }
    await expect(dialog.getByRole("alert")).toHaveText(failure)
    await dialog.getByRole("button", { name: "Close", exact: true }).click()
    await expect(dialog).toHaveCount(0)
    expect(attempts).toEqual(secondOutcome === "disappeared" ? [first.id] : [first.id, second.id])
    expect(runtime.pageErrors).toEqual([])
    return
  }
  await expect(row(second.id)).toHaveCount(1)
  expect(attempts).toEqual([first.id, second.id])
  const failureScreenshot = info.outputPath("selected-sessions-partial-failure.png")
  await dialog.screenshot({ path: failureScreenshot, animations: "disabled" })
  await info.attach("selected-sessions-partial-failure", { path: failureScreenshot, contentType: "image/png" })
  await retry.click()
  await expect(dialog).toHaveCount(0)
  expect(attempts).toEqual([first.id, second.id, second.id])
  await expect(row(second.id)).toHaveCount(0)
  await expect(row(unaffected.id)).toHaveCount(1)
  expect(runtime.pageErrors).toEqual([])
}

test("confirms the exact selection and retries only the refused Session", async ({ page }, info) => {
  await verifyBatchDeletion(page, info, "refused")
})

test("skips a selected Session deleted elsewhere while waiting for the previous receipt", async ({ page }, info) => {
  await verifyBatchDeletion(page, info, "disappeared")
})

test("preserves the cleanup error for an already removed Session", async ({ page }, info) => {
  await verifyBatchDeletion(page, info, "cleanup-pending")
})

type SelectionPaint = { before: number; painted: number; lastMounted: boolean; paintMs: number }

async function measureSelectionEntry(page: Page, total: number) {
  const sample = await page.waitForFunction<SelectionPaint | false, number>((count) => {
    const sidebar = document.getElementById("sidebar-navigation")
    const start = sidebar?.querySelector<HTMLButtonElement>('button[aria-label="Select sessions"]')
    if (!sidebar || !start) return false
    const indexLoaded = [...sidebar.querySelectorAll('button[aria-expanded="true"]')].some((group) =>
      group.getAttribute("aria-label")?.replaceAll(",", "").endsWith(" " + count + " sessions"),
    )
    const countRows = () => sidebar.querySelectorAll("[data-sidebar-session]").length
    const before = countRows()
    if (!indexLoaded || !before) return false

    const started = performance.now()
    start.click()
    return new Promise<SelectionPaint>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve({
        before, painted: countRows(), paintMs: performance.now() - started,
        lastMounted: Boolean(sidebar.querySelector(`[data-sidebar-session="bulk-${count - 1}"]`)),
      })))
    })
  }, total)
  const result = await sample.jsonValue()
  if (!result) throw new Error("Selection did not reach a paint")
  return result
}

test("bulk selection preserves staged rows for a large Recent sidebar", async ({ page, baseURL }, info) => {
  test.skip(info.project.name !== "desktop-chromium", "This regression uses the desktop Recent sidebar.")
  const total = 5_000
  const entryUrl = new URL("/", baseURL).href
  const today = new Date()
  today.setHours(12, 0, 0, 0)
  const sessions = Array.from({ length: total }, (_, index) => {
    const id = index === 0 ? "all-surface-session" : "bulk-" + index
    const at = new Date(today.getTime() - index * 1_000).toISOString()
    return {
      id, title: "Bulk session " + index, kind: "root", root_session_id: id, title_version: 1,
      model: "fixture-model", model_ref: { provider: "fixture-provider", model: "fixture-model" },
      created_at: at, updated_at: at, last_activity_at: at, message_count: 0,
      permission_mode: "default", root_orchestration_only: false, is_running: false,
    }
  })
  const deletes: string[] = []
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", "en-US")
    localStorage.setItem("lotus.sidebar.grouping-mode.v1", "date")
  })
  const runtime = await installArtifactRuntime(page, {
    ...standaloneScenario, entryUrl, origin: new URL(entryUrl).origin,
  }, [], { serveStaticFromLocalServer: true })
  await page.route("**/api/v1/sessions?*", (route) => {
    const url = new URL(route.request().url())
    const limit = Number(url.searchParams.get("limit") ?? 200)
    const offset = Number(url.searchParams.get("offset") ?? 0)
    const end = Math.min(offset + limit, sessions.length)
    const listed = url.searchParams.get("kind") === "root" ? sessions.slice(offset, end) : []
    return route.fulfill({ json: {
      sessions: listed, total: listed.length ? total : 0, limit, offset,
      next_offset: listed.length && end < total ? end : null,
    } })
  })
  await page.route("**/api/v1/sessions/**", (route) => {
    if (route.request().method() !== "DELETE") return route.fallback()
    deletes.push(new URL(route.request().url()).pathname)
    return route.fulfill({ status: 409, json: { error: "The selection test cannot delete Sessions." } })
  })

  await page.goto(entryUrl, { waitUntil: "domcontentloaded" })
  const sidebar = page.getByRole("complementary", { name: "Sessions", exact: true })
  const row = (id: string) => sidebar.locator(`[data-sidebar-session="${id}"]`)
  const first = row(sessions[0].id).getByRole("checkbox")
  const last = row(sessions[total - 1].id).getByRole("checkbox")
  const cancelSelection = sidebar.getByRole("button", { name: "Cancel selection", exact: true })
  const cold = await measureSelectionEntry(page, total)
  console.log("Cold selection paint", cold)
  await expect(first).toBeInViewport()
  await first.click()
  await expect(sidebar.getByRole("button", { name: "Review deletion (1)", exact: true })).toBeEnabled()
  await last.click({ timeout: 15_000 })
  await expect(first).toBeChecked()
  await expect(last).toBeChecked()
  await sidebar.getByRole("button", { name: "Review deletion (2)", exact: true }).click()

  const review = page.getByRole("dialog", { name: "Delete selected sessions", exact: true })
  const targets = review.getByRole("list", { name: "Sessions to delete", exact: true })
  await expect(targets.getByRole("listitem")).toHaveCount(2)
  await expect(targets).toContainText(sessions[0].title)
  await expect(targets).toContainText(sessions[total - 1].title)
  await info.attach("large-session-selection-review", { body: await page.screenshot(), contentType: "image/png" })
  await review.getByRole("button", { name: "Cancel", exact: true }).click()
  await expect(last).toBeChecked()
  await cancelSelection.click()
  await expect(last).toHaveCount(0)
  expect(deletes).toEqual([])

  await expect(sidebar.locator("[data-sidebar-session]")).toHaveCount(total, { timeout: 20_000 })
  const warm = await measureSelectionEntry(page, total)
  console.log("Warm selection paint", warm)
  await expect(sidebar.getByRole("button", { name: "Review deletion (0)", exact: true })).toBeDisabled()
  await cancelSelection.click()
  expect(deletes).toEqual([])
  expect(runtime.pageErrors).toEqual([])
  expect(warm.before).toBe(total)
  expect(warm.painted).toBe(total)
  expect(warm.lastMounted).toBe(true)
  expect(cold.before).toBeLessThan(total)
  expect(cold.painted).toBeLessThan(total)
  expect(cold.lastMounted).toBe(false)
})
