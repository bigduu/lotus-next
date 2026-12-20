import { expect, test, type Page } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"
import { expectComposerText } from "./support/composer.js"

const sessionId = "all-surface-session"
const at = "2026-10-07T00:00:00.000Z"
const draft = "Keep this separate unsent message"
const approach = "Verify the fixtures before writing the report"

function taskList(version: number) {
  const item = (id: string, status: string, description: string, depends_on: string[] = []) => ({
    id, status, description, depends_on, notes: "", priority: "medium", phase: "execution",
  })
  return {
    session_id: sessionId, title: "Report", version, created_at: at, updated_at: at,
    items: [
      item("read", "completed", "Read inputs"),
      item("write", "pending", "Write report", ["read"]),
      item("group", "blocked", "Prepare figures"),
      { ...item("plot", "in_progress", version === 4 ? "Plot data" : "Plot revised data"), parent_id: "group" },
      item("wait", "blocked", "Review text", ["write"]),
      item("retry", "blocked", "Check results", ["read"]),
    ],
  }
}

async function prepare(page: Page) {
  test.skip(test.info().project.name === "tablet-chromium", "Covered on desktop and phone")
  await page.addInitScript(id => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_next_last_session", id)
  }, sessionId)
  const layout = { version: 2, source: "session.tasks", blocks: [{ type: "tasks" }] }
  const observation = await installArtifactRuntime(page, standaloneScenario, [
    { id: "request", role: "user", content: "Show tasks", created_at: at },
    { id: "answer", role: "assistant", content: "```lotus-ui\n" + JSON.stringify(layout) + "\n```", created_at: at },
  ])
  let version = 4
  const chats: { session_id: string; message: string }[] = []
  await page.route("**/api/v1/task/" + sessionId, route => route.fulfill({ json: taskList(version) }))
  await page.route("**/api/v1/chat", route => {
    chats.push(route.request().postDataJSON())
    return route.fulfill({ json: { session_id: sessionId, status: "started", run_id: "replan-run", message_id: "replan" } })
  })
  await page.goto(standaloneScenario.entryUrl)
  const rows = page.locator(".task-view .task-view-item")
  await expect(rows).toHaveCount(6)
  const editor = page.locator("#lotus-message-input")
  await editor.fill(draft)
  const dialog = page.getByRole("dialog")
  const edit = rows.locator("[data-task-edit]")
  const editWrite = rows.filter({ has: page.getByText("Write report", { exact: true }) }).locator("[data-task-edit]")
  const submit = dialog.locator("button[data-task-submit]")
  return { observation, rows, editor, chats, dialog, edit, editWrite, submit, advance: () => { version++ } }
}

test("task requests scope actions to eligible rows and send one versioned edit without consuming the draft", async ({ page }) => {
  const f = await prepare(page)
  await expect(f.edit).toHaveCount(4)
  for (const description of ["Write report", "Prepare figures", "Review text", "Check results"]) {
    await expect(f.rows.filter({ has: page.getByText(description, { exact: true }) }).locator("[data-task-edit]")).toBeVisible()
  }
  await expect(f.rows.locator("[data-task-retry]")).toHaveCount(1)
  await expect(f.rows.filter({ hasText: "Check results" }).locator("[data-task-retry]")).toBeVisible()
  await f.editWrite.click()
  await expect(f.submit).toBeDisabled()
  await f.dialog.locator("textarea").fill("Discard this edit")
  await page.keyboard.press("Escape")
  await expect(f.dialog).toHaveCount(0)
  await expectComposerText(f.editor, draft)
  expect(f.chats).toEqual([])
  await f.editWrite.click()
  await expect(f.submit).toBeDisabled()
  await f.dialog.locator("textarea").fill(approach)
  await f.dialog.locator("select[data-task-priority]").selectOption("high")
  await f.submit.click()
  await expect.poll(() => f.chats).toHaveLength(1)
  await expect(f.dialog).toHaveCount(0)
  expect(f.chats[0].session_id).toBe(sessionId)
  expect(f.chats[0].message).not.toContain(draft)
  expect(JSON.parse(f.chats[0].message.trimEnd().split("\n").at(-1)!)).toEqual({
    replan: { expected_version: 4, reason: expect.stringMatching(/\S/), changes: [{ id: "write", approach, priority: "high" }] },
  })
  await expectComposerText(f.editor, draft)
  expect(f.chats).toHaveLength(1)
  expect(f.observation.pageErrors).toEqual([])
})

test("task requests recheck the server version before submitting a stale edit", async ({ page }) => {
  const f = await prepare(page)
  await f.editWrite.click()
  await f.dialog.locator("textarea").fill(approach)
  await expect(f.submit).toBeEnabled()
  f.advance()
  const refreshed = page.waitForResponse(response => response.url().endsWith("/api/v1/task/" + sessionId))
  await f.submit.click()
  expect((await refreshed).ok()).toBe(true)
  await expect(f.dialog.getByRole("alert").or(f.rows.filter({ hasText: "Plot revised data" })).first()).toBeVisible()
  await expectComposerText(f.editor, draft)
  expect(f.chats).toEqual([])
  expect(f.observation.pageErrors).toEqual([])
})

test("task requests retry only the selected blocked leaf in a new Agent turn", async ({ page }) => {
  const f = await prepare(page)
  await f.rows.locator("[data-task-retry]").click()
  await expect(f.dialog).toContainText("Check results")
  await expect(f.dialog.locator("textarea")).toHaveCount(0)
  expect(f.chats).toEqual([])
  await f.submit.click()
  await expect.poll(() => f.chats).toHaveLength(1)
  await expect(f.dialog).toHaveCount(0)
  expect(f.chats[0].session_id).toBe(sessionId)
  expect(JSON.parse(f.chats[0].message.trimEnd().split("\n").at(-1)!)).toEqual({
    retry: { id: "retry", expected_version: 4 },
  })
  await expectComposerText(f.editor, draft)
  expect(f.observation.pageErrors).toEqual([])
})
