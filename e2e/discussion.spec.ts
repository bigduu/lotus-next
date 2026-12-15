import { expect, test, type FrameLocator, type Page, type TestInfo } from "@playwright/test"
import { embeddedScenario, installArtifactRuntime, standaloneScenario, type ArtifactScenario } from "./support/artifactRuntime.js"
import { openProcessActivities } from "./support/processActivity.js"
import type { DiscussionBinding, DiscussionMember, DiscussionMessage, DiscussionPost, DiscussionSettings } from "../src/services/discussions.js"
import type { PatchProjectRequest, ProjectManifest, ProjectSidebar } from "../src/services/project/types.js"

const feature = "agent_discussions_v1"
const title = "分页方案评审"
const implementer = { id: "implementer", name: "实现 Agent", role: "实现游标分页并维护接口兼容" }
const reviewer = { id: "reviewer", name: "评审 Agent", role: "检查空页、重复游标和回归风险" }
const editedRole = "检查边界条件，先复现问题再给结论"
const birth = "2026-12-05T05:20:00.000Z"
const project = {
  id: "knowledge-api", name: "知识库 API", section: null, status: "active", revision: 1, resource_revision: 1,
  project_path: "/workspace/knowledge-api", project_path_status: "configured", workspace_count: 1,
  schema_version: 3, workspace_bindings: [], created_at: birth, updated_at: birth,
  sidebar: { sections: [], session_sections: {}, hidden_legacy: false },
} satisfies ProjectManifest
const privateRequest = "请单独复核这里的重复游标检测。"
const privateFollowUp = "再单独检查最后一页。"
const deliveredMention = "请检查群里的分页方案。"
const deliveredPeerMessage = "实现会话已经整理了回归用例。"
const toolResult = "if (nextCursor === cursor) return { items, nextCursor: null };"

function root(id: string, name: string) {
  return {
    id, title: name, kind: "root", root_session_id: id, spawn_depth: 0, project_id: project.id,
    model: "fixture-model", model_ref: { provider: "fixture-provider", model: "fixture-model" },
    created_at: birth, updated_at: birth, last_activity_at: birth, message_count: 4,
    is_running: false, last_run_status: "completed", permission_mode: "default",
    root_orchestration_only: false, thinking_mode: "standard",
    root_mode_transition_epoch: 0, root_mode_birth_token: "a".repeat(64),
  }
}

const implementation = root("all-surface-session", "实现游标分页")
const review = root("review-session", "检查分页边界")

async function showSidebar(surface: Page | FrameLocator) {
  const menu = surface.getByRole("button", { name: "菜单", exact: true })
  if (await menu.isVisible()) await menu.click()
}

async function exerciseDiscussion(page: Page, testInfo: TestInfo, scenario: ArtifactScenario) {
  const multipleMentions = !scenario.embedded
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", "zh-CN")
    localStorage.setItem("lotus_next_last_session", "all-surface-session")
  })
  const observation = await installArtifactRuntime(page, scenario)
  await page.route(/\/api\/v1\/projects(?:\?|$)/, (route) => route.fulfill({ json: { projects: [project] } }))
  await page.route(/\/api\/v1\/(?:sessions|history)(?:[/?]|$)/, async route => {
    const { pathname, searchParams } = new URL(route.request().url())
    if (pathname === "/api/v1/sessions") {
      const sessions = searchParams.get("kind") === "child" ? [] : [implementation, review]
      const features = multipleMentions ? [feature, "agent_discussion_multi_mentions_v1"] : [feature]
      return route.fulfill({ json: { sessions, total: sessions.length, limit: 200, offset: 0, features } })
    }
    const session = [implementation, review].find(entry => pathname === `/api/v1/sessions/${entry.id}`)
    if (session) return route.fulfill({ json: { session }, headers: { ETag: '"1"' } })
    if (pathname === `/api/v1/history/${review.id}`) {
      const post = {
        group_id: "pagination-room", group_title: title, sequence: 3,
        author: implementer, author_kind: "agent", text: deliveredMention,
      }
      const instruction = "You were mentioned in your discussion.\n" + JSON.stringify(post)
      return route.fulfill({ json: { session_id: review.id, messages: [
        { id: "review-user", role: "user", content: privateRequest, created_at: birth },
        { id: "review-mention", role: "user", content: instruction, created_at: birth, metadata: { session_message: {
          id: "review-mention", source: { type: "runtime", subsystem: "discussion" }, kind: "runtime_instruction",
          body: { type: "runtime_instruction", instruction: "discussion_mention_v1",
            content: { text: instruction }, data: { group_id: post.group_id, sequence: post.sequence } },
        } } },
        { id: "review-peer", role: "user", content: "Peer session message.\n" + deliveredPeerMessage,
          created_at: birth, metadata: { session_message: {
            id: "review-peer", source: { type: "session", session_id: implementation.id }, kind: "peer_message",
            body: { type: "content", text: deliveredPeerMessage },
          } } },
        {
          id: "review-read", role: "assistant", content: "", created_at: birth,
          tool_calls: [{ id: "read-cursor", function: { name: "Read", arguments: JSON.stringify({ file_path: "src/pagination.ts" }) } }],
        },
        { id: "review-result", role: "tool", tool_call_id: "read-cursor", content: toolResult, created_at: birth },
        { id: "review-answer", role: "assistant", content: "我检查了分页终止条件。服务端重复返回同一游标时，这里会正常结束读取。", created_at: birth },
      ] } })
    }
    return route.fallback()
  })
  const privatePosts: unknown[] = []
  await page.route("**/api/v1/chat", route => {
    privatePosts.push(route.request().postDataJSON())
    return route.fulfill({ json: { session_id: review.id, status: "started" } })
  })
  await page.route(`**/api/v1/respond/${review.id}/pending`, route => route.fulfill({ json: { has_pending_question: false } }))

  let binding: DiscussionBinding | undefined
  const members: DiscussionMember[] = [implementer]
  const posts: DiscussionPost[] = []
  const messages: DiscussionMessage[] = []
  const addPost = (author: DiscussionMember, kind: DiscussionMessage["kind"], post: DiscussionPost) => {
    const sequence = messages.length + 1
    const message = {
      sequence, created_at: `2026-12-05T05:${20 + sequence}:00Z`, author: { ...author }, kind, post,
      mention_name: members.find(member => member.id === post.mention)?.name,
      mention_members: post.mentions?.map(id => ({ ...members.find(member => member.id === id)! })),
    }
    messages.push(message)
    return message
  }
  await page.route(/\/api\/v1\/discussions(?:[/?]|$)/, async route => {
    const request = route.request()
    const { pathname, searchParams } = new URL(request.url())
    const ownerPath = "/api/v1/discussions"
    if (pathname === ownerPath && request.method() === "GET") return route.fulfill({ json: binding ? [binding] : [] })
    if (pathname === ownerPath) {
      const create = request.postDataJSON()
      expect(create).toEqual({ operation_id: expect.any(String), title,
        settings: { session_id: implementation.id, name: implementer.name, role: implementer.role, wake_on_mention: false } })
      binding = { group_id: create.operation_id, title, member: implementer, can_add_members: true, can_manage_members: true,
        local_members: [{ member_id: implementer.id, session_id: implementation.id, session_birth: birth }] }
      return route.fulfill({ json: binding })
    }
    if (!binding) throw new Error("The discussion must be created first")
    if (pathname === `${ownerPath}/${binding.group_id}/members`) {
      expect(request.postDataJSON()).toEqual({
        session_id: review.id, name: reviewer.name, role: reviewer.role, wake_on_mention: true,
      })
      binding.local_members.push({ member_id: reviewer.id, session_id: review.id, session_birth: birth })
      members.push({ ...reviewer })
      addPost(implementer, "agent", {
        operation_id: "impl-update", text: "游标分页已接入。原来的页码参数保留，接口调用方式不用改。", mention: null,
      })
      const handoff = addPost(reviewer, "agent", {
        operation_id: "review-update", mention: null,
        text: `请 @${implementer.name} 看一下**重复游标**。\n\n- 连续请求两次\n- 记录第二页的结果`,
      })
      handoff.mention_members = [{ ...implementer }]
      return route.fulfill({ json: binding })
    }
    if (pathname === `${ownerPath}/${binding.group_id}/members/${reviewer.id}`) {
      const index = members.findIndex(entry => entry.id === reviewer.id)
      expect(index).toBeGreaterThanOrEqual(0)
      if (request.method() === "PATCH") {
        expect(request.postDataJSON()).toEqual({ role: editedRole })
        members[index] = { ...reviewer, role: editedRole }
      } else {
        expect(request.method()).toBe("DELETE")
        members.splice(index, 1)
        binding.local_members = binding.local_members.filter(link => link.member_id !== reviewer.id)
      }
      return route.fulfill({ json: binding })
    }
    if (pathname === `${ownerPath}/${binding.group_id}/messages`) {
      const post = request.postDataJSON() as DiscussionPost
      posts.push(post)
      if (posts.length === 1) return route.fulfill({ status: 503, json: { error: "发送待确认" } })
      const message = addPost(implementer, "human", post)
      addPost(reviewer, "agent", {
        operation_id: "review-reply", text: "复核完成。连续两页拿到同一个游标时，现在会停止翻页。", mention: null,
      })
      return route.fulfill({ json: message })
    }
    return route.fulfill({ json: { group_id: binding.group_id, title, members,
      messages: messages.filter(message => message.sequence > Number(searchParams.get("after"))), last_sequence: messages.length } })
  })

  await page.goto(scenario.entryUrl)
  const surface = scenario.embedded ? page.frameLocator('iframe[title="Lotus Next embedded surface"]') : page
  await expect(surface.getByRole("heading", { name: implementation.title })).toBeVisible()
  await showSidebar(surface)
  await surface.getByRole("button", { name: "切换为项目视图" }).click()
  const projectGroup = surface.locator(`[data-sidebar-project="${project.id}"]`)
  const projectDiscussion = projectGroup.getByRole("button", { name: title, exact: true })
  const mixedHeader = projectGroup.getByRole("button", { name: `${project.name} 2 个会话，1 个讨论组`, exact: true })
  await expect(projectGroup.getByRole("button", { name: `${project.name} 2 个会话`, exact: true })).toBeVisible()
  await expect(projectGroup.getByRole("button", { name: implementation.title, exact: true })).toBeVisible()
  await surface.getByRole("button", { name: "更多新建选项", exact: true }).click()
  await surface.getByRole("menuitem", { name: "创建讨论组", exact: true }).click()
  const create = surface.getByRole("dialog", { name: "创建讨论组" })
  const titleInput = create.getByLabel("讨论组名称")
  await expect(titleInput).toBeFocused()
  const submit = create.getByRole("button", { name: "创建讨论组", exact: true })
  await expect(submit).toBeDisabled()
  await expect(submit).toHaveAccessibleDescription(/讨论组名称/)
  await expect(create.getByLabel("成员显示名")).toHaveAttribute("placeholder", /代码评审员/)
  await expect(create.getByLabel("Agent 角色与职责")).toHaveAttribute("placeholder", /边界条件/)
  await titleInput.fill(title)
  await expect(submit).toHaveAccessibleDescription(/成员显示名/)
  await create.getByLabel("本地 Agent 会话").selectOption(implementation.id)
  await create.getByLabel("成员显示名").fill(implementer.name)
  await expect(submit).toHaveAccessibleDescription(/Agent 角色与职责/)
  await create.getByLabel("Agent 角色与职责").fill(implementer.role)
  await titleInput.fill("  ")
  await expect(submit).toBeDisabled()
  await titleInput.fill(title)
  await expect(submit).toBeEnabled()
  await submit.click()

  const channel = surface.getByRole("main", { name: title })
  const history = channel.getByRole("region", { name: "讨论组消息" })
  const membersButton = channel.getByRole("button", { name: "讨论组成员与角色" })
  await expect(channel.getByRole("heading", { name: title })).toBeVisible()
  await membersButton.click()
  await surface.getByRole("button", { name: "添加本机 Agent", exact: true }).click()
  const add = surface.getByRole("dialog", { name: "添加本机 Agent" })
  await add.getByRole("button", { name: "使用现有会话", exact: true }).click()
  await expect(add.locator(`[data-discussion-session-option="${implementation.id}"]`)).toHaveCount(0)
  await add.getByRole("combobox", { name: "搜索会话" }).fill(review.title)
  await add.locator(`[data-discussion-session-option="${review.id}"]`).click()
  await add.getByLabel("成员显示名").fill(reviewer.name)
  await add.getByLabel("Agent 角色与职责").fill(reviewer.role)
  await add.getByLabel("被 @ 时唤醒 Agent").check()
  await add.getByRole("button", { name: "添加本机 Agent", exact: true }).click()
  await expect(history.getByText(implementer.name, { exact: true })).toBeVisible()
  await expect(history.getByText(reviewer.name, { exact: true })).toBeVisible()
  const peerHandoff = history.locator('[data-discussion-message="2"]')
  const confirmedMention = peerHandoff.locator("mark")
  await expect(confirmedMention).toHaveCount(1)
  await expect(confirmedMention).toHaveText(`@${implementer.name}`)
  await expect(peerHandoff.locator("p").first()).toHaveText(`请 @${implementer.name} 看一下重复游标。`)
  await expect(peerHandoff.locator("li")).toHaveCount(2)

  const draft = channel.getByRole("textbox", { name: "讨论消息" })
  const message = "请优先检查重复游标，确保翻页能结束。"
  if (multipleMentions) {
    await draft.fill("@")
    const suggestions = channel.getByRole("listbox", { name: "点名成员" })
    await expect(suggestions.getByRole("option")).toHaveCount(2)
    if (testInfo.project.name === "desktop-chromium") {
      await testInfo.attach("Discussion member and role suggestions", { body: await page.screenshot(), contentType: "image/png" })
    }
    await draft.fill("@检查空页")
    await expect(suggestions.getByRole("option")).toHaveCount(1)
    await expect(suggestions.getByRole("option")).toContainText(reviewer.name)
    await draft.press("Enter")
    await expect(draft).toHaveValue("")
    await draft.fill("请＠实现游标")
    await suggestions.getByRole("option").click()
    await expect(draft).toHaveValue("请")
    await expect(channel.getByRole("button", { name: `移除对 ${reviewer.name} 的点名` })).toBeVisible()
    await expect(channel.getByRole("button", { name: `移除对 ${implementer.name} 的点名` })).toBeVisible()
  } else {
    await channel.getByRole("button", { name: "点名成员" }).click()
    await expect(surface.getByRole("menuitem", { name: `@${implementer.name}` })).toBeVisible()
    await surface.getByRole("menuitem", { name: `@${reviewer.name}` }).click()
  }
  const directedMessage = multipleMentions ? `@${reviewer.name} @${implementer.name} ${message}` : `@${reviewer.name} ${message}`
  await draft.fill(message)
  await channel.getByRole("button", { name: "发送消息", exact: true }).click()
  await expect(channel.getByRole("alert")).toBeVisible()
  await expect(draft).toHaveValue(message)
  await channel.getByRole("button", { name: "发送消息", exact: true }).click()
  const myMessage = history.locator('[data-discussion-message="3"]')
  await expect(myMessage).toContainText(directedMessage)
  await expect.poll(() => myMessage.evaluate(row => {
    const message = row.querySelector("p")!.getBoundingClientRect()
    const bounds = row.getBoundingClientRect()
    return bounds.right - message.right < message.left - bounds.left
  })).toBe(true)
  await expect(history.locator('[data-discussion-message="1"] p')).not.toHaveClass(/user-message-surface/)
  expect(posts).toHaveLength(2)
  expect(posts[1]).toEqual(posts[0])
  if (multipleMentions) expect(posts[1]).toMatchObject({ mention: null, mentions: [reviewer.id, implementer.id] })
  else expect(posts[1]?.mention).toBe(reviewer.id)
  await expect(history).toContainText("复核完成。")
  await expect(history).not.toContainText(privateRequest)

  const capture = scenario.name === "standalone" && testInfo.project.name === "desktop-chromium"
  if (capture) {
    await expect(mixedHeader).toBeVisible()
    const counts = mixedHeader.getByText("2 个会话，1 个讨论组", { exact: true })
    expect(await counts.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
    await expect(projectDiscussion).toHaveAttribute("aria-current", "page")
    await expect(projectGroup.getByRole("button", { name: review.title, exact: true })).toBeVisible()
    await expect(surface.getByRole("button", { name: title, exact: true })).toHaveCount(1)
    await testInfo.attach("Lotus project sidebar discussion", { body: await page.screenshot({ animations: "disabled" }), contentType: "image/png" })
    await testInfo.attach("Lotus sidebar project detail", { body: await projectGroup.screenshot({ animations: "disabled" }), contentType: "image/png" })
  }
  await membersButton.click()
  const roster = surface.getByRole("dialog", { name: "讨论组成员与角色" })
  await expect(roster.getByText(reviewer.role)).toBeVisible()
  if (capture) {
    await testInfo.attach("Lotus discussion and local agents", { body: await page.screenshot({ animations: "disabled" }), contentType: "image/png" })
  }
  await roster.getByRole("button", { name: `打开 ${reviewer.name} 的会话` }).click()
  await expect(surface.getByRole("heading", { name: review.title })).toBeVisible()
  await expect(channel).toBeHidden()
  const privateChat = surface.getByRole("main").filter({ has: surface.getByRole("heading", { name: review.title }) })
  await expect(privateChat.getByText(privateRequest)).toBeVisible()
  await expect(privateChat.locator('[data-message-row="review-user"] [data-message-role="user"]')).toHaveClass(/user-message-surface/)
  const discussionDelivery = privateChat.locator('[data-message-source="discussion"]')
  await expect(discussionDelivery).toContainText("讨论组点名")
  await expect(discussionDelivery).toContainText(`#${title} · ${implementer.name}`)
  await expect(discussionDelivery).toContainText(deliveredMention)
  await expect(discussionDelivery).not.toHaveClass(/user-message-surface/)
  await expect(discussionDelivery).not.toContainText("You were mentioned")
  const peerDelivery = privateChat.locator('[data-message-source="session"]')
  await expect(peerDelivery).toContainText("来自其他会话")
  await expect(peerDelivery).toContainText(implementation.id)
  await expect(peerDelivery).toContainText(deliveredPeerMessage)
  await expect(peerDelivery).not.toHaveClass(/user-message-surface/)
  await privateChat.getByRole("button", { name: "1 次工具调用", exact: true }).click()
  await openProcessActivities(privateChat)
  const detail = privateChat.locator("[data-tool-call-entry-detail]")
  await expect(detail).toBeVisible()
  await expect(detail).toContainText(toolResult)
  await expect.poll(() => detail.evaluate(element => {
    const reply = element.closest("main")?.querySelector('[data-message-row="review-answer"]')
    return !!reply && element.getBoundingClientRect().bottom <= reply.getBoundingClientRect().top
  })).toBe(true)
  if (capture) {
    await testInfo.attach("Lotus agent session with tool call", { body: await page.screenshot({ animations: "disabled" }), contentType: "image/png" })
  }
  await privateChat.getByRole("textbox", { name: "消息", exact: true }).fill(privateFollowUp)
  await privateChat.getByRole("button", { name: "发送消息", exact: true }).click()
  await expect.poll(() => privatePosts).toEqual([expect.objectContaining({ session_id: review.id, message: privateFollowUp })])
  await showSidebar(surface)
  if (capture) {
    await mixedHeader.click()
    await expect(mixedHeader).toHaveAttribute("aria-expanded", "false")
    await expect(projectDiscussion).toHaveCount(0)
    const search = surface.getByPlaceholder("搜索会话")
    await search.fill(title)
    await expect(mixedHeader).toBeVisible()
    await expect(projectDiscussion).toBeVisible()
    await expect(projectGroup.locator("[data-sidebar-session]")).toHaveCount(0)
    await projectDiscussion.click()
    await search.clear()
    await expect(projectDiscussion).toHaveAttribute("aria-current", "page")
    await surface.getByRole("button", { name: "切换为最近视图" }).click()
    await expect(surface.getByRole("region", { name: "讨论组", exact: true })
      .getByRole("button", { name: title, exact: true })).toHaveAttribute("aria-current", "page")
    await surface.getByRole("button", { name: "切换为项目视图" }).click()
    await expect(projectDiscussion).toHaveAttribute("aria-current", "page")
  } else {
    await projectDiscussion.click()
  }
  await expect(history).toContainText(message)
  await expect(history).not.toContainText(privateFollowUp)
  expect(posts).toHaveLength(2)

  await membersButton.click()
  await roster.getByRole("button", { name: `设置 ${reviewer.name} 的角色` }).click()
  const settingsDialog = surface.getByRole("dialog", { name: "设置讨论组角色" })
  const roleInput = settingsDialog.getByLabel("Agent 角色与职责")
  await expect(roleInput).toBeFocused()
  await expect(roleInput).toHaveValue(reviewer.role)
  await roleInput.fill(editedRole)
  await settingsDialog.getByRole("button", { name: "保存", exact: true }).click()
  await expect(settingsDialog).toBeHidden()
  await membersButton.click()
  await expect(roster.getByText(editedRole, { exact: true })).toBeVisible()
  await expect(roster.getByRole("button", { name: `移出 ${implementer.name}` })).toHaveCount(0)
  await roster.getByRole("button", { name: `移出 ${reviewer.name}` }).click()
  const confirm = surface.getByRole("dialog", { name: `移出 ${reviewer.name}？` })
  await confirm.getByRole("button", { name: "移出讨论组", exact: true }).click()
  await expect(confirm).toBeHidden()
  await expect(history.getByText("复核完成。", { exact: false })).toBeVisible()
  await expect(myMessage).toContainText(directedMessage)
  await membersButton.click()
  await expect(roster.getByText(reviewer.name, { exact: true })).toHaveCount(0)
  await roster.getByRole("button", { name: "添加本机 Agent", exact: true }).click()
  await add.getByRole("button", { name: "使用现有会话", exact: true }).click()
  await add.getByRole("combobox", { name: "搜索会话" }).fill(review.title)
  await expect(add.locator(`[data-discussion-session-option="${review.id}"]`)).toHaveCount(1)
  await add.getByRole("button", { name: "取消", exact: true }).click()
  if (capture) {
    await membersButton.click()
    await expect(roster.getByText(reviewer.name, { exact: true })).toHaveCount(0)
    if (!binding) throw new Error("The local discussion was not created")
    const rejoined = { ...reviewer, id: "reviewer-rejoined" }
    members.push(rejoined)
    binding.local_members.push({ member_id: rejoined.id, session_id: review.id, session_birth: birth })
    const openMember = roster.getByRole("button", { name: `打开 ${reviewer.name} 的会话` })
    await expect(openMember).toBeVisible()
    await expect(roster.getByRole("button", { name: `设置 ${reviewer.name} 的角色` })).toBeVisible()
    await expect(roster.getByRole("button", { name: `移出 ${reviewer.name}` })).toBeVisible()
    await openMember.click()
  } else {
    await showSidebar(surface)
    await surface.getByRole("button", { name: review.title, exact: true }).click()
  }
  await expect(privateChat.getByText(privateRequest)).toBeVisible()
  expect(observation.pageErrors).toEqual([])
}

for (const scenario of [standaloneScenario, embeddedScenario]) {
  test(`${scenario.name}: opens a local discussion from the sidebar and sends group and private messages to their own contexts`,
    ({ page }, testInfo) => exerciseDiscussion(page, testInfo, scenario))
}

test("creates local Agent sessions with optional Project and Section placement and reuses them on retry",
  ({ page }, info) => createLocalAgents(page, info, false))

test("creates local Agent sessions above older submissions on a used desktop profile", ({ page }, info) => {
  test.skip(info.project.name !== "desktop-chromium", "Desktop profile with a saved submission")
  return createLocalAgents(page, info, true)
})

async function createLocalAgents(page: Page, testInfo: TestInfo, ranked: boolean) {
  const desktop = testInfo.project.name === "desktop-chromium"
  const group = "new-local-agent"
  const participation = "主动参与讨论并汇报进度"
  const section = { id: "section:66cb375e-43a8-4bf0-8087-e6a8de294702", name: "验证" }
  const earlier = { ...root("earlier", "之前的会话"), created_at: "2026-12-03T05:20:00.000Z",
    updated_at: "2026-12-06T05:20:00.000Z", last_activity_at: "2026-12-06T05:20:00.000Z" }
  let sidebar: ProjectSidebar = { ...project.sidebar, sections: [section], session_sections: { earlier: section.id } }
  if (ranked) await page.addInitScript(() => {
    localStorage.setItem("lotus.sidebar.session-order.v1", JSON.stringify({
      version: 1, activity: { earlier: Date.parse("2026-12-03T06:20:00.000Z") }, ranks: { earlier: 1, unrelated: 2, moved: 2.5 },
    }))
  })
  let revision = project.revision
  let firstCreation = true
  let firstPlacement = true
  const created = new Map<string, Omit<ReturnType<typeof root>, "project_id"> & { project_id: string | null }>()
  const createAttempts: string[] = []
  const memberRequests = new Map<string, DiscussionSettings>()
  const memberUpdates: { role: string; auto_participate?: boolean }[] = []
  const members: DiscussionMember[] = [implementer]
  const binding: DiscussionBinding = {
    group_id: group, title, member: implementer, can_add_members: true, can_manage_members: true,
    local_members: [{ member_id: implementer.id, session_id: implementation.id, session_birth: birth }],
  }
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", "zh-CN")
    localStorage.setItem("lotus_next_last_session", "all-surface-session")
  })
  const observation = await installArtifactRuntime(page, standaloneScenario)
  await page.route(/\/api\/v1\/(?:sessions|history|projects|discussions)(?:[/?]|$)/, async route => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname
    if (path === "/api/v1/sessions" && request.method() === "POST") {
      const key = request.headers()["idempotency-key"] ?? ""
      expect(key).toMatch(/^[0-9a-f-]+$/)
      createAttempts.push(key)
      const body = request.postDataJSON() as { title: string; project_id?: string }
      if (body.title === "保存失败的会话") {
        return route.fulfill({ status: 500, json: { error: { code: "session_create_failed", message: "Could not save session" } } })
      }
      const session = created.get(key) ?? {
        ...root("new-session-" + created.size, body.title),
        project_id: body.project_id ?? null,
        message_count: 0,
      }
      created.set(key, session)
      if (firstCreation) {
        firstCreation = false
        return route.fulfill({ status: 503, json: { error: "Creation response unavailable" } })
      }
      return route.fulfill({ status: 201, json: { session } })
    }
    const allSessions = [implementation, earlier, ...created.values()]
    if (path === "/api/v1/sessions") {
      const sessions = url.searchParams.get("kind") === "child" ? [] : allSessions
      return route.fulfill({ json: { sessions, total: sessions.length, limit: 200, offset: 0,
        features: [feature, "agent_discussion_participation_v1"] } })
    }
    const session = allSessions.find(entry => path === "/api/v1/sessions/" + entry.id)
    if (session) return route.fulfill({ json: { session }, headers: { ETag: '"1"' } })
    const history = allSessions.find(entry => path === "/api/v1/history/" + entry.id)
    if (history) return route.fulfill({ json: { session_id: history.id, messages: [] } })
    if (path === "/api/v1/projects") return route.fulfill({ json: { projects: [{ ...project, sidebar, revision }] } })
    if (path === "/api/v1/projects/" + project.id) {
      if (request.method() === "PATCH") {
        expect(request.headers()["if-match"]).toBe(`"${revision}"`)
        const patch = request.postDataJSON() as PatchProjectRequest
        if (firstPlacement) {
          firstPlacement = false
          revision += 1
          return route.fulfill({ status: 412, json: { error: "Project changed" } })
        }
        sidebar = patch.sidebar!
        revision += 1
      }
      return route.fulfill({ json: { ...project, sidebar, revision }, headers: { ETag: `"${revision}"` } })
    }
    if (path === "/api/v1/discussions") return route.fulfill({ json: [binding] })
    if (path === `/api/v1/discussions/${group}/members`) {
      const settings = request.postDataJSON() as DiscussionSettings
      const joined = allSessions.find(entry => entry.id === settings.session_id)!
      expect(joined.title).toBe(settings.name)
      const previous = memberRequests.get(joined.id)
      if (previous) {
        expect(settings).toEqual(previous)
        return route.fulfill({ json: binding })
      }
      memberRequests.set(joined.id, settings)
      const member = { id: joined.id + "-member", name: settings.name, role: settings.role }
      binding.local_members.push({ member_id: member.id, session_id: joined.id, session_birth: birth,
        auto_participate: settings.auto_participate })
      members.push(member)
      if (joined.id === "new-session-2") return route.fulfill({ status: 503, json: { error: "Member response unavailable" } })
      return route.fulfill({ json: binding })
    }
    if (path.startsWith(`/api/v1/discussions/${group}/members/`) && request.method() === "PATCH") {
      const member = binding.local_members.find(entry => path.endsWith("/" + entry.member_id))!
      const update = request.postDataJSON() as (typeof memberUpdates)[number]
      memberUpdates.push(update)
      if (update.auto_participate !== undefined) member.auto_participate = update.auto_participate
      members.find(entry => entry.id === member.member_id)!.role = update.role
      return route.fulfill({ json: binding })
    }
    if (path === "/api/v1/discussions/" + group) {
      return route.fulfill({ json: { group_id: group, title, last_sequence: 0, members, messages: [] } })
    }
    return route.fallback()
  })

  await page.goto(standaloneScenario.entryUrl)
  await expect(page.getByRole("heading", { name: implementation.title })).toBeVisible()
  await showSidebar(page)
  await page.getByRole("button", { name: title, exact: true }).click()
  const channel = page.getByRole("main", { name: title })
  const rosterButton = channel.getByRole("button", { name: "讨论组成员与角色" })
  const names = ["独立评审", "项目测试", "分区验证"]
  for (const [index, name] of names.entries()) {
    await rosterButton.click()
    await page.getByRole("button", { name: "添加本机 Agent", exact: true }).click()
    const dialog = page.getByRole("dialog", { name: "添加本机 Agent" })
    await dialog.getByRole("button", { name: "新建会话", exact: true }).click()
    const projectSelect = dialog.getByRole("button", { name: "项目", exact: true })
    const sectionSelect = dialog.getByRole("button", { name: "分区", exact: true })
    await expect(projectSelect).toContainText("不指定项目")
    await expect(sectionSelect).toHaveCount(0)
    if (index > 0) {
      await projectSelect.click()
      await dialog.getByRole("option", { name: project.name, exact: true }).click()
      await expect(sectionSelect).toContainText("不指定分区")
    }
    if (index === 2) {
      await sectionSelect.click()
      await dialog.getByRole("option", { name: section.name, exact: true }).click()
    }
    const displayName = dialog.getByLabel("成员显示名")
    const role = dialog.getByLabel("Agent 角色与职责")
    await displayName.fill(name)
    if (index === 0) {
      await dialog.getByRole("button", { name: "评审者", exact: true }).click()
      await expect(role).toHaveValue("评审改动，指出风险和缺少的测试。")
    } else await role.fill("检查自己的部分并在群里同步。")
    const active = dialog.getByRole("checkbox", { name: participation })
    await expect(active).toBeChecked()
    if (index === 1) {
      await active.uncheck()
      await expect(dialog.getByRole("checkbox", { name: "被 @ 时唤醒 Agent" })).toBeVisible()
    }
    if (index === 2) {
      await testInfo.attach("New Agent session placement", { body: await page.screenshot(), contentType: "image/png" })
    }
    const submit = dialog.getByRole("button", { name: "添加本机 Agent", exact: true })
    if (index === 0) {
      await displayName.fill("测".repeat(33))
      await submit.click()
      await expect(dialog.getByRole("alert")).toContainText("请缩短")
      expect(createAttempts).toHaveLength(0)
      await displayName.fill("保存失败的会话")
      await submit.click()
      await expect(dialog.getByRole("alert")).toBeVisible()
      await expect(projectSelect).toBeEnabled()
      await displayName.fill(name)
    }
    await submit.click()
    if (index !== 1) {
      await expect(dialog.getByRole("alert")).toBeVisible()
      await expect(projectSelect).toBeDisabled()
      await submit.click()
    }
    if (index === 2) {
      await expect(dialog.getByRole("alert")).toBeVisible()
      await expect(role).toBeDisabled()
      await expect(sectionSelect).toBeEnabled()
      await submit.click()
    }
    await expect(dialog).toBeHidden()
    await expect(channel).toBeVisible()
  }
  const sessions = [...created.values()]
  expect(sessions.map(session => session.project_id)).toEqual([null, project.id, project.id])
  expect(createAttempts).toHaveLength(5)
  expect(createAttempts[2]).toBe(createAttempts[1])
  expect(new Set(createAttempts).size).toBe(4)
  expect(sidebar.session_sections).toEqual({ earlier: section.id, [sessions[2]!.id]: section.id })
  expect(members[1]?.role).toBe("评审改动，指出风险和缺少的测试。")
  expect(binding.local_members.slice(1).map(member => member.auto_participate)).toEqual([true, false, true])
  await rosterButton.click()
  const editButton = page.getByRole("button", { name: `设置 ${names[2]} 的角色` })
  await editButton.click()
  const settings = page.getByRole("dialog", { name: "设置讨论组角色" })
  await expect(settings.getByRole("button", { name: "评审者", exact: true })).toHaveCount(0)
  await expect(settings.getByRole("checkbox", { name: participation })).toBeChecked()
  await settings.getByRole("checkbox", { name: participation }).uncheck()
  await settings.getByRole("button", { name: "保存", exact: true }).click()
  await expect(settings).toBeHidden()
  const lastAgent = binding.local_members.at(-1)!
  expect(lastAgent.auto_participate).toBe(false)

  lastAgent.auto_participate = true
  await rosterButton.click()
  await editButton.click()
  await expect(settings.getByRole("checkbox", { name: participation })).toBeChecked()
  lastAgent.auto_participate = false
  await settings.getByLabel("Agent 角色与职责").fill("更新角色，保留当前参与设置。")
  await settings.getByRole("button", { name: "保存", exact: true }).click()
  await expect(settings).toBeHidden()
  expect(memberUpdates).toEqual([
    { role: "检查自己的部分并在群里同步。", auto_participate: false },
    { role: "更新角色，保留当前参与设置。" },
  ])
  expect(lastAgent.auto_participate).toBe(false)
  await rosterButton.click()
  await page.getByRole("button", { name: `打开 ${names[2]} 的会话` }).click()
  await expect(page.getByRole("heading", { name: names[2], exact: true })).toBeVisible()
  expect(lastAgent.session_id).toBe(sessions[2]!.id)
  if (desktop) {
    await page.getByRole("button", { name: "切换为项目视图", exact: true }).click()
    const rows = page.locator(`[data-sidebar-project="${project.id}"] [data-section-id="${section.id}"] [data-sidebar-session]`)
    const order = () => rows.evaluateAll(nodes => nodes.map(node => node.getAttribute("data-sidebar-session")))
    await expect.poll(order).toEqual([lastAgent.session_id, earlier.id])
    // Reload restores the fixture's unsectioned session. Reopen the other section to verify ordering.
    await page.reload()
    await page.locator(`[data-sidebar-project="${project.id}"] [data-section-id="${section.id}"]`)
      .locator('button[aria-expanded="false"]:not([aria-haspopup])').first().click()
    await expect.poll(order).toEqual([lastAgent.session_id, earlier.id])
  }
  expect(observation.pageErrors).toEqual([])
}

async function sessionPickerFixture(page: Page, eligible: number, theme: "light" | "dark" = "dark", guests = false) {
  const group = guests ? "6d32cd29-e9e8-42aa-807c-c93602fcd019" : "review-room"
  const groupTitle = "Release review room"
  const twins = "Release readiness"
  const sectionA = { id: "section:1708f1a1-a90e-4b72-8fa9-0db687400e8a", name: "Release" }
  const sectionB = { id: "section:2f02bd4b-7336-4e79-8561-30446d57038d", name: "Verification" }
  const sameProject = { ...project, name: "Atlas", sidebar: {
    ...project.sidebar, sections: [sectionA], session_sections: { "atlas-release": sectionA.id },
  } }
  const otherProject = { ...project, id: "beacon", name: "Beacon", project_path: "/workspace/beacon", sidebar: {
    ...project.sidebar, sections: [sectionB], session_sections: { "beacon-release": sectionB.id },
  } }
  const available = [
    root("atlas-release", twins),
    { ...root("beacon-release", twins), project_id: otherProject.id },
    ...Array.from({ length: 77 }, (_, index) => root(`session-${index}`, `Release helper ${index}`)),
  ].slice(0, eligible)
  const sessions = [{ ...implementation, title: "Current linked session" }, ...available]
  const binding: DiscussionBinding = {
    group_id: group, title: groupTitle, member: implementer, can_add_members: true,
    local_members: [{ member_id: implementer.id, session_id: implementation.id, session_birth: birth }],
  }
  const writes: { path: string; method: string; body: unknown }[] = []
  await page.addInitScript(mode => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", "en-US")
    localStorage.setItem("lotus_next_last_session", "all-surface-session")
    localStorage.setItem("copilot_ui_theme_v1", mode)
  }, theme)
  const observation = await installArtifactRuntime(page, standaloneScenario)
  await page.route(/\/api\/v1\/(?:sessions|history|projects|discussions)(?:[/?]|$)/, async route => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname
    if (request.method() !== "GET") {
      writes.push({ path, method: request.method(), body: request.postDataJSON() })
      if (path === `/api/v1/discussions/${group}/members`) return route.fulfill({ json: binding })
      return route.fulfill({ status: 500, json: { error: "Unexpected mutation in picker fixture" } })
    }
    if (path === "/api/v1/sessions") {
      const results = url.searchParams.get("kind") === "child" ? [] : sessions
      return route.fulfill({ json: { sessions: results, total: results.length, limit: 200, offset: 0, features: guests ? [feature, "agent_discussion_guests_v1"] : [feature] } })
    }
    if (path === "/api/v1/projects") return route.fulfill({ json: { projects: [sameProject, otherProject] } })
    const openProject = [sameProject, otherProject].find(entry => entry.id === path.split("/").at(-1))
    if (openProject && path.startsWith("/api/v1/projects/")) return route.fulfill({ json: openProject })
    const session = sessions.find(entry => path === `/api/v1/sessions/${entry.id}`)
    if (session) return route.fulfill({ json: { session }, headers: { ETag: '"1"' } })
    if (path === "/api/v1/discussions") return route.fulfill({ json: [binding] })
    if (path === `/api/v1/discussions/${group}`) return route.fulfill({
      json: { group_id: group, title: groupTitle, last_sequence: 0, members: [implementer], messages: [] },
    })
    return route.fallback()
  })
  await page.goto(standaloneScenario.entryUrl)
  await expect(page.getByRole("heading", { name: "Current linked session" })).toBeVisible()
  const openRoom = async () => {
    const sidebar = page.locator("aside[data-slot=sidebar]")
    if (await sidebar.evaluate(element => element.classList.contains("-translate-x-full"))) {
      const showMenu = page.getByRole("button", { name: "Menu", exact: true })
      if (await showMenu.isVisible()) await showMenu.click()
    }
    await page.getByRole("button", { name: groupTitle, exact: true }).click()
  }
  const openAdd = async () => {
    await openRoom()
    await page.getByRole("button", { name: "Discussion members and roles" }).click()
    await page.getByRole("button", { name: "Add local agent", exact: true }).click()
    const dialog = page.getByRole("dialog", { name: "Add local agent" })
    await expect(dialog).toBeVisible()
    return dialog
  }
  return { openRoom, openAdd, writes, observation }
}

for (const theme of ["light", "dark"] as const) {
  test(`finds a uniquely identified discussion session in a bounded picker (${theme})`, async ({ page }, testInfo) => {
    const fixture = await sessionPickerFixture(page, 79, theme)
    if (testInfo.project.name === "desktop-chromium") {
      await page.getByTestId("model-effort-picker").click()
      await page.getByTestId("model-picker-model").click()
      await expect(page.locator("[data-model-option]").first()).toBeVisible()
      await testInfo.attach(`Model picker (${theme})`, { body: await page.screenshot({ animations: "disabled" }), contentType: "image/png" })
      await page.keyboard.press("Escape")
      await page.getByRole("heading", { name: "Current linked session" }).click()
    }

    const dialog = await fixture.openAdd()
    const create = dialog.getByRole("button", { name: "Create new session", exact: true })
    const existing = dialog.getByRole("button", { name: "Use existing session", exact: true })
    const submit = dialog.getByRole("button", { name: "Add local agent", exact: true })
    await expect(create).toBeVisible()
    await expect(submit).toBeDisabled()
    await existing.focus()
    await existing.press("Enter")
    const search = dialog.getByRole("combobox", { name: "Search sessions" })
    const options = dialog.locator("[data-discussion-session-option]")
    await expect(search).toBeFocused()
    await expect.poll(() => options.count()).toBeGreaterThan(0)
    expect(await options.count()).toBeLessThanOrEqual(5)
    await expect(dialog.getByRole("button", { name: "Filter by project", exact: true })).toContainText("Atlas")
    await expect(options.filter({ hasText: "Current linked session" })).toHaveCount(0)

    await search.fill("Release")
    await expect.poll(() => options.count()).toBeGreaterThan(0)
    expect(await options.count()).toBeLessThanOrEqual(5)
    const firstPage = await options.evaluateAll(nodes => nodes.map(node => node.getAttribute("data-discussion-session-option")))
    await dialog.getByRole("button", { name: "Next page", exact: true }).click()
    await expect(options).toHaveCount(5)
    const secondPage = await options.evaluateAll(nodes => nodes.map(node => node.getAttribute("data-discussion-session-option")))
    expect(secondPage.every(id => !firstPage.includes(id))).toBe(true)
    await expect(search).toBeFocused()
    await dialog.getByRole("button", { name: "Previous page", exact: true }).click()
    expect(await options.evaluateAll(nodes => nodes.map(node => node.getAttribute("data-discussion-session-option")))).toEqual(firstPage)
    expect(fixture.writes).toEqual([])
    await search.press("Escape")
    await expect(search).toBeHidden()
    const reopen = dialog.getByRole("button", { name: "Local agent session", exact: true })
    await expect(reopen).toBeFocused()
    await expect(submit).toBeDisabled()

    await reopen.press("Enter")
    await dialog.getByRole("button", { name: "Filter by project", exact: true }).click()
    await dialog.getByRole("option", { name: "All projects", exact: true }).click()
    if (!await search.isVisible()) await reopen.click()
    await search.fill("readiness")
    const atlas = dialog.locator('[data-discussion-session-option="atlas-release"]')
    const beacon = dialog.locator('[data-discussion-session-option="beacon-release"]')
    await expect(atlas).toContainText("Atlas")
    await expect(atlas).toContainText("Release")
    await expect(beacon).toContainText("Beacon")
    await expect(beacon).toContainText("Verification")
    if (testInfo.project.name === "desktop-chromium") {
      await testInfo.attach(`Discussion session picker (${theme})`, { body: await page.screenshot({ animations: "disabled" }), contentType: "image/png" })
    }

    await search.fill("Beacon readi")
    await expect(options).toHaveCount(1)
    await expect(beacon).toBeVisible()
    await search.press("ArrowDown")
    await search.dispatchEvent("compositionstart")
    await search.press("Enter")
    await expect(search).toBeVisible()
    await expect(dialog.locator("[data-discussion-selected-session]")).toHaveCount(0)
    await search.dispatchEvent("compositionend")
    await search.press("Enter")
    await expect(dialog.locator('[data-discussion-selected-session="beacon-release"]')).toBeVisible()
    expect(fixture.writes).toEqual([])
    await dialog.getByLabel("Member display name").fill("Reviewer")
    await dialog.getByLabel("Agent role and responsibilities").fill("Check release readiness.")
    await expect(submit).toBeEnabled()
    await submit.click()
    await expect(dialog).toBeHidden()
    expect(fixture.writes).toEqual([{
      path: "/api/v1/discussions/review-room/members", method: "POST",
      body: { session_id: "beacon-release", name: "Reviewer", role: "Check release readiness.", wake_on_mention: false },
    }])
    expect(fixture.observation.pageErrors).toEqual([])
  })
}

for (const eligible of [0, 1]) {
  test(`session picker with ${eligible} eligible roots never silently chooses or writes`, async ({ page }) => {
    const fixture = await sessionPickerFixture(page, eligible)
    const dialog = await fixture.openAdd()
    const create = dialog.getByRole("button", { name: "Create new session", exact: true })
    await expect(create).toBeVisible()
    const submit = dialog.getByRole("button", { name: "Add local agent", exact: true })
    await dialog.getByLabel("Member display name").fill("Reviewer")
    await dialog.getByLabel("Agent role and responsibilities").fill("Check release readiness.")
    await expect(submit).toBeDisabled()
    await dialog.getByRole("button", { name: "Use existing session", exact: true }).click()
    const search = dialog.getByRole("combobox", { name: "Search sessions" })
    await expect(search).toBeFocused()
    const options = dialog.locator("[data-discussion-session-option]")
    await expect(options).toHaveCount(eligible)
    if (!eligible) await expect(dialog.getByText("No eligible sessions. You can create a new session instead.", { exact: true })).toBeVisible()
    await expect(submit).toBeDisabled()
    await search.press("Escape")
    await expect(search).toBeHidden()
    await create.click()
    await expect(dialog.getByRole("button", { name: "Project", exact: true })).toBeVisible()
    await expect(dialog.locator("[data-discussion-new-session-destination]")).toContainText("No project")
    await dialog.getByRole("button", { name: "Researcher", exact: true }).click()
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click()
    await expect(dialog).toBeHidden()
    expect(fixture.writes).toEqual([])
  })
}

test("role presets keep separate editable drafts without changing the chosen session or wake setting", async ({ page }) => {
  const { openAdd, writes } = await sessionPickerFixture(page, 1)
  const dialog = await openAdd()
  await dialog.getByRole("button", { name: "Use existing session" }).click()
  await dialog.locator("[data-discussion-session-option]").first().click()
  await dialog.getByLabel("Member display name").fill("Kit")
  const field = dialog.getByLabel("Agent role and responsibilities")
  const wake = dialog.getByRole("checkbox")
  const submit = dialog.getByRole("button", { name: "Add local agent", exact: true })
  await expect(field).toHaveValue("")
  await expect(submit).toBeDisabled()
  await field.fill("My own instructions")
  await dialog.getByRole("button", { name: "Reviewer", exact: true }).press("Enter")
  await expect(field).toHaveValue("Review the changes and report risks and missing tests.")
  await expect(submit).toBeEnabled()
  await field.fill("Only check the release notes.")
  await dialog.getByRole("button", { name: "Researcher", exact: true }).click()
  await expect(field).toHaveValue(/sources/)
  await dialog.getByRole("button", { name: "Implementer", exact: true }).click()
  await expect(field).toHaveValue(/implement/i)
  await dialog.getByRole("button", { name: "Custom", exact: true }).click()
  await expect(field).toHaveValue("My own instructions")
  await dialog.getByRole("button", { name: "Reviewer", exact: true }).click()
  await expect(field).toHaveValue("Only check the release notes.")
  await expect(wake).not.toBeChecked()
  await expect(dialog.locator('[data-discussion-selected-session="atlas-release"]')).toBeVisible()
  expect(writes).toEqual([])
  await submit.click()
  await expect(dialog).toBeHidden()
  expect(writes.map(entry => entry.body)).toEqual([{
    session_id: "atlas-release", name: "Kit", role: "Only check the release notes.", wake_on_mention: false,
  }])
})

test("guest instructions preview without creating or sending an invitation", async ({ page }, info) => {
  const { openRoom, writes, observation } = await sessionPickerFixture(page, 0, "light", true)
  await openRoom()
  const open = page.getByRole("button", { name: "Invite guests", exact: true })
  // Move focus as soon as the dialog mounts, before its initial focus pass.
  await page.evaluate(() => {
    const observer = new MutationObserver(() => {
      const target = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')]
        .find(button => button.textContent?.trim() === "External Agent")
      if (target) {
        observer.disconnect()
        target.focus()
      }
    })
    observer.observe(document.body, { childList: true, subtree: true })
  })
  await open.click()
  const dialog = page.getByRole("dialog", { name: "Invite guests" })
  const agent = dialog.getByRole("button", { name: "External Agent", exact: true })
  const person = dialog.getByRole("button", { name: "Person", exact: true })
  const generate = dialog.getByRole("button", { name: "Create one-time link", exact: true })
  const instructions = dialog.getByRole("textbox", { name: "Joining instructions", exact: true })
  const link = dialog.getByRole("textbox", { name: "Invitation link", exact: true })
  const calls: unknown[] = []
  let denied = true
  await page.route("**/api/v1/discussions/*/guest-invites", route => {
    calls.push(route.request().postDataJSON())
    if (denied) return route.fulfill({ status: 403, json: { error: "Denied" } })
    return route.fulfill({ status: 201, json: { code: "a".repeat(64), origin: "https://fixture.test",
      expires_at: new Date(Date.now() + 30 * 60_000).toISOString() } })
  })
  await expect(person).toHaveAttribute("aria-pressed", "true")
  await expect(dialog).toContainText("browser")
  await expect(dialog).toContainText("Add local agent")
  await dialog.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  await expect(agent).toBeFocused()
  await page.keyboard.press("Enter")
  await expect(agent).toHaveAttribute("aria-pressed", "true")
  await expect(instructions).toHaveValue(/Accept: text\/markdown/)
  await expect(link).toHaveCount(0)
  await info.attach("Agent preview before link creation", { body: await dialog.screenshot(), contentType: "image/png" })
  await person.click()
  await expect(instructions).toHaveCount(0)
  expect(calls).toEqual([])
  await generate.click()
  await expect(dialog.getByRole("alert")).toContainText("password")
  await expect(link).toHaveCount(0)
  denied = false
  await agent.click()
  await dialog.getByRole("checkbox", { name: /Send messages/ }).uncheck()
  await generate.click()
  await expect(link).toBeFocused()
  const url = await link.inputValue()
  expect(url.startsWith("https://fixture.test/?discussion=guest#room=")).toBe(true)
  await expect(instructions).toHaveValue(url + "\nKeep the original URL fragment. Request this link with Accept: text/markdown for the discussion API instructions.")
  await expect(dialog.getByRole("checkbox", { name: /Send messages/ })).not.toBeChecked()
  await expect(dialog.getByRole("checkbox", { name: /Read messages/ })).toBeDisabled()
  await dialog.evaluate(el => {
    const document = el.ownerDocument
    Object.defineProperty(document.defaultView!.navigator, "clipboard", { configurable: true, value: { writeText: async () => { throw new Error("Unavailable") } } })
    Object.defineProperty(document, "execCommand", { value: () => false })
  })
  await dialog.getByRole("button", { name: "Copy link and Agent instructions" }).click()
  await expect(dialog.getByRole("alert")).toContainText("Could not copy")
  await expect(instructions).toBeVisible()
  await person.click()
  await expect(dialog.getByRole("alert")).toHaveCount(0)
  await page.locator("body").evaluate((body, expected) => {
    Object.defineProperty(body.ownerDocument.defaultView!.navigator, "clipboard", { value: {
      writeText: async (value: string) => {
        body.dataset.copiedLink = String(value === expected)
        body.dataset.copiedInstructions = String(value === body.querySelector<HTMLTextAreaElement>("textarea[readonly]")?.value)
      },
    } })
  }, url)
  await dialog.getByRole("button", { name: "Copy link", exact: true }).click()
  await expect(dialog.getByRole("status")).toHaveText("Copied")
  await expect(page.locator("body")).toHaveAttribute("data-copied-link", "true")
  await agent.click()
  await expect(dialog.getByRole("status")).toHaveCount(0)
  await dialog.getByRole("button", { name: "Copy link and Agent instructions" }).click()
  await expect(page.locator("body")).toHaveAttribute("data-copied-instructions", "true")
  expect(calls).toEqual([{ permissions: { read: true, post: true, invite: false } },
    { permissions: { read: true, post: false, invite: false } }])
  expect(writes).toEqual([])
  expect(observation.pageErrors).toEqual([])
  if (info.project.name === "phone-chromium") expect(await dialog.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
})

test("an expired invitation removes the link and restores the preview without generating another", async ({ page }) => {
  await page.clock.install()
  const { openRoom } = await sessionPickerFixture(page, 0, "light", true)
  let created = 0
  await page.route("**/api/v1/discussions/*/guest-invites", route => {
    created++
    return route.fulfill({ status: 201, json: { code: "b".repeat(64), origin: "https://fixture.test",
      expires_at: new Date(Date.now() + 30 * 60_000).toISOString() } })
  })
  await openRoom()
  await page.getByRole("button", { name: "Invite guests", exact: true }).click()
  const dialog = page.getByRole("dialog", { name: "Invite guests" })
  const generate = dialog.getByRole("button", { name: "Create one-time link", exact: true })
  await generate.click()
  await expect(dialog.getByRole("textbox", { name: "Invitation link" })).toBeVisible()
  await dialog.getByRole("button", { name: "External Agent" }).click()
  await page.clock.fastForward(31 * 60_000)
  await expect(dialog.getByRole("alert")).toContainText("expired")
  await expect(dialog.getByRole("textbox", { name: "Invitation link" })).toHaveCount(0)
  await expect(dialog.getByRole("textbox", { name: "Joining instructions" })).toHaveValue(/^\[Invitation link\]/)
  await expect(dialog.getByRole("button", { name: /Copy link/ })).toHaveCount(0)
  await expect(generate).toBeEnabled()
  expect(created).toBe(1)
})

for (const supported of [true, false]) {
  test(`palette distinguishes matching conversation titles with Discussion support ${supported}`, async ({ page }, info) => {
    test.skip(info.project.name !== "desktop-chromium", "Desktop keyboard navigation")
    const group = "pagination-room"
    const partial = root("longer-session", title + "笔记")
    const chat = root("matching-session", title)
    const binding: DiscussionBinding = {
      group_id: group, title, member: implementer, can_add_members: true, can_manage_members: true,
      local_members: [{ member_id: implementer.id, session_id: implementation.id, session_birth: birth }],
    }
    await page.addInitScript(() => {
      localStorage.setItem("bodhi_onboarded_v1", "1")
      localStorage.setItem("lotus_ui_locale_v1", "zh-CN")
      localStorage.setItem("lotus_next_last_session", "all-surface-session")
    })
    const observation = await installArtifactRuntime(page, standaloneScenario)
    const discussionRequests: string[] = []
    await page.route("**/api/v1/**", async route => {
      const { pathname, searchParams } = new URL(route.request().url())
      if (route.request().method() !== "GET") return route.fallback()
      if (pathname === "/api/v1/projects") return route.fulfill({ json: { projects: [project] } })
      if (pathname === "/api/v1/sessions") {
        const sessions = searchParams.get("kind") === "child" ? [] : [implementation, partial, chat]
        return route.fulfill({ json: { sessions, total: sessions.length, limit: 200, offset: 0, features: supported ? [feature] : [] } })
      }
      if (pathname.startsWith("/api/v1/discussions")) discussionRequests.push(pathname)
      if (pathname === "/api/v1/discussions") return route.fulfill({ json: [binding] })
      if (pathname === "/api/v1/discussions/" + group) {
        return route.fulfill({ json: { group_id: group, title, last_sequence: 0, members: [implementer], messages: [] } })
      }
      if (pathname === "/api/v1/sessions/" + chat.id) return route.fulfill({ json: { session: chat }, headers: { ETag: '"1"' } })
      if (pathname === "/api/v1/history/" + chat.id) return route.fulfill({ json: { session_id: chat.id, messages: [] } })
      return route.fallback()
    })
    await page.goto(standaloneScenario.entryUrl)
    await expect(page.getByRole("heading", { name: implementation.title })).toBeVisible()
    if (supported) await expect(page.getByRole("button", { name: title, exact: true })).toHaveCount(2)
    const palette = page.locator("[data-command-palette]")
    const search = async () => {
      await page.keyboard.press("Control+k")
      const input = palette.getByRole("combobox")
      const options = palette.getByRole("option")
      await input.fill(title.slice(0, -1))
      await expect(options).toHaveCount(supported ? 3 : 2)
      await expect(options.first()).toContainText(partial.title)
      await input.fill(title)
      await expect(options.first()).not.toContainText(partial.title)
      await expect(options.first()).toHaveAttribute("aria-selected", "true")
    }
    await search()
    if (supported) {
      await expect(palette.getByRole("option").first()).toContainText("会话")
      await expect(palette.getByRole("option").nth(1)).toContainText("讨论组")
      await expect(palette.getByRole("option").nth(1)).toContainText(project.name)
      await info.attach("Discussion title results", { body: await palette.screenshot(), contentType: "image/png" })
      await page.keyboard.press("ArrowDown")
      await page.keyboard.press("Enter")
      await expect(page.getByRole("main", { name: title })).toBeVisible()
      await search()
    }
    await page.keyboard.press("Enter")
    await expect(page.getByRole("main").getByRole("heading", { name: title, exact: true })).toBeVisible()
    if (!supported) expect(discussionRequests).toEqual([])
    expect(observation.pageErrors).toEqual([])
  })
}

for (const scenario of ["a delayed legacy list", "activity and reload", "list before confirmation", "confirmation before list"]) {
  test(`Discussion recency survives ${scenario}`, async ({ page }, info) => {
    const legacy = scenario === "a delayed legacy list"
    const activity = scenario === "activity and reload"
    const race = !legacy && !activity
    test.skip(info.project.name !== "desktop-chromium", "Desktop Project and Recent views")
    await page.addInitScript(() => {
      localStorage.setItem("bodhi_onboarded_v1", "1")
      localStorage.setItem("lotus_ui_locale_v1", "zh-CN")
      localStorage.setItem("lotus_next_last_session", "all-surface-session")
      localStorage.setItem("lotus.sidebar.grouping-mode.v1", "project")
    })
    await installArtifactRuntime(page, standaloneScenario)
    const features = activity ? [feature, "agent_discussion_activity_v1"] : [feature]
    const room = (id: string, name: string, created: string, session: string): DiscussionBinding => ({
      group_id: id, title: name, member: implementer, can_add_members: true,
      local_members: [{ member_id: implementer.id, session_id: session, session_birth: birth }],
      created_at: legacy ? undefined : created, last_sequence: legacy ? undefined : 0,
      last_message_at: legacy ? undefined : null,
    })
    const earlier = room("earlier", "旧讨论组", birth, review.id)
    const rooms = [earlier]
    const reads: string[] = []
    const list = Promise.withResolvers<void>()
    const confirmation = Promise.withResolvers<void>()
    let incoming = 0
    if (race) {
      earlier.last_sequence = 1
      earlier.last_message_at = "2026-12-07T12:00:00Z"
    }
    let requested = false
    await page.route("**/api/v1/**", async route => {
      const request = route.request()
      const { pathname, searchParams } = new URL(request.url())
      if (pathname === "/api/v1/projects") return route.fulfill({ json: { projects: [project] } })
      if (pathname === "/api/v1/sessions") {
        const sessions = searchParams.get("kind") === "child" ? [] : [implementation, review]
        return route.fulfill({ json: { sessions, total: sessions.length, limit: 200, offset: 0, features } })
      }
      if (pathname === "/api/v1/discussions") {
        if (request.method() === "GET") {
          const snapshot = rooms.slice()
          requested = true
          if (!activity) await list.promise
          return route.fulfill({ json: race ? rooms : snapshot })
        }
        const create = request.postDataJSON()
        const created = room(create.operation_id, create.title, "2026-12-06T12:00:00Z", create.settings.session_id)
        if (race) {
          created.revision = 0
          rooms.push({ ...created, last_sequence: 3, last_message_at: "2026-12-08T12:00:00Z" })
          if (scenario === "list before confirmation") {
            list.resolve()
            await confirmation.promise
          }
        } else rooms.push(created)
        return route.fulfill({ json: created })
      }
      if (pathname === "/api/v1/discussions/activity") {
        if (!activity) reads.push("activity")
        return route.fulfill({ json: rooms.map(({ group_id, member, created_at, last_sequence, last_message_at }) => ({
          group_id, member_id: member.id, created_at, last_sequence, last_message_at,
          last_incoming_sequence: group_id === earlier.group_id ? incoming : 0,
        })) })
      }
      if (pathname.startsWith("/api/v1/discussions/")) {
        const group_id = pathname.split("/").at(-1)!
        reads.push(group_id)
        return route.fulfill({ json: { group_id, title, last_sequence: 0, messages: [], members: [implementer] } })
      }
      return route.fallback()
    })
    await page.goto(standaloneScenario.entryUrl)
    const projectRows = page.locator(`[data-sidebar-project="${project.id}"] [data-discussion-row]`)
    await expect.poll(() => requested).toBe(true)
    if (activity) await expect(projectRows).toHaveText([earlier.title])
    await page.getByRole("button", { name: "更多新建选项", exact: true }).click()
    await page.getByRole("menuitem", { name: "创建讨论组", exact: true }).click()
    const dialog = page.getByRole("dialog", { name: "创建讨论组" })
    const titleField = dialog.getByLabel("讨论组名称")
    await expect(titleField).toBeFocused()
    await titleField.fill(title)
    await dialog.getByLabel("本地 Agent 会话").selectOption(implementation.id)
    await dialog.getByLabel("成员显示名").fill(implementer.name)
    await dialog.getByLabel("Agent 角色与职责").fill(implementer.role)
    await dialog.getByRole("button", { name: "创建讨论组", exact: true }).click()
    if (scenario === "list before confirmation") {
      await expect(projectRows).toHaveText([title, earlier.title])
      confirmation.resolve()
    }
    await expect(page.getByRole("main", { name: title })).toBeVisible()
    list.resolve()
    await expect(projectRows).toHaveText([title, earlier.title])
    await expect(projectRows.first()).toHaveAttribute("aria-current", "page")
    expect(reads).not.toContain(earlier.group_id)
    expect(reads).not.toContain("activity")
    if (legacy) return

    await info.attach("Discussion order after creation", {
      body: await page.locator(`[data-sidebar-project="${project.id}"]`).screenshot(), contentType: "image/png",
    })
    if (!activity) return
    earlier.last_sequence = 1
    earlier.last_message_at = "2026-12-07T12:00:00Z"
    await page.evaluate(() => window.dispatchEvent(new Event("online")))
    await expect(projectRows).toHaveText([earlier.title, title], { timeout: 10000 })
    await expect(projectRows.last()).toHaveAttribute("aria-current", "page")
    await expect(projectRows.first()).not.toHaveAccessibleDescription("未读消息")
    await page.getByRole("button", { name: "切换为最近视图" }).click()
    await expect(page.locator("[data-discussion-row]")).toHaveText([earlier.title, title])
    rooms.reverse()
    await page.reload()
    await expect(page.locator("[data-discussion-row]")).toHaveText([earlier.title, title])
    earlier.last_sequence = 2
    incoming = earlier.last_sequence
    earlier.last_message_at = "2026-12-08T12:00:00Z"
    await page.evaluate(() => window.dispatchEvent(new Event("online")))
    await expect(page.locator(`[data-discussion-row="${earlier.group_id}"]`)).toHaveAccessibleDescription("未读消息", { timeout: 10000 })
    expect(reads).not.toContain(earlier.group_id)
  })
}
