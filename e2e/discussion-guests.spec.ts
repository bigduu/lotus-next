import { expect, test } from "@playwright/test"
import type { DiscussionMembership, DiscussionPermissions } from "../src/services/discussionGuests"
import type { DiscussionMessage } from "../src/services/discussions"

const room = "6d32cd29-e9e8-42aa-807c-c93602fcd019"
const code = "a".repeat(64)
const delegated = "b".repeat(64)
const token = "bdg1_" + "c".repeat(64)
const guestPath = "/api/guest/v1/discussions/" + room
const guest = { id: "5913ed5a-6e53-4319-a649-21893f6ae285", name: "Lin", role: "", guest_kind: "human" as const }
const agent = { id: "1056df2d-7693-46a5-b381-3776456f606e", name: "Review Agent", role: "Reviewer", guest_kind: "agent" as const }

test("opens only the guest room, localizes it, and delegates current permissions", async ({ page }, testInfo) => {
  const reviewUrl = "https://fixture.test/pr/1"
  let active: DiscussionPermissions = { read: true, post: false, invite: true }
  let revoked = false
  let waitForMembership: (() => Promise<void>) | undefined
  let waitForPost: (() => Promise<void>) | undefined
  let expectedDelegation: DiscussionPermissions = { read: true, post: false, invite: false }
  const requests: string[] = []
  let reads = 0
  const posted: DiscussionMessage[] = [{
    sequence: 1, created_at: "2026-12-05T04:00:00Z", kind: "agent", author: agent,
    post: {
      operation_id: "example",
      text: "The handoff is ready. [Review the PR](" + reviewUrl + ").\n\nPlease @Lin check **two edge cases**.\n\n- Empty result\n- Duplicate cursor",
      mention: null,
    },
    mention_members: [guest],
  }]
  page.on("request", request => {
    if (new URL(request.url()).pathname.startsWith("/api/")) requests.push(new URL(request.url()).pathname)
  })
  await page.context().route("**/api/guest/v1/discussions/**", async route => {
    const request = route.request()
    const url = new URL(request.url())
    const membership = { group_id: room, title: "Handoff", member: guest, permissions: active } satisfies DiscussionMembership
    switch (url.pathname.slice(guestPath.length)) {
      case "/join": {
        expect(request.postDataJSON()).toEqual({ name: "Lin", code, kind: "human" })
        expect(request.headers().authorization).toBeUndefined()
        return route.fulfill({ status: 201, json: { ...membership, token } })
      }
      case "/membership": {
        expect(request.headers().authorization).toBe("Bearer " + token)
        const result = revoked ? { status: 401, json: {} } : { json: membership }
        await waitForMembership?.()
        return route.fulfill(result)
      }
      case "/invites":
        expect(request.headers().authorization).toBe("Bearer " + token)
        expect(request.postDataJSON()).toEqual({ permissions: expectedDelegation })
        return route.fulfill({ status: 201, json: { code: delegated, expires_at: new Date(Date.now() + 30 * 60_000).toISOString() } })
      case "/messages": {
        expect(request.headers().authorization).toBe("Bearer " + token)
        if (revoked) return route.fulfill({ status: 401, json: {} })
        const message = { sequence: posted.length + 1, created_at: "2026-12-05T04:02:00Z",
          kind: "human", author: guest, post: request.postDataJSON(), mention_name: agent.name } satisfies DiscussionMessage
        await waitForPost?.()
        posted.push(message)
        return route.fulfill({ json: message })
      }
      case "":
        reads += 1
        expect(request.headers().authorization).toBe("Bearer " + token)
        return route.fulfill({ json: {
          group_id: room, title: membership.title, members: [guest, agent], last_sequence: posted.length,
          messages: posted.filter(message => message.sequence > Number(url.searchParams.get("after"))),
        } })
      default:
        return route.abort("failed")
    }
  })

  await page.addInitScript(() => localStorage.setItem("lotus_ui_locale_v1", "zh-CN"))
  await page.goto("/?discussion=guest#room=" + room + "&code=" + code)
  await expect(page.getByRole("heading", { name: "加入讨论组" })).toBeVisible()
  const language = page.locator("select").first()
  for (const [locale, label] of [
    ["en-US", "Join discussion"], ["zh-TW", "加入討論組"], ["fr-FR", "Rejoindre la discussion"],
    ["ja-JP", "ディスカッションに参加"], ["hi-IN", "चर्चा में शामिल हों"], ["zh-CN", "加入讨论组"],
  ]) {
    await language.selectOption(locale)
    await expect(page.getByRole("heading", { name: label, exact: true })).toBeVisible()
    await expect(page.locator("html")).toHaveAttribute("lang", locale)
  }

  await page.getByLabel("显示名").fill("Lin")
  await page.getByRole("button", { name: "加入讨论组", exact: true }).click()
  await expect(page.getByRole("heading", { name: "Handoff" })).toBeVisible()
  await expect(page.getByText("The handoff is ready.", { exact: false })).toBeVisible()
  const handoffMessage = page.locator("[data-discussion-guest-message='1']")
  await expect(handoffMessage.locator("mark")).toHaveText("@Lin")
  await expect(handoffMessage.locator("strong")).toHaveText("two edge cases")
  await expect(handoffMessage.locator("li")).toHaveCount(2)
  await expect(handoffMessage).toContainText("Review the PR (" + reviewUrl + ")")
  await expect(handoffMessage.getByRole("link")).toHaveCount(0)
  expect(new URL(page.url()).hash).toBe("")
  await expect(page.getByText("只读", { exact: true })).toBeVisible()
  await expect(page.getByRole("textbox", { name: "消息", exact: true })).toHaveCount(0)
  const reopened = await page.context().newPage()
  await reopened.goto(page.url())
  await expect(reopened.getByText("The handoff is ready.")).toBeVisible()
  await reopened.goto("/?discussion=guest#room=" + room + "&code=" + delegated)
  await expect(reopened.getByLabel("显示名")).toBeVisible()
  expect(new URL(reopened.url()).hash).toContain(delegated)
  await reopened.close()

  await language.selectOption("fr-FR")
  await page.getByRole("button", { name: "Inviter d’autres personnes" }).click()
  const french = page.getByRole("dialog", { name: "Inviter d’autres personnes" })
  await expect(french.getByRole("checkbox", { name: /^Lire les messages/ })).toBeChecked()
  await testInfo.attach("Read-only guest invitation in French", { body: await page.screenshot(), contentType: "image/png" })
  await french.getByRole("button", { name: "Fermer", exact: true }).click()
  await language.selectOption("zh-CN")

  await page.getByRole("button", { name: "邀请他人" }).click()
  const invite = page.getByRole("dialog", { name: "邀请他人" })
  await expect(invite.getByRole("checkbox", { name: /^查看消息/ })).toBeChecked()
  await expect(invite.getByRole("checkbox", { name: "发送消息" })).toBeDisabled()
  await invite.getByRole("button", { name: "生成一次性链接" }).click()
  await expect(invite.getByRole("textbox", { name: "邀请链接" })).toHaveValue(
    new URL("/?discussion=guest#room=" + room + "&code=" + delegated, page.url()).href,
  )
  // Check after the dialog has processed both the disabled submit and the replacement link.
  await page.evaluate(async () => {
    for (let frame = 0; frame < 4; frame++) await new Promise(resolve => requestAnimationFrame(resolve))
  })
  await expect(invite.getByRole("textbox", { name: "邀请链接" })).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(invite).toBeHidden()

  await page.getByRole("button", { name: "邀请他人" }).click()
  active = { read: false, post: true, invite: true }
  await expect(invite.getByRole("checkbox", { name: /^查看消息/ })).toBeDisabled()
  await expect(invite.getByRole("button", { name: "生成一次性链接" })).toBeDisabled()
  await invite.getByRole("checkbox", { name: "发送消息" }).check()
  expectedDelegation = { read: false, post: true, invite: false }
  await invite.getByRole("button", { name: "生成一次性链接" }).click()
  await expect(invite.getByRole("textbox", { name: "邀请链接" })).toBeVisible()
  await invite.getByRole("button", { name: "关闭" }).click()

  active = { read: true, post: true, invite: false }
  await expect(page.getByRole("button", { name: "邀请他人" })).toHaveCount(0)
  const mention = page.getByRole("combobox", { name: "点名成员" })
  await mention.selectOption(agent.id)
  const readsBefore = reads
  await expect.poll(() => reads).toBeGreaterThan(readsBefore)
  await expect(mention).toHaveValue(agent.id)
  const draft = page.getByRole("textbox", { name: "消息", exact: true })
  await draft.fill("Thanks for the review.")
  const posting = Promise.withResolvers<void>()
  const finishPost = Promise.withResolvers<void>()
  waitForPost = () => {
    posting.resolve()
    return finishPost.promise
  }
  await page.getByRole("button", { name: "发送消息", exact: true }).click()
  try {
    await posting.promise
    await draft.fill("This is the next message.")
    await mention.selectOption("")
  } finally {
    waitForPost = undefined
    finishPost.resolve()
  }
  const mine = page.locator("[data-discussion-guest-message='2']")
  const bubble = mine.locator(".user-message-surface")
  await expect(bubble).toContainText("Thanks for the review.")
  await expect(bubble.locator("mark")).toHaveText(`@${agent.name}`)
  const bounds = (await mine.boundingBox())!
  const ownBubble = (await bubble.boundingBox())!
  expect(ownBubble.x).toBeGreaterThan(bounds.x)
  expect(ownBubble.x + ownBubble.width).toBeCloseTo(bounds.x + bounds.width, 0)
  expect(posted[1].post.mention).toBe(agent.id)
  await expect(draft).toHaveValue("This is the next message.")
  await expect(mention).toHaveValue("")
  await testInfo.attach("Single-room guest timeline", { body: await page.screenshot(), contentType: "image/png" })

  active = { read: false, post: true, invite: false }
  await expect(page.getByRole("combobox", { name: "点名成员" })).toHaveCount(0)
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  waitForMembership = () => {
    started.resolve()
    return release.promise
  }
  await started.promise
  await page.getByRole("textbox", { name: "消息", exact: true }).fill("This request will return 401.")
  const replacement = "bdg1_" + "d".repeat(64)
  await page.evaluate(({ roomId, bearer }) => {
    localStorage.setItem("lotus_discussion_guest_v1:" + roomId, bearer)
  }, { roomId: room, bearer: replacement })
  revoked = true
  await page.getByRole("button", { name: "发送消息", exact: true }).click()
  await expect(page.getByRole("alert")).toHaveText("你已失去此讨论组的访问权限。")
  waitForMembership = undefined
  release.resolve()
  await expect(page.getByRole("textbox", { name: "消息", exact: true })).toHaveCount(0)
  await expect(page.getByRole("alert")).toHaveText("你已失去此讨论组的访问权限。")
  await expect(page.getByText("The handoff is ready.")).toHaveCount(0)
  expect(await page.evaluate(roomId => localStorage.getItem("lotus_discussion_guest_v1:" + roomId), room)).toBe(replacement)
  expect(requests.length).toBeGreaterThan(0)
  expect(requests.every(path => path.startsWith(guestPath))).toBe(true)
})

test("lets a guest with roster access type @ and target multiple members", async ({ page }, testInfo) => {
  const builder = { id: "d59f52c0-ad29-468b-b0ea-66e53327c627", name: "Builder", role: "Implement the plan" }
  let members = [guest, agent, builder]
  const messages: DiscussionMessage[] = []
  const attempts: DiscussionMessage["post"][] = []
  let failBeforeSaving = false
  const permission = { read: true, post: true, invite: false }
  await page.context().route("**/api/guest/v1/discussions/**", async route => {
    const request = route.request()
    const url = new URL(request.url())
    const membership = { group_id: room, title: "Handoff", member: guest, permissions: permission, multi_mentions: true }
    const path = url.pathname.slice(guestPath.length)
    if (path === "/join") return route.fulfill({ status: 201, json: { ...membership, token } })
    if (path === "/membership") return route.fulfill({ json: membership })
    if (path === "/messages") {
      const post = request.postDataJSON() as DiscussionMessage["post"]
      attempts.push(post)
      if (failBeforeSaving) {
        failBeforeSaving = false
        return route.fulfill({ status: 503, json: { error: "Post unavailable" } })
      }
      const replay = messages.find(message => message.post.operation_id === post.operation_id)
      if (replay) return route.fulfill({ json: replay })
      const sent = { sequence: messages.length + 1, created_at: "2026-12-05T04:02:00Z", kind: "human", author: guest,
        post, mention_members: post.mentions?.map(id => members.find(member => member.id === id)!) } satisfies DiscussionMessage
      messages.push(sent)
      if (messages.length === 1) {
        members = members.filter(member => member.id !== builder.id)
        return route.fulfill({ status: 503, json: { error: "Post response unavailable" } })
      }
      return route.fulfill({ json: sent })
    }
    return route.fulfill({ json: { group_id: room, title: membership.title, members, last_sequence: messages.length,
      messages: messages.filter(message => message.sequence > Number(url.searchParams.get("after"))) } })
  })
  await page.addInitScript(() => localStorage.setItem("lotus_ui_locale_v1", "zh-CN"))
  await page.goto("/?discussion=guest#room=" + room + "&code=" + code)
  await page.getByLabel("显示名").fill(guest.name)
  await page.getByRole("button", { name: "加入讨论组", exact: true }).click()
  await expect(page.getByText(agent.role, { exact: true })).toBeVisible()
  if (testInfo.project.use.hasTouch) {
    await page.addStyleTag({ content: "#root { padding-top: 44px; padding-bottom: 34px }" })
    await expect.poll(() => page.locator("#root").evaluate((root) => {
      const main = root.querySelector("main")!.getBoundingClientRect()
      return { top: main.top, bottom: innerHeight - main.bottom, overflow: root.scrollHeight - root.clientHeight }
    })).toEqual({ top: 44, bottom: 34, overflow: 0 })
  }
  const draft = page.getByRole("textbox", { name: "消息", exact: true })
  const suggestions = page.getByRole("listbox", { name: "点名成员" })
  await draft.fill("@")
  await expect(suggestions.getByRole("option")).toHaveCount(2)
  await draft.press("ArrowDown")
  await draft.press("Enter")
  await expect(page.getByRole("button", { name: "移除对 Builder 的点名" })).toBeVisible()
  await draft.fill("@Reviewer")
  await expect(suggestions.getByRole("option")).toBeVisible()
  await draft.press("ControlOrMeta+a")
  await expect(suggestions).toHaveCount(0)
  await draft.fill("Lead @Reviewer tail")
  for (const _ of " tail") await draft.press("ArrowLeft")
  await expect(suggestions.getByRole("option")).toBeVisible()
  await draft.press("Enter")
  await expect(draft).toHaveValue("Lead  tail")
  await expect.poll(() => draft.evaluate((editor: HTMLTextAreaElement) => editor.selectionStart)).toBe(5)
  await draft.fill("Please review the handoff.")
  await page.getByRole("button", { name: "发送消息", exact: true }).click()
  await expect(page.getByRole("alert")).toBeVisible()
  await expect(page.getByText(builder.role, { exact: true })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "移除对 Builder 的点名" })).toBeVisible()
  permission.read = false
  await expect(page.getByRole("combobox", { name: "点名成员" })).toHaveCount(0)
  await page.getByRole("button", { name: "发送消息", exact: true }).click()
  await expect(page.getByRole("alert")).toHaveText("你的来宾身份没有这项权限。")
  expect(attempts).toHaveLength(1)
  permission.read = true
  await expect(page.getByRole("combobox", { name: "点名成员" })).toBeVisible()
  await page.getByRole("button", { name: "发送消息", exact: true }).click()
  await expect(draft).toHaveValue("")
  expect(attempts).toHaveLength(2)
  expect(attempts[1]).toEqual(attempts[0])
  expect(messages).toHaveLength(1)
  await expect(page.locator("[data-discussion-guest-message='1']")).toContainText("@Builder")
  await expect(page.locator("[data-discussion-guest-message='1']")).toContainText("@Review Agent")
  expect(messages[0]?.post).toMatchObject({ text: "Please review the handoff.", mention: null, mentions: [builder.id, agent.id] })

  members = [...members, builder]
  await expect(page.getByText(builder.role, { exact: true })).toBeVisible()
  await draft.fill("@Reviewer")
  await draft.press("Enter")
  await draft.fill("@Builder")
  await draft.press("Enter")
  await draft.fill("Check the final result.")
  failBeforeSaving = true
  await page.getByRole("button", { name: "发送消息", exact: true }).click()
  await expect(page.getByRole("alert")).toBeVisible()
  await page.getByRole("button", { name: "移除对 Builder 的点名" }).click()
  await page.getByRole("button", { name: "发送消息", exact: true }).click()
  await expect(draft).toHaveValue("")
  expect(attempts).toHaveLength(4)
  expect(attempts[3]?.operation_id).not.toBe(attempts[2]?.operation_id)
  expect(messages[1]?.post).toMatchObject({ mention: agent.id, text: "Check the final result." })
  expect(messages[1]?.post.mentions).toBeUndefined()

  permission.read = false
  await expect(page.getByRole("combobox", { name: "点名成员" })).toHaveCount(0)
  await draft.fill("@")
  await expect(suggestions).toHaveCount(0)
})
