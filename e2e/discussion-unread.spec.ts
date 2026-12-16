import { expect, test, type Page } from "@playwright/test"
import type { DiscussionBinding, DiscussionMember, DiscussionMessage } from "../src/services/discussions.js"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"

const reader = { id: "reader-1", name: "Lin", role: "协调" }
const agent = { id: "agent-1", name: "Ada", role: "记录" }
const guest: DiscussionMember = { id: "guest-1", name: "Bo", role: "", guest_kind: "human" }
const roomA = "unread-room-a"
const roomB = "unread-room-b"
const row = (page: Page, group: string) => page.locator(`[data-discussion-row="${group}"]`)
const channel = (page: Page) => page.locator("[data-discussion-channel]")
const message = (page: Page, sequence: number) => channel(page).locator(`[data-discussion-message="${sequence}"]`)
const markRead = (page: Page) => channel(page).getByRole("button", { name: "标为已读", exact: true })

async function showSidebar(page: Page, group: string) {
  const menu = page.getByRole("button", { name: "菜单", exact: true })
  if (!await menu.isVisible()) return
  const sidebar = page.getByRole("complementary", { name: "会话", exact: true })
  if (await sidebar.evaluate(element => element.classList.contains("-translate-x-full"))) await menu.click()
  await expect(row(page, group)).toBeInViewport()
}

async function openRoom(page: Page, group: string) {
  await showSidebar(page, group)
  await row(page, group).click()
  await expect(channel(page)).toBeVisible()
}

function makeBinding(group_id: string, title: string): DiscussionBinding {
  return { group_id, title, member: reader, local_members: [], can_add_members: false }
}

async function unreadFixture(page: Page, { groups = 2, supported = true, existing = 0, withProject = false, withUnreadSession = false } = {}) {
  await page.addInitScript(project => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", "zh-CN")
    localStorage.setItem("lotus_next_last_session", "all-surface-session")
    if (project) localStorage.setItem("lotus.sidebar.grouping-mode.v1", "project")
  }, withProject)
  const sessionFeatures = ["agent_discussions_v1"]
  if (supported) sessionFeatures.push("agent_discussion_activity_v1")
  const observation = await installArtifactRuntime(page, standaloneScenario, [], { sessionFeatures })
  if (withUnreadSession) {
    const sessions = ["all-surface-session", "unread-fixture-session"].map((id, index) => ({
      id, title: index ? "待查看会话" : "All-surface acceptance", title_version: 1,
      kind: "root", root_session_id: id, parent_session_id: null,
      model: "fixture-model", model_ref: { provider: "fixture-provider", model: "fixture-model" },
      created_at: "2026-12-08T00:00:00Z", updated_at: "2026-12-08T00:00:00Z",
      last_activity_at: "2026-12-08T00:00:00Z", message_count: index ? 1 : 0,
      is_running: false, last_run_status: "completed", has_pending_question: false, permission_mode: "default",
    }))
    await page.route(/\/api\/v1\/sessions(?:\?|$)/, route => route.fulfill({
      json: { sessions, total: sessions.length, limit: 200, offset: 0, features: sessionFeatures },
    }))
  }
  if (withProject) {
    const project = {
      id: "unread-fixture-project", name: "编辑测试项目", status: "active", revision: 1, resource_revision: 1,
      schema_version: 3, project_path: "/fixture/project", project_path_status: "configured", workspace_count: 1,
      created_at: "2026-12-08T00:00:00Z", updated_at: "2026-12-08T00:00:00Z", workspace_bindings: [],
      sidebar: { sections: [], session_sections: {}, hidden_legacy: false },
    }
    await page.route("**/api/v1/projects", route => route.fulfill({ json: { projects: [project] } }))
    await page.route(`**/api/v1/projects/${project.id}`, route => route.fulfill({ json: project }))
  }
  const bindings = [makeBinding(roomA, "发布交接"), makeBinding(roomB, "发布交接"),
    ...Array.from({ length: groups - 2 }, (_, index) => makeBinding(`extra-room-${index}`, `其他讨论 ${index}`))]
  const history = new Map(bindings.map(({ group_id }) => [group_id, [] as DiscussionMessage[]]))
  const reads: { group: string; after: number | null }[] = []
  const activityRequests: string[] = []
  const excluded = new Set<string>()
  const summaryThrough = new Map<string, number>()
  let activityAvailable = true
  const publish = (group: string, author: DiscussionMember, kind: DiscussionMessage["kind"], text?: string) => {
    const messages = history.get(group)!
    const sequence = messages.length + 1
    const post = { operation_id: `${group}:${sequence}`, text: text ?? `讨论消息 ${sequence}`, mention: null }
    const next: DiscussionMessage = { sequence, author, kind, post, created_at: "2026-12-08T10:00:00Z" }
    messages.push(next)
    return next
  }
  for (let index = 0; index < existing; index++) publish(roomB, agent, "agent")
  await page.route(/\/api\/v1\/discussions(?:[/?]|$)/, async route => {
    const url = new URL(route.request().url())
    const parts = url.pathname.split("/")
    const group = parts[4]
    if (!group) return route.fulfill({ json: bindings })
    if (group === "activity") {
      activityRequests.push(url.search)
      if (!activityAvailable) return route.fulfill({ status: 503, json: { message: "Unavailable" } })
      return route.fulfill({ json: bindings.filter(binding => !excluded.has(binding.group_id)).map(binding => {
        const messages = history.get(binding.group_id)!.slice(0, summaryThrough.get(binding.group_id))
        return {
          group_id: binding.group_id, member_id: binding.member.id, last_sequence: messages.length,
          last_incoming_sequence: messages.findLast(entry => entry.kind !== "human" ||
            entry.author.id !== binding.member.id)?.sequence ?? 0,
        }
      }) })
    }
    const binding = bindings.find(item => item.group_id === group)
    if (!binding || excluded.has(group)) return route.fulfill({ status: 404 })
    if (route.request().method() === "POST" && parts[5] === "messages") {
      const post = route.request().postDataJSON() as DiscussionMessage["post"]
      const entry = publish(group, binding.member, "human", post.text)
      entry.post = post
      return route.fulfill({ json: entry })
    }
    const after = url.searchParams.has("after") ? Number(url.searchParams.get("after")) : null
    reads.push({ group, after })
    const messages = history.get(group)!
    return route.fulfill({ json: {
      group_id: group, title: binding.title, members: [binding.member, agent, guest], last_sequence: messages.length,
      messages: after === null ? messages.slice(-32) : messages.slice(after, after + 32),
    } })
  })
  await page.goto(standaloneScenario.entryUrl)
  await expect(page.getByRole("heading", { name: "All-surface acceptance" })).toBeVisible()
  return { activityRequests, reads, bindings, excluded, publish, observation,
    limitSummary(group: string, through: number) { summaryThrough.set(group, through) },
    lastSequence: (group: string) => history.get(group)!.length, setActivityAvailable: (enabled: boolean) => {
    activityAvailable = enabled
  } }
}

async function setDocumentVisibility(page: Page, visibility: "visible" | "hidden") {
  await page.evaluate(state => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state })
    document.dispatchEvent(new Event("visibilitychange"))
  }, visibility)
}

test("a closed discussion gains one accessible unread marker and clears it after display", async ({ page }) => {
  const fixture = await unreadFixture(page, { groups: 16 })
  await showSidebar(page, roomB)
  await expect(row(page, roomB)).toBeVisible()
  await expect.poll(() => fixture.activityRequests.length).toBeGreaterThan(0)
  const requestsBeforePost = fixture.activityRequests.length
  await expect(row(page, roomB)).not.toHaveAccessibleDescription("未读消息")
  fixture.publish(roomB, agent, "agent")
  fixture.publish(roomB, guest, "human")
  await expect(row(page, roomB)).toHaveAccessibleDescription("未读消息")
  await expect(row(page, roomA)).not.toHaveAccessibleDescription("未读消息")
  expect(fixture.reads).toEqual([])
  expect(fixture.activityRequests.every(query => query === "")).toBe(true)
  expect(fixture.activityRequests.length - requestsBeforePost).toBeLessThanOrEqual(2)

  await setDocumentVisibility(page, "hidden")
  await openRoom(page, roomB)
  await expect(message(page, 2)).toBeInViewport()
  await expect(markRead(page)).toBeVisible()
  await setDocumentVisibility(page, "visible")
  await expect(markRead(page)).toHaveCount(0)
  await showSidebar(page, roomB)
  await expect(row(page, roomB)).not.toHaveAccessibleDescription("未读消息")
  expect(fixture.observation.pageErrors).toEqual([])
})

test("leaves a latest-window gap unread through older paging and own posts", async ({ page }) => {
  const fixture = await unreadFixture(page, { existing: 45 })
  await expect.poll(() => fixture.activityRequests.length).toBeGreaterThan(0)
  await openRoom(page, roomA)
  for (let index = 0; index < 75; index++) fixture.publish(roomB, agent, "agent")
  await showSidebar(page, roomB)
  await expect(row(page, roomB)).toHaveAccessibleDescription("未读消息")
  await openRoom(page, roomB)
  await expect(message(page, 120)).toBeInViewport()
  expect(fixture.reads.filter(read => read.group === roomB && read.after !== 120)).toEqual([{ group: roomB, after: null }])
  await expect(markRead(page)).toBeVisible()

  const viewport = channel(page).locator("[data-history-viewport]")
  await viewport.hover()
  await page.mouse.wheel(0, -15000)
  const earlier = channel(page).getByRole("button", { name: "加载更早消息", exact: true })
  await expect(earlier).toBeInViewport()
  await earlier.click()
  await expect.poll(() => fixture.reads.some(read => read.group === roomB && read.after === 56)).toBe(true)
  await expect(earlier).toBeEnabled()
  await expect(message(page, 120)).not.toBeInViewport()
  await expect(markRead(page)).toBeVisible()

  await channel(page).getByRole("textbox", { name: "讨论消息", exact: true }).fill("我自己的回复")
  await channel(page).getByRole("button", { name: "发送消息", exact: true }).click()
  await expect.poll(() => fixture.lastSequence(roomB)).toBe(121)
  await expect(message(page, 121)).not.toBeInViewport()
  await expect(markRead(page)).toBeVisible()
  await markRead(page).click()
  await expect(markRead(page)).toHaveCount(0)
  await showSidebar(page, roomB)
  await expect(row(page, roomB)).not.toHaveAccessibleDescription("未读消息")
})

test("mark as read covers the confirmed transcript while its activity summary is behind", async ({ page }) => {
  const fixture = await unreadFixture(page, { existing: 45 })
  await expect.poll(() => fixture.activityRequests.length).toBeGreaterThan(0)
  await openRoom(page, roomA)
  fixture.limitSummary(roomB, 119)
  for (let index = 0; index < 74; index++) fixture.publish(roomB, agent, "agent")
  await showSidebar(page, roomB)
  await expect(row(page, roomB)).toHaveAccessibleDescription("未读消息")
  await openRoom(page, roomB)
  await expect(message(page, 119)).toBeInViewport()
  await expect(markRead(page)).toBeVisible()

  const viewport = channel(page).locator("[data-history-viewport]")
  await viewport.hover()
  await page.mouse.wheel(0, -15000)
  await expect(message(page, 119)).not.toBeInViewport()
  // The independently fetched transcript now knows about 120, but it was never visible.
  fixture.publish(roomB, agent, "agent")
  await expect.poll(() => fixture.reads.some(read => read.group === roomB && read.after === 120)).toBe(true)
  await expect(message(page, 120)).not.toBeInViewport()
  const key = "lotus-next.discussion-read.v1:" + JSON.stringify([standaloneScenario.origin + "/api/v1", roomB, reader.id])
  const readThrough = () => page.evaluate(key => localStorage.getItem(key), key)
  // The unseen gap still matters to passive reading; only the explicit action may skip it.
  expect(await readThrough()).toBe("45")
  await markRead(page).click()
  await expect(markRead(page)).toHaveCount(0)
  await showSidebar(page, roomB)
  await expect(row(page, roomB)).not.toHaveAccessibleDescription("未读消息")
  const caughtUp = page.waitForResponse(response => response.url().includes("/api/v1/discussions/activity"))
  fixture.limitSummary(roomB, 120)
  await setDocumentVisibility(page, "visible")
  const response = await caughtUp
  expect(await response.json()).toContainEqual(expect.objectContaining({ group_id: roomB, last_sequence: 120 }))
  // A summary-only update must not recreate the marker. Check the explicit boundary too,
  // so a too-early assertion before the browser processes the response cannot pass.
  await expect.poll(readThrough).toBe("120")
  await expect(row(page, roomB)).not.toHaveAccessibleDescription("未读消息")

  fixture.publish(roomB, agent, "agent")
  fixture.limitSummary(roomB, 121)
  await setDocumentVisibility(page, "visible")
  await expect(row(page, roomB)).toHaveAccessibleDescription("未读消息")
  expect(await readThrough()).toBe("120")
})

test("discussion and ordinary session use the same leading unread dot", async ({ page }) => {
  const fixture = await unreadFixture(page, { withUnreadSession: true })
  await expect.poll(() => fixture.activityRequests.length).toBeGreaterThan(0)
  await showSidebar(page, roomB)
  const discussion = row(page, roomB)
  const session = page.getByRole("button", { name: "待查看会话", exact: true })
  await expect(session).toHaveAccessibleDescription("未读消息")
  fixture.publish(roomB, agent, "agent")
  await setDocumentVisibility(page, "visible")
  await expect(discussion).toHaveAccessibleDescription("未读消息")
  await expect(discussion).toHaveAccessibleName("发布交接")
  await expect(session).toHaveAccessibleName("待查看会话")
  await expect(discussion.locator("svg.lucide-hash")).toBeVisible()

  const dot = '[data-sidebar-unread-dot], span[aria-hidden="true"].rounded-full.bg-primary'
  const discussionDot = discussion.locator(dot)
  const sessionDot = session.locator(dot)
  await expect(discussionDot).toBeVisible()
  await expect(sessionDot).toBeVisible()
  await expect(discussionDot).toHaveAttribute("aria-hidden", "true")
  await expect(sessionDot).toHaveAttribute("aria-hidden", "true")
  const [discussionDotBox, sessionDotBox, discussionTitle, sessionTitle] = await Promise.all([
    discussionDot.boundingBox(), sessionDot.boundingBox(),
    discussion.getByText("发布交接", { exact: true }).boundingBox(),
    session.getByText("待查看会话", { exact: true }).boundingBox(),
  ])
  // The sliding drawer can introduce subpixel rounding in Chromium's viewport coordinates.
  expect(discussionDotBox!.width).toBeCloseTo(sessionDotBox!.width, 2)
  expect(discussionDotBox!.height).toBeCloseTo(sessionDotBox!.height, 2)
  expect(discussionDotBox!.x + discussionDotBox!.width / 2).toBeLessThan(discussionTitle!.x)
  expect(sessionDotBox!.x + sessionDotBox!.width / 2).toBeLessThan(sessionTitle!.x)
})

test("keeps unread through reconnect and remount and scopes it to the current reader and membership", async ({ page }) => {
  const fixture = await unreadFixture(page)
  await expect.poll(() => fixture.activityRequests.length).toBeGreaterThan(0)
  await showSidebar(page, roomB)
  const beforeDisconnect = fixture.activityRequests.length
  fixture.setActivityAvailable(false)
  fixture.publish(roomB, guest, "human")
  await expect.poll(() => fixture.activityRequests.length).toBeGreaterThan(beforeDisconnect)
  await expect(row(page, roomB)).not.toHaveAccessibleDescription("未读消息")
  fixture.setActivityAvailable(true)
  await expect(row(page, roomB)).toHaveAccessibleDescription("未读消息")

  await page.reload()
  await showSidebar(page, roomB)
  await expect(row(page, roomB)).toHaveAccessibleDescription("未读消息")
  const newReader = fixture.bindings.find(binding => binding.group_id === roomB)!
  newReader.member = { ...reader, id: "reader-2" }
  const beforeSwitch = fixture.activityRequests.length
  await page.reload()
  await showSidebar(page, roomB)
  await expect.poll(() => fixture.activityRequests.length).toBeGreaterThan(beforeSwitch)
  await expect(row(page, roomB)).not.toHaveAccessibleDescription("未读消息")
  fixture.publish(roomB, newReader.member, "agent")
  await expect(row(page, roomB)).toHaveAccessibleDescription("未读消息")

  fixture.excluded.add(roomB)
  await expect(row(page, roomB)).not.toHaveAccessibleDescription("未读消息")
  expect(fixture.reads).toEqual([])
})

test("leaves unread unavailable on a Host without the activity contract", async ({ page }) => {
  const fixture = await unreadFixture(page, { supported: false, existing: 2 })
  await showSidebar(page, roomB)
  await expect(row(page, roomB)).not.toHaveAccessibleDescription("未读消息")
  await openRoom(page, roomB)
  await expect(message(page, 2)).toBeInViewport()
  await expect.poll(() => fixture.reads.length).toBeGreaterThan(1)
  await expect(markRead(page)).toHaveCount(0)
  expect(fixture.activityRequests).toEqual([])
})

test("keeps a displayed discussion unread behind the project editor", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-chromium", "Desktop sidebar project editor")
  const fixture = await unreadFixture(page, { withProject: true })
  await expect.poll(() => fixture.activityRequests.length).toBeGreaterThan(0)
  await openRoom(page, roomB)
  await page.getByRole("button", { name: "编辑测试项目 项目操作", exact: true }).click()
  await page.getByRole("menuitem", { name: "编辑项目", exact: true }).click()
  const editor = page.getByRole("dialog", { name: "编辑项目", exact: true })
  await expect(editor.getByRole("textbox", { name: "项目名称", exact: true })).toHaveValue("编辑测试项目")
  fixture.publish(roomB, agent, "agent")
  await expect(message(page, 1)).toBeInViewport()
  await expect.poll(() => fixture.reads.some(read => read.group === roomB && read.after === 1)).toBe(true)
  const key = "lotus-next.discussion-read.v1:" + JSON.stringify([standaloneScenario.origin + "/api/v1", roomB, reader.id])
  const readThrough = () => page.evaluate(key => localStorage.getItem(key), key)
  expect(await readThrough()).toBe("0")

  await page.keyboard.press("Escape")
  await expect(editor).toBeHidden()
  await expect.poll(readThrough).toBe("1")
})
