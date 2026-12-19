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
const start = (more: Exclude<OpenOptions["network"], string | undefined | null> = {}, width = 1180) =>
  open("./DiscussionsFixture.tsx", {
    platform: "macos",
    width,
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
