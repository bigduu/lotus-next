import { open, expect, test, type OpenOptions } from "nsh/test"
import { member } from "./SessionBatch"

const api = "http://127.0.0.1:19321/api/v1/",
  one = api + "sessions/one",
  two = api + "sessions/two"
const stamp = "2026-04-19T12:00:00Z"
const root = {
  id: "one",
  title: "会话一",
  created_at: stamp,
  updated_at: stamp,
  category: null,
  project_id: "p",
  kind: "root",
  parent_session_id: null,
  running_child_count: 0,
  root_mode_birth_token: "1b".repeat(32),
  root_mode_transition_epoch: 0,
  thinking_mode: "standard",
  root_orchestration_only: false,
  pinned: false,
  is_running: false,
  activity: "idle",
  has_pending_question: false,
  execution_compatibility: { execution_allowed: true },
}
const project = {
  id: "p",
  name: "项目一",
  status: "active",
  revision: 3,
  project_path: "/sample",
  sidebar: { sections: [{ id: "s", name: "需求池" }], session_sections: { one: "s" }, hidden_legacy: false },
}
const bootstrap = {
  schema_version: 1,
  server: { product: "bamboo" },
  api: { canonical_base_path: "/api/v1" },
  auth: { password_enabled: false, device_auth_enabled: false, policy: "open", request_state: "local_bypass" },
}
const response = (overrides = {}, etag = '"7"') => ({ body: { session: { ...root, ...overrides } }, headers: { etag } })
type Network = Exclude<NonNullable<OpenOptions["network"]>, string>
async function run(routes: Network = {}) {
  return open("./SessionListFixture.tsx", {
    width: 780,
    height: 710,
    platform: "macos",
    network: {
      [api + "bootstrap"]: { body: bootstrap },
      [one]: response(),
      [two]: response({ id: "two", title: "会话二" }),
      [api + "projects"]: { body: { projects: [project] } },
      ...routes,
    },
  })
}
async function choose(app: Awaited<ReturnType<typeof run>>, action: string) {
  await app.press("id:select-sessions")
  await app.press("id:select-session-one")
  await app.press("id:select-session-two")
  await app.press("id:batch-actions")
  await app.press("id:batch-" + action)
  await app.waitFor("id:confirm")
  expect(app.requests().length).toBe(0)
}
test("project sidebar loads on demand and collapses only the chosen section", async () => {
  const app = await run()
  await app.waitFor("id:session-one")
  expect(app.requests().length).toBe(0)
  await app.press("id:sessions-project")
  await app.waitFor("text:需求池")
  expect(app.count("text:项目一")).toBe(1)
  await app.press("text:需求池")
  expect(app.count("id:session-one")).toBe(0)
  expect(app.count("id:session-two")).toBe(1)
  await app.press("id:sessions-recent")
  expect(app.count("id:session-one")).toBe(1)
})
test("a batch never includes a child or Supervisor, and a cancelled confirmation issues no requests", async () => {
  expect(member(api, { ...root, id: "bamboo-default-supervisor" })).toBe(null)
  expect(member(api, { ...root, parent_session_id: "parent" })).toBe(null)
  const app = await run()
  await choose(app, "delete")
  await app.press("id:cancel")
  await app.press("id:batch-cancel")
  expect(app.requests().length).toBe(0)
  expect(app.count("id:session-one")).toBe(1)
})
test("batch deletion rechecks identity, skips a recreated session and requires absence", async () => {
  let removed = false
  const app = await run({
    [one]: () => (removed ? { status: 404 } : response()),
    ["DELETE " + one]: () => {
      removed = true
      return { status: 200 }
    },
    [two]: response({ id: "two", title: "会话二", created_at: "2026-04-20T00:00:00Z" }),
  })
  await choose(app, "delete")
  await app.press("id:confirm")
  await app.waitFor("text:已确认 1 项，跳过 1 项，未确认 0 项")
  expect(
    app
      .requests()
      .filter((r) => r.method === "DELETE")
      .map((r) => r.url),
  ).toEqual([one])
  expect(app.count("id:session-one")).toBe(0)
  expect(app.count("id:session-two")).toBe(1)
})
test("an ambiguous delete is not retried and an active session is excluded", async () => {
  const app = await run({
    ["DELETE " + one]: { status: 500 },
    [two]: response({ id: "two", title: "会话二", is_running: true }),
  })
  await choose(app, "delete")
  await app.press("id:confirm")
  await app.waitFor("text:已确认 0 项，跳过 1 项，未确认 1 项")
  expect(
    app
      .requests()
      .filter((r) => r.method === "DELETE")
      .map((r) => r.url),
  ).toEqual([one])
  expect(app.count("id:session-one")).toBe(1)
})
test("batch pin validates one exact revision per root and reports partial conflict", async () => {
  let pinned = false
  const app = await run({
    [one]: () => response({ pinned }, pinned ? '"8"' : '"7"'),
    ["PATCH " + one]: (r) => {
      expect(new Headers(r.headers).get("if-match")).toBe('"7"')
      pinned = true
      return response({ pinned }, '"8"')
    },
    ["PATCH " + two]: { status: 412 },
  })
  await choose(app, "pin")
  await app.press("id:confirm")
  await app.waitFor("text:已确认 1 项，跳过 0 项，未确认 1 项")
  expect(
    app
      .requests()
      .filter((r) => r.method === "PATCH")
      .map((r) => r.url),
  ).toEqual([one, two])
  expect(app.count("text:selected other")).toBe(1)
})

const ultra = { thinking_mode: "ultra", root_orchestration_only: true }
for (const [operation, reason, overrides] of [
  ["delete", "Ultra", ultra],
  ["clear", "Ultra", ultra],
  ["delete", "same ID recreated", { created_at: "2026-04-21T14:00:00Z" }],
  ["clear", "same ID recreated", { created_at: "2026-04-21T14:00:00Z" }],
  ["clear", "project moved", { project_id: "elsewhere" }],
  ["clear", "missing creation time", { created_at: undefined }],
  ["delete", "changed parent", { parent_session_id: "other" }],
  ["delete", "waiting for approval", { has_pending_approval: true }],
  ["delete", "missing project", { project_id: undefined }],
  ["delete", "missing lifetime", { root_mode_birth_token: undefined }],
  ["delete", "missing child status", { running_child_count: undefined }],
  ["clear", "running children", { running_child_count: 1 }],
  ["clear", "missing mode", { thinking_mode: undefined }],
] as const)
  test("row " + operation + " refuses " + reason, async () => {
    const app = await run({ [one]: response(overrides) })
    await app.press("id:more-one")
    await app.press("id:actions-one-" + operation)
    await app.waitFor("id:confirm")
    expect(app.requests().length).toBe(0)
    await app.press("id:confirm")
    await app.waitFor("text:会话已变更或不可编辑，请刷新后重试")
    expect(app.requests().map((r) => [r.method, r.url])).toEqual([["GET", one]])
    expect(app.shows("id:session-one")).toBe(true)
  })

test("single delete confirms the matching root once, then verifies absence", async () => {
  let removed = false
  const app = await run({
    [one]: () => (removed ? { status: 404 } : response()),
    ["DELETE " + one]: (req) => {
      expect(new Headers(req.headers).get("if-match")).toBe('"7"')
      removed = true
      return { status: 200 }
    },
  })
  await app.press("id:more-one")
  await app.press("id:actions-one-delete")
  await app.waitFor("id:confirm")
  await app.press("id:confirm")
  await app.waitUntil(() => !app.shows("id:session-one"))
  expect(app.requests().map((r) => r.method)).toEqual(["GET", "DELETE", "GET"])
  expect(app.shows("id:session-two")).toBe(true)
})

test("batch delete also refuses Ultra and incomplete authority details", async () => {
  const app = await run({
    [one]: response(ultra),
    [two]: response({ id: "two", title: "会话二", root_orchestration_only: undefined }),
  })
  await choose(app, "delete")
  await app.press("id:confirm")
  await app.waitFor("text:已确认 0 项，跳过 2 项，未确认 0 项")
  expect(app.requests().map((r) => r.method)).toEqual(["GET", "GET"])
})
