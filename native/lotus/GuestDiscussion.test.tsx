import { test, open, expect, type OpenOptions } from "nsh/test"

const host = "https://service.test",
  group = "76caa331-e858-4e76-82c2-f190285eb599"
const code = "a".repeat(64),
  token = "bdg1_" + "b".repeat(64)
const link = host + "/?discussion=guest#room=" + group + "&code=" + code
const endpoint = host + "/api/guest/v1/discussions/" + group
const joinPath = "POST " + endpoint + "/join",
  identity = endpoint + "/membership",
  post = "POST " + endpoint + "/messages"
const member = { id: "guest", name: "新来宾", role: "", guest_kind: "human" }
const agent = { id: "model", name: "助手", role: "答疑" }
const readWrite = { read: true, post: true, invite: true }
const profile = { group_id: group, title: "讨论主题", member, permissions: readWrite, multi_mentions: true }
const message = (sequence: number) => ({
  sequence,
  author: agent,
  kind: "agent",
  post: { text: "消息 " + sequence, operation_id: "op" + sequence, mention: null },
  created_at: "2026-12-19T01:00:00Z",
})
const page = {
  group_id: group,
  title: profile.title,
  members: [member, agent],
  messages: [message(1)],
  last_sequence: 1,
}
type Network = Exclude<OpenOptions["network"], string | undefined | null>
function start(network: Network = {}, width = 900, clipboard = link) {
  return open("./GuestFixture.tsx", {
    platform: "macos",
    width,
    clipboard,
    height: 720,
    network: {
      [joinPath]: { status: 201, body: { ...profile, token } },
      [identity]: { body: profile },
      [endpoint]: { body: page },
      [endpoint + "?after=1"]: { body: { ...page, messages: [] } },
      ...network,
    },
  })
}
type App = Awaited<ReturnType<typeof start>>
async function prepare(app: App) {
  await app.press("id:guest-link")
  await app.waitFor("text:重新粘贴邀请链接")
  await app.type("id:guest-name", "新来宾")
}
async function join(app: App) {
  await prepare(app)
  await app.press("id:guest-join")
  await app.waitFor("id:confirm")
  await app.press("id:confirm")
}
test("guest join confirms just the origin and cannot inherit owner credentials, even on the same origin", async () => {
  const app = await start({
    [host + "/api/v1/bootstrap"]: (r) => ({
      body: {
        schema_version: 1,
        api: { canonical_base_path: "/api/v1" },
        server: { product: "bamboo" },
        auth: {
          policy: "credential_required",
          device_auth_enabled: true,
          request_state: new Headers(r.headers).has("authorization") ? "authenticated" : "unauthenticated",
        },
      },
    }),
  })
  await app.press("id:mock-owner")
  await app.waitUntil(() => !app.count("id:mock-owner"))
  await prepare(app)
  await app.press("id:guest-join")
  await app.waitFor("id:confirm")
  expect(app.requests().length).toBe(2)
  expect(app.texts().join("").includes(code)).toBe(false)
  await app.press("id:confirm")
  await app.waitFor("text:消息 1")
  const requests = app.requests().slice(2)
  expect(requests[0].url).toBe(endpoint + "/join")
  expect(JSON.parse(requests[0].body!)).toEqual({ code, name: "新来宾", kind: "human" })
  for (const r of requests) {
    expect(r.url.startsWith(endpoint)).toBe(true)
    expect(r.url.includes(code)).toBe(false)
    expect(new Headers(r.headers).get("authorization")).toBe(r.method === "POST" ? null : "Bearer " + token)
    expect(new Headers(r.headers).has("cookie")).toBe(false)
  }
  expect(app.texts().join("").includes(token)).toBe(false)
  await app.press("id:guest-back")
  await app.press("id:confirm")
  await app.waitFor("text:已离开")
})
for (const [reason, bad] of Object.entries({
  insecure: link.replace("https", "http"),
  user: link.replace(host, "https://evil.test@service.test"),
  duplicate: link + "&code=" + code,
  query: link.replace("#", "&"),
  room: link.replace(group, "not-a-room"),
  multiline: link + "\nother",
  short: link.replace(code, "bad"),
  path: link.replace(host, host + "/extra"),
})) {
  test("guest invitation rejects ambiguous paste before any request: " + reason, async () => {
    const app = await start({}, 900, bad)
    await app.type("id:guest-name", "新来宾")
    await app.press("id:guest-link")
    await app.waitFor("id:guest-error")
    expect(app.enabled("id:guest-join")).toBe(false)
    expect(app.texts().join("").includes(code)).toBe(false)
    expect(app.requests().length).toBe(0)
  })
}
test("guest join accepts loopback and rejects a response for another discussion", async () => {
  const local = "http://127.0.0.1:19562"
  const app = await start(
    { [joinPath.replace(host, local)]: { body: { ...profile, group_id: "other", token } } },
    480,
    link.replace(host, local),
  )
  await join(app)
  await app.waitFor("id:guest-error")
  expect(app.requests().length).toBe(1)
  expect(app.count("id:guest-body")).toBe(0)
})
test("guest read changes immediately hide messages and recipients, then revoke access", async () => {
  let profileStatus = 0
  const app = await start({
    [identity]: () =>
      profileStatus === 2
        ? { status: 401 }
        : {
            body: {
              ...profile,
              permissions: profileStatus === 1 ? { read: false, post: true, invite: false } : readWrite,
            },
          },
  })
  await join(app)
  await app.waitFor("text:消息 1")
  profileStatus = 1
  await app.press("id:guest-refresh")
  await app.waitFor("text:查看消息需要群主授权。")
  expect(app.count("text:消息 1")).toBe(0)
  expect(app.count("id:guest-mention")).toBe(0)
  expect(app.count("id:guest-share")).toBe(0)
  expect(app.count("id:guest-body")).toBe(1)
  profileStatus = 2
  await app.press("id:guest-refresh")
  await app.waitFor("id:guest-link")
  expect(app.shows("text:粘贴邀请链接")).toBe(true)
  expect(app.count("id:guest-body")).toBe(0)
})
for (const addressed of [true, false]) {
  test("a guest retains both versions when only read access changes, original mention=" + addressed, async () => {
    let read = true
    const app = await start({
      [identity]: () => ({ body: { ...profile, permissions: { read, post: true, invite: false } } }),
      [post]: { status: 503 },
    })
    await join(app)
    await app.waitFor("text:消息 1")
    const mention = async () => {
      await app.press("id:guest-mention")
      await app.press("role:option[@助手]")
    }
    if (addressed) await mention()
    await app.type("id:guest-body", "原请求")
    await app.press("id:guest-send")
    await app.waitFor("id:guest-error")
    if (addressed) await app.press("id:guest-remove-model")
    else await mention()
    await app.type("id:guest-body", "另有补充")
    read = false
    await app.press("id:guest-refresh")
    await app.waitFor("text:查看消息需要群主授权。")
    expect(app.value("id:guest-body")).toBe("原请求另有补充")
    expect(app.count("id:guest-remove-model")).toBe(0)
    expect(app.enabled("id:guest-send")).toBe(false)
    await app.press("id:guest-review")
    await app.waitFor("text:原请求")
    expect(app.texts().join("").includes("@model")).toBe(false)
    expect(app.texts().join("").includes("@助手")).toBe(false)
    await app.press("id:cancel")
    read = true
    await app.press("id:guest-refresh")
    await app.waitFor("text:消息 1")
    expect(app.count("id:guest-remove-model")).toBe(addressed ? 0 : 1)
    expect(app.enabled("id:guest-send")).toBe(false)
    expect(app.requests().filter((r) => r.url.endsWith("/messages")).length).toBe(1)
    expect(JSON.stringify(app.storage()).includes("原请求")).toBe(false)
  })
}

for (const denied of ["history", "mention"]) {
  test("a 403 on " + denied + " hides but does not destroy the same guest's unresolved post", async () => {
    let permissions = readWrite
    let forbidRead = false
    const app = await start({
      [identity]: () => ({ body: { ...profile, permissions } }),
      [endpoint + "?after=1"]: () => forbidRead ? { status: 403 } : { body: { ...page, messages: [] } },
      [post]: { status: denied === "mention" ? 403 : 503 },
    })
    await join(app)
    await app.waitFor("text:消息 1")
    await app.press("id:guest-mention")
    await app.press("role:option[@助手]")
    await app.type("id:guest-body", "请核对")
    await app.press("id:guest-send")
    await app.waitFor("id:guest-error")
    if (denied === "history") {
      await app.type("id:guest-body", "未发送的补充")
      forbidRead = true
      await app.press("id:guest-refresh")
    }
    await app.waitUntil(() => !app.count("id:guest-body"))
    expect(app.count("id:guest-review")).toBe(0)
    expect(app.count("text:只读")).toBe(0)
    expect(app.count("text:查看消息需要群主授权。")).toBe(0)
    expect(app.count("text:消息 1")).toBe(0)
    expect(app.count("id:guest-share")).toBe(0)
    permissions = { read: false, post: true, invite: false }
    await app.press("id:guest-refresh")
    await app.waitFor("id:guest-body")
    expect(app.count("id:guest-error")).toBe(0)
    expect(app.value("id:guest-body")).toBe(denied === "history" ? "请核对未发送的补充" : "请核对")
    expect(app.enabled("id:guest-send")).toBe(false)
    await app.press("id:guest-review")
    await app.waitFor("text:请核对")
    expect(app.texts().join("").includes("@助手")).toBe(false)
    await app.press("id:cancel")
    expect(JSON.stringify(app.storage()).includes("请核对")).toBe(false)
    const sent = () => app.requests().filter((r) => r.url.endsWith("/messages")).map((r) => JSON.parse(r.body!))
    expect(sent().length).toBe(1)
    forbidRead = false
    permissions = readWrite
    await app.press("id:guest-refresh")
    await app.waitFor("id:guest-remove-model")
    if (denied === "mention") {
      await app.press("id:guest-send")
      await app.waitUntil(() => sent().length === 2)
      expect(sent()[1]).toEqual(sent()[0])
    } else {
      expect(app.enabled("id:guest-send")).toBe(false)
      permissions = { read: true, post: false, invite: false }
      await app.press("id:guest-refresh")
      await app.waitUntil(() => !app.count("id:guest-body"))
      permissions = readWrite
      await app.press("id:guest-refresh")
      await app.waitFor("id:guest-body")
      expect(app.value("id:guest-body")).toBe("")
      expect(app.count("id:guest-review")).toBe(0)
    }
  })
}

test("guest retries preserve the operation and selected recipient until a matching receipt", async () => {
  let operation = "",
    count = 0
  const app = await start({
    [post]: (r) => {
      const body = JSON.parse(r.body!)
      expect(new Headers(r.headers).get("authorization")).toBe("Bearer " + token)
      expect(body.mention).toBe(agent.id)
      if (!count++) {
        operation = body.operation_id
        return { status: 503, body: { error: code + token } }
      }
      expect(body.operation_id).toBe(operation)
      return { body: { ...message(2), kind: "human", author: member, post: body } }
    },
  })
  await join(app)
  await app.waitFor("text:消息 1")
  await app.press("id:guest-mention")
  await app.press("role:option[@助手]")
  await app.type("id:guest-body", "帮忙确认")
  await app.press("id:guest-send")
  await app.waitFor("id:guest-error")
  expect(app.texts().join("").includes(token)).toBe(false)
  expect(app.value("id:guest-body")).toBe("帮忙确认")
  await app.type("id:guest-body", " ")
  await app.press("id:guest-send")
  await app.waitUntil(() => app.value("id:guest-body") === "")
  expect(count).toBe(2)
})
test("a guest's new text survives late confirmation without saving guest messages locally", async () => {
  let original: unknown
  let delivered = false
  const app = await start({
    [post]: (r) => { original = JSON.parse(r.body!); return { status: 503 } },
    [endpoint + "?after=1"]: () => ({
      body: delivered
        ? { ...page, last_sequence: 2, messages: [{ ...message(2), kind: "human", author: member, post: original }] }
        : { ...page, messages: [] },
    }),
  })
  await join(app)
  await app.waitFor("text:消息 1")
  await app.type("id:guest-body", "上一条")
  await app.press("id:guest-send")
  await app.waitFor("id:guest-error")
  await app.type("id:guest-body", "的补充")
  expect(app.enabled("id:guest-send")).toBe(false)
  await app.press("id:guest-review")
  await app.waitFor("text:上一条")
  await app.press("id:cancel")
  delivered = true
  await app.press("id:guest-refresh")
  await app.waitUntil(() => app.enabled("id:guest-send"))
  expect(app.value("id:guest-body")).toBe("上一条的补充")
  expect(app.requests().filter((r) => r.url.endsWith("/messages")).length).toBe(1)
  expect(JSON.stringify(app.storage()).includes("上一条")).toBe(false)
})

test("guest read-only members can load older pages and cannot grant post or invite", async () => {
  const app = await start({
    [identity]: { body: { ...profile, permissions: { read: true, post: false, invite: true } } },
    [endpoint]: { body: { ...page, messages: [message(2)], last_sequence: 2 } },
    [endpoint + "?after=0"]: { body: { ...page, messages: [message(1), message(2)], last_sequence: 2 } },
    [endpoint + "?after=2"]: { body: { ...page, messages: [], last_sequence: 2 } },
    ["POST " + endpoint + "/invites"]: {
      status: 201,
      body: { code: "d".repeat(64), expires_at: "2099-01-01T00:00:00Z" },
    },
  })
  await join(app)
  await app.waitFor("text:消息 2")
  await app.waitUntil(() => app.enabled("id:guest-older"))
  await app.press("id:guest-older")
  await app.waitUntil(() => app.requests().some((r) => r.url === endpoint + "?after=0"))
  await app.waitFor("text:消息 1")
  expect(app.count("id:guest-send")).toBe(0)
  await app.press("id:guest-share")
  expect(app.enabled("id:guest-post")).toBe(false)
  await app.press("id:confirm")
  await app.waitUntil(() => app.requests().some((r) => r.url.endsWith("/invites")))
  expect(JSON.parse(app.requests().find((r) => r.url.endsWith("/invites"))!.body!)).toEqual({
    permissions: { read: true, post: false, invite: false },
  })
  expect(app.texts().join("").includes("d".repeat(64))).toBe(false)
})
test("guest post-only uses just the message endpoint and never fetches members", async () => {
  const guestOnly = { ...profile, permissions: { read: false, post: true, invite: false } }
  const app = await start({
    [joinPath]: { body: { ...guestOnly, token } },
    [identity]: { body: guestOnly },
    [post]: (r) => ({ body: { ...message(2), kind: "human", author: member, post: JSON.parse(r.body!) } }),
  })
  await join(app)
  await app.waitFor("id:guest-body")
  await app.type("id:guest-body", "公开回复")
  await app.press("id:guest-send")
  await app.waitFor("text:已发送")
  expect(app.count("id:guest-mention")).toBe(0)
  expect(app.requests().some((r) => r.url === endpoint || r.url.startsWith(endpoint + "?"))).toBe(false)
  expect(JSON.parse(app.requests().find((r) => r.url.endsWith("/messages"))!.body!).mention).toBe(null)
})
test("guest membership replacement cannot inherit history or credentials", async () => {
  let changed = false
  const app = await start({
    [identity]: () => ({ body: changed ? { ...profile, member: { ...member, id: "different" } } : profile }),
  })
  await join(app)
  await app.waitFor("text:消息 1")
  changed = true
  await app.press("id:guest-refresh")
  await app.waitFor("id:guest-link")
  expect(app.count("text:消息 1")).toBe(0)
  expect(app.shows("text:粘贴邀请链接")).toBe(true)
})
test("guest declines IPv6 loopback confirmation without consuming the invite", async () => {
  const app = await start({}, 900, link.replace(host, "http://[::1]:9562"))
  await prepare(app)
  expect(app.enabled("id:guest-join")).toBe(true)
  await app.press("id:guest-join")
  await app.press("id:cancel")
  expect(app.requests().length).toBe(0)
})
test("guest does not follow redirects when redeeming one-time codes", async () => {
  const app = await start({ [joinPath]: { status: 307, headers: { Location: "https://other.test/receive" } } })
  await join(app)
  await app.waitFor("id:guest-error")
  expect(app.requests().length).toBe(1)
  expect(app.count("id:guest-body")).toBe(0)
})
test("a slow saved owner connection cannot dismiss an active guest join", async () => {
  const origin = "http://127.0.0.1:19711"
  const list = origin + "/api/v1/sessions?kind=root&limit=60&offset=0"
  const app = await open("./App.tsx", {
    platform: "macos",
    width: 1180,
    height: 812,
    storage: { "lotus.backend": origin },
    network: {
      [list]: { body: { sessions: [], total: 0 }, delay: 1250 },
      [origin + "/v1/bamboo/provider-catalog"]: { body: { providers: [], models: [] } },
    },
  })
  await app.waitUntil(() => app.requests().some((r) => r.url === list))
  await app.press("id:new-options-button")
  await app.press("id:new-options-guest")
  await app.waitFor("id:guest-name")
  await app.type("id:guest-name", "在场访客")
  await app.wait(1450)
  expect(app.value("id:guest-name")).toBe("在场访客")
})
test("guest entry works in the new session menu without a Bamboo connection", async () => {
  const app = await open("./App.tsx", { platform: "macos", width: 1180, height: 812, network: {} })
  await app.waitFor("id:new-options-button")
  await app.press("id:new-options-button")
  await app.waitFor("id:new-options-guest")
  expect(app.enabled("id:new-options-guest")).toBe(true)
  await app.press("id:new-options-guest")
  await app.waitFor("id:guest-link")
  await app.press("id:guest-back")
  await app.waitFor("id:new-options-button")
  expect(app.requests().length).toBe(0)
})
