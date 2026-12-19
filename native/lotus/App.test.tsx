import { expect, open, test } from "nsh/test"

const base = "http://127.0.0.1:19327"
const one = {
  id: "one",
  title: "会话一",
  kind: "root",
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
const sessions = [one, { ...one, id: "two", title: "会话二" }]
const endpoint = base + "/api/v1/sessions/one"
async function start(width = 1180, height = 812) {
  const app = await open("./App.tsx", {
    platform: "macos",
    width,
    height,
    storage: { "lotus.backend": base, ["lotus.session." + base]: "one" },
    network: {
      [base + "/api/v1/sessions?kind=root&limit=60&offset=0"]: { body: { sessions, total: 2 } },
      [base + "/api/v1/execute/defaults"]: { body: { provider: "local", model: "alpha" } },
      [base + "/v1/bamboo/provider-catalog"]: {
        body: {
          providers: [{ id: "local", enabled: true, display_name: "本地模型" }],
          models: [{ reference: { provider: "local", model: "alpha" } }],
        },
      },
      [endpoint]: { headers: { etag: '"2"' }, body: { session: one } },
      [endpoint + "/history?projection=messages"]: {
        body: {
          session_id: "one",
          projection: "messages",
          is_delta: false,
          truncated: false,
          total_message_count: 1,
          messages: [{ id: "reply", role: "assistant", content: "当前会话正文", created_at: new Date().toISOString() }],
        },
      },
    },
  })
  await app.waitFor("text:当前会话正文")
  await app.waitUntil(() => app.enabled("id:permission"))
  return app
}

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
