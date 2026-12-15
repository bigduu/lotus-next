import { expect, test, type Page } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"
import { openHomeTool, expectComposerText, reviewPrefill } from "./support/composer.js"

const id = "all-surface-session"
const pixel = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
const skills = ["first-skill", "next-skill"].map((name) => ({
  id: name, name, description: "Fixture Skill", prompt: "Use the selected Skill", tool_refs: [],
}))
const input = (page: Page) => page.getByRole("textbox", { name: "消息", exact: true })
const send = (page: Page) => page.getByRole("button", { name: "发送消息", exact: true })
const surface = (page: Page) => page.locator("[data-composer-surface]")
const draftImage = (page: Page, name: string) => surface(page).getByAltText(name, { exact: true })
const pickImage = (page: Page, name: string) => page.locator('input[type="file"]').setInputFiles({
  name, mimeType: "image/png", buffer: Buffer.from(pixel, "base64"),
})
type ChatPost = {
  message: string
  session_id?: string
  system_prompt?: string
  selected_skill_ids?: string[]
  images?: Array<{ name: string; base64: string; type: string }>
}

async function fixture(page: Page, blank: boolean, refuseFirst = false) {
  await page.addInitScript((sessionId) => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", "zh-CN")
    localStorage.setItem("lotus_next_last_session", sessionId)
  }, id)
  const runtime = await installArtifactRuntime(page, standaloneScenario, [], { bootstrapRequestState: "local_bypass" })
  await page.route("**/api/v1/skills", (route) => route.fulfill({ json: { skills, total: skills.length } }))
  const posts: ChatPost[] = []
  let executes = 0
  let release!: () => void
  const firstReceipt = new Promise<void>((resolve) => { release = resolve })
  await page.route("**/api/v1/chat", async (route) => {
    const request = route.request().postDataJSON()
    expect(request).not.toHaveProperty("message_id")
    posts.push(request)
    if (posts.length === 1) {
      await firstReceipt
      if (refuseFirst) return route.fulfill({ status: 400, json: { error: "Fixture acknowledgement unavailable" } })
    }
    return route.fulfill({ json: { session_id: id, message_id: `ack-${posts.length}`, status: "started", run_id: `run-${posts.length}` } })
  })
  await page.route(`**/api/v1/execute/${id}`, (route) => {
    executes += 1
    return route.fulfill({ json: { session_id: id, status: "started", events_url: "/v2/stream" } })
  })
  await page.goto(standaloneScenario.entryUrl)
  await expect(page.getByRole("banner")).toContainText("All-surface acceptance")
  if (blank) {
    await openNewChat(page)
    await expect(page.getByTestId("home-dashboard")).toBeVisible()
  }
  await expect(input(page)).toHaveAttribute("contenteditable", "true")
  return { runtime, posts, release, get executes() { return executes } }
}

async function pickSkill(page: Page, id: string) {
  await input(page).fill(`/${id}`)
  await page.getByRole("option", { name: new RegExp(`^/${id}`) }).click()
  await expect(surface(page).getByRole("button", { name: "移除技能", exact: true })).toBeVisible()
}

async function openNewChat(page: Page) {
  const newSession = page.getByRole("button", { name: "新建会话", exact: true })
  const bounds = await newSession.boundingBox()
  if (!bounds || bounds.x < 0) await page.getByRole("button", { name: "菜单", exact: true }).click()
  await newSession.click()
  await expect(page.getByRole("banner").getByRole("heading", { name: "新会话", exact: true })).toBeVisible()
}

test("a local text chat reuses a lost acknowledgement and streams without Actor authority", async ({ page }) => {
  let sessionId = ""
  const userText = "Say one local hello"
  const followup = "Remember the local hello"
  const leadingText = "Hello from the"
  const assistantText = `${leadingText} JSONL chat.`
  const createdAt = "2026-09-03T00:00:00.000Z"
  let messageId = ""
  let complete: (() => void) | undefined
  let saved = false
  let executes = 0
  const sent: Array<{ message: string; session_id?: string; messageId: string }> = []
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", "zh-CN")
  })
  await installArtifactRuntime(page, standaloneScenario, [], { bootstrapRequestState: "local_bypass" })
  const actorRequests: string[] = []
  page.on("request", request => {
    const path = new URL(request.url()).pathname
    if (/\/task\/local-chat-|\/sessions\/local-chat-[^/]+\/(guidance|compact|loop)$/.test(path)) actorRequests.push(path)
  })
  await page.route("**/api/v1/sessions/local-chat-*", (route) => {
    if (route.request().method() !== "GET") return route.fallback()
    return route.fulfill({ json: { session: {
      id: sessionId, kind: "root", title: userText, created_at: createdAt, updated_at: createdAt,
      model: "fixture-model", model_ref: { provider: "fixture-provider", model: "fixture-model" },
      thinking_mode: "standard", root_orchestration_only: false, live_model_selection: false, chat_transport: "local-jsonl",
      is_running: false,
    } } })
  })
  await page.route("**/api/v1/chat", (route) => {
    expect(route.request().headers()["bamboo-chat-mode"]).toBe("local-jsonl")
    const request = route.request().postDataJSON()
    const candidate = route.request().headers()["bamboo-chat-message-id"]
    expect(candidate).toMatch(/^[0-9a-f-]{36}$/)
    expect(request).not.toHaveProperty("message_id")
    sent.push({ message: request.message, session_id: request.session_id, messageId: candidate })
    if (sent.length === 1) {
      sessionId = `local-chat-${candidate}`
      messageId = candidate
      return route.abort("connectionclosed")
    }
    return route.fulfill({ json: { session_id: sessionId, message_id: candidate, status: "local_started" } })
  })
  await page.route("**/api/v1/execute/**", (route) => {
    if (route.request().method() !== "POST") return route.fallback()
    executes += 1
    return route.fulfill({ status: 400, json: { error: "The turn already started" } })
  })
  await page.route("**/api/v1/history/local-chat-*", (route) => route.fulfill({
    json: { session_id: sessionId, messages: [
      ...(messageId ? [{ id: messageId, role: "user", content: userText, created_at: createdAt }] : []),
      ...(saved ? [{ id: "saved-reply", role: "assistant", content: assistantText, created_at: createdAt }] : []),
    ] },
  }))
  await page.routeWebSocket("**/v2/stream*", (socket) => {
    socket.onMessage((raw) => {
      const frame = JSON.parse(raw.toString())
      if (frame.type === "hello") socket.send(JSON.stringify({ type: "welcome" }))
      if (frame.type === "ping") socket.send(JSON.stringify({ type: "pong" }))
      const channel = `agent.${sessionId}`
      if (frame.type !== "subscribe" || frame.ch !== channel || !messageId) return
      let seq = 0
      const event = (value: object) => socket.send(JSON.stringify({ ch: channel, seq: ++seq, event: value }))
      event({ type: "execution_started", session_id: sessionId, run_id: messageId, started_at: createdAt })
      event({ type: "local_chat_snapshot", content: leadingText, reasoning: "" })
      complete = () => {
        saved = true
        event({ type: "token", content: " JSONL chat." })
        event({ type: "session_history_committed", session_id: sessionId })
        event({ type: "complete" })
        socket.send(JSON.stringify({ ch: channel, seq: ++seq, control: { type: "terminal", reason: "complete" } }))
      }
    })
  })

  await page.goto(standaloneScenario.entryUrl)
  await openNewChat(page)
  await input(page).fill(userText)
  await send(page).click()
  await expect.poll(() => sent.length).toBe(1)
  await expect(input(page)).toHaveAttribute("aria-busy", "false")
  await expectComposerText(input(page), userText)
  await send(page).click()
  await expect(page.getByText(leadingText, { exact: true })).toBeVisible()
  expect(saved).toBe(false)
  // This fixture holds the new session out of the index, as can happen before
  // the first list refresh. The streaming turn must not offer an Actor queue.
  await expect(page.locator("[data-composer-toolbar]")).toContainText("权限固定")
  await expect(page.getByRole("combobox", { name: "发送时机" })).toHaveCount(0)
  complete?.()
  await expect(page.getByText(assistantText, { exact: true })).toBeVisible()
  await input(page).fill(followup)
  await send(page).click()
  await expect.poll(() => sent).toEqual([
    { message: userText, session_id: undefined, messageId },
    { message: userText, session_id: undefined, messageId },
    { message: followup, session_id: sessionId, messageId: expect.any(String) },
  ])
  expect(sent[2].messageId).not.toBe(messageId)
  expect(actorRequests).toEqual([])
  expect(executes).toBe(0)
})

test("retains a refused new-chat draft, image and template and returns focus for an explicit retry", async ({ page }) => {
  const state = await fixture(page, true, true)
  const raw = "  preserve this exact new draft  "
  const editor = input(page)
  await openHomeTool(page, "任务模板")
  await page.getByTestId("home-dashboard").getByRole("button", { name: /^代码评审/ }).click()
  await expectComposerText(editor, reviewPrefill)
  // ProseMirror can restore its caret between fill's DOM selection and insert.
  // Use the editor's Select All command so its own selection is updated too.
  await editor.press("ControlOrMeta+a")
  expect(await editor.evaluate(element => element.ownerDocument.getSelection()?.toString())).toBe(reviewPrefill)
  await page.keyboard.insertText(raw)
  await expectComposerText(editor, raw)
  await pickImage(page, "pending.png")
  await expect(draftImage(page, "pending.png")).toBeVisible()
  try {
    await send(page).click()
    await expect.poll(() => state.posts.length).toBe(1)
    expect(state.executes).toBe(0)
    await expectComposerText(editor, raw)
    await expect(draftImage(page, "pending.png")).toBeVisible()
    expect(state.posts[0]).toMatchObject({
      message: raw.trim(),
      images: [expect.objectContaining({ name: "pending.png", type: "image/png", base64: pixel })],
    })
    expect(state.posts[0].session_id).toBeUndefined()
    expect(state.posts[0].system_prompt).toContain("For this session, operate in code review mode.")
  } finally {
    state.release()
  }
  await expect(page.getByRole("alert").filter({ hasText: "Fixture acknowledgement unavailable" })).toBeVisible()
  await expect(editor).toBeFocused()
  await expectComposerText(editor, raw)
  await expect(draftImage(page, "pending.png")).toBeVisible()
  expect(state.executes).toBe(0)
  await page.keyboard.press("Enter")
  expect(state.executes).toBe(0)
  await expect.poll(() => state.posts.length).toBe(2)
  expect(state.posts[1]).toMatchObject(state.posts[0])
  await expectComposerText(editor, "")
  await expect(draftImage(page, "pending.png")).toHaveCount(0)
  expect(state.runtime.pageErrors).toEqual([])
})

for (const edits of [false, true]) {
  test(`reconciles an acknowledged message with ${edits ? "newer" : "unchanged"} Skill, draft, and images`, async ({ page }) => {
    const state = await fixture(page, false)
    const editor = input(page)
    await pickSkill(page, "first-skill")
    await editor.fill("Original request")
    await pickImage(page, "before.png")
    await expect(draftImage(page, "before.png")).toBeVisible()
    try {
      await send(page).click()
      await expect.poll(() => state.posts.length).toBe(1)
      expect(state.posts[0]).toMatchObject({
        session_id: id, message: "Original request", selected_skill_ids: ["first-skill"],
        images: [expect.objectContaining({ name: "before.png", type: "image/png", base64: pixel })],
      })
      expect(state.executes).toBe(0)
      await expectComposerText(editor, "Original request")
      await expect(draftImage(page, "before.png")).toBeVisible()
      if (edits) {
        await pickSkill(page, "next-skill")
        await pickImage(page, "after.png")
        await expect(draftImage(page, "after.png")).toBeVisible()
        await editor.fill("A replacement draft")
      }
    } finally {
      state.release()
    }
    expect(state.executes).toBe(0)
    if (edits) {
      await expectComposerText(editor, "A replacement draft")
      await expect(surface(page).getByText("/next-skill", { exact: true })).toBeVisible()
      await expect(draftImage(page, "before.png")).toBeVisible()
      await expect(draftImage(page, "after.png")).toBeVisible()
    } else {
      await expectComposerText(editor, "")
      await expect(surface(page).getByRole("button", { name: "移除技能", exact: true })).toHaveCount(0)
      await expect(draftImage(page, "before.png")).toHaveCount(0)
    }
    expect(state.posts).toHaveLength(1)
    expect(state.runtime.errorResponses).toEqual([])
    expect(state.runtime.pageErrors).toEqual([])
  })
}

test("moves only the newer draft into the new session after its first message is acknowledged", async ({ page }) => {
  const state = await fixture(page, true)
  const editor = input(page)
  await editor.fill("First request with a held receipt")
  try {
    await send(page).click()
    await expect.poll(() => state.posts.length).toBe(1)
    expect(state.posts[0].session_id).toBeUndefined()
    expect(state.posts[0].message).toBe("First request with a held receipt")
    await editor.fill("Next draft after acknowledgement")
    expect(state.executes).toBe(0)
  } finally {
    state.release()
  }
  expect(state.executes).toBe(0)
  await expect(page.getByTestId("home-dashboard")).toHaveCount(0)
  await expect(page.locator("[data-pending-user-message]")).toHaveText("First request with a held receipt")
  await expectComposerText(editor, "Next draft after acknowledgement")

  await openNewChat(page)
  await expect(page.getByTestId("home-dashboard")).toBeVisible()
  await expectComposerText(editor, "")
  expect(state.posts).toHaveLength(1)
  expect(state.runtime.errorResponses).toEqual([])
  expect(state.runtime.pageErrors).toEqual([])
})

test("a delayed refusal does not take focus from the replacement chat", async ({ page }) => {
  const state = await fixture(page, false, true)
  await input(page).fill("A request from the chat I am leaving")
  const search = page.getByRole("textbox", { name: "搜索会话", exact: true })
  try {
    await send(page).click()
    await expect.poll(() => state.posts.length).toBe(1)
    await openNewChat(page)
    await input(page).fill("Keep the replacement chat's draft")
    await expect(input(page)).toHaveAttribute("aria-busy", "true")
    const menu = page.getByRole("banner").getByRole("button", { name: "菜单", exact: true })
    if (await menu.isVisible() && await menu.getAttribute("aria-expanded") === "false") {
      await menu.click()
      await expect(menu).toHaveAttribute("aria-expanded", "true")
    }
    await search.focus()
    await expect(search).toBeFocused()
  } finally {
    state.release()
  }
  await expect(input(page)).toHaveAttribute("aria-busy", "false")
  await expect(search).toBeFocused()
  await page.keyboard.press("Escape")
  await expectComposerText(input(page), "Keep the replacement chat's draft")
  expect(state.posts).toHaveLength(1)
  expect(state.executes).toBe(0)
  expect(state.runtime.pageErrors).toEqual([])
})

test("only the confirmed local transport skips Actor controls and background reads", async ({ page }, info) => {
  // The ID alone is insufficient. A negotiated send may still start an Actor.
  const sessionId = "local-chat-26c5e353-50ee-4073-ba40-039fb5cd8857"
  const created = "2026-12-01T12:00:00Z"
  const session = {
    id: sessionId, kind: "root", root_session_id: sessionId, title: "Transport check", title_version: 1,
    created_at: created, updated_at: created, last_activity_at: created, message_count: 0, is_running: false,
    model: "fixture-model", model_ref: { provider: "fixture-provider", model: "fixture-model" },
    thinking_mode: "standard", root_orchestration_only: false, live_model_selection: false, permission_mode: "default",
  }
  await page.addInitScript(id => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", "zh-CN")
    localStorage.setItem("lotus_next_last_session", id)
  }, sessionId)
  const observation = await installArtifactRuntime(page, standaloneScenario, [], {
    sessionId, serverVersion: "2026.12.5", sessionFeatures: ["session_compaction_status"],
  })
  let local = true
  const summary = () => local ? { ...session, chat_transport: "local-jsonl" }
    : { ...session, root_mode_birth_token: "a".repeat(64), root_mode_transition_epoch: 1 }
  await page.route("**/api/v1/sessions?*", route => {
    const sessions = new URL(route.request().url()).searchParams.get("kind") === "child" ? [] : [summary()]
    return route.fulfill({ json: { sessions, total: sessions.length, limit: 200, offset: 0, features: ["session_compaction_status"] } })
  })
  // Both details omit the metadata ETag. Only an Actor should report it missing.
  await page.route(`**/api/v1/sessions/${sessionId}`, route => route.fulfill({ json: { session: summary() } }))
  const requests: string[] = []
  for (const path of [`task/${sessionId}`, ...["guidance", "compact", "loop"].map(key => `sessions/${sessionId}/${key}`)]) {
    await page.route(`**/api/v1/${path}`, route => {
      requests.push(route.request().method() + " " + path)
      return route.fulfill({ status: 404, json: { error: "No such resource" } })
    })
  }
  await page.goto(standaloneScenario.entryUrl)
  const toolbar = page.locator("[data-composer-toolbar]")
  await expect(toolbar).toContainText("服务器已确认普通模式")
  await expect(toolbar).toContainText("权限固定")
  await expect(toolbar).not.toContainText("ETag")
  for (const command of ["/compact", "/loop status"]) {
    await input(page).fill(command)
    await send(page).click()
    await expect(page.getByText("本地普通会话不支持此操作。", { exact: true }).first()).toBeVisible()
    await expectComposerText(input(page), command)
  }
  await input(page).fill("")
  await page.reload()
  await expect(toolbar).toContainText("权限固定")
  await expect(toolbar).toContainText("服务器已确认普通模式")
  if (info.project.name === "desktop-chromium") {
    await page.route(`**/api/v1/sessions/${sessionId}/orchestration`, route => {
      if (local) requests.push("orchestration")
      return route.fulfill({ status: 404, json: {} })
    })
    const toggle = page.locator('button[aria-controls="right-workbench"]')
    await toggle.click()
    const workbench = page.locator("#right-workbench")
    const tab = workbench.getByRole("tab", { name: "检查器", exact: true })
    if (await tab.count()) await tab.click()
    else {
      await workbench.getByRole("button", { name: "打开工作面板标签页" }).click()
      await workbench.getByRole("menuitem", { name: "检查器", exact: true }).click()
    }
    await expect(workbench.locator("[data-organization]")).toBeVisible()
    await expect(workbench.locator("[data-actor-snapshot-panel]")).toHaveCount(0)
    await toggle.click()
  }
  expect(requests).toEqual([])

  local = false
  await page.reload()
  await expect(toolbar).toContainText("ETag")
  await expect.poll(() => [...new Set(requests)].sort()).toEqual([
    `GET sessions/${sessionId}/compact`, `GET sessions/${sessionId}/guidance`,
    `GET sessions/${sessionId}/loop`, `GET task/${sessionId}`,
  ])
  expect(observation.pageErrors).toEqual([])
})
