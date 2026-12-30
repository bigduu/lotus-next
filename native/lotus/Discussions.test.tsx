import { open, test, expect, type OpenOptions } from "nsh/test"
const api = "http://127.0.0.1:19321/api/v1/",
  list = api + "discussions",
  group = list + "/room",
  messages = group + "/messages"
const owner = {
  schema_version: 1,
  server: { product: "bamboo" },
  api: { canonical_base_path: "/api/v1" },
  auth: { password_enabled: false, device_auth_enabled: false, policy: "open", request_state: "local_bypass" },
}
const primary = { id: "owner", name: "设计", role: "交互设计" },
  agent = { id: "agent", name: "测试", role: "验证" },
  guest = { id: "visitor", name: "来宾", role: "观察", guest_kind: "human" }
const born = "2026-12-01T10:00:00.000Z"
const room = {
  group_id: "room",
  title: "体验设计",
  revision: 3,
  member: primary,
  local_members: [
    { member_id: "owner", session_id: "s1", session_birth: born },
    { member_id: "agent", session_id: "s2", session_birth: born },
  ],
  can_manage_members: true,
  can_add_members: true,
}
const second = { ...room, group_id: "second", title: "发布" }
const message = (sequence: number) => ({
  sequence,
  author: agent,
  kind: "agent",
  created_at: born,
  post: { text: "讨论消息 " + sequence, operation_id: "op" + sequence, mention: null },
})
const page = {
  group_id: room.group_id,
  title: room.title,
  members: [primary, agent, guest],
  last_sequence: 1,
  messages: [message(1)],
}
const start = (
  more: Exclude<OpenOptions["network"], string | undefined | null> = {},
  width = 1180,
  storage?: Record<string, string>,
) =>
  open("./DiscussionsFixture.tsx", {
    platform: "macos",
    width,
    storage,
    height: 812,
    network: {
      [api + "bootstrap"]: { body: owner },
      [list]: { body: [room] },
      [group]: { body: page },
      [api + "sessions?kind=root&limit=60&offset=0"]: {
        body: { total: 1, sessions: [{ id: "s1", kind: "root", title: "设计讨论", created_at: born }] },
      },
      [api + "sessions/s1"]: { body: { session: { id: "s1", kind: "root", created_at: born } } },
      ...more,
    },
  })
for (const changed of [false, true]) {
  test("return review resolves only the matching discussion and membership, changed=" + changed, async () => {
    const origin = "http://127.0.0.1:49562", base = origin + "/api/v1/", groups = base + "discussions"
    const key = "lotus.discussion.drafts.v1." + "a".repeat(32)
    const pending = { text: "检查已发送内容", mention: null, operation_id: "3430bb9e-1dd3-11b2-b498-002100010010" }
    const saved = { origin, resource: second.group_id, actor: primary.id, at: Date.now() - 100,
      value: { text: pending.text, ids: [], pending } }
    const app = await open("./ReturnDraftFixture.tsx", {
      platform: "macos", width: 960, height: 900, storage: { [key]: JSON.stringify([saved]) },
      network: {
        [base + "bootstrap"]: { body: owner },
        [groups]: { body: [room, changed ? { ...second, member: agent } : second] },
        [groups + "/second"]: { body: { ...page, group_id: second.group_id, title: second.title } },
      },
    })
    await app.waitFor("id:return-draft-open-0")
    await app.press("id:render-rooms")
    await app.press("id:return-draft-open-0")
    if (changed) {
      await app.waitFor("text:找不到对应的讨论或成员。请回到设置查看已保存的草稿。")
      expect(app.requests().some((r) => r.url === groups + "/second")).toBe(false)
      expect(app.texts().join("").includes(pending.text)).toBe(false)
    } else {
      await app.waitFor("id:room-message-1")
      expect(app.value("id:room-body")).toBe(pending.text)
    }
    expect(app.requests().some((r) => r.method === "POST" || r.url === groups + "/room")).toBe(false)
    expect(JSON.parse(app.storage()[key])[0].value.pending.operation_id).toBe(pending.operation_id)
  })
}
test("a change of managed profile on the same origin invalidates the visible room and unsent text", async () => {
  const origin = "http://127.0.0.1:49562", base = origin + "/api/v1/", groups = base + "discussions"
  const key = "lotus.discussion.drafts.v1." + "a".repeat(32)
  const saved = { origin, resource: second.group_id, actor: primary.id, at: Date.now() - 100,
    value: { text: "仅原档案可见", ids: [] } }
  let first = true
  const app = await open("./ReturnDraftFixture.tsx", {
    platform: "macos", width: 1020, height: 860, storage: { [key]: JSON.stringify([saved]) },
    network: {
      [base + "bootstrap"]: { body: owner },
      [groups]: () => ({ body: first ? [second] : [] }),
      [groups + "/second"]: { body: { ...page, group_id: second.group_id, title: second.title } },
    },
  })
  await app.waitFor("id:return-draft-open-0")
  await app.press("id:render-rooms")
  await app.press("id:return-draft-open-0")
  await app.waitFor("id:room-message-1")
  expect(app.value("id:room-body")).toBe(saved.value.text)
  first = false
  await app.press("id:other-profile")
  await app.waitUntil(() => !app.shows("id:room-message-1") && !app.shows("id:room-body"))
  expect(app.texts().join("").includes(saved.value.text)).toBe(false)
  await app.press("id:clear-profile")
  await app.waitFor("id:discussion-back")
  expect(app.shows("id:room-body")).toBe(false)
  first = true
  await app.press("id:legacy-host")
  await app.waitFor("id:room-message-1")
  expect(app.value("id:room-body")).toBe("")
  expect(app.requests().some(r => r.method === "POST")).toBe(false)
  expect(JSON.parse(app.storage()[key])[0].value.text).toBe(saved.value.text)
})
test("owner access is checked before reading any discussion", async () => {
  const app = await start({
    [api + "bootstrap"]: { body: { ...owner, auth: { ...owner.auth, request_state: "unauthenticated" } } },
  })
  await app.waitFor("id:discussion-error")
  expect(app.requests().length).toBe(1)
  expect(app.count("text:体验设计")).toBe(0)
})
test("switching rooms keeps separate drafts and leaving asks before discard", async () => {
  const app = await start({
    [list]: { body: [room, second] },
    [list + "/second"]: { body: { ...page, group_id: "second", title: "发布", messages: [], last_sequence: 0 } },
  })
  await app.waitFor("text:讨论消息 1")
  await app.type("id:room-body", "不要丢失")
  await app.press("id:room-second")
  await app.waitFor("text:还没有消息，发送第一条消息开始讨论。")
  expect(app.value("id:room-body")).toBe("")
  await app.press("id:room-room")
  await app.waitFor("text:讨论消息 1")
  expect(app.value("id:room-body")).toBe("不要丢失")
  await app.press("id:discussion-back")
  await app.waitFor("text:离开讨论组？")
  await app.press("id:cancel")
  expect(app.value("id:room-body")).toBe("不要丢失")
})
test("undo history stays with its discussion even when two rooms have the same title", async () => {
  const field = "id:room-body", key = "lotus.discussion.drafts.v1"
  const saved = { origin: "http://127.0.0.1:19321", resource: room.group_id, actor: primary.id, at: Date.now() - 100,
    value: { text: "private to the first room", ids: [] } }
  const app = await start({
    [list]: { body: [room, { ...second, title: room.title }] },
    [list + "/second"]: { body: { ...page, group_id: "second", messages: [], last_sequence: 0 } },
  }, 1180, { [key]: JSON.stringify([saved]) })
  await app.waitFor("id:room-message-1")
  expect(app.value(field)).toBe(saved.value.text)
  await app.type(field, "x")
  await app.keyboard.press("meta+a")
  await app.keyboard.press("backspace")
  expect(app.value(field)).toBe("")
  await app.press("id:room-second")
  await app.waitFor("text:还没有消息，发送第一条消息开始讨论。")
  expect(app.value(field)).toBe("")
  await app.type(field, "second draft")
  await app.waitUntil(() => app.storage()[key]?.includes("second draft") === true)
  // Only a native text field has an Undo stack. The layout runtime ignores Cmd+Z.
  const native = await app.screenshot().then(() => true, e => {
    if (!String(e).includes("a screenshot needs a real platform")) throw e
    return false
  })
  await app.keyboard.press("meta+z")
  expect(app.value(field)).toBe(native ? "" : "second draft")
  await app.keyboard.press("meta+z")
  expect(app.value(field)).toBe(native ? "" : "second draft")
  if (native) await app.waitUntil(() => !app.storage()[key]?.includes("second draft"))
  expect(app.storage()[key]?.includes(saved.value.text) ?? false).toBe(false)
  expect(app.requests().some((r) => r.method === "POST")).toBe(false)
})
test("multiple recipients and an ambiguous send use one operation ID through explicit retry", async () => {
  let attempts = 0,
    previous = ""
  let receipt: unknown
  const app = await start({
    ["POST " + messages]: (r) => {
      const post = JSON.parse(r.body!)
      expect(post.mention).toBe(null)
      expect(post.mentions).toEqual(["agent", "visitor"])
      if (!attempts++) {
        previous = post.operation_id
        return { status: 503 }
      }
      expect(post.operation_id).toBe(previous)
      receipt = { sequence: 2, created_at: born, post, author: primary, kind: "human" }
      return { body: receipt }
    },
    [group + "?after=1"]: () => ({ body: { ...page, last_sequence: 2, messages: [receipt] } }),
  })
  await app.waitFor("text:讨论消息 1")
  await app.press("id:room-mention")
  await app.press("role:option[@测试 · 验证]")
  await app.press("id:room-mention")
  await app.press("role:option[@来宾 · 观察]")
  await app.type("id:room-body", "请核对交互")
  await app.press("id:room-send")
  await app.waitFor("id:discussion-error")
  expect(app.value("id:room-body")).toBe("请核对交互")
  await app.press("id:room-send")
  await app.waitFor("text:请核对交互")
  expect(app.value("id:room-body")).toBe("")
  expect(attempts).toBe(2)
})
test("whitespace and a restart preserve a discussion retry's operation and targets", async () => {
  const key = "lotus.discussion.drafts.v1"
  const routes = { ["POST " + messages]: { status: 503 } }
  const app = await start(routes)
  await app.waitFor("id:room-message-1")
  await app.press("id:room-mention")
  await app.press("role:option[@测试 · 验证]")
  await app.type("id:room-body", "明天再看")
  await app.press("id:room-send")
  await app.waitFor("id:discussion-error")
  const first = JSON.parse(app.requests().find((r) => r.method === "POST")!.body!)
  await app.type("id:room-body", " ")
  await app.waitUntil(() => JSON.parse(app.storage()[key])[0].value.text === "明天再看 ")
  expect(JSON.parse(app.storage()[key])[0].value.pending?.operation_id).toBe(first.operation_id)
  const next = await start(routes, 1180, app.storage())
  await next.waitFor("id:room-message-1")
  expect(next.requests().some((r) => r.method === "POST")).toBe(false)
  await next.press("id:room-send")
  await next.waitFor("id:discussion-error")
  expect(JSON.parse(next.requests().find((r) => r.method === "POST")!.body!)).toEqual(first)
})

test("edits after ambiguous delivery persist separately and a late receipt clears only the original", async () => {
  const key = "lotus.discussion.drafts.v1"
  const app = await start({ ["POST " + messages]: { status: 503 } })
  await app.waitFor("id:room-message-1")
  await app.press("id:room-mention")
  await app.press("role:option[@测试 · 验证]")
  await app.type("id:room-body", "已分配")
  await app.press("id:room-send")
  await app.waitFor("id:discussion-error")
  const post = JSON.parse(app.requests().find((r) => r.method === "POST")!.body!)
  await app.press("id:room-unmention-agent")
  expect(app.enabled("id:room-send")).toBe(false)
  await app.type("id:room-body", "，另约时间")
  await app.waitUntil(() => app.storage()[key]?.includes("另约时间") === true)
  expect(JSON.parse(app.storage()[key])[0].value.pending?.operation_id).toBe(post.operation_id)
  expect(app.requests().filter((r) => r.method === "POST").length).toBe(1)
  const receipt = { sequence: 2, created_at: born, post, author: primary, kind: "human" }
  const next = await start({
    [group]: { body: { ...page, messages: [message(1), receipt], last_sequence: 2 } },
  }, 1180, app.storage())
  await next.waitFor("id:room-message-2")
  expect(next.value("id:room-body")).toBe("已分配，另约时间")
  expect(next.count("id:room-unmention-agent")).toBe(0)
  expect(next.enabled("id:room-send")).toBe(true)
  await next.waitUntil(() => !next.storage()[key]?.includes(post.operation_id))
  expect(JSON.parse(next.storage()[key])[0].value).toEqual({ text: "已分配，另约时间", ids: [] })
  expect(next.requests().some((r) => r.method === "POST")).toBe(false)
})

test("delivery review is explicit, cancellable, and never sends the revised draft", async () => {
  const key = "lotus.discussion.drafts.v1"
  const post = { text: "原消息", mention: "agent", operation_id: "3430bb9e-1dd3-11b2-b498-002100010010" }
  const saved = { origin: "http://127.0.0.1:19321", resource: "room", actor: primary.id, at: Date.now() - 100,
    value: { text: post.text, ids: ["agent"], pending: post, edit: { text: "新内容", ids: ["visitor"] } } }
  const app = await start({}, 495, { [key]: JSON.stringify([saved]) })
  await app.waitFor("id:room-message-1")
  expect(app.value("id:room-body")).toBe("新内容")
  expect(app.enabled("id:room-send")).toBe(false)
  await app.press("id:room-review")
  await app.waitFor("text:原消息")
  await app.press("id:cancel")
  expect(app.enabled("id:room-send")).toBe(false)
  expect(app.storage()[key].includes(post.operation_id)).toBe(true)
  await app.press("id:room-review")
  await app.press("id:confirm")
  await app.waitUntil(() => app.enabled("id:room-send"))
  expect(app.value("id:room-body")).toBe("新内容")
  expect(app.shows("id:room-unmention-visitor")).toBe(true)
  await app.waitUntil(() => !app.storage()[key]?.includes(post.operation_id))
  expect(app.requests().some((r) => r.method === "POST")).toBe(false)
})

test("a full discussion store cannot start a send without a recoverable operation", async () => {
  const key = "lotus.discussion.drafts.v1"
  const saved = Array.from({ length: 16 }, (_, i) => ({
    origin: "http://127.0.0.1:19321", resource: "other-" + i, actor: "owner",
    at: Date.now() - 100, value: { text: "其他草稿", ids: [] },
  }))
  const app = await start({ ["POST " + messages]: { status: 503 } }, 1180, { [key]: JSON.stringify(saved) })
  await app.waitFor("id:room-message-1")
  await app.type("id:room-body", "需要先保存")
  await app.press("id:room-send")
  await app.waitFor("id:discussion-error")
  expect(app.requests().some((r) => r.method === "POST")).toBe(false)
  expect(app.value("id:room-body")).toBe("需要先保存")
  expect(JSON.parse(app.storage()[key])).toEqual(saved)
})

test("unreadable delivery storage leaves history available without writing over an unknown operation", async () => {
  const key = "lotus.discussion.drafts.v1", broken = "{broken"
  const app = await start({}, 1180, { [key]: broken })
  await app.waitFor("id:room-message-1")
  expect(app.shows("id:room-recovery-error")).toBe(true)
  expect(app.enabled("id:room-mention")).toBe(false)
  expect(app.enabled("id:room-send")).toBe(false)
  await app.press("id:discussion-refresh")
  await app.waitFor("id:room-message-1")
  expect(app.storage()[key]).toBe(broken)
  expect(app.requests().some((r) => r.method === "POST")).toBe(false)
})

test("the same text for a namesake cannot replace the recipient under review", async () => {
  const key = "lotus.discussion.drafts.v1"
  const pending = { text: "交接", mention: "agent", operation_id: "3430bb9e-1dd3-11b2-b498-002100010010" }
  const saved = { origin: "http://127.0.0.1:19321", resource: "room", actor: primary.id, at: Date.now() - 100,
    value: { text: pending.text, ids: ["agent"], pending } }
  const namesakes = [primary, agent, { ...agent, id: "second-agent" }]
  const app = await start({ [group]: { body: { ...page, members: namesakes } } }, 710, { [key]: JSON.stringify([saved]) })
  await app.waitFor("id:room-unmention-agent")
  await app.press("id:room-unmention-agent")
  await app.press("id:room-mention")
  await app.press("role:option[@测试 · second-agent · 验证]")
  expect(app.shows("role:button[@测试 · second-agent ×]")).toBe(true)
  expect(app.enabled("id:room-send")).toBe(false)
  await app.press("id:room-review")
  await app.waitFor("text:@测试 · agent")
  await app.press("id:cancel")
  expect(app.enabled("id:room-send")).toBe(false)
  await app.press("id:room-review")
  await app.press("id:confirm")
  await app.waitUntil(() => app.enabled("id:room-send"))
  expect(app.shows("id:room-unmention-second-agent")).toBe(true)
  expect(app.requests().some((r) => r.method === "POST")).toBe(false)
})

test("a non-contiguous page cannot replace discussion history", async () => {
  const app = await start({ [group]: { body: { ...page, messages: [message(1), message(3)], last_sequence: 3 } } })
  await app.waitFor("id:discussion-error")
  expect(app.count("text:讨论消息 3")).toBe(0)
  expect(app.enabled("id:room-send")).toBe(false)
})
test("earlier pages prepend only the missing range", async () => {
  const app = await start(
    {
      [group]: { body: { ...page, messages: [message(3)], last_sequence: 3 } },
      [group + "?after=0"]: { body: { ...page, messages: [message(1), message(2), message(3)], last_sequence: 3 } },
    },
    495,
  )
  await app.waitFor("text:讨论消息 3")
  await app.press("id:room-older")
  await app.waitFor("text:讨论消息 1")
  expect(app.count("text:讨论消息 3")).toBe(1)
})
test("management submits the observed revision once on conflict", async () => {
  const app = await start({ ["POST " + group + "/manage"]: { status: 409 } })
  await app.waitFor("text:讨论消息 1")
  await app.press("id:room-menu")
  await app.waitFor("id:room-actions-archive")
  await app.press("id:room-actions-archive")
  await app.press("id:confirm")
  await app.waitFor("id:room-editor-error")
  const requests = app.requests().filter((r) => r.method === "POST")
  expect(requests.length).toBe(1)
  expect(JSON.parse(requests[0].body!)).toEqual({ revision: 3, operation: { action: "archive" } })
})
test("member management excludes the primary and validates member session birth", async () => {
  const app = await start({
    [api + "sessions/s2"]: { body: { session: { id: "s2", kind: "root", created_at: "new" } } },
  })
  await app.waitFor("text:讨论消息 1")
  await app.press("id:room-roster")
  await app.waitFor("id:room-remove-agent")
  expect(app.count("id:room-remove-owner")).toBe(0)
  await app.press("id:room-open-agent")
  await app.waitFor("id:discussion-error")
  expect(app.count("text:chat s2")).toBe(0)
})
const accessKey = "lotus.discussion.drafts.v1"
const original = { text: "待核对的原稿", mention: "agent", operation_id: "3430bb9e-1dd3-11b2-b498-002100010010" }
const edited = { text: "尚未发送的补充", ids: ["visitor"] }
function unresolved(origin = "http://127.0.0.1:19321") {
  return {
    origin, resource: room.group_id, actor: primary.id, at: Date.now() - 100,
    value: { text: original.text, ids: [original.mention], pending: original, edit: edited },
  }
}
for (const invitation of [false, true]) {
  test("room authorization ignores late activity after " + (invitation ? "invitation recheck" : "refresh"), async () => {
    let activity = 0
    const saved = unresolved(), other = { ...saved, resource: second.group_id, value: { text: "另一讨论", ids: [] } }
    const raw = JSON.stringify([saved, other])
    const app = await open("./DiscussionsFixture.tsx", {
      platform: "macos", width: 1180, height: 812, storage: { [accessKey]: raw },
      network: {
        [api + "bootstrap"]: { body: owner },
        [list]: { body: [room, second] },
        [group]: { body: page },
        [group + "?after=1"]: { body: { ...page, messages: [] } },
        [list + "/second"]: { body: { ...page, group_id: second.group_id, title: second.title } },
        [list + "/activity"]: () => ++activity === 1 ? { status: invitation ? 403 : 401, delay: 1800 } : { body: [] },
        ["POST " + group + "/guest-invites"]: { status: 403 },
      },
    })
    await app.waitUntil(() => activity === 1 && app.shows("id:room-review"))
    if (invitation) {
      await app.press("id:room-roster")
      await app.press("id:room-invite")
      await app.press("id:confirm")
    } else await app.press("id:discussion-refresh")
    await app.waitUntil(() => activity >= 2 && app.shows("id:room-review") &&
      app.requests().filter((r) => r.url === group).length === 2)
    await app.wait(2000)
    await app.press("id:room-room")
    await app.waitUntil(() => app.shows("id:room-review") || app.shows("id:discussion-error"))
    expect(app.shows("id:discussion-error")).toBe(false)
    expect(app.value("id:room-body")).toBe(edited.text)
    await app.press("id:room-second")
    await app.waitFor("id:room-message-1")
    expect(app.value("id:room-body")).toBe(other.value.text)
    expect(app.storage()[accessKey]).toBe(raw)
    expect(app.requests().filter((r) => r.url === group).length).toBe(3)
    expect(app.requests().filter((r) => r.method === "POST").map((r) => r.url)).toEqual(
      invitation ? [group + "/guest-invites"] : [],
    )
  })
}
test("room authorization pauses an unverified editor without turning a draft into a pending post", async () => {
  const saved = { ...unresolved(), value: { text: "暂存", ids: [] } }
  const raw = JSON.stringify([saved])
  let checks = 0
  const app = await start({ [api + "bootstrap"]: () => ++checks === 2 ? { status: 503 } : { body: owner } },
    1180, { [accessKey]: raw })
  await app.waitFor("id:room-message-1")
  await app.press("id:room-roster")
  await app.press("id:room-invite")
  await app.press("id:confirm")
  await app.waitFor("id:discussion-error")
  expect(app.shows("id:modal")).toBe(false)
  expect(app.storage()[accessKey]).toBe(raw)
  expect(app.shows("id:room-body")).toBe(false)
  await app.press("id:discussion-refresh")
  await app.waitFor("id:room-message-1")
  expect(app.value("id:room-body")).toBe(saved.value.text)
  expect(app.enabled("id:room-send")).toBe(true)
  expect(app.shows("id:room-review")).toBe(false)
  expect(app.requests().some((r) => r.method === "POST")).toBe(false)
})
test("room authorization still revokes the current reader and admits a new member after sign-in", async () => {
  let checks = 0
  const app = await start({
    [api + "bootstrap"]: () => {
      checks++
      return { body: owner }
    },
    [list]: () => ({ body: [checks >= 3 ? { ...room, member: agent } : room] }),
    [list + "/activity"]: () => checks === 2 ? { status: 403 } : { body: [] },
  }, 1180, { [accessKey]: JSON.stringify([unresolved()]) })
  await app.waitFor("id:room-review")
  await app.press("id:discussion-refresh")
  await app.waitFor("id:discussion-error")
  expect(app.shows("id:room-room")).toBe(false)
  expect(app.shows("id:room-body")).toBe(false)
  await app.waitUntil(() => !app.storage()[accessKey])
  await app.press("id:discussion-refresh")
  await app.waitFor("id:room-message-1")
  expect(app.shows("id:room-review")).toBe(false)
  expect(app.value("id:room-body")).toBe("")
  expect(checks).toBe(3)
  expect(app.requests().some((r) => r.method === "POST")).toBe(false)
})
for (const [action, revoked] of [["post", false], ["post", true], ["verify", false], ["verify", true]] as const) {
  test("room authorization supersedes an older " + action + ", current access revoked=" + revoked, async () => {
    let checks = 0
    const app = await open("./DiscussionAccessFixture.tsx", {
      platform: "macos", host: { params: { action } },
      network: {
        [api + "bootstrap"]: () => {
          if (++checks === 1) return { body: owner }
          if (action === "verify" && checks === 2) return revoked ? { body: owner, delay: 500 } : { status: 403, delay: 500 }
          return revoked ? { status: 401 } : { body: owner }
        },
        [list]: { body: [room] },
        [group]: { body: page },
        ["POST " + messages]: (r) => revoked
          ? { body: { ...message(2), kind: "human", author: primary, post: JSON.parse(r.body!) }, delay: 500 }
          : { status: 403, delay: 500 },
      },
    })
    await app.waitFor("id:access-outcomes")
    expect(app.texts()).toEqual([revoked ? "lost|stale|lost" : "ok|stale|ok"])
    expect(app.requests().filter((r) => r.url === group).length).toBe(revoked ? 0 : 1)
    expect(app.requests().filter((r) => r.method === "POST").length).toBe(action === "post" ? 1 : 0)
  })
}
for (const outcome of ["same member", "different member", "revoked owner", "unauthorized", "unavailable"]) {
  test("room access after a refused invitation · " + outcome, async () => {
    const invite = group + "/guest-invites"
    const raw = JSON.stringify([unresolved()])
    let denied = false, retry = false
    const app = await start({
      [api + "bootstrap"]: () => denied && outcome === "unavailable" && !retry ? { status: 503 } : ({
        body: denied && outcome === "revoked owner"
          ? { ...owner, auth: { ...owner.auth, request_state: "unauthenticated" } } : owner,
      }),
      [list]: () => ({ body: [denied && outcome === "different member" ? { ...room, member: agent } : room, second] }),
      [list + "/second"]: { body: { ...page, group_id: second.group_id, title: second.title, messages: [], last_sequence: 0 } },
      ["POST " + invite]: () => {
        denied = true
        return { status: outcome === "unauthorized" ? 401 : 403 }
      },
    }, 1180, { [accessKey]: raw })
    await app.waitFor("id:room-review")
    await app.press("id:room-roster")
    await app.press("id:room-invite")
    await app.press("id:confirm")
    await app.waitUntil(() => denied && !app.shows("id:modal"))
    if (outcome === "same member") {
      await app.waitFor("text:无法创建来宾邀请。请检查远程访问和密码设置。")
      expect(app.requests().filter((r) => r.url === list).length).toBe(2)
      expect(app.value("id:room-body")).toBe(edited.text)
      await app.press("id:room-second")
      await app.waitFor("text:还没有消息，发送第一条消息开始讨论。")
      await app.press("id:room-room")
      await app.waitFor("id:room-review")
      expect(app.value("id:room-body")).toBe(edited.text)
      expect(app.enabled("id:room-send")).toBe(false)
      expect(app.storage()[accessKey]).toBe(raw)
    } else if (outcome === "different member") {
      await app.waitFor("text:找不到对应的讨论或成员。请回到设置查看已保存的草稿。")
      expect(app.shows("id:room-body")).toBe(false)
      expect(app.requests().filter((r) => r.url === group).length).toBe(1)
      await app.press("id:room-room")
      await app.waitFor("id:room-message-1")
      expect(app.shows("id:room-review")).toBe(false)
      expect(app.value("id:room-body")).toBe("")
      expect(app.storage()[accessKey]).toBe(raw)
      await app.type("id:room-body", "新成员的草稿")
      await app.waitUntil(() => app.storage()[accessKey]?.includes("新成员的草稿") === true)
      await app.press("id:discussion-back")
      await app.press("id:confirm")
      await app.waitFor("text:chat s1")
      await app.waitUntil(() => !app.storage()[accessKey]?.includes("新成员的草稿"))
      expect(app.storage()[accessKey]).toBe(raw)
    } else {
      await app.waitFor("id:discussion-error")
      expect(app.shows("id:room-room")).toBe(false)
      expect(app.shows("id:room-body")).toBe(false)
      expect(app.shows("id:room-message-1")).toBe(false)
      expect(app.requests().filter((r) => r.url === list).length).toBe(1)
      if (outcome === "unavailable") {
        expect(app.storage()[accessKey]).toBe(raw)
        retry = true
        await app.press("id:discussion-refresh")
        await app.waitFor("id:room-review")
        expect(app.value("id:room-body")).toBe(edited.text)
      }
    }
    const checks = outcome === "unauthorized" ? 2 : retry ? 4 : 3
    expect(app.requests().filter((r) => r.url === api + "bootstrap").length).toBe(checks)
    expect(app.requests().filter((r) => r.method === "POST").map((r) => r.url)).toEqual([invite])
  })
}
test("room access revoked during the invitation preflight hides the dialog without writing", async () => {
  let checks = 0
  const app = await start({ [api + "bootstrap"]: () => ++checks === 1 ? { body: owner } : { status: 403 } },
    1180, { [accessKey]: JSON.stringify([unresolved()]) })
  await app.waitFor("id:room-review")
  await app.press("id:room-roster")
  await app.press("id:room-invite")
  await app.press("id:confirm")
  await app.waitUntil(() => app.shows("id:discussion-error") || app.shows("id:room-editor-error"))
  expect(app.shows("id:modal")).toBe(false)
  expect(app.shows("id:room-room")).toBe(false)
  expect(app.shows("id:room-body")).toBe(false)
  expect(app.requests().some((r) => r.method === "POST")).toBe(false)
})
test("room access does not show a saved post while the history request can still deny access", async () => {
  let deny!: () => void
  const pending = new Promise<void>((resolve) => { deny = resolve })
  const app = await start({ [group]: async () => {
    await pending
    return { status: 403 }
  } }, 1180, { [accessKey]: JSON.stringify([unresolved()]) })
  try {
    await app.waitUntil(() => app.requests().some((r) => r.url === group))
    expect(app.shows("id:discussion-error")).toBe(false)
    expect(app.shows("id:room-review")).toBe(false)
    expect(app.value("id:room-body")).toBe("")
  } finally {
    deny()
  }
  await app.waitFor("id:discussion-error")
  expect(app.shows("id:room-room")).toBe(false)
  expect(app.shows("id:room-body")).toBe(false)
  expect(app.requests().some((r) => r.method === "POST")).toBe(false)
})
test("room access survives a 404 while archived, then an acknowledged delete clears only that room", async () => {
  const saved = unresolved(), other = { ...saved, resource: second.group_id, value: { text: "另一讨论", ids: [] } }
  const previous = { ...saved, actor: agent.id, value: { text: "上一位成员的记录", ids: [] } }
  let restored = false, deleted = false
  const app = await start({
    [list]: () => ({ body: deleted ? [second] : [restored ? { ...room, revision: 5 } : room, second] }),
    [group]: () => restored ? { body: page } : { status: 404 },
    [list + "/second"]: { body: { ...page, group_id: second.group_id, title: second.title } },
    [list + "/archived"]: { body: [{ ...room, revision: 4, archived: true }] },
    ["POST " + group + "/manage"]: (r) => {
      const { revision, operation } = JSON.parse(r.body!)
      if (operation.action === "restore") {
        expect(revision).toBe(4)
        restored = true
        return { body: { ...room, revision: 5, archived: false } }
      }
      expect(revision).toBe(5)
      expect(operation).toEqual({ action: "delete", confirm_title: room.title })
      deleted = true
      return { body: "null" }
    },
  }, 1180, { [accessKey]: JSON.stringify([saved, other, previous]) })
  await app.waitFor("id:discussion-error")
  expect(app.shows("id:room-body")).toBe(false)
  await app.press("id:discussion-archive")
  await app.waitFor("id:room-restore")
  expect(JSON.parse(app.storage()[accessKey])).toEqual([saved, other, previous])
  await app.press("id:room-restore")
  await app.press("id:confirm")
  await app.waitFor("id:room-message-1")
  expect(app.shows("id:room-review")).toBe(true)
  expect(app.value("id:room-body")).toBe(edited.text)
  await app.press("id:room-menu")
  await app.press("id:room-actions-delete")
  await app.type("id:room-title", room.title)
  await app.press("id:confirm")
  await app.waitUntil(() => deleted && !app.shows("id:room-room") &&
    app.shows("id:room-body") && app.value("id:room-body") === other.value.text)
  expect(JSON.parse(app.storage()[accessKey])).toEqual([other, previous])
  expect(app.requests().some((r) => r.url === messages)).toBe(false)
})
test("room access after external deletion still permits local draft review and return without a resend", async () => {
  const origin = "http://127.0.0.1:49562", base = origin + "/api/v1/", groups = base + "discussions"
  const key = accessKey + "." + "a".repeat(32)
  const app = await open("./ReturnDraftFixture.tsx", {
    platform: "macos", width: 930, height: 980, storage: { [key]: JSON.stringify([unresolved(origin)]) },
    network: {
      [base + "bootstrap"]: { body: owner },
      [groups]: { body: [room] },
      [groups + "/room"]: { status: 404 },
    },
  })
  await app.waitFor("id:return-draft-open-0")
  await app.press("id:render-rooms")
  await app.press("id:return-draft-open-0")
  await app.waitFor("id:discussion-error")
  await app.press("id:discussion-back")
  await app.waitFor("id:discussion-keep")
  await app.press("id:discussion-keep")
  await app.waitFor("id:return-draft-pending-0")
  await app.press("id:return-draft-view-0")
  await app.waitFor("text:" + original.text)
  await app.press("id:return-draft-accept-0")
  expect(app.enabled("id:transfer-return")).toBe(false)
  await app.press("id:return-draft-view-1")
  await app.waitFor("text:" + edited.text)
  await app.press("id:return-draft-accept-1")
  await app.press("id:transfer-return")
  await app.press("id:transfer-stop")
  await app.waitFor("id:transfer-saved")
  expect(app.shows("text:stops-1")).toBe(true)
  expect(JSON.parse(app.storage()[key])[0].value.pending.operation_id).toBe(original.operation_id)
  expect(app.requests().some((r) => r.method === "POST")).toBe(false)
})
test("guest invitation rejects an insecure remote URL without exposing the code", async () => {
  const secret = "b".repeat(64)
  const app = await start({
    ["POST " + group + "/guest-invites"]: {
      body: { code: secret, expires_at: "2099-01-01T00:00:00Z", origin: "http://example.test" },
    },
  })
  await app.waitFor("text:讨论消息 1")
  await app.press("id:room-roster")
  await app.press("id:room-invite")
  await app.press("id:confirm")
  await app.waitFor("text:邀请链接要求 HTTPS 或本机回环地址。")
  expect(app.texts().join("").includes(secret)).toBe(false)
  expect(JSON.parse(app.requests().find((r) => r.method === "POST")!.body!)).toEqual({
    permissions: { read: true, post: true, invite: false },
  })
})
test("joined guest update preserves permissions not changed by the user", async () => {
  const info = { member: guest, permissions: { read: true, post: true, invite: false } }
  const app = await start({
    [group + "/guests"]: { body: [info] },
    ["PATCH " + group + "/guests/visitor"]: { body: { ...info, permissions: { ...info.permissions, post: false } } },
  })
  await app.waitFor("text:讨论消息 1")
  await app.press("id:room-roster")
  await app.press("id:room-guest-visitor")
  await app.waitFor("id:guest-post")
  await app.press("id:guest-post")
  await app.press("id:confirm")
  await app.waitFor("text:讨论消息 1")
  expect(JSON.parse(app.requests().find((r) => r.method === "PATCH")!.body!)).toEqual({
    role: "观察",
    permissions: { read: true, post: false, invite: false },
  })
})
test("new discussion checks the selected Root and retains its operation on manual retry", async () => {
  let op = "",
    count = 0
  const app = await start({
    ["POST " + list]: (r) => {
      const body = JSON.parse(r.body!)
      expect(body.settings).toEqual({
        session_id: "s1",
        name: "设计",
        role: "交互设计",
        wake_on_mention: true,
        auto_participate: false,
      })
      if (!count++) {
        op = body.operation_id
        return { status: 503 }
      }
      expect(body.operation_id).toBe(op)
      return { body: room }
    },
  })
  await app.waitFor("text:讨论消息 1")
  await app.press("id:discussion-create")
  await app.waitFor("text:设计讨论")
  await app.type("id:room-title", "体验设计")
  await app.type("id:room-name", "设计")
  await app.type("id:room-role", "交互设计")
  await app.press("id:confirm")
  await app.waitFor("id:room-editor-error")
  await app.press("id:confirm")
  await app.waitUntil(() => app.count("id:modal") === 0)
  expect(count).toBe(2)
})
test("archived rooms are restored with a matching revision and active group receipt", async () => {
  let saved = false
  const app = await start({
    [list]: () => ({ body: saved ? [{ ...room, revision: 5 }] : [] }),
    [list + "/archived"]: { body: [{ ...room, revision: 4, archived: true }] },
    ["POST " + group + "/manage"]: (r) => {
      expect(JSON.parse(r.body!)).toEqual({ revision: 4, operation: { action: "restore" } })
      saved = true
      return { body: { ...room, revision: 5, archived: false } }
    },
  })
  await app.waitUntil(() => app.enabled("id:discussion-archive"))
  await app.press("id:discussion-archive")
  await app.waitFor("id:room-restore")
  await app.press("id:room-restore")
  await app.press("id:confirm")
  await app.waitFor("text:讨论消息 1")
  expect(saved).toBe(true)
})
test("delete requires the exact group title and is cancelled without a request", async () => {
  const app = await start()
  await app.waitFor("text:讨论消息 1")
  await app.press("id:room-menu")
  await app.press("id:room-actions-delete")
  expect(app.enabled("id:confirm")).toBe(false)
  await app.type("id:room-title", "体验设计")
  expect(app.enabled("id:confirm")).toBe(true)
  await app.press("id:cancel")
  expect(app.requests().filter((r) => r.method !== "GET").length).toBe(0)
})

test("inline mentions handle full-width triggers, keyboard selection and addresses without altering message attribution", async () => {
  const app = await start()
  await app.waitFor("id:room-message-1")
  await app.type("id:room-body", "user@example")
  expect(app.count("id:room-body-suggest-agent")).toBe(0)
  await app.type("id:room-body", " ＠验证")
  await app.waitFor("id:room-body-suggest-agent")
  await app.keyboard.press("enter")
  await app.waitFor("id:room-unmention-agent")
  expect(app.value("id:room-body")).toBe("user@example ")
  await app.type("id:room-body", "@")
  await app.waitFor("id:room-body-suggest-visitor")
  expect(app.count("id:room-body-suggest-agent")).toBe(0)
  await app.press("id:room-body-suggest-visitor")
  await app.waitFor("id:room-unmention-visitor")
  expect(app.requests().filter((r) => r.method === "POST").length).toBe(0)
})

test("discussion Markdown keeps third-party images offline and recovers drafts with pending identities for the bound reader", async () => {
  const postUrl = "POST " + messages
  const text = "**讨论主题** ![外部图片](https://images.example/item.png)"
  const source = { ...page, messages: [{ ...message(1), post: { ...message(1).post, text } }] }
  const app = await start({ [group]: { body: source }, [postUrl]: { status: 503 } })
  await app.waitFor("id:room-message-1")
  expect(app.requests().some((r) => r.url.includes("images.example"))).toBe(false)
  await app.type("id:room-body", "请跟进 @测试")
  await app.waitFor("id:room-body-suggest-agent")
  await app.press("id:room-body-suggest-agent")
  await app.press("id:room-send")
  await app.waitFor("id:discussion-error")
  const op = JSON.parse(app.requests().find((r) => r.method === "POST")!.body!).operation_id
  const key = "lotus.discussion.drafts.v1"
  await app.waitUntil(() => !!app.storage()[key]?.includes(op))
  await app.press("id:discussion-back")
  await app.press("id:discussion-keep")
  await app.waitFor("text:chat s1")
  const next = await start({ [postUrl]: { status: 503 } }, 1180, app.storage())
  await next.waitFor("id:room-unmention-agent")
  expect(next.value("id:room-body")?.trim()).toBe("请跟进")
  expect(next.requests().some((r) => r.method === "POST")).toBe(false)
  await next.press("id:room-send")
  await next.waitFor("id:discussion-error")
  expect(JSON.parse(next.requests().find((r) => r.method === "POST")!.body!).operation_id).toBe(op)
  const other = await start({ [list]: { body: [{ ...room, member: agent }] } }, 1180, app.storage())
  await other.waitFor("id:room-message-1")
  expect(other.value("id:room-body")).toBe("")
  await next.press("id:discussion-back")
  await next.press("id:confirm")
  await next.waitUntil(() => !next.storage()[key])
})

test("keeping an oversized draft stays in the room until it can be saved in full", async () => {
  const key = "lotus.discussion.drafts.v1"
  const value = "x".repeat(8192)
  const app = await start({}, 1180, {
    [key]: JSON.stringify([
      {
        origin: "http://127.0.0.1:19321",
        resource: "room",
        actor: "owner",
        value: { text: value, ids: [] },
        at: Date.now(),
      },
    ]),
  })
  await app.waitFor("id:room-message-1")
  await app.type("id:room-body", "x")
  await app.press("id:discussion-back")
  await app.press("id:discussion-keep")
  await app.waitFor("id:discussion-error")
  expect(app.value("id:room-body")).toBe(value + "x")
  expect(app.shows("text:chat s1")).toBe(false)
  await app.clear("id:room-body")
  await app.type("id:room-body", "缩短后的内容")
  await app.press("id:discussion-back")
  await app.press("id:discussion-keep")
  await app.waitFor("text:chat s1")
  const next = await start({}, 1180, app.storage())
  await next.waitFor("id:room-message-1")
  expect(next.value("id:room-body")).toBe("缩短后的内容")
})

test("a full discussion store never evicts other rooms or exits on a failed keep", async () => {
  const key = "lotus.discussion.drafts.v1"
  const saved = Array.from({ length: 16 }, (_, index) => ({
    origin: "http://127.0.0.1:19370",
    resource: "previous-" + index,
    actor: "owner",
    value: { text: "保留 " + index, ids: [] },
    at: Date.now() - 100,
  }))
  const app = await start({}, 1180, { [key]: JSON.stringify(saved) })
  await app.waitFor("id:room-message-1")
  await app.type("id:room-body", "第十七份草稿")
  await app.press("id:discussion-back")
  await app.press("id:discussion-keep")
  await app.waitFor("id:discussion-error")
  expect(app.value("id:room-body")).toBe("第十七份草稿")
  expect(JSON.parse(app.storage()[key])).toEqual(saved)
  await app.press("id:discussion-back")
  await app.press("id:confirm")
  await app.waitFor("text:chat s1")
  expect(JSON.parse(app.storage()[key])).toEqual(saved)
})

test("a returning reader sees newer incoming sequences even when the room list has advanced", async () => {
  const app = await start(
    {
      [list]: { body: [room, { ...second, last_sequence: 3 }] },
      [list + "/activity"]: {
        body: [{ group_id: "second", member_id: "owner", last_sequence: 3, last_incoming_sequence: 3 }],
      },
      [list + "/second"]: {
        body: { ...page, group_id: "second", title: "发布", last_sequence: 3, messages: [message(3)] },
      },
    },
    1180,
    {
      "lotus.discussion.seen.v1": JSON.stringify([
        { origin: "http://127.0.0.1:19321", resource: "second", actor: "owner", value: 1, at: Date.now() - 100 },
      ]),
    },
  )
  await app.waitFor("id:room-unread-second")
  await app.press("id:room-second")
  await app.waitFor("id:room-message-3")
  await app.waitUntil(() => !app.count("id:room-unread-second"))
  await app.waitUntil(() =>
    JSON.parse(app.storage()["lotus.discussion.seen.v1"]).some(
      (row: { resource: string; value: number }) => row.resource === "second" && row.value === 3,
    ),
  )
})
