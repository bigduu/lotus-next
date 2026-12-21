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
  const previews: unknown[] = []
  const decisions: unknown[] = []
  const endpoint = "**/api/v1/sessions/" + sessionId + "/task-requests"
  let operation = ""
  let retryStarted = false
  await page.route("**/api/v1/respond/" + sessionId + "/pending", route => route.fulfill({ json: retryStarted ? {
    has_pending_question: true, interaction_kind: "permission", question: "Confirm the downstream command",
    tool_call_id: "command", options: [], allow_custom: false,
    permission_request: {
      session_id: sessionId, request_id: "command", request_generation: "command-1", policy_revision: 7,
      tool_name: "Bash", permission_type: "execute_command", resource: "echo verify",
      operation_summary: "Run a check", allowed_decisions: ["allow_once", "deny_once"],
    },
  } : { has_pending_question: false } }))
  await page.route(endpoint, route => {
    const request = route.request().postDataJSON()
    previews.push(request)
    operation = request.retry ? "retry" : "replan"
    return route.fulfill({ json: {
      request_id: "review", request_generation: "generation-1", session_id: sessionId, session_birth: request.session_birth,
      task_id: request.retry ? "retry" : "write", operation, expected_version: version, policy_revision: 7,
      allowed_decisions: ["allow_once", "deny_once"], expires_at: new Date(Date.now() + 60000).toISOString(),
      operation_summary: "Server review " + operation,
    } })
  })
  await page.route(endpoint + "/decision", route => {
    const decision = route.request().postDataJSON()
    decisions.push(decision)
    const status = decision.decision === "deny_once" ? "denied" : operation === "retry" ? "started" : "applied"
    if (status === "applied") version++
    if (status === "started") retryStarted = true
    return route.fulfill({ json: { request_id: "review", session_id: sessionId, operation, decision: decision.decision, status } })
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
  const card = dialog.locator("[data-approval-presentation]")
  const allow = card.getByRole("button", { name: /^(Allow once|仅本次允许)$/ })
  const deny = card.getByRole("button", { name: /^(Deny once|仅本次拒绝)$/ })
  return { observation, rows, editor, chats, dialog, edit, editWrite, submit, previews, decisions, card, allow, deny, advance: () => { version++ } }
}

test("task requests scope actions to eligible rows and send one versioned edit without consuming the draft", async ({ page }) => {
  const f = await prepare(page)
  await expect(f.rows.first()).toHaveCSS("border-top-width", "0px")
  await expect(f.rows.nth(1)).toHaveCSS("border-top-width", "1px")
  const task = f.rows.nth(1)
  await task.locator("summary").click()
  const inset = await task.evaluate(row => {
    const text = document.createRange()
    text.selectNodeContents(row.querySelector(".task-view-note")!)
    return text.getBoundingClientRect().left - row.querySelector(".task-view-line")!.getBoundingClientRect().left
  })
  expect(Math.abs(inset)).toBeLessThanOrEqual(1)
  await task.locator("summary").click()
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
  await expect(f.card).toContainText("Server review replan")
  await expect(f.card.getByRole("button")).toHaveCount(2)
  expect(f.previews).toEqual([{
    session_birth: "2026-09-03T00:00:00.000Z",
    replan: { expected_version: 4, reason: expect.stringMatching(/\S/), changes: [{ id: "write", approach, priority: "high" }] },
  }])
  expect(f.decisions).toEqual([])
  await f.allow.click()
  await expect(f.dialog).toHaveCount(0)
  await expect(f.rows.filter({ hasText: "Plot revised data" })).toBeVisible()
  expect(f.decisions).toEqual([{ request_id: "review", request_generation: "generation-1",
    expected_policy_revision: 7, decision: "allow_once" }])
  await expectComposerText(f.editor, draft)
  expect(f.chats).toEqual([])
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
  expect(f.previews).toEqual([])
  expect(f.chats).toEqual([])
  expect(f.observation.pageErrors).toEqual([])
})

test("task requests keep a retry inactive after dismissing or denying the server approval", async ({ page }) => {
  const f = await prepare(page)
  await f.rows.locator("[data-task-retry]").click()
  await expect(f.dialog).toContainText("Check results")
  await expect(f.dialog.locator("textarea")).toHaveCount(0)
  expect(f.chats).toEqual([])
  await f.submit.click()
  await expect(f.card).toContainText("Server review retry")
  expect(f.previews).toEqual([{ session_birth: "2026-09-03T00:00:00.000Z", retry: { id: "retry", expected_version: 4 } }])
  await page.keyboard.press("Escape")
  await expect(f.dialog).toHaveCount(0)
  expect(f.decisions).toEqual([])
  await f.rows.locator("[data-task-retry]").click()
  await f.submit.click()
  await f.deny.click()
  await expect(f.dialog).toHaveCount(0)
  expect(f.decisions).toEqual([{ request_id: "review", request_generation: "generation-1",
    expected_policy_revision: 7, decision: "deny_once" }])
  await expectComposerText(f.editor, draft)
  expect(f.chats).toEqual([])
  expect(f.observation.pageErrors).toEqual([])
})

test("a task retry leaves the next tool approval pending in the same conversation", async ({ page }) => {
  const f = await prepare(page)
  await f.rows.locator("[data-task-retry]").click()
  await f.submit.click()
  await f.allow.click()
  await expect(f.dialog).toHaveCount(0)
  await expect(page.locator(".task-view [data-task-review]")).toBeVisible()
  await expect(page.locator("[data-message-list-content] [data-approval-presentation]")).toContainText("echo verify")
  await expectComposerText(f.editor, draft)
  expect(f.decisions).toHaveLength(1)
  expect(f.chats).toEqual([])
  expect(f.observation.httpRequests.filter(r => r.url.endsWith("/permission-decisions"))).toEqual([])
  expect(f.observation.pageErrors).toEqual([])
})

test("a rejected task decision needs a fresh review and cannot fall back to chat", async ({ page }) => {
  const f = await prepare(page)
  let attempts = 0
  await page.route("**/task-requests/decision", route => {
    attempts++
    return route.fulfill({ status: 409, json: { error: "Task approval expired" } })
  })
  await f.rows.locator("[data-task-retry]").click()
  await f.submit.click()
  await f.allow.click()
  await expect(f.dialog.getByRole("alert")).toBeVisible()
  await expect(f.allow).toBeDisabled()
  await expect(f.deny).toBeDisabled()
  expect(attempts).toBe(1)
  expect(f.chats).toEqual([])
  await expectComposerText(f.editor, draft)
  expect(f.observation.pageErrors).toEqual([])
})
