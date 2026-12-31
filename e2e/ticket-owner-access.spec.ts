import { expect, test, type Page } from "@playwright/test"
import { ticketSnapshot } from "../src/services/tickets/testFixtures.js"
import { artifactFilesForModule, installArtifactRuntime, secureRemoteScenario, standaloneScenario } from "./support/artifactRuntime.js"
import { expectComposerText } from "./support/composer.js"

const supervisorIngress = "tickets.default_supervisor_ingress.v1"
const workRuntime = /\/ChatTicketWork-[\w-]+\.js(?:\?|$)/

function legacyDecision(session: string) {
  return {
    operation_id: "original", binding: { supervisor_session_id: session, scope_id: "old", binding_revision: 1 },
    expected_seq: 1, expected_epoch: 1, decision: { kind: "question", answer: "saved" },
    target: { request_id: "q-A", work_id: "work-A", assignment_id: null, generation: 1, contract_revision: 1, prompt_revision: 1 },
  }
}

for (const [requestState, supervisorOnly] of [
  ["unauthenticated", false], ["local_bypass", false], ["authenticated", false],
  ["local_bypass", true], ["authenticated", true],
] as const) {
  test(`ticket negotiation respects admitted ${requestState} access on the built artifact (${supervisorOnly ? "Supervisor only" : "legacy"})`, async ({ page }) => {
    const scenario = requestState === "local_bypass" ? standaloneScenario : secureRemoteScenario
    await page.addInitScript(other => {
      localStorage.setItem("bodhi_onboarded_v1", "1")
      localStorage.setItem("lotus_next_last_session", "all-surface-session")
      sessionStorage.setItem("lotus-next.ticket-decision.all-surface-session.other.q-A", JSON.stringify(other))
      sessionStorage.setItem("lotus-next.ticket-human.all-surface-session.other", "unreadable")
    }, legacyDecision("all-surface-session.other"))
    const observation = await installArtifactRuntime(page, scenario, [], {
      bootstrapRequestState: requestState, bootstrapCapabilities: supervisorOnly ? [supervisorIngress] : [],
    })
    const sessionId = "all-surface-session"
    const text = "ordinary chat remains available"
    const chats: Array<Record<string, unknown>> = []
    const requestUrls: string[] = []
    const ticketRequests: string[] = []
    const executions: string[] = []
    page.on("request", (request) => {
      requestUrls.push(request.url())
      if (new URL(request.url()).pathname.startsWith("/api/v1/tickets/")) ticketRequests.push(request.url())
    })
    // A remote open bootstrap grants no owner access. On a Supervisor-only
    // host a failing Work store must also leave ordinary owners free to chat.
    const expectNegotiation = requestState !== "unauthenticated" && !supervisorOnly
    if (!expectNegotiation) {
      await page.route("**/api/v1/tickets/**", (route) => route.fulfill({ status: 403, json: { error: "owner access required" } }))
    }
    let acknowledge!: () => void
    const acknowledgement = new Promise<void>((resolve) => { acknowledge = resolve })
    await page.route("**/api/v1/chat", async (route) => {
      expect(route.request().method()).toBe("POST")
      chats.push(route.request().postDataJSON() as Record<string, unknown>)
      await acknowledgement
      await route.fulfill({ json: { session_id: sessionId, message_id: "ordinary-chat-ack", status: "started" } })
    })
    await page.route(`**/api/v1/execute/${sessionId}`, (route) => {
      expect(route.request().method()).toBe("POST")
      executions.push(route.request().url())
      return route.fulfill({ json: { status: "started", session_id: sessionId } })
    })
    await page.route(`**/api/v1/task/${sessionId}`, (route) => route.fulfill({ json: { session_id: sessionId, items: [] } }))
    await page.goto(scenario.entryUrl, { waitUntil: "domcontentloaded" })
    const composer = page.getByRole("textbox", { name: "消息", exact: true })
    await expect(composer).toBeVisible()
    await expect(page.locator("header").getByText("All-surface acceptance", { exact: true })).toBeVisible()
    await composer.fill(text)
    const send = page.getByRole("button", { name: "发送消息", exact: true })
    await expect(send).toBeEnabled()
    if (expectNegotiation) {
      await expect.poll(() => observation.httpRequests.filter((request) =>
        new URL(request.url).pathname === "/api/v1/tickets/scope").length).toBeGreaterThan(0)
    }
    try {
      await send.click()
      await expect.poll(() => chats.length).toBe(1)
      expect(chats[0]).toMatchObject({ session_id: sessionId, message: text })
      await expectComposerText(composer, text)
      await expect(composer).toHaveAttribute("aria-busy", "true")
      expect(executions).toEqual([])
      await composer.press("Enter")
      expect(chats).toHaveLength(1)
    } finally {
      acknowledge()
    }
    await expectComposerText(composer, "")
    await expect(composer).toHaveAttribute("aria-busy", "false")
    expect(executions).toHaveLength(0)
    // History is still empty: the admitted message remains visible while its
    // acknowledged message ID has not appeared in canonical history yet.
    await expect(page.locator('[data-message-role="user"]')).toHaveText(text)
    // Observe a full existing ticket polling interval, including focus/online.
    await page.evaluate(() => {
      const events = globalThis as unknown as { dispatchEvent(event: Event): boolean }
      events.dispatchEvent(new Event("focus"))
      events.dispatchEvent(new Event("online"))
    })
    await page.waitForTimeout(2_800)
    if (!expectNegotiation) {
      expect(ticketRequests).toEqual([])
    }
    // Check shared chunks too. A lazy entry alone can hide an eager controller.
    const workFiles = await Promise.all([
      artifactFilesForModule("src/solid/workbench/work/ChatTicketWork.tsx"),
      artifactFilesForModule("src/solid/workbench/work/createTicketWork.ts"),
      artifactFilesForModule("src/services/tickets/client.ts"),
      artifactFilesForModule("src/solid/workbench/work/conversationTicket.ts"),
    ])
    for (const files of workFiles) {
      const requested = files.filter(file => requestUrls.some(url => new URL(url).pathname.endsWith("/" + file)))
      // The Project panel owns separate code and must not load for chat.
      expect(requested).toEqual(expectNegotiation ? workFiles[0] : [])
    }
    expect(ticketRequests.every((url) => new URL(url).pathname === "/api/v1/tickets/scope")).toBe(true)
    expect(chats).toHaveLength(1)
    expect(executions).toHaveLength(0)
    expect(requestUrls.every((url) => new URL(url).origin === scenario.origin)).toBe(true)
    expect(observation.webSocketUrls).toEqual([`${scenario.origin.replace(/^http/, "ws")}/v2/stream`])
    expect(observation.protocolErrors).toEqual([])
    expect(observation.bootstrapDocuments).toHaveLength(1)
    expect(observation.errorResponses).toEqual([])
    expect(observation.failedRequests).toEqual([])
    expect(observation.pageErrors).toEqual([])
    expect(observation.consoleErrors).toEqual([])
  })
}

test("a failed Work download keeps legacy sends fenced until an explicit retry without losing the draft", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-chromium", "one built-asset retry journey")
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_next_last_session", "all-surface-session")
  })
  const runtime = await installArtifactRuntime(page, standaloneScenario)
  const loads: string[] = []
  await page.route(workRuntime, route => {
    loads.push(route.request().url())
    return loads.length === 1 ? route.abort() : route.fallback()
  })
  await page.goto(standaloneScenario.entryUrl)
  const composer = page.getByRole("textbox", { name: "消息", exact: true })
  const draft = "保留草稿，等待确认输入路径"
  await composer.fill(draft)
  const retry = page.getByTestId("chat-ticket-retry")
  await expect(retry).toBeVisible()
  const send = page.getByRole("button", { name: "发送消息", exact: true })
  await expect(send).toBeDisabled()
  await composer.press("Enter")
  expect(runtime.apiUrls.some(url => /\/(tickets\/scope|chat)$/.test(url))).toBe(false)
  await retry.click()
  await expect(send).toBeEnabled()
  await expectComposerText(composer, draft)
  expect(runtime.apiUrls.some(url => url.endsWith("/tickets/scope"))).toBe(true)
  expect(new Set(loads).size).toBe(2)
  expect(runtime.bootstrapDocuments).toHaveLength(1)
  expect(runtime.pageErrors).toEqual([])
})

for (const receipt of ["human", "decision"] as const) {
  test(`a legacy ${receipt} receipt keeps its original recovery path after a host upgrade`, async ({ page }, info) => {
    test.skip(info.project.name !== "desktop-chromium", "one recovery journey per receipt type")
    const session = "all-surface-session"
    const key = receipt === "human" ? `lotus-next.ticket-human.${session}` : `lotus-next.ticket-decision.${session}.q-A`
    const value = JSON.stringify(receipt === "human"
      ? { id: "original", fingerprint: "a".repeat(64), references: { thread_id: "work-A" } }
      : legacyDecision(session))
    await page.addInitScript(({ session, key, value }) => {
      localStorage.setItem("bodhi_onboarded_v1", "1")
      localStorage.setItem("lotus_next_last_session", session)
      sessionStorage.setItem(key, value)
    }, { session, key, value })
    const runtime = await installArtifactRuntime(page, standaloneScenario, [], { bootstrapCapabilities: [supervisorIngress] })
    await page.goto(standaloneScenario.entryUrl)
    const composer = page.getByRole("textbox", { name: "消息", exact: true })
    await composer.fill("Do not resend the old request")
    await expect.poll(() => runtime.apiUrls.some(url => url.endsWith("/tickets/scope"))).toBe(true)
    const send = page.getByRole("button", { name: "发送消息", exact: true })
    if (receipt === "human") await expect(send).toBeDisabled()
    else await expect(send).toBeEnabled()
    expect(await page.evaluate(key => sessionStorage.getItem(key), key)).toBe(value)
    expect(runtime.httpRequests.filter(({ method, url }) => method === "POST" && /\/(chat|tickets\/requests\/respond)$/.test(url))).toEqual([])
    expect(runtime.pageErrors).toEqual([])
  })
}

async function installSupervisor(page: Page) {
  const sessionId = "bamboo-default-supervisor"
  await page.addInitScript((sessionId) => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_next_last_session", sessionId)
  }, sessionId)
  const history: unknown[] = []
  const runtime = await installArtifactRuntime(page, standaloneScenario, history, {
    bootstrapRequestState: "local_bypass", sessionId, bootstrapCapabilities: [supervisorIngress],
  })
  const { scope } = ticketSnapshot()
  scope.binding.supervisor_session_id = sessionId
  scope.overview.data = { ticket_count: 0, work_count: 0, states: {}, open_questions: 0, open_approvals: 0, needs_acceptance: 0 }
  await page.route("**/api/v1/tickets/scope", (route) => route.fulfill({ json: scope }))
  await page.route("**/api/v1/tickets/{search,changes}", (route) => route.fulfill({ json: { ...scope.overview, data: [] } }))
  return { history, runtime, sessionId }
}

test("shows the outgoing Supervisor message immediately and preserves the next draft through activation recovery", async ({ page }, testInfo) => {
  const { sessionId } = await installSupervisor(page)
  let saves = 0, starts = 0
  let acknowledge!: () => void, confirm!: () => void
  const acknowledgement = new Promise<void>((resolve) => { acknowledge = resolve })
  const confirmation = new Promise<void>((resolve) => { confirm = resolve })
  await page.route("**/api/v1/chat", async (route) => {
    const body = route.request().postDataJSON()
    expect(body.session_id).toBe(sessionId)
    if (body.action === "resume") {
      expect(body).not.toHaveProperty("message")
      starts++
      await confirmation
      return route.fulfill({ status: 202, json: { session_id: sessionId, status: "started" } })
    }
    saves++
    expect(body.message_id).toBeTruthy()
    expect(route.request().headers()["idempotency-key"]).toBe(body.message_id)
    await acknowledgement
    return route.fulfill({ json: { session_id: sessionId, message_id: body.message_id, ingress_seq: 1,
      status: "start_failed", start_error: { message: "Activation unavailable", http_status: 503 } } })
  })
  await page.goto(standaloneScenario.entryUrl, { waitUntil: "domcontentloaded" })
  await expect(page.getByTestId("ticket-work-status")).toBeVisible()
  const progress = page.getByRole("status").filter({ hasText: /^正在启动$/ })
  const error = page.getByRole("alert").filter({ hasText: "消息已保存，启动尚未确认" })
  const retry = page.getByRole("button", { name: "重试启动", exact: true })
  const composer = page.getByRole("textbox", { name: "消息", exact: true })
  try {
    await composer.fill("Prepare a report")
    await page.getByRole("button", { name: "发送消息", exact: true }).click()
    await expect.poll(() => saves).toBe(1)
    const pending = page.locator("[data-pending-user-message]")
    await expect(pending).toContainText("Prepare a report")
    await expect(pending.getByRole("status")).toHaveText("发送中…")
    await expectComposerText(composer, "")
    await expect(composer).toHaveAttribute("aria-busy", "true")
    await composer.fill("Keep this next instruction")
    await composer.press("Enter")
    expect(saves).toBe(1)
    expect(starts).toBe(0)
    acknowledge()
    await expect(error).toBeVisible()
    await expect(pending).toContainText("已保存")
    await testInfo.attach("saved-message-after-start-failure", { body: await page.screenshot(), contentType: "image/png" })
    await expect(progress).toHaveCount(0)
    await expect(error).toBeVisible()
    await expectComposerText(composer, "Keep this next instruction")
    await retry.click()
    await expect(progress).toBeVisible()
    await expect(error).toHaveCount(0)
    await expect(retry).toHaveCount(0)
    await expectComposerText(composer, "Keep this next instruction")

    confirm()
    await expect(progress).toHaveCount(0)
    await expect(error).toHaveCount(0)
    await expect(retry).toHaveCount(0)
    await expectComposerText(composer, "Keep this next instruction")
    await expect(composer).toHaveAttribute("aria-busy", "false")
    expect(saves).toBe(1)
    expect(starts).toBe(1)
  } finally {
    acknowledge()
    confirm()
  }
})

test("retries the exact unconfirmed instruction without replacing the next draft or duplicating history", async ({ page }) => {
  const { history, runtime, sessionId } = await installSupervisor(page)
  const posts: Array<{ message_id: string; message: string }> = []
  let fail!: () => void
  const lost = new Promise<void>(resolve => { fail = resolve })
  await page.route("**/api/v1/chat", async route => {
    const body = route.request().postDataJSON()
    posts.push(body)
    if (posts.length === 1) {
      await lost
      return route.fulfill({ status: 503, json: { error: { message: "Admission unknown" } } })
    }
    history.push({ id: body.message_id, role: "user", content: body.message, created_at: "2026-10-15T00:00:00Z" })
    return route.fulfill({ json: { session_id: sessionId, message_id: body.message_id, ingress_seq: 1, status: "queued" } })
  })
  await page.goto(standaloneScenario.entryUrl)
  await expect(page.getByTestId("ticket-work-status")).toBeVisible()
  const editor = page.getByRole("textbox", { name: "消息", exact: true })
  const pending = page.locator("[data-pending-user-message]")
  const retry = page.getByRole("button", { name: "重试发送", exact: true })
  const original = "Prepare a summary"
  const next = "Draft for later"
  const dialogs: string[] = []
  page.on("dialog", async dialog => {
    dialogs.push(dialog.type())
    await dialog.dismiss()
  })
  const cancelReload = async () => {
    const before = dialogs.length
    await page.evaluate(() => location.reload())
    await expect.poll(() => dialogs.slice(before)).toEqual(["beforeunload"])
  }
  const pixel = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
  try {
    await editor.fill(original)
    await page.locator('input[type="file"][accept="image/*"]').setInputFiles({
      name: "supervisor-draft.png", mimeType: "image/png", buffer: Buffer.from(pixel, "base64"),
    })
    await expect(page.getByAltText("supervisor-draft.png", { exact: true })).toBeVisible()
    await editor.press("Enter")
    await expect(pending).toContainText(original)
    await expectComposerText(editor, "")
    await expect(page.locator("[data-composer-attachments] img")).toHaveCount(0)
    await cancelReload()
    await editor.fill(next)
  } finally {
    fail()
  }
  await expect(retry).toBeVisible()
  await cancelReload()
  await expectComposerText(editor, next)
  expect(posts[0]).toMatchObject({ images: [{ name: "supervisor-draft.png" }] })
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain(pixel)
  await expect(page.getByRole("button", { name: "发送消息", exact: true })).toBeDisabled()
  await retry.click()
  await expect.poll(() => posts.length).toBe(2)
  expect(posts[1]).toEqual(posts[0])
  await expect(pending).toHaveCount(0)
  await expect(page.getByText(original, { exact: true })).toHaveCount(1)
  await expect(retry).toHaveCount(0)
  await expectComposerText(editor, next)
  expect(await page.evaluate(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true })))).toBe(true)
  expect(runtime.pageErrors).toEqual([])
})

for (const status of [400, 503]) {
  test(`restores the original draft behind a recalled Supervisor send after HTTP ${status}`, async ({ page }, info) => {
    test.skip(info.project.name !== "desktop-chromium", "desktop history menu")
    const { history } = await installSupervisor(page)
    const recalled = "Recalled message"
    const original = "Keep my previous draft"
    history.push({ id: "previous", role: "user", content: recalled, created_at: "2026-10-15T00:00:00Z" })
    let release!: () => void
    const wait = new Promise<void>(resolve => { release = resolve })
    await page.route("**/api/v1/chat", async route => {
      await wait
      return route.fulfill({ status, json: { error: { message: "Test admission failure" } } })
    })
    await page.goto(standaloneScenario.entryUrl)
    await expect(page.getByTestId("ticket-work-status")).toBeVisible()
    const editor = page.getByRole("textbox", { name: "消息", exact: true })
    const historyButton = page.getByRole("button", { name: "已发送文本历史", exact: true })
    await editor.fill(original)
    await historyButton.click()
    await page.getByRole("menuitem", { name: recalled, exact: true }).click()
    await expectComposerText(editor, recalled)
    try {
      await editor.press("Enter")
      await expect(page.locator("[data-pending-user-message]")).toContainText(recalled)
      await expectComposerText(editor, "")
    } finally {
      release()
    }
    await expectComposerText(editor, recalled)
    await historyButton.click()
    await page.getByRole("menuitem", { name: "恢复原草稿", exact: true }).click()
    await expectComposerText(editor, original)
  })
}

test("Enter saves semantic ingress during an existing run without opening the legacy guidance queue", async ({ page }) => {
  const id = "bamboo-default-supervisor"
  await page.addInitScript((sessionId) => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_next_last_session", sessionId)
  }, id)
  const runtime = await installArtifactRuntime(page, standaloneScenario, [], { bootstrapRequestState: "local_bypass", sessionId: id })
  const { scope } = ticketSnapshot()
  scope.binding.supervisor_session_id = id
  await page.route("**/api/v1/tickets/scope", (route) => route.fulfill({ json: scope }))
  await page.route("**/api/v1/tickets/{search,changes}", (route) => route.fulfill({ json: { ...scope.overview, data: [] } }))
  const session = {
    id, title: "Running Supervisor", kind: "root", root_session_id: id, parent_session_id: null,
    title_version: 1, model: "fixture-model", model_ref: { provider: "fixture-provider", model: "fixture-model" },
    created_at: "2026-10-15T00:00:00Z", updated_at: "2026-10-15T00:00:00Z",
    is_running: true, last_run_status: "running", root_orchestration_only: false, thinking_mode: "standard",
    root_mode_transition_epoch: 0, root_mode_birth_token: "a".repeat(64), permission_mode: "default",
  }
  await page.route("**/api/v1/sessions?*", (route) => route.fulfill({
    json: { sessions: new URL(route.request().url()).searchParams.get("kind") === "child" ? [] : [session], total: 1, limit: 200, offset: 0 },
  }))
  await page.route(`**/api/v1/sessions/${id}`, (route) => route.fulfill({ json: { session }, headers: { ETag: '"1"' } }))
  const posts: Array<{ session_id: string; message_id: string; message: string; correlation_id: string }> = []
  await page.route("**/api/v1/chat", (route) => {
    const request = route.request().postDataJSON() as (typeof posts)[number]
    posts.push(request)
    return route.fulfill({ json: { session_id: id, message_id: request.message_id, ingress_seq: 1, status: "queued" } })
  })
  await page.goto(standaloneScenario.entryUrl)
  await expect(page.getByRole("banner")).toContainText(session.title)
  await expect(page.getByTestId("ticket-work-status")).toBeVisible()
  const editor = page.getByRole("textbox", { name: "消息", exact: true })
  await expect(page.getByRole("button", { name: "停止生成", exact: true })).toBeEnabled()
  await editor.fill("A second ticket instruction during generation")
  await expect(page.getByRole("button", { name: "发送消息", exact: true })).toBeEnabled()
  await expect(page.getByRole("combobox", { name: /^发送时机(?: · .+)?$/ })).toHaveCount(0)
  await expect(page.getByRole("button", { name: /^(插话|加入队列)$/ })).toHaveCount(0)
  await editor.press("Enter")
  await expect.poll(() => posts).toEqual([expect.objectContaining({
    session_id: id, message: "A second ticket instruction during generation", message_id: expect.any(String),
  })])
  expect(posts[0].correlation_id).toBe(posts[0].message_id)
  await expectComposerText(editor, "")
  await expect(editor).toHaveAttribute("aria-busy", "false")
  expect(runtime.httpRequests.filter(({ method, url }) => method === "POST" && new URL(url).pathname.endsWith("/guidance"))).toEqual([])
  expect(runtime.pageErrors).toEqual([])
})

test("holds negotiating Supervisor drafts and replays only the same uncertain ingress through partial scope", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-chromium", "one recovery and routing boundary journey")
  const id = "bamboo-default-supervisor"
  const title = "Negotiating Supervisor"
  const draft = "Keep the exact Human instruction"
  await page.addInitScript((id) => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_next_last_session", id)
  }, id)
  const observation = await installArtifactRuntime(page, standaloneScenario, [], { sessionId: id })
  const session = {
    id, title, kind: "root", title_version: 1, root_session_id: id, parent_session_id: null,
    model: "fixture-model", model_ref: { provider: "fixture-provider", model: "fixture-model" },
    created_at: "2026-10-15T00:00:00Z", updated_at: "2026-10-15T00:00:00Z",
    is_running: true, last_run_status: "running", root_orchestration_only: true, thinking_mode: "ultra",
    root_mode_transition_epoch: 0, root_mode_birth_token: "a".repeat(64), permission_mode: "default",
  }
  await page.route("**/api/v1/sessions?*", (route) => {
    const sessions = new URL(route.request().url()).searchParams.get("kind") === "child" ? [] : [session]
    return route.fulfill({ json: { sessions, total: sessions.length, limit: 200, offset: 0 } })
  })
  await page.route(`**/api/v1/sessions/${id}`, (route) => route.fulfill({ json: { session }, headers: { ETag: '"1"' } }))
  await page.route("**/api/v1/supervisor/default/approvals", (route) => route.fulfill({ json: { approvals: [] } }))
  const { scope } = ticketSnapshot()
  scope.binding.supervisor_session_id = id
  let partial = false
  const envelope = () => ({ ...scope.overview, truncated: partial, omitted_count: partial ? 1 : 0 })
  let negotiate!: () => void
  let negotiation = new Promise<void>((resolve) => { negotiate = resolve })
  let loads = 0
  await page.route("**/api/v1/tickets/scope", async (route) => {
    loads += 1
    await negotiation
    return route.fulfill({ json: { ...scope, overview: envelope() } })
  })
  await page.route("**/api/v1/tickets/{search,changes}", (route) =>
    route.fulfill({ json: { ...envelope(), data: [] } }))
  const posts: Array<Record<string, unknown>> = []
  await page.route("**/api/v1/chat", (route) => {
    const payload = route.request().postDataJSON()
    posts.push(payload)
    if (posts.length === 1) return route.fulfill({ status: 503, json: { error: { message: "Unknown Human acknowledgement" } } })
    return route.fulfill({ json: { session_id: id, message_id: payload.message_id, ingress_seq: 1, status: "queued" } })
  })
  const receipt = () => page.evaluate((id) => sessionStorage.getItem("lotus-next.ticket-human." + id), id)
  const editor = page.getByRole("textbox", { name: "消息", exact: true })
  const send = page.getByRole("button", { name: "发送消息", exact: true })
  const start = async (reload = false) => {
    if (reload) await page.reload()
    else await page.goto(standaloneScenario.entryUrl)
    await expect(page.getByRole("banner")).toContainText(title)
    await expect(page.getByRole("button", { name: "停止生成", exact: true })).toBeVisible()
    await editor.fill(draft)
    await expect(send).toBeDisabled()
    await editor.press("Enter")
    await expectComposerText(editor, draft)
    await expect(page.getByRole("button", { name: /^(插话|加入队列)$/ })).toHaveCount(0)
  }
  try {
    await start()
    await expect.poll(() => loads).toBeGreaterThan(0)
    expect(posts).toHaveLength(0)
  } finally {
    negotiate()
  }
  await expect(send).toBeEnabled()
  await send.click()
  await expect.poll(() => posts.length).toBe(1)
  await expect.poll(receipt).not.toBeNull()
  await expect(editor).toHaveAttribute("aria-busy", "false")
  await expectComposerText(editor, draft)
  expect(posts[0]).toMatchObject({ session_id: id, message: draft, message_id: expect.any(String) })
  expect(posts[0].correlation_id).toBe(posts[0].message_id)

  partial = true
  const readsBeforeReload = loads
  negotiation = new Promise<void>((resolve) => { negotiate = resolve })
  try {
    await start(true)
    await expect.poll(() => loads).toBeGreaterThan(readsBeforeReload)
    expect(posts).toHaveLength(1)
    await expect.poll(receipt).not.toBeNull()
  } finally {
    negotiate()
  }
  await expect(send).toBeEnabled()
  await send.click()
  await expect.poll(() => posts.length).toBe(2)
  expect(posts[1]).toEqual(posts[0])
  await expect.poll(receipt).toBeNull()
  await expectComposerText(editor, "")
  expect(observation.httpRequests.filter(({ method, url }) =>
    method === "POST" && new URL(url).pathname.endsWith("/guidance"))).toEqual([])
  expect(observation.pageErrors).toEqual([])
})
