import { expect, test, type Page } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "../support/artifactRuntime.js"
import { expectComposerText } from "../support/composer.js"

const id = "all-surface-session"
const other = "another-session"
const branched = "forked-session"
const input = "main-question"
const answer = "main-answer"
const time = "2026-09-03T00:00:00.000Z"
const raw = "**保留 Markdown**\n\n另一行"
const summary = (sessionId: string, title: string) => ({
  id: sessionId, title, kind: "root", title_version: 1, created_at: time, updated_at: time, last_activity_at: time,
  model: "fixture-model", model_ref: { provider: "fixture-provider", model: "fixture-model" },
  permission_mode: "default", root_orchestration_only: false, thinking_mode: "standard", root_mode_birth_token: "a".repeat(64),
  root_mode_transition_epoch: 1, session_version: 2, is_running: false, last_run_status: "completed",
  execution_compatibility: { status: "compatible", session_version: 2, current_session_version: 2, execution_allowed: true, history_readable: true, conflicts: [] },
})
const original = summary(id, "Main conversation")
const nextSession = summary(other, "Another conversation")
const forkSession = summary(branched, "Forked conversation")
async function prepare(page: Page, baseURL: string, modelChoice = false) {
  const origin = new URL(baseURL).origin
  const entryUrl = origin + "/"
  const requests: Array<{ path: string; body?: unknown }> = []
  const sessions = [original, nextSession]
  const messages = [
    { id: input, role: "user", content: "原始问题", created_at: time },
    { id: answer, role: "assistant", content: raw, phase: "final_answer", created_at: time },
  ]
  await page.addInitScript((id) => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_next_last_session", id)
  }, id)
  const observation = await installArtifactRuntime(page, { ...standaloneScenario, origin, entryUrl }, messages, {
    serveStaticFromLocalServer: true, sessionFeatures: ["session_side_chat"],
    ...(modelChoice ? { providerInstancesResponse: {
      instances: [{ id: "fixture-provider", type: "openai", label: "Fixture provider", enabled: true,
        config: { model: "fixture-model", runtime_models: ["fixture-model", "alternate-model"] } }],
      default_provider_instance_id: "fixture-provider", defaults: { chat: original.model_ref },
      features: { provider_model_ref: true },
    } } : {}),
  })
  await page.route("**/api/v1/sessions?*", (route) => route.fulfill({ json: { sessions, total: sessions.length, limit: 200, offset: 0,
    features: ["session_side_chat"] } }))
  await page.route(new RegExp("/api/v1/sessions/(" + [id, other, branched].join("|") + ")$"), (route) => {
    const requested = new URL(route.request().url()).pathname.split("/").at(-1)
    return route.fulfill({ json: { session: sessions.find((session) => session.id === requested) }, headers: { ETag: '"1"' } })
  })
  await page.route("**/api/v1/history/*", (route) => {
    const requested = new URL(route.request().url()).pathname.split("/").at(-1)
    return route.fulfill({ json: { session_id: requested, messages: requested === id ? messages : [] } })
  })
  await page.route("**/api/v1/chat", (route) => {
    expect(route.request().postDataJSON()).toMatchObject({action: "resume", session_id: id})
    requests.push({ path: "execute" })
    return route.fulfill({ json: { session_id: id, status: "started", run_id: "solid-message-actions-run" } })
  })
  await page.goto(entryUrl)
  await expect(page.getByRole("heading", { name: original.title, exact: true })).toBeVisible()
  await expect(page.locator(`[data-message-row="${answer}"]`)).toContainText("保留 Markdown")
  return { requests, sessions, messages, observation }
}

const actions = (page: Page, id: string) => page.locator(`[data-message-actions="${id}"]`)
const openMenu = async (page: Page, id: string) => {
  await actions(page, id).getByRole("button", { name: "更多消息操作", exact: true }).click()
  return page.getByRole("menu")
}

test("copies the exact Markdown and keeps the Side Chat option in the same menu", async ({ page, baseURL, context, isMobile }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"])
  const fixture = await prepare(page, baseURL!)
  if (isMobile) await (await openMenu(page, answer)).getByRole("menuitem", { name: "复制", exact: true }).click()
  else await actions(page, answer).getByRole("button", { name: "复制", exact: true }).click()
  await expect(page.getByRole("menu")).not.toBeVisible()
  await expect(actions(page, answer)).toHaveAttribute("data-copy-state", "copied")
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(raw)
  await expect((await openMenu(page, answer)).getByRole("menuitem", { name: "在侧聊中提问" })).toBeVisible()
  expect(fixture.requests).toEqual([])
  expect(fixture.observation.pageErrors).toEqual([])
})

test("restores row focus after cancelling an edit, then patches, restores and executes in that order", async ({ page, baseURL, isMobile }) => {
  const fixture = await prepare(page, baseURL!)
  await page.route(`**/api/v1/sessions/${id}/messages/${input}`, async (route) => {
    fixture.requests.push({ path: "patch", body: route.request().postDataJSON() })
    fixture.messages[0].content = "已编辑的问题"
    return route.fulfill({ status: 204 })
  })
  await page.route(`**/api/v1/sessions/${id}/restore`, (route) => {
    fixture.requests.push({ path: "restore", body: route.request().postDataJSON() })
    return route.fulfill({ json: { session_id: id, target_message_id: input, success: true } })
  })
  await (await openMenu(page, input)).getByRole("menuitem", { name: "编辑并重发" }).click()
  const editor = page.getByRole("textbox", { name: "编辑并重发" })
  await expect(editor).toHaveValue("原始问题")
  await expect(editor).toBeFocused()
  await editor.press("Escape")
  await expect(actions(page, input).getByRole("button", { name: "更多消息操作" })).toBeFocused()
  await (await openMenu(page, input)).getByRole("menuitem", { name: "编辑并重发" }).click()
  await editor.fill("已编辑的问题")
  if (isMobile) await page.getByRole("button", { name: "保存并重发" }).click()
  else await editor.press("Control+Enter")
  await expect.poll(() => fixture.requests.map((request) => request.path)).toEqual(["patch", "restore", "execute"])
  expect(fixture.requests[0].body).toEqual({ content: "已编辑的问题" })
  expect(fixture.requests[1].body).toEqual({ target_message_id: input, restore_files: false })
  expect(fixture.observation.pageErrors).toEqual([])
})

test("preserves a refused edit without restoring or running", async ({ page, baseURL }) => {
  const fixture = await prepare(page, baseURL!)
  await page.route(`**/api/v1/sessions/${id}/messages/${input}`, (route) => {
    fixture.requests.push({ path: "patch" })
    return route.fulfill({ status: 400, json: { error: { code: "invalid_message", message: "Refused" } } })
  })
  await page.route(`**/api/v1/sessions/${id}/restore`, (route) => {
    fixture.requests.push({ path: "restore" })
    return route.fulfill({ json: { session_id: id, target_message_id: input, success: true } })
  })
  await (await openMenu(page, input)).getByRole("menuitem", { name: "编辑并重发" }).click()
  const editor = page.getByRole("textbox", { name: "编辑并重发" })
  await editor.fill("保留我的修改")
  await page.getByRole("button", { name: "保存并重发" }).click()
  await expect(page.getByRole("alert").filter({ hasText: "操作失败" })).toBeVisible()
  await expect(editor).toHaveValue("保留我的修改")
  expect(fixture.requests.map((request) => request.path)).toEqual(["patch"])
})

test("regenerates only the latest reply after a truncate receipt for the exact session", async ({ page, baseURL }) => {
  const fixture = await prepare(page, baseURL!)
  let acknowledgedSession = other
  await page.route(`**/api/v1/sessions/${id}/messages/truncate`, (route) => {
    fixture.requests.push({ path: "truncate", body: route.request().postDataJSON() })
    return route.fulfill({ json: { session_id: acknowledgedSession, success: true } })
  })
  await expect((await openMenu(page, input)).getByRole("menuitem", { name: "重新生成" })).toHaveCount(0)
  await page.keyboard.press("Escape")
  await (await openMenu(page, answer)).getByRole("menuitem", { name: "重新生成" }).click()
  await expect(page.getByRole("alert").filter({ hasText: "操作失败" })).toBeVisible()
  expect(fixture.requests).toEqual([{ path: "truncate", body: { mode: "after_last_user" } }])

  acknowledgedSession = id
  await (await openMenu(page, answer)).getByRole("menuitem", { name: "重新生成" }).click()
  await expect.poll(() => fixture.requests).toEqual([
    { path: "truncate", body: { mode: "after_last_user" } },
    { path: "truncate", body: { mode: "after_last_user" } },
    { path: "execute" },
  ])
  expect(fixture.observation.pageErrors).toEqual([])
})

test("reviews feedback on an earlier answer and retains both answers after the explicit retry", async ({ page, baseURL, isMobile }, testInfo) => {
  const fixture = await prepare(page, baseURL!)
  const alternative = "已按所选回答给出另一版"
  const alternativeId = "feedback-alternative-answer"
  const requestId = "feedback-retry-request"
  fixture.messages.push(
    { id: "next-question", role: "user", content: "另一个问题", created_at: "2026-09-03T00:00:01Z" },
    { id: "next-answer", role: "assistant", content: "与重试无关的回答", phase: "final_answer", created_at: "2026-09-03T00:00:02Z" },
  )
  await page.route("**/api/v1/chat", async (route) => {
    const body = route.request().postDataJSON()
    fixture.requests.push({ path: "chat", body })
    fixture.messages.push(
      { id: requestId, role: "user", content: body.message, created_at: "2026-09-03T00:00:03Z" },
      { id: alternativeId, role: "assistant", content: alternative, phase: "final_answer", created_at: "2026-09-03T00:00:04Z" },
    )
    await route.fulfill({ json: { session_id: id, status: "completed", message_id: requestId, run_id: "feedback-retry-run" } })
  })
  await page.reload()
  const editor = page.locator("#lotus-message-input")
  await editor.fill("保留普通草稿")
  await (await openMenu(page, answer)).getByRole("menuitem", { name: "反馈并重试" }).click()
  const dialog = page.getByRole("dialog", { name: "重试这条回答" })
  await expect(dialog.getByRole("blockquote")).toContainText("保留 Markdown")
  await expect(dialog).not.toContainText("与重试无关的回答")
  const improvement = dialog.getByRole("button", { name: "需改进", exact: true })
  await improvement.click()
  await expect(improvement).toHaveAttribute("aria-pressed", "true")
  await dialog.getByRole("textbox", { name: "补充说明（可选）" }).fill("请用两句简短的话。")
  expect(fixture.requests).toEqual([])
  await testInfo.attach("answer-feedback-review", { body: await page.screenshot(), contentType: "image/png" })
  const confirm = dialog.getByRole("button", { name: "重试回答", exact: true })
  if (isMobile) await confirm.click()
  else {
    await confirm.focus()
    await confirm.press("Enter")
  }
  await expect(dialog).toBeHidden()
  await expect(editor).toBeFocused()
  await expect(page.locator(`[data-message-row="${alternativeId}"]`)).toContainText(alternative)
  await expect(page.locator(`[data-message-row="${answer}"]`)).toContainText("保留 Markdown")
  await expect(editor).toContainText("保留普通草稿")
  expect(fixture.requests).toEqual([{ path: "chat", body: expect.objectContaining({
    session_id: id, message: expect.stringContaining(`原回答 ID ${answer}`),
  }) }])
  const request = fixture.requests[0].body as { message: string }
  expect(request.message).toContain("这条回答需要改进。")
  expect(request.message).toContain("请用两句简短的话。")
  expect(request.message).not.toContain("与重试无关的回答")

  await page.reload()
  await expect(page.locator(`[data-message-row="${alternativeId}"]`)).toContainText(alternative)
  await expect(page.locator(`[data-message-row="${answer}"]`)).toContainText("保留 Markdown")
  expect(fixture.observation.pageErrors).toEqual([])
})

test("cancels without a write and retries an unconfirmed unrated request with the same identity", async ({ page, baseURL, isMobile }) => {
  const fixture = await prepare(page, baseURL!)
  const ids: Array<string | undefined> = []
  let admit = false
  await page.route("**/api/v1/chat", async (route) => {
    const body = route.request().postDataJSON()
    ids.push(route.request().headers()["idempotency-key"])
    fixture.requests.push({ path: "chat", body })
    if (!admit) return route.fulfill({ status: 503, json: { message: "Unavailable for this request" } })
    return route.fulfill({ json: { session_id: id, status: "completed", message_id: "unrated-retry", run_id: "unrated-retry-run" } })
  })
  const open = async () => (await openMenu(page, answer)).getByRole("menuitem", { name: "反馈并重试" }).click()
  const dialog = page.getByRole("dialog", { name: "重试这条回答" })
  const note = dialog.getByRole("textbox", { name: "补充说明（可选）" })
  await open()
  await dialog.getByRole("button", { name: "有帮助", exact: true }).click()
  await note.fill("丢弃这条说明")
  if (isMobile) await dialog.getByRole("button", { name: "取消", exact: true }).click()
  else await note.press("Escape")
  await expect(dialog).toBeHidden()
  await expect(actions(page, answer).getByRole("button", { name: "更多消息操作" })).toBeFocused()
  expect(fixture.requests).toEqual([])

  await open()
  await expect(dialog.getByRole("button", { pressed: true })).toHaveCount(0)
  await expect(note).toHaveValue("")
  await note.fill("从另一个角度回答。")
  const retry = dialog.getByRole("button", { name: "重试回答", exact: true })
  await retry.click()
  await expect(dialog.getByRole("alert")).toContainText("暂未收到服务器确认")
  await expect(note).toHaveValue("从另一个角度回答。")
  await expect(note).toHaveJSProperty("readOnly", true)
  await expect(page.locator(`[data-message-row="${answer}"]`)).toContainText("保留 Markdown")
  expect(fixture.requests).toHaveLength(1)
  const first = fixture.requests[0].body as { session_id: string; message: string }
  expect(first.session_id).toBe(id)
  expect(first.message).toContain("从另一个角度回答。")
  expect(first.message).not.toContain("丢弃这条说明")
  expect(first.message).not.toContain("有用的部分")
  expect(first.message).not.toContain("需要改进")
  expect(ids[0]).toBeTruthy()

  admit = true
  await retry.click()
  await expect(dialog).toBeHidden()
  expect(fixture.requests).toEqual([fixture.requests[0], fixture.requests[0]])
  expect(ids).toEqual([ids[0], ids[0]])
  expect(fixture.observation.pageErrors).toEqual([])
})

test("waits for the new model to be saved before admitting an answer retry", async ({ page, baseURL }) => {
  const fixture = await prepare(page, baseURL!, true)
  let acknowledge!: () => void
  const pendingModel = new Promise<void>((resolve) => { acknowledge = resolve })
  await page.route(`**/api/v1/sessions/${id}`, async (route) => {
    if (route.request().method() !== "PATCH") return route.fallback()
    const body = route.request().postDataJSON()
    fixture.requests.push({ path: "model", body })
    await pendingModel
    fixture.sessions[0] = { ...fixture.sessions[0], model: body.model, model_ref: body.model_ref }
    return route.fulfill({ status: 204 })
  })
  await page.route("**/api/v1/chat", async (route) => {
    fixture.requests.push({ path: "chat", body: route.request().postDataJSON() })
    return route.fulfill({ json: { session_id: id, status: "completed", message_id: "new-model-retry", run_id: "new-model-retry-run" } })
  })
  try {
    await page.getByTestId("model-effort-picker").click()
    await page.getByTestId("model-picker-model").click()
    await page.getByRole("button", { name: "alternate-model", exact: true }).click()
    await expect.poll(() => fixture.requests.map((request) => request.path)).toEqual(["model"])
    await expect((await openMenu(page, answer)).getByRole("menuitem", { name: "反馈并重试" })).toBeDisabled()
    expect(fixture.requests).toHaveLength(1)
  } finally {
    acknowledge()
  }
  await page.getByRole("menuitem", { name: "反馈并重试" }).click()
  await page.getByRole("dialog", { name: "重试这条回答" }).getByRole("button", { name: "重试回答", exact: true }).click()
  await expect.poll(() => fixture.requests).toEqual([
    { path: "model", body: expect.objectContaining({ model_ref: { provider: "fixture-provider", model: "alternate-model" } }) },
    { path: "chat", body: expect.objectContaining({ session_id: id, model_ref: { provider: "fixture-provider", model: "alternate-model" } }) },
  ])
})

test("keeps the earlier attempt unconfirmed when its request settings change", async ({ page, baseURL }) => {
  const fixture = await prepare(page, baseURL!)
  await page.route("**/api/v1/chat", (route) => {
    fixture.requests.push({ path: "chat", body: route.request().postDataJSON() })
    return route.abort("failed")
  })
  await (await openMenu(page, answer)).getByRole("menuitem", { name: "反馈并重试" }).click()
  const dialog = page.getByRole("dialog", { name: "重试这条回答" })
  const retry = dialog.getByRole("button", { name: "重试回答", exact: true })
  await retry.click()
  await expect(dialog.getByRole("alert")).toContainText("暂未收到服务器确认")
  expect(fixture.requests).toHaveLength(1)
  await page.evaluate(() => localStorage.setItem("bamboo_system_prompt_enhancement", "Use short sentences."))
  await retry.click()
  await expect(dialog.getByRole("alert")).toContainText("请先在会话中确认上一次提交的结果")
  expect(fixture.requests).toHaveLength(1)
  await expect(retry).toBeDisabled()
  await expect(page.locator(`[data-message-row="${answer}"]`)).toContainText("保留 Markdown")
})

const deleteMessageMenuItem = async (page: Page) =>
  (await openMenu(page, answer)).getByRole("menuitem", { name: "删除", exact: true })
const messageDeleteDialog = (page: Page) => page.getByRole("dialog", { name: "删除这条消息？" })
const deletePath = `/api/v1/sessions/${id}/messages/${answer}`

test("cancels message deletion by button, Escape, and repeated activation without a request", async ({ page, baseURL }, testInfo) => {
  const fixture = await prepare(page, baseURL!)
  await page.route(`**/api/v1/sessions/${id}/messages/*`, (route) => {
    fixture.requests.push({ path: route.request().method() })
    return route.fulfill({ status: 204 })
  })
  const trigger = actions(page, answer).getByRole("button", { name: "更多消息操作" })
  const dialog = messageDeleteDialog(page)
  const cancel = dialog.getByRole("button", { name: "取消", exact: true })
  await (await deleteMessageMenuItem(page)).click()
  await expect(dialog).toContainText("只会永久删除所选的这条消息。")
  await expect(dialog.getByRole("blockquote")).toContainText("保留 Markdown")
  await expect(cancel).toBeFocused()
  expect(fixture.requests).toEqual([])
  await testInfo.attach("message-deletion-confirmation", { body: await page.screenshot({ animations: "disabled" }), contentType: "image/png" })
  await cancel.click()
  await expect(trigger).toBeFocused()

  await (await deleteMessageMenuItem(page)).click()
  await expect(cancel).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(dialog).toBeHidden()
  await expect(trigger).toBeFocused()

  const item = await deleteMessageMenuItem(page)
  await item.press("Enter")
  await expect(cancel).toBeFocused()
  await page.keyboard.press("Enter")
  await expect(dialog).toBeHidden()
  await expect(trigger).toBeFocused()
  await expect(page.locator(`[data-message-row="${answer}"]`)).toContainText("保留 Markdown")
  expect(fixture.requests).toEqual([])
  expect(fixture.observation.pageErrors).toEqual([])
})

test("confirms one DELETE for the selected message and focuses the surviving transcript", async ({ page, baseURL }) => {
  const fixture = await prepare(page, baseURL!)
  let finish!: () => void
  const pending = new Promise<void>((resolve) => { finish = resolve })
  await page.route(`**/api/v1/sessions/${id}/messages/*`, async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    fixture.requests.push({ path, body: request.method() })
    await pending
    fixture.messages.splice(1, 1)
    return route.fulfill({ status: 204 })
  })
  await (await deleteMessageMenuItem(page)).click()
  const dialog = messageDeleteDialog(page)
  try {
    expect(fixture.requests).toEqual([])
    await dialog.getByRole("button", { name: "删除消息", exact: true }).click()
    await expect(dialog.getByRole("button", { name: "正在删除…" })).toBeDisabled()
    await expect(dialog.getByRole("button", { name: "取消", exact: true })).toBeDisabled()
    await expect.poll(() => fixture.requests).toEqual([{ path: deletePath, body: "DELETE" }])
    await page.keyboard.press("Escape")
    await expect(dialog).toBeVisible()
  } finally {
    finish()
  }
  await expect(dialog).toBeHidden()
  await expect(page.locator(`[data-message-row="${answer}"]`)).toHaveCount(0)
  await expect(actions(page, input).getByRole("button", { name: "更多消息操作" })).toBeFocused()
  await page.reload()
  await expect(page.locator(`[data-message-row="${input}"]`)).toContainText("原始问题")
  await expect(page.locator(`[data-message-row="${answer}"]`)).toHaveCount(0)
  expect(fixture.requests).toEqual([{ path: deletePath, body: "DELETE" }])
  expect(fixture.observation.pageErrors).toEqual([])
})

test("keeps a refused message and retries only after a new confirmation", async ({ page, baseURL }) => {
  const fixture = await prepare(page, baseURL!)
  await page.route(`**${deletePath}`, (route) => {
    fixture.requests.push({ path: route.request().method() })
    return route.fulfill({ status: 503, headers: { "Retry-After": "0" },
      json: { error: { code: "service_unavailable", message: "Refused" } } })
  })
  await (await deleteMessageMenuItem(page)).click()
  const dialog = messageDeleteDialog(page)
  await dialog.getByRole("button", { name: "删除消息", exact: true }).click()
  const failure = dialog.getByRole("alert")
  const cancel = dialog.getByRole("button", { name: "取消", exact: true })
  await expect(failure).toHaveText("未能删除这条消息。请重试或取消。")
  await expect(cancel).toBeFocused()
  expect(fixture.requests).toEqual([{ path: "DELETE" }])
  await expect(page.locator(`[data-message-row="${answer}"]`)).toContainText("保留 Markdown")
  await dialog.getByRole("button", { name: "重试删除", exact: true }).click()
  await expect.poll(() => fixture.requests).toHaveLength(2)
  await expect(failure).toHaveText("未能删除这条消息。请重试或取消。")
  await expect(cancel).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(dialog).toBeHidden()
  await expect(actions(page, answer).getByRole("button", { name: "更多消息操作" })).toBeFocused()
  await expect(page.locator(`[data-message-row="${answer}"]`)).toContainText("保留 Markdown")
  expect(fixture.requests).toEqual([{ path: "DELETE" }, { path: "DELETE" }])
  expect(fixture.observation.pageErrors).toEqual([])
})

test("late fork acknowledgement keeps the newly selected current session", async ({ page, baseURL, isMobile }) => {
  const fixture = await prepare(page, baseURL!)
  let resolveFork!: () => void
  const waiting = new Promise<void>((resolve) => { resolveFork = resolve })
  await page.route(`**/api/v1/sessions/${id}/fork`, async (route) => {
    fixture.requests.push({ path: "fork", body: route.request().postDataJSON() })
    await waiting
    fixture.sessions.push(forkSession)
    return route.fulfill({ json: { session: { id: branched } } })
  })
  if (isMobile) await (await openMenu(page, answer)).getByRole("menuitem", { name: "从这里分叉", exact: true }).click()
  else await actions(page, answer).getByRole("button", { name: "从这里分叉", exact: true }).click()
  await expect.poll(() => fixture.requests).toEqual([{ path: "fork", body: { up_to_message_id: answer } }])
  const progress = page.getByRole("status").filter({ hasText: "分叉中…" })
  await expect(progress).toBeVisible()
  if (isMobile) await page.getByRole("button", { name: "菜单", exact: true }).click()
  await page.getByText(nextSession.title, { exact: true }).click()
  await expect(progress).toBeHidden()
  await expect(page.getByRole("heading", { name: nextSession.title, exact: true })).toBeVisible()
  const refreshed = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/v1/sessions" && response.ok())
  resolveFork()
  await refreshed
  if (!isMobile) await expect(page.getByText(forkSession.title, { exact: true })).toBeVisible()
  await expect(page.getByRole("heading", { name: nextSession.title, exact: true })).toBeVisible()
  expect(fixture.observation.pageErrors).toEqual([])
})

for (const failure of [
  { label: "missing route", status: 404, body: undefined, notice: "分叉失败:当前后端暂不支持会话分叉" },
  { label: "structured message refusal", status: 404, body: { error: { code: "session_fork_message_not_found", message: "The selected message no longer exists" } },
    notice: "操作失败", details: "所选消息已不在此会话中。" },
  { label: "unconfirmed destination", status: 201, body: { session: {} }, notice: "操作失败",
    details: "后端未确认新会话。请先查看会话列表，再决定是否重试。" },
  { label: "unconfirmed network request", status: undefined, body: undefined, notice: "操作失败",
    details: "后端未确认新会话。请先查看会话列表，再决定是否重试。" },
]) {
  test(`fork reports ${failure.label} and keeps the source selected`, async ({ page, baseURL, isMobile }) => {
    const fixture = await prepare(page, baseURL!)
    await page.route(`**/api/v1/sessions/${id}/fork`, (route) => {
      fixture.requests.push({ path: "fork", body: route.request().postDataJSON() })
      if (failure.status === undefined) return route.abort()
      return route.fulfill({ status: failure.status, ...(failure.body && { json: failure.body }) })
    })
    if (isMobile) await (await openMenu(page, answer)).getByRole("menuitem", { name: "从这里分叉", exact: true }).click()
    else await actions(page, answer).getByRole("button", { name: "从这里分叉", exact: true }).click()
    const alert = page.getByRole("alert").filter({ hasText: failure.notice })
    await expect(alert).toBeVisible()
    await expect(page.getByRole("button", { name: "重试打开", exact: true })).toHaveCount(0)
    if (failure.details) {
      await alert.locator("..").getByText("显示详情", { exact: true }).click()
      await expect(page.getByText(failure.details, { exact: true })).toBeVisible()
    }
    await expect(page.getByRole("heading", { name: original.title, exact: true })).toBeVisible()
    expect(fixture.requests).toEqual([{ path: "fork", body: { up_to_message_id: answer } }])
  })
}

for (const restoresDestination of [false, true]) {
  test(`fork keeps its acknowledgement when the session index fails, destination read succeeds=${restoresDestination}`, async ({ page, baseURL, isMobile }, testInfo) => {
    const fixture = await prepare(page, baseURL!)
    const composer = page.locator("#lotus-message-input")
    const draft = "Keep this unsent draft"
    const destinationReads: number[] = []
    const forkedText = "The recovered fork transcript"
    let destinationAvailable = restoresDestination
    await composer.fill(draft)
    await page.route("**/api/v1/sessions?*", (route) => route.fulfill({ status: 503 }))
    await page.route(`**/api/v1/sessions/${id}/fork`, (route) => {
      fixture.requests.push({ path: "fork", body: route.request().postDataJSON() })
      return route.fulfill({ status: 201, json: { session: { id: branched } } })
    })
    await page.route(`**/api/v1/sessions/${branched}`, (route) => {
      const status = destinationAvailable ? 200 : 404
      destinationReads.push(status)
      return destinationAvailable
        ? route.fulfill({ json: { session: forkSession }, headers: { ETag: '"1"' } })
        : route.fulfill({ status, json: { message: "Unavailable in this fixture" } })
    })
    await page.route(`**/api/v1/history/${branched}`, (route) => route.fulfill({ json: {
      session_id: branched, messages: [{ id: "forked-message", role: "user", content: forkedText, created_at: time }],
    } }))

    const waitForDestination = () => page.waitForResponse((response) =>
      response.request().method() === "GET" && new URL(response.url()).pathname === `/api/v1/sessions/${branched}`,
    )
    const destinationRead = waitForDestination()
    if (isMobile) await (await openMenu(page, answer)).getByRole("menuitem", { name: "从这里分叉", exact: true }).click()
    else await actions(page, answer).getByRole("button", { name: "从这里分叉", exact: true }).click()
    expect((await destinationRead).status()).toBe(restoresDestination ? 200 : 404)
    if (!restoresDestination) {
      const unavailable = page.getByRole("status").filter({ hasText: "分叉已创建，暂时无法打开新会话。" })
      const retry = page.getByRole("button", { name: "重试打开", exact: true })
      await expect(unavailable).toBeVisible()
      await expect(retry).toBeVisible()
      await expect(page.getByRole("heading", { name: original.title, exact: true })).toBeVisible()
      await expectComposerText(composer, draft)
      await expect.poll(async () => {
        const [noticeBounds, composerBounds] = await Promise.all([
          unavailable.locator("xpath=../..").boundingBox(),
          page.locator("[data-composer-region]").boundingBox(),
        ])
        return !!noticeBounds && !!composerBounds && noticeBounds.y + noticeBounds.height <= composerBounds.y
      }).toBe(true)
      await testInfo.attach("fork-open-recovery", {
        body: await page.screenshot({ animations: "disabled" }), contentType: "image/png",
      })

      const stillUnavailable = waitForDestination()
      await retry.click()
      expect((await stillUnavailable).status()).toBe(404)
      await expect(retry).toBeEnabled()
      await expect(unavailable).toBeVisible()
      await expect(page.getByRole("heading", { name: original.title, exact: true })).toBeVisible()
      await expectComposerText(composer, draft)
      expect(destinationReads).toEqual([404, 404])

      destinationAvailable = true
      const recovered = waitForDestination()
      await retry.click()
      expect((await recovered).status()).toBe(200)
      await expect(retry).toHaveCount(0)
    }
    await expect(page.getByRole("heading", { name: forkSession.title, exact: true })).toBeVisible()
    await expect(page.getByText(forkedText, { exact: true })).toBeVisible()
    await expect(page.getByRole("status").filter({ hasText: "已从这里分叉到新会话" })).toBeVisible()
    expect(destinationReads.slice(0, restoresDestination ? 1 : 3)).toEqual(restoresDestination ? [200] : [404, 404, 200])
    expect(fixture.requests).toEqual([{ path: "fork", body: { up_to_message_id: answer } }])

    if (isMobile) await page.getByRole("button", { name: "菜单", exact: true }).click()
    await page.getByText(original.title, { exact: true }).click()
    await expect(page.getByRole("heading", { name: original.title, exact: true })).toBeVisible()
    await expectComposerText(composer, draft)
    expect(fixture.observation.pageErrors).toEqual([])
  })
}

test("keeps the new selection when opening an acknowledged fork resolves late", async ({ page, baseURL, isMobile }) => {
  const fixture = await prepare(page, baseURL!)
  const composer = page.locator("#lotus-message-input")
  const sourceDraft = "Unsent source draft"
  const otherDraft = "Unsent draft in the newer conversation"
  let releaseDestination!: () => void
  const pending = new Promise<void>((resolve) => { releaseDestination = resolve })
  let destinationReads = 0
  await composer.fill(sourceDraft)
  await page.route(`**/api/v1/sessions/${id}/fork`, (route) => {
    fixture.requests.push({ path: "fork", body: route.request().postDataJSON() })
    return route.fulfill({ status: 201, json: { session: { id: branched } } })
  })
  await page.route(`**/api/v1/sessions/${branched}`, async (route) => {
    destinationReads++
    if (destinationReads === 1) return route.fulfill({ status: 404, json: { message: "Temporarily unavailable" } })
    await pending
    return route.fulfill({ json: { session: forkSession }, headers: { ETag: '"1"' } })
  })
  if (isMobile) await (await openMenu(page, answer)).getByRole("menuitem", { name: "从这里分叉", exact: true }).click()
  else await actions(page, answer).getByRole("button", { name: "从这里分叉", exact: true }).click()
  const retry = page.getByRole("button", { name: "重试打开", exact: true })
  const opening = page.getByRole("button", { name: "正在打开新会话…", exact: true })
  await expect(retry).toBeVisible()
  const destinationResponse = page.waitForResponse((response) =>
    response.request().method() === "GET" && new URL(response.url()).pathname === `/api/v1/sessions/${branched}` && response.ok(),
  )
  try {
    await retry.click()
    await expect(opening).toBeDisabled()
    await expect.poll(() => destinationReads).toBe(2)
    await opening.press("Enter")
    if (isMobile) await page.getByRole("button", { name: "菜单", exact: true }).click()
    await page.getByText(nextSession.title, { exact: true }).click()
    await expect(page.getByRole("heading", { name: nextSession.title, exact: true })).toBeVisible()
    await composer.fill(otherDraft)
    await expect(opening).toHaveCount(0)
  } finally {
    releaseDestination()
  }
  await destinationResponse
  if (isMobile) await page.getByRole("button", { name: "菜单", exact: true }).click()
  await expect(page.getByText(forkSession.title, { exact: true })).toBeVisible()
  await expect(page.getByRole("heading", { name: nextSession.title, exact: true })).toBeVisible()
  await expectComposerText(composer, otherDraft)
  await page.getByText(original.title, { exact: true }).click()
  await expect(page.getByRole("heading", { name: original.title, exact: true })).toBeVisible()
  await expectComposerText(composer, sourceDraft)
  await expect(retry).toHaveCount(0)
  expect(destinationReads).toBe(2)
  expect(fixture.requests).toEqual([{ path: "fork", body: { up_to_message_id: answer } }])
  expect(fixture.observation.pageErrors).toEqual([])
})

for (const destinationError of [false, true]) {
  test(`a successful fork preserves destination notification ownership with a model error=${destinationError}`, async ({ page, baseURL, isMobile }) => {
    const fixture = await prepare(page, baseURL!, destinationError)
    let releaseDestination!: () => void
    const waiting = new Promise<void>((resolve) => { releaseDestination = resolve })
    const forkedText = "The destination transcript is loaded."
    const detail = "Destination model diagnostic"
    await page.route(`**/api/v1/sessions/${id}/fork`, (route) => {
      fixture.requests.push({ path: "fork", body: route.request().postDataJSON() })
      fixture.sessions.push(forkSession)
      return route.fulfill({ json: { session: { id: branched } } })
    })
    await page.route((url) => url.pathname === `/api/v1/sessions/${branched}`, (route) => {
      if (route.request().method() !== "PATCH") return route.fallback()
      fixture.requests.push({ path: "model", body: route.request().postDataJSON() })
      return route.fulfill({ status: 400, json: { message: detail } })
    })
    await page.route((url) => url.pathname === `/api/v1/history/${branched}`, async (route) => {
      await waiting
      return route.fulfill({ json: { session_id: branched, messages: [
        { id: "forked-message", role: "user", content: forkedText, created_at: time },
      ] } })
    })
    const success = page.getByRole("status").filter({ hasText: "已从这里分叉到新会话" })
    const modelError = page.getByRole("alert").filter({ hasText: "模型保存失败，请重试" })
    try {
      if (isMobile) await (await openMenu(page, answer)).getByRole("menuitem", { name: "从这里分叉", exact: true }).click()
      else await actions(page, answer).getByRole("button", { name: "从这里分叉", exact: true }).click()
      await expect(page.getByRole("heading", { name: forkSession.title, exact: true })).toBeVisible()
      await expect(success).toHaveCount(0)
      if (destinationError) {
        await page.getByTestId("model-effort-picker").click()
        await page.getByTestId("model-picker-model").click()
        await page.getByRole("button", { name: "alternate-model", exact: true }).click()
        await expect(modelError).toBeVisible()
        await modelError.locator("..").getByText("显示详情", { exact: true }).click()
        await expect(page.getByText(detail, { exact: true })).toBeVisible()
      }
    } finally {
      releaseDestination()
    }
    await expect(page.getByText(forkedText, { exact: true })).toBeVisible()
    await expect(page.getByRole("status").filter({ hasText: "分叉中…" })).toHaveCount(0)
    if (destinationError) {
      await expect(modelError).toBeVisible()
      await expect(page.getByText(detail, { exact: true })).toBeVisible()
      await expect(success).toHaveCount(0)
    } else await expect(success).toBeVisible()
    expect(fixture.requests).toEqual([
      { path: "fork", body: { up_to_message_id: answer } },
      ...(destinationError ? [expect.objectContaining({ path: "model" })] : []),
    ])
    expect(fixture.observation.pageErrors).toEqual([])
  })
}

test("workspace checkpoint previews the retained row and affected tail, cancels and confirms once", async ({ page, baseURL }) => {
  const fixture = await prepare(page, baseURL!)
  const token = "a".repeat(64)
  const calls: string[] = []
  await page.route(`**/api/v1/sessions/${id}/checkpoint/*`, (route) => {
    const operation = route.request().url().split("/").at(-1)!
    calls.push(operation)
    if (operation === "preview") {
      expect(route.request().postDataJSON()).toEqual({ target_message_id: input })
      return route.fulfill({ json: {
        session_id: id, target_message_id: input, preview_token: token, messages_removed: 1,
        later_messages: [{ message_id: answer, role: "assistant", excerpt: raw }],
        files: [{ action: "remove_created", path: "new.md" }, { action: "restore_modified", path: "edited.md" },
          { action: "restore_deleted", path: "removed.md" }, { action: "restore_modified", path: "folder/a  b\u202E.txt" }],
      } })
    }
    expect(route.request().postDataJSON()).toEqual({ target_message_id: input, preview_token: token })
    fixture.messages.splice(1)
    return route.fulfill({ json: { success: true, restore_files: true, preview_token: token, session_id: id, target_message_id: input, messages_removed: 1 } })
  })
  const label = "还原到此检查点"
  const open = async () => (await openMenu(page, input)).getByRole("menuitem", { name: label }).click()
  const dialog = page.getByRole("dialog", { name: label })
  await open()
  await expect(dialog.getByRole("blockquote")).toContainText("原始问题")
  for (const item of ["保留 Markdown", "移除新建文件 new.md", "撤销修改 edited.md", "恢复已删除文件 removed.md", "无法撤销 Shell 命令"]) {
    await expect(dialog).toContainText(item)
  }
  const path = dialog.locator("code").last()
  expect(await path.textContent()).toBe("folder/a  b\\u{202e}.txt")
  await expect(path).toHaveCSS("white-space", "break-spaces")
  await expect(path.locator("..")).toHaveCSS("unicode-bidi", "isolate")
  await dialog.getByRole("button", { name: "取消" }).click()
  await expect(dialog).toBeHidden()
  await expect(actions(page, answer)).toBeVisible()
  expect(calls).toEqual(["preview"])
  await open()
  await dialog.getByRole("button", { name: label }).click()
  await expect(dialog).toBeHidden()
  await expect(actions(page, answer)).toHaveCount(0)
  await expect(actions(page, input)).toBeVisible()
  expect(calls).toEqual(["preview", "preview", "confirm"])
  expect(fixture.requests).toEqual([])
  expect(fixture.observation.pageErrors).toEqual([])
})

test("workspace checkpoint reports unsupported Hosts and stale previews without a legacy restore", async ({ page, baseURL }) => {
  const fixture = await prepare(page, baseURL!)
  const calls: string[] = []
  await page.route(`**/api/v1/sessions/${id}/restore`, (route) => {
    calls.push("legacy")
    return route.abort()
  })
  await page.route(`**/api/v1/sessions/${id}/checkpoint/*`, (route) => {
    const operation = route.request().url().split("/").at(-1)!
    calls.push(operation)
    if (calls.length === 1) return route.fulfill({ status: 404 })
    if (operation === "preview") return route.fulfill({ json: {
      session_id: id, target_message_id: input, preview_token: "b".repeat(64), messages_removed: 1,
      later_messages: [{ message_id: answer, role: "assistant", excerpt: raw }], files: [{ action: "restore_modified", path: "edited.md" }],
    } })
    return route.fulfill({ status: 409, json: { error: { type: "api_error", code: "checkpoint_restore_blocked", message: "File contents changed." } } })
  })
  const label = "还原到此检查点"
  const dialog = page.getByRole("dialog", { name: label })
  const submit = dialog.getByRole("button", { name: label })
  const open = async () => (await openMenu(page, input)).getByRole("menuitem", { name: label }).click()
  await open()
  await expect(dialog.getByRole("alert")).toContainText("不支持")
  await expect(submit).toHaveCount(0)
  await page.keyboard.press("Escape")
  await expect(dialog).toBeHidden()
  await open()
  await submit.click()
  await expect(dialog.getByRole("alert")).toContainText("File contents changed.")
  await expect(submit).toHaveCount(0)
  await page.keyboard.press("Escape")
  await expect(actions(page, answer)).toBeVisible()
  expect(calls).toEqual(["preview", "preview", "confirm"])
  expect(fixture.requests).toEqual([])
  expect(fixture.observation.pageErrors).toEqual([])
})

test("workspace checkpoint does not forward a preview or confirmation to another route", async ({ page, baseURL }) => {
  const fixture = await prepare(page, baseURL!)
  const calls: string[] = []
  const legacy = `/api/v1/sessions/${id}/restore`
  await page.route(`**${legacy}`, (route) => { calls.push("legacy"); return route.abort() })
  await page.route(`**/api/v1/sessions/${id}/checkpoint/*`, (route) => {
    const operation = route.request().url().split("/").at(-1)!
    calls.push(operation)
    if (calls.length === 1) return route.fulfill({ status: 307, headers: { location: legacy } })
    if (operation === "preview") return route.fulfill({ json: {
      session_id: id, target_message_id: input, preview_token: "c".repeat(64), messages_removed: 1,
      later_messages: [{ message_id: answer, role: "assistant", excerpt: raw }], files: [],
    } })
    return route.fulfill({ status: 308, headers: { location: legacy } })
  })
  const label = "还原到此检查点"
  const dialog = page.getByRole("dialog", { name: label })
  const open = async () => (await openMenu(page, input)).getByRole("menuitem", { name: label }).click()
  await open()
  await expect(dialog.getByRole("alert")).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(dialog).toBeHidden()
  await open()
  await dialog.getByRole("button", { name: label }).click()
  await expect(dialog.getByRole("alert")).toContainText("无法确认")
  expect(calls).toEqual(["preview", "preview", "confirm"])
  expect(fixture.requests).toEqual([])
})
