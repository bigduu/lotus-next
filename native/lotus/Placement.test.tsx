import { open, expect, test, type OpenOptions } from "nsh/test"
import { normalizeLabel, originOf } from "./SessionPlacement"

const api = "http://127.0.0.1:19321/api/v1/"
const url = api + "sessions/one",
  project = api + "projects/p"
const stamp = "2026-04-19T12:00:00Z"
const root = {
  id: "one",
  title: "会话一",
  created_at: stamp,
  updated_at: stamp,
  category: null,
  project_id: "p",
  kind: "root",
}
const manifest = {
  id: "p",
  name: "项目一",
  status: "active",
  revision: 3,
  project_path: "/sample",
  sidebar: { sections: [{ id: "s", name: "需求池" }], session_sections: { other: "s" }, hidden_legacy: false },
}
const bootstrap = {
  schema_version: 1,
  server: { product: "bamboo" },
  api: { canonical_base_path: "/api/v1" },
  auth: { password_enabled: false, device_auth_enabled: false, policy: "open", request_state: "local_bypass" },
}
const task = {
  ...root,
  id: "new",
  root_session_id: "new",
  workspace_path: "/sample",
  permission_mode: "default",
  thinking_mode: "standard",
  root_orchestration_only: false,
  execution_compatibility: { execution_allowed: true },
  root_mode_birth_token: "b".repeat(64),
  message_count: 0,
  activity: "idle",
  has_pending_question: false,
  is_running: false,
}
const response = (category: string | null = null, version = 2) => ({
  body: { session: { ...root, category } },
  headers: { etag: '"' + version + '"' },
})
type Network = Exclude<NonNullable<OpenOptions["network"]>, string>
async function run(kind: string, routes: Network = {}) {
  const app = await open("./PlacementFixture.tsx", {
    width: 830,
    height: 680,
    platform: "macos",
    network: {
      [api + "bootstrap"]: { body: bootstrap },
      [url]: response(),
      [project]: { body: manifest },
      [project + "/session-categories"]: { body: { categories: [{ name: "测试", session_count: 1 }] } },
      ...routes,
    },
  })
  await app.press("id:more-one")
  await app.press("id:actions-one-" + kind)
  return app
}
test("category labels follow host Unicode trimming and reject controls or stale row identity", () => {
  expect(normalizeLabel("  主题　")).toBe("主题")
  expect(normalizeLabel("🌱".repeat(80))?.length).toBe(160)
  expect(normalizeLabel("🌱".repeat(81))).toBe(null)
  expect(normalizeLabel("\n分类")).toBe(null)
  expect(originOf(api, { id: "one", title: "缺少标识" })).toBe(null)
  expect(originOf(api, { ...root, id: "bamboo-default-supervisor" })).toBe(null)
})
test("category change then undo are two separate guarded revisions", async () => {
  let version = 2,
    category: string | null = null
  const app = await run("category", {
    [url]: () => response(category, version),
    ["PATCH " + url]: (req) => {
      expect(new Headers(req.headers).get("if-match")).toBe('"' + version + '"')
      ++version
      category = JSON.parse(req.body!).category
      return response(category, version)
    },
  })
  await app.waitFor("id:placement-choice")
  await app.press("id:placement-choice")
  await app.press("text:测试")
  expect(app.requests().some((r) => r.method === "PATCH")).toBe(false)
  await app.press("id:confirm")
  await app.waitFor("id:placement-undo")
  expect(category).toBe("测试")
  await app.press("id:placement-undo")
  await app.waitFor("text:已撤销")
  expect(category).toBe(null)
  expect(version).toBe(4)
  expect(app.texts().includes("selected other")).toBe(true)
})
test("category conflict is read back without automatic retry", async () => {
  const app = await run("category", { ["PATCH " + url]: { status: 412 } })
  await app.waitFor("id:placement-choice")
  await app.press("id:placement-choice")
  await app.press("text:新建分类")
  await app.type("id:placement-name", "审查")
  await app.press("id:confirm")
  await app.waitFor("text:保存未确认，已重新核对当前状态。")
  expect(app.requests().filter((r) => r.method === "PATCH").length).toBe(1)
  expect(app.count("id:placement-undo")).toBe(0)
})
test("project section change preserves other members, uses project revision and does not touch category", async () => {
  let current = manifest
  const app = await run("section", {
    [project]: () => ({ body: current }),
    ["PATCH " + project]: (req) => {
      expect(new Headers(req.headers).get("if-match")).toBe('"3"')
      const body = JSON.parse(req.body!)
      expect(body.sidebar.session_sections).toEqual({ one: "s", other: "s" })
      current = { ...manifest, revision: 4, sidebar: body.sidebar }
      return { body: current }
    },
  })
  await app.waitFor("id:placement-choice")
  await app.press("id:placement-choice")
  await app.press("text:需求池")
  await app.press("id:confirm")
  await app.waitFor("text:已保存")
  expect(
    app
      .requests()
      .filter((r) => r.method === "PATCH")
      .map((r) => r.url),
  ).toEqual([project])
})
test("section controls stay closed without owner access", async () => {
  const app = await run("section", { [api + "bootstrap"]: { body: {} } })
  await app.waitFor("id:placement-retry")
  expect(app.requests().some((r) => r.url === project)).toBe(false)
  expect(app.count("id:placement-choice")).toBe(0)
})
for (const moved of [false, true])
  test("quick task rechecks the created session before sending, moved=" + moved, async () => {
    const app = await run("quick", {
      ["POST " + api + "sessions"]: { body: { session: task } },
      [api + "sessions/new"]: { body: { session: { ...task, project_id: moved ? "other" : "p" } } },
      ["POST " + api + "chat"]: (req) => ({
        body: { session_id: "new", message_id: JSON.parse(req.body!).message_id, status: "started", run_id: "r" },
      }),
    })
    await app.waitFor("id:quick-task-text")
    await app.type("id:quick-task-text", "核对项目")
    expect(app.requests().some((r) => r.method === "POST")).toBe(false)
    await app.press("id:confirm")
    await app.waitFor(moved ? "id:quick-open" : "text:selected new")
    const writes = app.requests().filter((r) => r.method === "POST")
    expect(writes.length).toBe(moved ? 1 : 2)
    const operation = new Headers(writes[0].headers).get("idempotency-key")
    expect(!!operation).toBe(true)
    expect(JSON.parse(writes[0].body!)).toEqual({
      project_id: "p",
      category: null,
      permission_mode: "default",
      title_generated: false,
    })
    if (!moved) {
      const message = JSON.parse(writes[1].body!)
      expect(message.session_id).toBe("new")
      expect(message.message).toBe("核对项目")
      expect(message.message_id === operation).toBe(false)
    }
  })
test("a lost creation acknowledgement uses one receipt lookup before any chat", async () => {
  const app = await run("quick", { ["POST " + api + "sessions"]: { status: 503 } })
  await app.waitFor("id:quick-task-text")
  await app.type("id:quick-task-text", "创建例子")
  await app.press("id:confirm")
  await app.waitFor("text:尚未确认，重新核对会沿用本次创建和消息标识。")
  const writes = app.requests().filter((r) => r.method === "POST")
  expect(writes.length).toBe(1)
  const operation = new Headers(writes[0].headers).get("idempotency-key")
  expect(app.requests().filter((r) => r.url === api + "session-create-operations/" + operation).length).toBe(1)
})
