import { expect, test, type Page } from "@playwright/test"
import { artifactFileForSource, installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"

async function openScheduledChat(page: Page) {
  const session_id = "all-surface-session"
  const schedule_id = "review"
  const runs = [1, 2].map(number => ({
    run_id: "run-" + number, schedule_id, session_id, task_message_id: "prompt-" + number,
    scheduled_for: "2026-12-0" + number + "T00:00:00Z", status: "success",
  }))
  const messages = runs.flatMap(run => [
    { id: run.task_message_id, role: "user", content: "Review changes", created_at: run.scheduled_for },
    { id: "answer-" + run.run_id, role: "assistant", content: run.run_id, created_at: run.scheduled_for },
  ])
  await page.addInitScript(id => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", "en-US")
    localStorage.setItem("lotus_next_last_session", id)
  }, session_id)
  const observation = await installArtifactRuntime(page, standaloneScenario, messages, { sessionScheduleId: schedule_id })
  await page.route("**/api/v1/schedules/review/runs", route => route.fulfill({ json: {
    schedule_id, runs: [...runs].reverse(),
  } }))
  await page.goto(standaloneScenario.entryUrl)
  return observation
}

test("schedule history locates the chosen run even when task text and session are identical", async ({ page }) => {
  const observation = await openScheduledChat(page)
  await page.getByRole("button", { name: "Schedule history" }).click()
  const choices = page.getByRole("dialog").getByRole("button", { name: /View run/ })
  await expect(choices).toHaveCount(2)
  await choices.last().click()
  await expect(page.locator('[data-message-row="prompt-1"]')).toBeFocused()
  expect(observation.pageErrors).toEqual([])
})

test("schedule history retries a failed download without reloading the chat", async ({ page }, info) => {
  const original = await artifactFileForSource("src/solid/schedules/ScheduleRuns.tsx")
  const scripts: string[] = []
  let navigations = 0
  let reads = 0
  page.on("framenavigated", frame => { if (frame === page.mainFrame()) navigations++ })
  page.on("request", request => {
    const url = new URL(request.url())
    if (url.pathname.slice(1) === original) scripts.push(original + url.search)
    if (url.pathname.endsWith("/schedules/review/runs")) reads++
  })
  const observation = await openScheduledChat(page)
  await page.route("**/" + original, route => route.abort("failed"))
  const draft = page.locator("[data-composer-region]").getByRole("textbox").first()
  await draft.fill("Keep this draft")
  expect(scripts).toEqual([])
  await page.getByRole("button", { name: "Schedule history" }).click()
  const dialog = page.getByRole("dialog")
  await expect.poll(() => scripts).toEqual([original])
  await expect(dialog.getByRole("alert")).toContainText("Schedule history")
  await info.attach("schedule-history-retry", { body: await dialog.screenshot(), contentType: "image/png" })
  expect(reads).toBe(0)
  await dialog.getByRole("button", { name: "Retry", exact: true }).click()
  const choices = dialog.getByRole("button", { name: /View run/ })
  await expect(choices).toHaveCount(2)
  await choices.last().click()
  await expect(page.locator('[data-message-row="prompt-1"]')).toBeFocused()
  await expect(draft).toHaveText("Keep this draft")
  expect(scripts).toEqual([original, original + "?schedule-history-retry=1"])
  expect(reads).toBe(1)
  expect(navigations).toBe(1)
  expect(observation.pageErrors).toEqual([])
})
