import { uiZhCn } from "../../src/shared/i18n/resources/ui-zh-CN"
import { expect, open, test } from "nsh/test"

const base = "http://127.0.0.1:19327"
const one = {
  id: "one",
  title: "会话一",
  kind: "root",
  parent_session_id: null,
  running_child_count: 0,
  root_mode_birth_token: "1b".repeat(32),
  root_mode_transition_epoch: 0,
  project_id: null,
  pinned: false,
  created_at: "2026-04-19T12:00:00Z",
  activity: "idle",
  is_running: false,
  thinking_mode: "standard",
  root_orchestration_only: false,
  permission_mode: "default",
  has_pending_question: false,
  execution_compatibility: { execution_allowed: true },
  model: "alpha",
  provider: "local",
  reasoning_effort: "high",
}
const sessions = [
  one,
  { ...one, id: "two", title: "会话二" },
  { ...one, id: "bamboo-default-supervisor", title: "Supervisor" },
]
const endpoint = base + "/api/v1/sessions/one"
async function start(
  width = 1180,
  height = 812,
  clear: "blocked" | "confirmed" | "stale" | "replaced" = "blocked",
  missingCreated = false,
) {
  let empty = false
  // Index rows do not include detail-only Root mode and lifetime fields.
  const rows = sessions.map((row) => ({
    ...row,
    created_at: missingCreated && row.id === "two" ? undefined : row.created_at,
    root_mode_birth_token: undefined,
    root_mode_transition_epoch: undefined,
    thinking_mode: undefined,
    root_orchestration_only: undefined,
  }))
  const app = await open("./App.tsx", {
    platform: "macos",
    width,
    height,
    storage: { "lotus.backend": base, ["lotus.session." + base]: "one" },
    network: {
      [base + "/api/v1/sessions?kind=root&limit=60&offset=0"]: { body: { sessions: rows, total: rows.length } },
      [base + "/api/v1/execute/defaults"]: { body: { provider: "local", model: "alpha" } },
      [base + "/v1/bamboo/provider-catalog"]: {
        body: {
          providers: [{ id: "local", enabled: true, display_name: "本地模型" }],
          models: [{ reference: { provider: "local", model: "alpha" } }],
        },
      },
      [base + "/api/v1/sessions/two"]: {
        headers: { etag: '"3"' },
        body: { session: { ...sessions[1], activity: "waiting_user" } },
      },
      ["DELETE " + endpoint]: { status: 200 },
      [base + "/api/v1/respond/one/pending"]: { body: { has_pending_question: false } },
      ["POST " + endpoint + "/clear"]: () => {
        if (clear === "blocked")
          return {
            status: 409,
            body: { error: { code: "session_clear_authority_conflict" }, retryable: false },
          }
        empty = clear === "confirmed" || clear === "replaced"
        return { body: { session_id: "one", success: true } }
      },
      [base + "/api/v1/history/one"]: () => ({
        body: {
          session_id: "one",
          messages: empty
            ? []
            : [{ id: "reply", role: "assistant", content: "当前会话正文", created_at: new Date().toISOString() }],
        },
      }),
      [endpoint]: () => ({
        headers: { etag: '"2"' },
        body: {
          session: {
            ...one,
            root_mode_birth_token: empty && clear === "replaced" ? "2c".repeat(32) : one.root_mode_birth_token,
            message_count: empty ? 0 : 1,
          },
        },
      }),
      [endpoint + "/history?projection=messages"]: () => ({
        body: {
          session_id: "one",
          projection: "messages",
          is_delta: false,
          truncated: false,
          total_message_count: empty ? 0 : 1,
          messages: empty
            ? []
            : [{ id: "reply", role: "assistant", content: "当前会话正文", created_at: new Date().toISOString() }],
        },
      }),
    },
  })
  await app.waitFor("text:当前会话正文")
  await app.waitUntil(() => app.enabled("id:permission"))
  return app
}

test("a narrow sidebar closes with Escape from search and restores the launcher for Enter", async () => {
  const app = await start(390)
  await app.press("id:toggle-nav")
  await app.waitFor("id:search-sessions")
  await app.type("id:search-sessions", "two")
  await app.keyboard.press("escape")
  await app.waitUntil(() => !app.shows("id:navigation"))
  await app.keyboard.press("enter")
  await app.waitFor("id:navigation")
  await app.press("id:collapse")
  await app.waitUntil(() => !app.shows("id:navigation"))
  expect(app.shows("text:当前会话正文")).toBe(true)
})

test("docked sidebar collapse focuses the visible launcher for immediate keyboard reopening", async () => {
  const app = await start()
  await app.press("id:collapse")
  await app.waitFor("id:toggle-nav")
  await app.keyboard.press("enter")
  await app.waitFor("id:navigation")
  expect(app.shows("text:当前会话正文")).toBe(true)
})

test("a narrow drawer leaves Escape to a nested confirmation and does not reopen after resizing", async () => {
  const app = await start(390)
  await app.press("id:toggle-nav")
  await app.waitFor("id:more-two")
  await app.press("id:more-two")
  await app.waitFor("id:actions-two-delete")
  await app.press("id:actions-two-delete")
  await app.waitFor("id:modal")
  await app.keyboard.press("escape")
  await app.waitUntil(() => !app.shows("id:modal"))
  expect(app.shows("id:navigation")).toBe(true)
  await app.setViewport(1024, 812)
  await app.waitUntil(() => !app.shows("id:toggle-nav"))
  await app.setViewport(390, 812)
  await app.waitFor("id:toggle-nav")
  expect(app.shows("id:navigation")).toBe(false)
  expect(app.requests().some(r => r.url.includes("/sessions/two"))).toBe(false)
})

test("session actions stay on their own row without switching conversations", async () => {
  const app = await start()
  await app.press("id:more-two")
  await app.waitFor("id:actions-two-rename")
  const anchor = app.layout("id:more-two")!,
    menu = app.layout("id:actions-two")!
  expect(Math.abs(anchor.x + anchor.width / 2 - menu.x - menu.width / 2) < 2).toBe(true)
  await app.press("id:actions-two-delete")
  await app.waitFor("id:modal")
  await app.keyboard.press("escape")
  await app.waitUntil(() => !app.shows("id:modal"))
  expect(app.shows("text:当前会话正文")).toBe(true)
  expect(app.requests().some((r) => r.url.includes("/sessions/two"))).toBe(false)
})

test("short composer keeps model search and permissions inside the window", async () => {
  const app = await start(560, 370)
  const frame = app.layout("id:composer")
  await app.press("id:model-effort-picker")
  await app.waitFor("id:model-picker-model")
  await app.press("id:model-picker-model")
  await app.waitFor("id:model-search")
  const back = app.layout("role:button[后退]")!
  expect(back.y >= 8).toBe(true)
  await app.keyboard.press("escape")
  await app.waitUntil(() => !app.shows("id:model-search"))
  await app.press("id:permission")
  await app.waitFor("id:permissions-auto")
  const menu = app.layout("id:permissions")!
  expect(menu.y >= 8 && menu.y + menu.height <= app.layout("id:permission")!.y).toBe(true)
  expect(app.layout("id:composer")).toEqual(frame)
  await app.press("id:permissions-auto")
  await app.waitFor("id:cancel")
  await app.press("id:cancel")
  await app.waitUntil(() => !app.shows("id:modal"))
  expect(app.requests().some((r) => r.method === "PATCH")).toBe(false)
})

for (const operation of ["clear", "delete"])
  test("recheck the target before " + operation, async () => {
    const app = await start()
    await app.press("id:more-two")
    await app.press("id:actions-two-" + operation)
    await app.waitFor("id:confirm")
    if (operation === "clear") {
      expect(app.shows("text:" + uiZhCn.conversation_clear_impact)).toBe(true)
      expect(app.shows("text:" + uiZhCn.conversation_clear_limits)).toBe(true)
    }
    await app.press("id:confirm")
    await app.waitFor("text:会话已变更或不可编辑，请刷新后重试")
    expect(app.requests().filter((r) => r.url.endsWith("/sessions/two")).length).toBe(1)
    expect(app.requests().some((r) => r.method !== "GET")).toBe(false)
    expect(app.shows("text:当前会话正文")).toBe(true)
  })

test("the default Supervisor has no destructive actions", async () => {
  const app = await start()
  expect(app.shows("id:session-bamboo-default-supervisor")).toBe(false)
  await app.press("id:more-bamboo-default-supervisor")
  await app.waitFor("id:actions-bamboo-default-supervisor-copy")
  expect(app.shows("id:actions-bamboo-default-supervisor-delete")).toBe(false)
  expect(app.shows("id:actions-bamboo-default-supervisor-clear")).toBe(false)
})

test("a blocked clear keeps messages and never retries or deletes", async () => {
  const app = await start()
  await app.press("id:more-one")
  await app.press("id:actions-one-clear")
  await app.waitFor("id:confirm")
  await app.press("id:confirm")
  await app.waitFor("text:" + uiZhCn.conversation_clear_authority_conflict)
  expect(app.shows("text:当前会话正文")).toBe(true)
  const writes = app.requests().filter((r) => r.method !== "GET")
  expect(writes.length).toBe(1)
  expect(writes[0].url).toBe(endpoint + "/clear")
  expect(writes[0].method).toBe("POST")
})

for (const outcome of ["confirmed", "stale", "replaced"] as const)
  test("clear requires a matching readback before dropping messages: " + outcome, async () => {
    const app = await start(1180, 812, outcome)
    await app.press("id:more-one")
    await app.press("id:actions-one-clear")
    await app.waitFor("id:confirm")
    await app.press("id:confirm")
    if (outcome === "confirmed") {
      await app.waitUntil(() => !app.shows("text:当前会话正文") && app.enabled("id:permission"))
    } else {
      await app.waitFor("text:" + uiZhCn.conversation_clear_readback_failed)
      expect(app.shows("text:当前会话正文")).toBe(true)
    }
    const requests = app.requests()
    const write = requests.findIndex((r) => r.method === "POST")
    expect(requests.filter((r) => r.method === "POST").length).toBe(1)
    expect(requests[write - 1].url).toBe(base + "/api/v1/respond/one/pending")
    expect(new Headers(requests[write].headers).get("if-match")).toBe('"2"')
    expect(requests.slice(write + 1).some((r) => r.url.endsWith("/api/v1/history/one"))).toBe(outcome !== "replaced")
  })

test("a list row without lifetime identity cannot be deleted or cleared", async () => {
  const app = await start(1180, 812, "blocked", true)
  await app.press("id:more-two")
  await app.waitFor("id:actions-two-delete")
  expect(app.enabled("id:actions-two-delete")).toBe(false)
  expect(app.enabled("id:actions-two-clear")).toBe(false)
  expect(app.requests().some((r) => r.url.endsWith("/sessions/two"))).toBe(false)
})

test("DELETE 200 alone cannot discard the selected transcript or draft", async () => {
  const app = await start()
  await app.type("id:message-input", "保留我的草稿")
  await app.press("id:more-one")
  await app.press("id:actions-one-delete")
  await app.waitFor("id:confirm")
  await app.press("id:confirm")
  await app.waitFor("text:操作未确认，请刷新会话")
  expect(app.shows("text:当前会话正文")).toBe(true)
  expect(app.value("id:message-input")).toBe("保留我的草稿")
  const actions = app.requests().filter((r) => r.url === endpoint)
  expect(actions.slice(-3).map((r) => r.method)).toEqual(["GET", "DELETE", "GET"])
  expect(actions.filter((r) => r.method === "DELETE").length).toBe(1)
})
