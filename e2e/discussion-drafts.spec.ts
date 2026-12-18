import { expect, test, type Page, type Request } from "@playwright/test"
import type { DiscussionBinding, DiscussionMessage, DiscussionPost } from "../src/services/discussions.js"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"

const roomA = { id: "draft-room-a", title: "草稿讨论 A" }
const roomB = { id: "draft-room-b", title: "草稿讨论 B" }
const reader = { id: "reader", name: "Lin", role: "维护者" }
const alpha = { id: "alpha", name: "Ada", role: "实现" }
const beta = { id: "beta", name: "Bea", role: "验证" }
type SendOutcome = "accepted" | "rejected" | "lost-ack"

const draftA = "请保留 A 的讨论草稿。"
const draftB = "B 的结论等复核后再发。"
const channel = (page: Page) => page.locator("[data-discussion-channel]")
const composer = (page: Page) => channel(page).getByRole("textbox", { name: "讨论消息", exact: true })

async function discussionFixture(page: Page, addRoutes?: () => Promise<void>, links: DiscussionBinding["local_members"] = []) {
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", "zh-CN")
    localStorage.setItem("lotus_next_last_session", "all-surface-session")
  })
  await installArtifactRuntime(page, standaloneScenario, [], { sessionFeatures: ["agent_discussions_v1", "agent_discussion_multi_mentions_v1"] })
  const bindings = [roomA, roomB].map((room): DiscussionBinding => ({ group_id: room.id, title: room.title, member: reader,
    local_members: room === roomA ? links : [], can_add_members: false, can_manage_members: false }))
  const submissions: { room: string; post: DiscussionPost }[] = []
  const accepted = new Map<string, Map<string, DiscussionMessage>>()
  let holdRead = false
  let loseNextResponse = false
  let heldResponse: Promise<SendOutcome> | undefined
  await page.route(/\/api\/v1\/discussions(?:[/?]|$)/, async route => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.pathname === "/api/v1/discussions") return route.fulfill({ json: bindings })
    const binding = bindings.find(entry => url.pathname === `/api/v1/discussions/${entry.group_id}`
      || url.pathname === `/api/v1/discussions/${entry.group_id}/messages`)
    if (!binding) return route.abort()
    const records = accepted.get(binding.group_id) ?? new Map<string, DiscussionMessage>()
    accepted.set(binding.group_id, records)
    if (request.method() === "POST") {
      const post = request.postDataJSON() as DiscussionPost
      submissions.push({ room: binding.group_id, post })
      const held = heldResponse
      heldResponse = undefined
      const outcome = held && await held
      if (outcome === "rejected") return route.fulfill({ status: 422, json: { message: "Fixture rejected the send" } })
      const previous = records.get(post.operation_id)
      if (previous) expect(post).toEqual(previous.post)
      const message = previous ?? { sequence: records.size + 1, created_at: "2026-12-08T00:00:00.000Z",
        kind: "human" as const, author: { ...binding.member }, post }
      records.set(post.operation_id, message)
      if (loseNextResponse || outcome === "lost-ack") {
        if (outcome === "lost-ack") holdRead = true
        loseNextResponse = false
        return route.abort("failed")
      }
      holdRead = false
      return route.fulfill({ json: message })
    }
    const history = holdRead ? [] : [...records.values()]
    return route.fulfill({ json: { group_id: binding.group_id, title: binding.title,
      members: [binding.member, alpha, beta], last_sequence: history.length,
      messages: history.filter(message => message.sequence > Number(url.searchParams.get("after"))) } })
  })
  await addRoutes?.()
  await page.goto(standaloneScenario.entryUrl)
  await expect(page.getByRole("heading", { name: "All-surface acceptance" })).toBeVisible()
  return { submissions, accepted, bindings,
    holdNextResponse() {
      const { promise, resolve } = Promise.withResolvers<SendOutcome>()
      heldResponse = promise
      return resolve
    },
    loseNextAcknowledgment() { loseNextResponse = true; holdRead = true },
    showAcceptedPosts() { holdRead = false },
  }
}

async function openSidebarIfNeeded(page: Page) {
  const menu = page.getByRole("button", { name: "菜单", exact: true })
  if (await menu.isVisible()) await menu.click()
}

async function openDiscussion(page: Page, room: typeof roomA) {
  await openSidebarIfNeeded(page)
  const row = page.getByRole("button", { name: room.title, exact: true })
  await expect(row).toBeEnabled()
  await row.click()
  await expect(channel(page).getByRole("heading", { name: room.title, exact: true })).toBeVisible()
}

async function enterDraft(page: Page, text: string, recipient: string) {
  await composer(page).fill(`@${recipient}`)
  await channel(page).getByRole("listbox").getByRole("option", { name: new RegExp(recipient) }).click()
  await composer(page).fill(text)
}

test("Discussion shortcuts keep drafts separate and search a bounded list by keyboard", async ({ page }, info) => {
  const birth = "2026-09-03T00:00:00.000Z"
  const sessions = Array.from({ length: 24 }, (_, index) => {
    const id = index ? `linked-${index}` : "all-surface-session"
    return {
      id, kind: "root", root_session_id: id, spawn_depth: 0, created_at: birth, updated_at: birth,
      last_activity_at: birth, message_count: 0, model: "fixture-model",
      model_ref: { provider: "fixture-provider", model: "fixture-model" },
      title: index ? `设计复核 ${index} — ${"讨论进度".repeat(10)}` : "All-surface acceptance",
    }
  })
  const links = sessions.map(({ id }, index) => ({
    member_id: index ? `member-${index}` : reader.id, session_id: id, session_birth: birth,
  }))
  await discussionFixture(page, async () => {
    await page.route(/\/api\/v1\/(?:sessions|history)(?:[/?]|$)/, route => {
      const url = new URL(route.request().url())
      if (url.pathname === "/api/v1/sessions" && url.searchParams.get("kind") !== "child") {
        return route.fulfill({ json: { sessions, total: sessions.length, offset: 0, limit: 200,
          features: ["agent_discussions_v1", "agent_discussion_multi_mentions_v1"] } })
      }
      const target = sessions.find(session => url.pathname === `/api/v1/sessions/${session.id}`)
      if (target) return route.fulfill({ json: { session: target }, headers: { ETag: '"1"' } })
      if (url.pathname === "/api/v1/history/linked-23") return route.fulfill({ json: {
        session_id: "linked-23", messages: [], is_delta: false, total_message_count: 0,
      } })
      return route.fallback()
    })
  }, links)
  const chat = page.getByRole("textbox", { name: "消息", exact: true })
  await chat.fill("会话里的草稿")
  await openDiscussion(page, roomA)
  await composer(page).fill(draftA)
  await openSidebarIfNeeded(page)
  const toggle = page.locator(`[data-discussion-links-toggle="${roomA.id}"]`)
  await expect(toggle).toHaveAttribute("aria-expanded", "false")
  await toggle.press("Space")
  const tree = page.locator(`[data-discussion-links="${roomA.id}"]`)
  await expect(tree.locator("[data-linked-session]")).toHaveCount(3)
  expect(await tree.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true)
  await info.attach("Linked session preview", { body: await tree.screenshot(), contentType: "image/png" })
  await tree.getByRole("button", { name: /查看全部 24/ }).press("Enter")
  const search = page.getByRole("combobox", { name: "搜索会话" })
  await expect(page.getByRole("option")).toHaveCount(5)
  await search.fill("设计复核 23")
  await expect(page.getByRole("option")).toHaveCount(1)
  await search.press("ArrowDown")
  await search.press("Enter")
  await expect(page.getByRole("heading", { name: sessions[23].title })).toBeVisible()
  await expect(chat).toHaveText("")
  await openDiscussion(page, roomA)
  await expect(composer(page)).toHaveValue(draftA)
  await openSidebarIfNeeded(page)
  if (await toggle.getAttribute("aria-expanded") === "false") await toggle.press("Enter")
  await tree.locator('[data-linked-session="all-surface-session"]').click()
  await expect(chat).toContainText("会话里的草稿")
})

test("restores separate room drafts and mentions while switching discussions", async ({ page }) => {
  const fixture = await discussionFixture(page)
  await openDiscussion(page, roomA)
  await enterDraft(page, draftA, alpha.name)
  await openDiscussion(page, roomB)
  await enterDraft(page, draftB, beta.name)
  await openDiscussion(page, roomA)
  await expect(composer(page)).toHaveValue(draftA)
  await expect(channel(page).getByRole("button", { name: /Ada/ })).toBeVisible()
  await expect(channel(page).getByRole("button", { name: /Bea/ })).toHaveCount(0)
  await openDiscussion(page, roomB)
  await expect(composer(page)).toHaveValue(draftB)
  await expect(channel(page).getByRole("button", { name: /Bea/ })).toBeVisible()
  expect(fixture.submissions).toHaveLength(0)
})

test("retries a committed post with the original identity after a lost acknowledgment and room switch", async ({ page }) => {
  const fixture = await discussionFixture(page)
  await openDiscussion(page, roomA)
  await enterDraft(page, draftA, alpha.name)
  fixture.loseNextAcknowledgment()
  await channel(page).getByRole("button", { name: "发送消息", exact: true }).click()
  await expect(channel(page).getByRole("alert")).toBeVisible()
  await openDiscussion(page, roomB)
  await enterDraft(page, draftB, beta.name)
  await openDiscussion(page, roomA)
  expect(fixture.submissions).toHaveLength(1)

  await expect(composer(page)).toHaveValue(draftA)
  await channel(page).getByRole("button", { name: "重试发送", exact: true }).click()
  await expect.poll(() => fixture.submissions.length).toBe(2)
  expect([...fixture.accepted.get(roomA.id)!.keys()]).toHaveLength(1)
  expect(fixture.submissions[1]).toEqual(fixture.submissions[0])
  await expect(composer(page)).toHaveValue("")
  await expect(channel(page).locator("[data-discussion-message]")).toHaveCount(1)
  await openDiscussion(page, roomB)
  await expect(composer(page)).toHaveValue(draftB)
})

test("reconciles an accepted post from history without clearing a newer draft", async ({ page }) => {
  const fixture = await discussionFixture(page)
  await openDiscussion(page, roomA)
  await enterDraft(page, draftA, alpha.name)
  fixture.loseNextAcknowledgment()
  await channel(page).getByRole("button", { name: "发送消息", exact: true }).click()
  await expect(channel(page).getByRole("button", { name: "重试发送", exact: true })).toBeVisible()
  const newer = "这是 A 尚未发送的更新。"
  await composer(page).fill(newer)
  await openDiscussion(page, roomB)
  fixture.showAcceptedPosts()
  await openDiscussion(page, roomA)

  await expect(channel(page).locator("[data-discussion-message]")).toHaveCount(1)
  await expect(channel(page).getByRole("button", { name: "重试发送", exact: true })).toHaveCount(0)
  await expect(composer(page)).toHaveValue(newer)
  expect(fixture.submissions).toHaveLength(1)
  await channel(page).getByRole("button", { name: "发送消息", exact: true }).click()
  await expect.poll(() => fixture.submissions.length).toBe(2)
  expect(fixture.submissions[1]!.post).toMatchObject({ text: newer, mention: alpha.id })
  expect(fixture.submissions[1]!.post.operation_id).not.toBe(fixture.submissions[0]!.post.operation_id)
  await expect(composer(page)).toHaveValue("")
})

test("recovers native discussion drafts after reload and confines them to the same reader", async ({ page }) => {
  await page.addInitScript((port) => {
    Object.assign(window, { __TAURI_INTERNALS__: { invoke: async () => null }, __BAMBOO_BACKEND_PORT__: port })
  }, Number(new URL(standaloneScenario.origin).port))
  const fixture = await discussionFixture(page)
  await openDiscussion(page, roomB)
  await enterDraft(page, draftB, beta.name)
  await openDiscussion(page, roomA)
  await enterDraft(page, draftA, alpha.name)
  fixture.loseNextAcknowledgment()
  await channel(page).getByRole("button", { name: "发送消息", exact: true }).click()
  await expect(channel(page).getByRole("button", { name: "重试发送", exact: true })).toBeVisible()

  await page.reload()
  await expect(page.getByRole("heading", { name: "All-surface acceptance" })).toBeVisible()
  await openDiscussion(page, roomB)
  await expect(composer(page)).toHaveValue(draftB)
  await expect(channel(page).getByRole("button", { name: /Bea/ })).toBeVisible()
  await openDiscussion(page, roomA)
  await expect(composer(page)).toHaveValue(draftA)
  await expect(channel(page).getByRole("button", { name: /Ada/ })).toBeVisible()
  expect(fixture.submissions).toHaveLength(1)
  await channel(page).getByRole("button", { name: "重试发送", exact: true }).click()
  await expect.poll(() => fixture.submissions.length).toBe(2)
  expect(fixture.submissions[1]).toEqual(fixture.submissions[0])
  await expect(composer(page)).toHaveValue("")

  const parked = "http://127.0.0.1:4179/draft-workspace-parking"
  await page.route(parked, route => route.fulfill({ contentType: "text/html; charset=utf-8", body: "<!doctype html><h1>工作区已停放</h1>" }))
  await page.goto(parked)
  await expect(page.getByRole("heading", { name: "工作区已停放" })).toBeVisible()
  await page.goBack()
  await expect(page.getByRole("heading", { name: /All-surface acceptance|草稿讨论 A/ })).toBeVisible()
  await openDiscussion(page, roomB)
  await expect(composer(page)).toHaveValue(draftB)

  fixture.bindings[1]!.member = { ...reader, id: "another-reader" }
  await page.reload()
  await expect(page.getByRole("heading", { name: "All-surface acceptance" })).toBeVisible()
  await openDiscussion(page, roomB)
  await expect(composer(page)).toHaveValue("")
  await expect(channel(page).getByRole("button", { name: /Bea/ })).toHaveCount(0)
  expect(fixture.submissions).toHaveLength(2)
})

const heldOutcomes = ["accepted", "rejected", "lost-ack"] as const

for (const outcome of heldOutcomes) {
  test(`keeps navigation and newer drafts intact when a held post is ${outcome}`, async ({ page }) => {
    const fixture = await discussionFixture(page)
    await openDiscussion(page, roomB)
    await enterDraft(page, draftB, beta.name)
    await openDiscussion(page, roomA)
    await enterDraft(page, draftA, alpha.name)
    const release = fixture.holdNextResponse()
    const newer = "A 的新草稿，准备发给另一位成员。"
    try {
      await channel(page).getByRole("button", { name: "发送消息", exact: true }).click()
      await expect.poll(() => fixture.submissions.length).toBe(1)
      expect(fixture.submissions[0]).toMatchObject({ room: roomA.id, post: { text: draftA, mention: alpha.id } })

      await openDiscussion(page, roomB)
      await expect(composer(page)).toHaveValue(draftB)
      await expect(channel(page).getByRole("button", { name: /Bea/ })).toBeVisible()
      await expect(channel(page).getByText("发送中…", { exact: true })).toHaveCount(0)
      await expect(channel(page).getByRole("button", { name: "重试发送", exact: true })).toHaveCount(0)
      await openSidebarIfNeeded(page)
      await page.getByRole("button", { name: "All-surface acceptance", exact: true }).click()
      await expect(page.getByRole("heading", { name: "All-surface acceptance" })).toBeVisible()
      await openDiscussion(page, roomA)
      await expect(composer(page)).toHaveValue(draftA)
      await expect(channel(page).getByText("发送中…", { exact: true })).toBeVisible()
      await channel(page).getByRole("button", { name: /Ada/ }).click()
      await enterDraft(page, newer, beta.name)

      const matchesHeldPost = (request: Request) =>
        request.method() === "POST" && request.url().endsWith(`/discussions/${roomA.id}/messages`)
      const completed = outcome === "lost-ack"
        ? page.waitForEvent("requestfailed", { predicate: matchesHeldPost })
        : page.waitForEvent("requestfinished", { predicate: matchesHeldPost })
      release(outcome)
      await completed
      if (outcome === "lost-ack") {
        await expect(channel(page).getByRole("button", { name: "重试发送", exact: true })).toBeVisible()
        await expect(composer(page)).toHaveValue(newer)
        expect(fixture.submissions).toHaveLength(1)
        fixture.showAcceptedPosts()
      }
      if (outcome === "rejected") await expect(channel(page).getByRole("alert")).toHaveText("Fixture rejected the send")
      await expect(channel(page).getByRole("button", { name: "发送消息", exact: true })).toBeEnabled()
      await expect(channel(page).locator("[data-discussion-message]")).toHaveCount(outcome === "rejected" ? 0 : 1)
      await expect(channel(page).getByRole("button", { name: "重试发送", exact: true })).toHaveCount(0)
      await expect(composer(page)).toHaveValue(newer)
      await expect(channel(page).getByRole("button", { name: /Bea/ })).toBeVisible()
      await expect(channel(page).getByRole("button", { name: /Ada/ })).toHaveCount(0)

      // Reopen both rooms so a detached draft writer cannot hide behind an already-rendered composer.
      await openDiscussion(page, roomB)
      await expect(composer(page)).toHaveValue(draftB)
      await expect(channel(page).getByRole("button", { name: /Bea/ })).toBeVisible()
      await openDiscussion(page, roomA)
      await expect(composer(page)).toHaveValue(newer)
      await expect(channel(page).getByRole("button", { name: /Bea/ })).toBeVisible()
      await expect(channel(page).getByRole("button", { name: "重试发送", exact: true })).toHaveCount(0)
      expect(fixture.accepted.get(roomA.id)?.size).toBe(outcome === "rejected" ? 0 : 1)
      expect(fixture.submissions).toHaveLength(1)
    } finally {
      release("rejected")
    }
  })
}

test("opens a project Work board during a held discussion send and keeps it open after acknowledgment", async ({ page }) => {
  const project = {
    id: "discussion-board", name: "Discussion coordination", status: "active",
    revision: 1, resource_revision: 1, schema_version: 3, project_path: "/fixture/discussion",
    project_path_status: "configured", workspace_count: 0, workspace_bindings: [],
    created_at: "2026-12-08T00:00:00.000Z", updated_at: "2026-12-08T00:00:00.000Z",
    sidebar: { sections: [], session_sections: {}, hidden_legacy: false },
  }
  const fixture = await discussionFixture(page, async () => {
    await page.addInitScript(() => localStorage.setItem("lotus.sidebar.grouping-mode.v1", "project"))
    await page.route("**/api/v1/projects", route => route.fulfill({ json: { projects: [project] } }))
    await page.route(`**/api/v1/projects/${project.id}`, route => route.fulfill({ json: project }))
    await page.route(`**/api/v1/projects/${project.id}/scan`, route => route.fulfill({ status: 404, json: {} }))
    await page.route("**/api/v1/tickets/sprints/list", route => route.fulfill({ status: 404, json: {} }))
    await page.route("**/api/v1/tickets/project-board", route => route.fulfill({ json: {
      snapshot: { commit: "discussion-board-snapshot", seq: 1, authority_epoch: 1 },
      index_seq: 1, coverage: "authoritative_scope", truncated: false, omitted_count: 0, next_cursor: null,
      data: { project_id: project.id, rows: [], counts: { todo: 0, doing: 0, testing: 0, done: 0, blocked: 0, cancelled: 0, total: 0 } },
    } }))
  })
  await openDiscussion(page, roomA)
  await enterDraft(page, draftA, alpha.name)
  const release = fixture.holdNextResponse()
  try {
    await channel(page).getByRole("button", { name: "发送消息", exact: true }).click()
    await expect.poll(() => fixture.submissions.length).toBe(1)
    await openSidebarIfNeeded(page)
    await page.getByRole("button", { name: `${project.name} 工单看板`, exact: true }).click()
    const board = page.getByTestId("project-work-board")
    await expect(board).toBeVisible()
    const completed = page.waitForEvent("requestfinished", { predicate: request =>
      request.method() === "POST" && request.url().endsWith(`/discussions/${roomA.id}/messages`) })
    release("accepted")
    await completed
    await expect(board).toBeVisible()
    await page.getByRole("button", { name: /返回聊天|关闭工单看板/ }).click()
    await expect(board).toBeHidden()
    await openDiscussion(page, roomA)
    await expect(composer(page)).toHaveValue("")
    await expect(channel(page).locator("[data-discussion-message]")).toHaveCount(1)
    expect(fixture.submissions).toHaveLength(1)
  } finally {
    release("rejected")
  }
})

test("opens global New Chat while a discussion send is awaiting acknowledgment", async ({ page }) => {
  const fixture = await discussionFixture(page)
  await openDiscussion(page, roomA)
  await enterDraft(page, draftA, alpha.name)
  const release = fixture.holdNextResponse()
  try {
    await channel(page).getByRole("button", { name: "发送消息", exact: true }).click()
    await expect.poll(() => fixture.submissions.length).toBe(1)
    await openSidebarIfNeeded(page)
    await page.getByRole("button", { name: "新建会话", exact: true }).first().click()
    await expect(channel(page)).toHaveCount(0)
    await expect(page.locator("[data-composer-editor]")).toBeVisible()
    const completed = page.waitForEvent("requestfinished", { predicate: request =>
      request.method() === "POST" && request.url().endsWith(`/discussions/${roomA.id}/messages`) })
    release("accepted")
    await completed
    await expect(channel(page)).toHaveCount(0)
    await expect(page.locator("[data-composer-editor]")).toBeVisible()
    expect(fixture.submissions).toHaveLength(1)
  } finally {
    release("rejected")
  }
})
