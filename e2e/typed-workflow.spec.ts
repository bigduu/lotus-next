import { expect, test } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"
import { expectComposerText } from "./support/composer.js"
import { chooseWorkflow } from "./support/workflowPicker.js"

const sessionId = "all-surface-session"
const otherSessionId = "workflow-other-session"
const primaryTitle = "All-surface acceptance"
const otherTitle = "Other workflow session"
const definition = {
  id: "inspect-files", name: "Inspect files", description: "Read the project files",
  kind: "orchestration", source: "user", revision: 7, status: "valid", winner: true,
  invocation_policy: { explicit: true }, argument_schema: { type: "object" },
}
const legacy = {
  ...definition, id: "legacy", name: "Legacy instructions",
  kind: "instruction", description: "Old Markdown workflow",
}
const at = "2026-09-26T00:00:00.000Z"
const run = {
  run_id: "inspect-run", session_id: sessionId, workflow_id: definition.id, workflow_revision: definition.revision,
  status: "succeeded", can_cancel: false, last_sequence: 1,
  plan: { type: "step", step: "read" },
  steps: { read: { id: "read", status: "succeeded", attempts: 1 } },
  budget: { max_steps: 2, max_retries: 0, max_agents: 0, wall_time_ms: 1000 },
  usage: { steps: 1, retries: 0, agents: 0, tokens: 0, cost_micros: null },
  child_agent_count: 0, created_at: at, updated_at: at,
}

test("chat offers executable Workflow Runs while preserving the user's draft", async ({ page }, testInfo) => {
  await page.addInitScript((id) => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_next_last_session", id)
    localStorage.setItem("lotus_ui_locale_v1", "zh-CN")
  }, sessionId)
  const observation = await installArtifactRuntime(page, standaloneScenario)
  const catalogQueries: URLSearchParams[] = []
  const legacyRequests: string[] = []
  const chatWrites: string[] = []
  const starts: unknown[] = []
  if (testInfo.project.name === "desktop-chromium") {
    const primary = {
      id: sessionId, title: primaryTitle, root_session_id: sessionId, kind: "root",
      model: "fixture-model", model_ref: { provider: "fixture-provider", model: "fixture-model" },
      created_at: at, updated_at: at, last_activity_at: at, message_count: 0,
      is_running: false, last_run_status: "completed", permission_mode: "default",
    }
    const other = { ...primary, id: otherSessionId, root_session_id: otherSessionId, title: otherTitle }
    await page.route("**/api/v1/sessions?*", (route) => route.fulfill({
      json: { sessions: [primary, other], total: 2, limit: 200, offset: 0 },
    }))
    await page.route("**/api/v1/sessions/" + otherSessionId, (route) => route.fulfill({ json: { session: other } }))
    await page.route("**/api/v1/history/" + otherSessionId, (route) => route.fulfill({ json: { session_id: otherSessionId, messages: [] } }))
    await page.route("**/api/v1/respond/" + otherSessionId + "/pending", (route) => route.fulfill({ json: { has_pending_question: false } }))
    await page.route("**/api/v1/task/" + otherSessionId, (route) => route.fulfill({ json: { session_id: otherSessionId, items: [] } }))
  }
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname
    if (/^\/api\/v1\/(?:commands|bamboo\/workflows)(?:\/|$)/.test(path)) legacyRequests.push(path)
    if (request.method() === "POST" && /^\/api\/v1\/(?:chat|sessions\/[^/]+\/(?:guidance|messages))(?:\/|$)/.test(path)) {
      chatWrites.push(path)
    }
  })
  await page.route("**/api/v1/bamboo/workflow-catalog?*", (route) => {
    const query = new URL(route.request().url()).searchParams
    catalogQueries.push(query)
    const visible = query.get("session_id") === otherSessionId
      ? { ...definition, id: "inspect-other", name: "Inspect other files" }
      : definition
    // Older Hosts can still return both kinds in the same response.
    return route.fulfill({ json: { revision: 100, entries: [legacy, visible] } })
  })
  await page.route("**/api/v1/sessions/*/workflow-runs", (route) => {
    const routeSession = new URL(route.request().url()).pathname.split("/").at(-2)
    if (route.request().method() === "POST") {
      expect(routeSession).toBe(sessionId)
      starts.push(route.request().postDataJSON())
      return route.fulfill({ status: 202, json: run })
    }
    return route.fulfill({ json: routeSession === sessionId && starts.length ? [run] : [] })
  })
  await page.route("**/api/v1/sessions/*/workflow-runs/inspect-run", (route) => route.fulfill({ json: run }))
  await page.route("**/api/v1/sessions/*/workflow-runs/inspect-run/events?*", (route) => route.fulfill({ json: [] }))

  await page.goto(standaloneScenario.entryUrl)
  await expect(page.locator('[data-variant="composer"][aria-label="会话权限"]')).toBeVisible()
  const composer = page.getByRole("textbox", { name: "消息", exact: true })
  await composer.fill("/legacy")
  await expectComposerText(composer, "/legacy")
  await expect(page.getByRole("option", { name: /^\/legacy(?:\s|$)/ })).toHaveCount(0)
  await composer.press("ControlOrMeta+a")
  await composer.press("Backspace")
  await expectComposerText(composer, "")
  await composer.fill("/workflow")
  await expectComposerText(composer, "/workflow")
  expect(catalogQueries).toHaveLength(0)
  const command = page.getByRole("option", { name: /^\/workflow(?:\s|$)/ })
  await command.click()
  const dialog = page.getByRole("dialog", { name: "编排运行" })
  await expect(dialog).toBeVisible()
  const choices = dialog.getByRole("button", { name: "选择编排", exact: true })
  await choices.click()
  await expect(dialog.getByRole("option", { name: /Inspect files/ })).toHaveCount(1)
  await expect(dialog.getByRole("option", { name: /Legacy instructions/ })).toHaveCount(0)
  expect(catalogQueries[0]?.get("orchestration_only")).toBe("true")
  expect(catalogQueries[0]?.get("session_id")).toBe(sessionId)
  await dialog.getByRole("option", { name: /Inspect files/ }).click()
  await dialog.getByRole("button", { name: "启动运行", exact: true }).click()
  await expect.poll(() => starts).toEqual([{ workflow_id: "inspect-files", revision: 7, args: {} }])
  await expect(dialog.getByText(run.run_id, { exact: true })).toBeVisible()
  await testInfo.attach("session-workflow-run", {
    body: await dialog.screenshot(),
    contentType: "image/png",
  })
  await page.keyboard.press("Escape")
  await expect(dialog).toHaveCount(0)
  const activity = page.locator(".conversation-work [data-result=workflow]")
  await expect(activity).toContainText("已完成")
  await expect(activity).toContainText("1 / 1")
  await expect(activity.locator(".activity-pulse")).toHaveCount(0)
  await expectComposerText(composer, "/workflow")
  await page.getByRole("button", { name: "发送消息", exact: true }).click()
  await expect(dialog.getByRole("button", { name: "关闭", exact: true })).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(dialog).toHaveCount(0)
  await expectComposerText(composer, "/workflow")
  if (testInfo.project.name === "desktop-chromium") {
    await page.getByRole("button", { name: otherTitle, exact: true }).click()
    await expectComposerText(composer, "")
    await expect(activity).toHaveCount(0)
    await composer.fill("/workflow")
    await command.click()
    await choices.click()
    await expect(dialog.getByRole("option", { name: /Inspect other files/ })).toHaveCount(1)
    await expect(dialog.getByRole("option", { name: /Inspect files/ })).toHaveCount(0)
    expect(catalogQueries.at(-1)?.get("session_id")).toBe(otherSessionId)
    await page.keyboard.press("Escape")
    await expect(choices).toBeFocused()
    await page.keyboard.press("Escape")
    await expect(dialog).toHaveCount(0)
    await page.getByRole("button", { name: primaryTitle, exact: true }).click()
    await expectComposerText(composer, "/workflow")
  }
  expect(chatWrites).toEqual([])
  expect(legacyRequests).toEqual([])
  expect(observation.pageErrors).toEqual([])
})

test("keeps unsent Workflow arguments with the selected definition and revision", async ({ page }) => {
  await page.addInitScript((id) => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_next_last_session", id)
    localStorage.setItem("lotus_ui_locale_v1", "zh-CN")
  }, sessionId)
  await installArtifactRuntime(page, standaloneScenario)
  const other = { ...definition, id: "summarize-files", name: "Summarize files" }
  const newer = { ...definition, revision: 8 }
  let catalog = { revision: 100, entries: [definition, other] }
  const starts: unknown[] = []
  const receipt = { ...run, workflow_revision: newer.revision }
  await page.route("**/api/v1/bamboo/workflow-catalog?*", (route) => route.fulfill({ json: catalog }))
  await page.route(`**/api/v1/sessions/${sessionId}/workflow-runs`, (route) => {
    if (route.request().method() === "POST") {
      starts.push(route.request().postDataJSON())
      return route.fulfill({ status: 202, json: receipt })
    }
    return route.fulfill({ json: starts.length ? [receipt] : [] })
  })
  await page.route(`**/api/v1/sessions/${sessionId}/workflow-runs/${receipt.run_id}`, (route) => route.fulfill({ json: receipt }))
  await page.route(`**/api/v1/sessions/${sessionId}/workflow-runs/${receipt.run_id}/events?*`, (route) => route.fulfill({ json: [] }))
  await page.goto(standaloneScenario.entryUrl)

  const dialog = page.getByRole("dialog", { name: "编排运行" })
  const choices = dialog.getByRole("button", { name: "选择编排", exact: true })
  const choose = (name: string, revision: number) => chooseWorkflow(dialog, name, `用户 · r${revision}`)
  const args = dialog.locator("textarea")
  const start = dialog.getByRole("button", { name: "启动运行", exact: true })
  const composer = page.getByRole("textbox", { name: "消息", exact: true })
  await composer.fill("/workflow")
  await expectComposerText(composer, "/workflow")
  await page.getByRole("option", { name: /^\/workflow(?:\s|$)/ }).click()
  await expect(choices).toBeEnabled()
  await choose(definition.name, 7)
  await args.fill('{"path":"first.md"}')
  await choose(other.name, 7)
  await expect(args).toHaveValue("{}")
  await args.fill('{"unfinished":')
  await expect(start).toBeDisabled()
  await choose(definition.name, 7)
  await expect(args).toHaveValue('{"path":"first.md"}')
  await choose(other.name, 7)
  await expect(args).toHaveValue('{"unfinished":')
  await expect(start).toBeDisabled()
  await choose(definition.name, 7)

  catalog = { revision: 101, entries: [newer, other] }
  await dialog.getByRole("button", { name: "刷新", exact: true }).click()
  await expect(choices).toBeEnabled()
  await expect(choices).toContainText("用户 · r7")
  await expect(args).toHaveValue('{"path":"first.md"}')
  await expect(start).toBeDisabled()
  await choose(definition.name, 8)
  await expect(args).toHaveValue("{}")
  await args.fill('{"path":"discard-on-close.md"}')
  await dialog.getByRole("button", { name: "关闭", exact: true }).click()
  await expect(dialog).toHaveCount(0)
  expect(starts).toEqual([])

  await expectComposerText(composer, "/workflow")
  await page.getByRole("button", { name: "发送消息", exact: true }).click()
  await expect(choices).toBeEnabled()
  await choose(definition.name, 8)
  await expect(args).toHaveValue("{}")
  await args.fill('{"path":"confirmed.md"}')
  await start.click()
  await expect(dialog.getByText(receipt.run_id, { exact: true })).toBeVisible()
  expect(starts).toEqual([{ workflow_id: "inspect-files", revision: 8, args: { path: "confirmed.md" } }])
})

test("conversation tracks only the selected workflow and returns to that run", async ({ page }) => {
  await page.addInitScript(id => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_next_last_session", id)
    localStorage.setItem("lotus_ui_locale_v1", "zh-CN")
  }, sessionId)
  const observation = await installArtifactRuntime(page, standaloneScenario)
  const prefix = "**/api/v1/sessions/" + sessionId + "/workflow-runs"
  const other = { ...run, run_id: "other-run", workflow_id: "different-workflow" }
  const selected = { ...run, status: "running", steps: { read: { id: "read", status: "running", attempts: 1 } } }
  let lists = 0
  let reads = 0
  let missing = false
  await page.route("**/api/v1/bamboo/workflow-catalog?*", route => route.fulfill({ json: { revision: 100, entries: [definition] } }))
  await page.route(prefix, route => {
    expect(route.request().method()).toBe("GET")
    lists++
    return route.fulfill({ json: missing ? [other] : [other, selected] })
  })
  await page.route(prefix + "/other-run", route => route.fulfill({ json: other }))
  await page.route(prefix + "/" + selected.run_id, route => {
    reads++
    return route.fulfill({ json: selected })
  })
  await page.route(prefix + "/*/events?*", route => route.fulfill({ json: [] }))
  await page.goto(standaloneScenario.entryUrl)
  const composer = page.getByRole("textbox", { name: "消息", exact: true })
  const card = page.locator(".conversation-work [data-result=workflow]")
  await composer.fill("/workflow")
  await expect(card).toHaveCount(0)
  expect(lists).toBe(0)
  await page.getByRole("option", { name: /^\/workflow/ }).click()
  const dialog = page.getByRole("dialog", { name: "编排运行" })
  await dialog.getByRole("button", { name: /inspect-files/ }).click()
  await expect(dialog.getByText(selected.run_id, { exact: true })).toBeVisible()
  await expect.poll(() => reads).toBeGreaterThan(0)
  await page.keyboard.press("Escape")
  await expect(card).toContainText("运行中")
  await expect(card).toContainText("0 / 1")
  await expect(card.locator(".activity-pulse")).toHaveCount(1)
  const previous = lists
  selected.status = "succeeded"
  selected.steps.read.status = "succeeded"
  selected.last_sequence++
  await expect(card).toContainText("已完成", { timeout: 10_000 })
  await expect(card).toContainText("1 / 1")
  await expect(card.locator(".activity-pulse")).toHaveCount(0)
  expect(lists).toBe(previous)
  await card.press("Enter")
  await expect(dialog.getByText(selected.run_id, { exact: true })).toBeVisible()
  await expect(dialog.getByText(other.run_id, { exact: true })).toHaveCount(0)
  await page.keyboard.press("Escape")
  await expectComposerText(composer, "/workflow")
  missing = true
  await card.click()
  await expect(dialog.getByText("此会话或运行不可用，请刷新列表。")).toBeVisible()
  await expect(dialog.getByText(other.run_id, { exact: true })).toHaveCount(0)
  await page.keyboard.press("Escape")
  await expect(card).toHaveCount(0)
  expect(observation.pageErrors).toEqual([])
})
