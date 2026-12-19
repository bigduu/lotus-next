import { test, open, expect, type OpenOptions } from "nsh/test"
import { localRequest, localReceipt, loopback } from "./LocalChat"
import type { SendOptions } from "./BambooChat"

const base = "http://127.0.0.1:19383",
  api = base + "/api/v1/"
const id = "456a4efa-dc7c-42e2-b5ef-b9c1383a824a"
const model = { provider: "local-a", model: "lotus-small" }
const sid = "local-chat-" + id
const ref = { base, session: sid }
const options: SendOptions = { model, permission: "default", effort: "auto", ultra: false, localText: true }
const created = "2026-12-19T09:59:30.123Z"
const session = {
  ...model,
  id: sid,
  chat_transport: "local-jsonl",
  kind: "root",
  pinned: false,
  parent_session_id: null,
  project_id: null,
  running_child_count: 0,
  title: "本机文字历史",
  live_model_selection: false,
  thinking_mode: "standard",
  root_orchestration_only: false,
  permission_mode: "default",
  created_at: created,
  activity: "terminal",
  is_running: false,
  has_pending_question: false,
}
function fails(fn: () => unknown) {
  let caught = false
  try {
    fn()
  } catch {
    caught = true
  }
  expect(caught).toBe(true)
}

test("fast text negotiation carries a plain local request and exact UUID only", () => {
  const req = localRequest({ base, session: "" }, "测试", id, options)
  expect(JSON.parse(req.body as string)).toEqual({
    message: "测试",
    message_id: id,
    model_ref: model,
    permission_mode: "default",
    thinking_mode: "standard",
    root_orchestration_only: false,
  })
  expect(new Headers(req.headers).get("Idempotency-Key")).toBe(null)
  expect(new Headers(req.headers).get("Bamboo-Chat-Mode")).toBe("local-jsonl")
  expect(new Headers(req.headers).get("Bamboo-Chat-Message-Id")).toBe(id)
  const ack = { session_id: sid, message_id: id, status: "local_started" }
  expect(localReceipt({ base, session: "" }, id, ack).run).toBe(id)
  fails(() => localReceipt(ref, id, { ...ack, message_id: "another" }))
  fails(() => localReceipt(ref, id, { ...ack, status: "started" }))
  fails(() => localReceipt(ref, id, { ...ack, session_id: "other" }))
})
test("remote, non-text, elevated and cross-session local requests are rejected", () => {
  for (const origin of [
    "https://example.com",
    "https://localhost.example.com",
    "https://localhost@127.0.0.1",
    "http://localhost/path",
    "file:///",
  ]) {
    expect(loopback(origin)).toBe(false)
    fails(() => localRequest({ base: origin, session: sid }, "hi", id, options))
  }
  fails(() => localRequest({ base, session: "actor" }, "hi", id, options))
  fails(() => localRequest(ref, " /goal test", id, options))
  fails(() => localRequest(ref, "hi", "other", options))
  const invalid: Partial<SendOptions>[] = [
    { images: [{ id: "i", name: "file.png", size: 2, type: "image/png", base64: "YWJj" }] },
    { skillIds: ["skill"] },
    { prompt: "hidden" },
    { ultra: true },
    { projectId: "another" },
    { workspacePath: "/tmp" },
    { permission: "auto" },
    { permission: "bypass" },
    { inheritPermission: true },
  ]
  for (const opt of invalid) fails(() => localRequest(ref, "hi", id, { ...options, ...opt }))
})

async function chat(current: boolean, deletion?: "absent" | "exists") {
  let removed = false
  let message = "",
    attempts = 0
  const network: Exclude<NonNullable<OpenOptions["network"]>, string> = {
    [api + "sessions?kind=root&limit=60&offset=0"]: () => ({
      body: { sessions: removed ? [] : [session], total: removed ? 0 : 1 },
    }),
    [api + "execute/defaults"]: { body: { ...model, default_session_permission_mode: "auto" } },
    [base + "/v1/bamboo/provider-catalog"]: {
      body: { providers: [{ id: model.provider, enabled: true }], models: [{ reference: model }] },
    },
    [api + "sessions/" + sid]: () => (removed ? { status: 404 } : { body: { session } }),
    ["DELETE " + api + "sessions/" + sid]: () => {
      removed = deletion === "absent"
      return { status: 200 }
    },
    [api + "history/" + sid]: () => ({
      body: {
        session_id: sid,
        messages: [{ id: "a", role: "assistant", created_at: created, content: message || "历史内容" }],
      },
    }),
    ["POST " + api + "chat"]: (req) => {
      const headers = new Headers(req.headers)
      expect(headers.get("Idempotency-Key")).toBe(null)
      expect(headers.get("Bamboo-Chat-Mode")).toBe("local-jsonl")
      const sent = JSON.parse(req.body!)
      const uuid = headers.get("Bamboo-Chat-Message-Id")
      attempts++
      if (!current) return { body: { session_id: sid, status: "local_started", message_id: "wrong-id" } }
      expect(sent).toEqual({ session_id: sid, message: "再问一次" })
      if (attempts === 1) return { status: 503 }
      message = "第二轮已完成"
      return { body: { session_id: sid, message_id: uuid, status: "local_started" } }
    },
  }
  return open("./App.tsx", {
    platform: "macos",
    width: 1180,
    height: 812,
    network,
    storage: { "lotus.backend": base, ["lotus.session." + base]: current ? sid : "" },
  })
}
test("a reopened local history permits followup without an Actor ETag and reuses the failed UUID", async () => {
  const a = await chat(true)
  await a.waitFor("text:历史内容")
  await a.waitFor("id:local-chat")
  expect(a.shows("id:attach-photo")).toBe(false)
  expect(a.shows("id:tasks")).toBe(false)
  expect(a.shows("id:permission")).toBe(false)
  await a.type("id:message-input", "再问一次")
  await a.waitUntil(() => a.enabled("id:send"))
  await a.press("id:send")
  await a.waitFor("text:Bamboo 返回 HTTP 503")
  expect(a.value("id:message-input")).toBe("再问一次")
  await a.press("id:send")
  await a.waitFor("text:第二轮已完成")
  expect(a.value("id:message-input")).toBe("")
  const requests = a
    .requests()
    .filter((r) => r.url === api + "chat")
    .map((r) => new Headers(r.headers).get("Bamboo-Chat-Message-Id"))
  expect(requests.length).toBe(2)
  expect(requests[0] === requests[1] && !!requests[0]).toBe(true)
})
test("fast and ordinary drafts are separate and a mismatched receipt cannot consume the draft", async () => {
  const a = await chat(false)
  await a.waitFor("text:今天想做什么？")
  await a.waitFor("text:项目 · 不指定项目")
  await a.type("id:message-input", "普通草稿")
  const choose = async (id: string) => {
    await a.press("id:more-chat")
    await a.waitFor("id:chat-menu-" + id)
    await a.press("id:chat-menu-" + id)
  }
  await choose("local")
  await a.waitFor("id:local-chat")
  expect(a.value("id:message-input")).toBe("")
  await a.paste("id:message-input", { files: ["./fixtures/icon.png"] })
  expect(a.shows("id:photo-0")).toBe(false)
  await a.type("id:message-input", "快速草稿")
  await a.press("id:send")
  await a.waitFor("text:无法确认快速对话，请先核对会话列表")
  expect(a.value("id:message-input")).toBe("快速草稿")
  await choose("new")
  await a.waitUntil(() => a.value("id:message-input") === "普通草稿")
  await choose("local")
  await a.waitUntil(() => a.value("id:message-input") === "快速草稿")
  const body = JSON.parse(a.requests().find((r) => r.url === api + "chat")!.body!)
  expect(body.permission_mode).toBe("default")
})

for (const outcome of ["absent", "exists"] as const)
  test("local JSONL deletion requires confirmed absence without Actor ETag: " + outcome, async () => {
    const app = await chat(true, outcome)
    await app.waitFor("text:历史内容")
    await app.press("id:more-" + sid)
    await app.press("id:actions-" + sid + "-delete")
    await app.waitFor("id:confirm")
    await app.press("id:confirm")
    if (outcome === "absent") await app.waitUntil(() => !app.shows("text:历史内容") && !app.shows("id:session-" + sid))
    else {
      await app.waitFor("text:操作未确认，请刷新会话")
      expect(app.shows("text:历史内容")).toBe(true)
    }
    const actions = app.requests().filter((r) => r.url === api + "sessions/" + sid)
    expect(actions.slice(-3).map((r) => r.method)).toEqual(["GET", "DELETE", "GET"])
    expect(new Headers(actions.find((r) => r.method === "DELETE")!.headers).get("if-match")).toBe(null)
  })
