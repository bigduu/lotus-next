import { expect, test } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"

test("review, edit, schedule, retry, complete and undo a Ledger to-do", async ({ page }, info) => {
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", "en-US")
    localStorage.setItem("copilot_ui_theme_v1", "light")
  })
  await installArtifactRuntime(page, standaloneScenario, [], {
    bootstrapCapabilities: ["ledger.todos.v1"],
    bootstrapRequestState: "local_bypass",
  })
  const record = {
    id: "rec_1",
    scope: "project",
    project_key: "alpha",
    title: "Review docs",
    priority: "medium",
    status: "open",
    tags: ["suggested", "docs"],
    source: { created_by: "extractor", excerpt: "Check docs before shipping." },
    time: {
      due_at: "2032-01-02T07:00:00Z",
      remind_at: [] as string[],
      reminder_lead_minutes: undefined as number | undefined,
    },
    updated_at: "2026-12-01T00:00:00Z",
  }
  const writes: Record<string, unknown>[] = []
  let synced = true
  await page.route("**/api/v1/ledger/**", async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const pending = record.tags.includes("suggested") ? 1 : 0
    if (req.method() === "GET")
      return route.fulfill({ json: { items: [{ record, body: "Notes", synced }], alerts: [], pending } })
    expect(req.method()).toBe("PATCH")
    expect(url.searchParams.get("scope")).toBe("project")
    expect(url.searchParams.get("project_key")).toBe("alpha")
    const fields = req.postDataJSON()
    expect(fields.expected_updated_at).toBe(record.updated_at)
    writes.push(fields)
    if (fields.confirm) record.tags = ["docs"]
    if (fields.title) record.title = fields.title
    if (fields.status) record.status = fields.status
    if (fields.reminder_lead_minutes) {
      record.time.reminder_lead_minutes = fields.reminder_lead_minutes
      record.time.remind_at = ["2032-01-02T06:30:00Z"]
    }
    synced = writes.length !== 1
    record.updated_at = new Date(Date.parse(record.updated_at) + 1000).toISOString()
    await route.fulfill({ json: { record, body: "Notes", synced } })
  })
  await page.goto(standaloneScenario.entryUrl)
  if (info.project.name === "phone-chromium") await page.getByRole("button", { name: "Menu", exact: true }).click()
  await page.getByRole("button", { name: /^Ledger/ }).click()
  await page
    .getByRole("button", { name: /Review docs/ })
    .first()
    .click()
  await expect(page.getByText("Check docs before shipping.")).toBeVisible()
  await page.getByLabel("To-do title", { exact: true }).fill("Check release notes")
  await page.getByRole("combobox", { name: /Reminder/ }).selectOption("30")
  await page.getByRole("button", { name: "Confirm and add" }).click()
  await page.getByRole("button", { name: "Retry sync", exact: true }).click()
  await expect(page.getByText(/Reminder synced/)).toBeVisible()
  await page.getByRole("button", { name: "Mark complete", exact: true }).click()
  await page.getByRole("button", { name: "Undo", exact: true }).click()
  await expect(page.getByLabel("To-do title", { exact: true })).toHaveValue("Check release notes")
  expect(writes[0]).toMatchObject({ confirm: true, title: "Check release notes", reminder_lead_minutes: 30 })
  expect(writes.map((w) => w.status)).toEqual([undefined, undefined, "done", "open"])
})

test("snooze an alert from chat, then complete its global to-do", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", "en-US")
  })
  await installArtifactRuntime(page, standaloneScenario, [], {
    bootstrapCapabilities: ["ledger.todos.v1"],
    bootstrapRequestState: "local_bypass",
  })
  const reloading = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  let conflict = true
  const at = new Date(Date.now() - 1000).toISOString()
  const record = {
    id: "rec_alert",
    scope: "global",
    title: "Inspect mobile gestures",
    priority: "high",
    status: "open",
    updated_at: at,
    time: { remind_at: [at] },
  }
  const writes: Record<string, unknown>[] = []
  await page.route("**/api/v1/ledger/**", async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    if (req.method() === "GET") {
      if (writes.length === 1 && !url.searchParams.has("summary")) {
        reloading.resolve()
        await resume.promise
      }
      const items = url.searchParams.has("summary") ? [] : [{ record, body: "", synced: true }]
      const alerts = writes.length ? [] : [{ id: record.id, title: record.title, updated_at: record.updated_at, at, project_key: null }]
      return route.fulfill({ json: { items, pending: 0, alerts } })
    }
    expect(req.method()).toBe("PATCH")
    expect(url.searchParams.get("scope")).toBe("global")
    const fields = req.postDataJSON()
    expect(fields.expected_updated_at).toBe(record.updated_at)
    if (conflict) {
      conflict = false
      record.updated_at = new Date().toISOString()
      return route.fulfill({ status: 409, json: { error: "conflict" } })
    }
    writes.push(fields)
    if (fields.snooze_at) record.time.remind_at = [new Date(Date.now() + 600000).toISOString()]
    if (fields.status) record.status = fields.status
    record.updated_at = new Date().toISOString()
    await route.fulfill({ json: { record, body: "", synced: true } })
  })
  await page.goto(standaloneScenario.entryUrl)
  await page.getByRole("button", { name: "Remind in 10 min" }).click()
  await expect(page.getByText(/This to-do has changed/)).toBeVisible()
  await page.getByRole("button", { name: "Remind in 10 min" }).click()
  await reloading.promise
  try {
    await expect(page.getByRole("button", { name: "New to-do", exact: true })).toBeDisabled()
  } finally {
    resume.resolve()
  }
  await expect(page.getByLabel("To-do title", { exact: true })).toHaveValue(record.title)
  await expect(page.getByText("To-do reminder")).toHaveCount(0)
  await page.getByRole("button", { name: "Mark complete", exact: true }).click()
  await expect(page.getByRole("button", { name: "Undo", exact: true })).toBeVisible()
  await expect(page.getByLabel("To-do title", { exact: true })).toHaveCount(0)
  expect(writes).toMatchObject([{ snooze_at: at }, { status: "done" }])
})
