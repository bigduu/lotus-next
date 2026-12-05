import { expect, test, type Page } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"

const at = "2026-12-05T00:00:00Z"
const mainId = "all-surface-session"
const sameProjectId = "dream-project-sibling"
const unassignedId = "dream-unassigned-session"
const project = "fixture-dream-project"
const mainTitle = "Assigned Dream session"
const siblingTitle = "Another Dream session"
const unassignedTitle = "Unassigned Dream session"
const trigger = (page: Page) => page.getByRole("banner").getByRole("button", { name: "More", exact: true })
const action = (page: Page, name = "Run Project Dream") => page.getByRole("menuitem", { name, exact: true })
const path = (id: string) => `/api/v1/sessions/${id}/project-dream/run`
const receipt = (id: string, generated: boolean) => ({
  success: true, session_id: id, project_id: project, dream_generated: generated,
})

async function openFixture(page: Page) {
  await page.addInitScript((id) => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", "en-US")
    localStorage.setItem("lotus_next_last_session", id)
  }, mainId)
  const observation = await installArtifactRuntime(page, standaloneScenario)
  const sessions = [
    { id: mainId, title: mainTitle, project_id: project },
    { id: sameProjectId, title: siblingTitle, project_id: project },
    { id: unassignedId, title: unassignedTitle, project_id: null },
  ].map((session) => ({
    ...session, kind: "root", root_session_id: session.id, title_version: 1,
    model: "fixture-model", model_ref: { provider: "fixture-provider", model: "fixture-model" },
    created_at: at, updated_at: at, last_activity_at: at, message_count: 0,
    permission_mode: "default", root_orchestration_only: false,
    is_running: false, root_mode_transition_epoch: 0, root_mode_birth_token: "a".repeat(64),
  }))
  await page.route("**/api/v1/**", (route) => {
    const url = new URL(route.request().url())
    if (url.pathname === "/api/v1/sessions" && route.request().method() === "GET") {
      const visible = url.searchParams.get("kind") === "child" ? [] : sessions
      return route.fulfill({ json: { sessions: visible, total: visible.length, limit: 200, offset: 0 } })
    }
    for (const session of sessions) {
      if (url.pathname === `/api/v1/sessions/${session.id}`) return route.fulfill({ json: { session }, headers: { ETag: '"1"' } })
      if (url.pathname === `/api/v1/history/${session.id}`) return route.fulfill({ json: { session_id: session.id, messages: [] } })
    }
    return route.fallback()
  })
  return observation
}

async function selectSession(page: Page, title: string) {
  const row = page.locator('[data-slot="sidebar"]').getByRole("button", { name: title, exact: true })
  const box = await row.boundingBox()
  if (!box || box.x < 0) await page.getByRole("banner").getByRole("button", { name: "Menu", exact: true }).click()
  await row.click()
  await expect(page.getByRole("banner")).toContainText(title)
}

test("runs Project Dream for the selected session and reports the actual outcome", async ({ page }, info) => {
  const observation = await openFixture(page)
  const requests: string[] = []
  let release!: () => void
  const held = new Promise<void>((resolve) => { release = resolve })
  await page.route(`**${path(mainId)}`, async (route) => {
    expect(route.request().method()).toBe("POST")
    requests.push(new URL(route.request().url()).pathname)
    if (requests.length === 1) {
      await held
      return route.fulfill({ json: receipt(mainId, true) })
    }
    if (requests.length === 2) return route.fulfill({ json: receipt(mainId, false) })
    return route.fulfill({ status: 500, json: { error: { message: "Dream source could not be read" } } })
  })
  await page.goto(standaloneScenario.entryUrl)
  await expect(page.getByRole("banner")).toContainText(mainTitle)
  await trigger(page).click()
  await expect(action(page)).toBeEnabled()
  await info.attach("project-dream-action", { body: await page.screenshot({ animations: "disabled" }), contentType: "image/png" })
  try {
    await action(page).click()
    await expect.poll(() => requests).toEqual([path(mainId)])
    await expect(page.getByRole("banner").getByRole("status")).toHaveText("Running Project Dream…")
    await trigger(page).click()
    await expect(action(page, "Running Project Dream…")).toBeDisabled()
    expect(requests).toHaveLength(1)
    await page.keyboard.press("Escape")
  } finally {
    release()
  }
  await expect(page.getByText("Project Dream updated", { exact: true })).toBeVisible()
  await trigger(page).click()
  await action(page).click()
  await expect(page.getByText("No Project Dream update was needed", { exact: true })).toBeVisible()
  await trigger(page).click()
  await action(page).click()
  await expect(page.getByText(/Failed to run Project Dream/)).toBeVisible()
  await expect.poll(() => requests).toEqual([path(mainId), path(mainId), path(mainId)])
  expect(observation.pageErrors).toEqual([])
})

test("fences a late Project Dream result to the session that started it", async ({ page }) => {
  await openFixture(page)
  let requests = 0
  let release!: () => void
  const held = new Promise<void>((resolve) => { release = resolve })
  await page.route(`**${path(mainId)}`, async (route) => {
    requests += 1
    await held
    return route.fulfill({ json: receipt(mainId, true) })
  })
  await page.goto(standaloneScenario.entryUrl)
  await expect(page.getByRole("banner")).toContainText(mainTitle)
  try {
    await trigger(page).click()
    await action(page).click()
    await expect.poll(() => requests).toBe(1)
    await selectSession(page, siblingTitle)
    await trigger(page).click()
    await expect(action(page, "Running Project Dream…")).toBeDisabled()
  } finally {
    release()
  }
  await expect(action(page)).toBeEnabled()
  await expect(page.getByText("Project Dream updated", { exact: true })).toHaveCount(0)
  await page.keyboard.press("Escape")
  await selectSession(page, unassignedTitle)
  await trigger(page).click()
  await expect(page.getByRole("menu")).toBeVisible()
  await expect(action(page)).toHaveCount(0)
  expect(requests).toBe(1)
})
