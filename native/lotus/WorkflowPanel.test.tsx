import { expect, open, test, type OpenOptions } from "nsh/test"

const api = "http://127.0.0.1:19372/api/v1/"
const catalog = api + "bamboo/workflow-catalog?orchestration_only=true&session_id=first"
const runs = api + "sessions/first/workflow-runs"
const definition = (id: string, revision: number, source = "user") => ({
  id,
  revision,
  source,
  name: id,
  description: "description",
  kind: "orchestration",
  winner: true,
  status: "valid",
  invocation_policy: { explicit: true },
  argument_schema: { type: "object" },
})
const run = (id: string, seq: number) => ({
  run_id: id,
  session_id: "first",
  workflow_id: "Setup",
  workflow_revision: 7,
  status: "succeeded",
  can_cancel: false,
  last_sequence: seq,
  child_agent_count: 1,
  steps: { step: { id: "step", status: "succeeded", attempts: 2, output: "never-render" } },
  budget: { max_steps: 10, max_retries: 3, max_agents: 1, wall_time_ms: 3000, max_tokens: null },
  usage: { steps: 1, retries: 1, agents: 1, tokens: 100 * seq, cost_micros: null },
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:01Z",
  result: "never-render",
})
const fixture = (network: OpenOptions["network"], locale = "zh-CN") =>
  open("./WorkflowFixture.tsx", {
    platform: "macos",
    width: 620,
    height: 1040,
    network,
    storage: { "lotus.preferences.v1": JSON.stringify({ locale }) },
  })

test("workflow drafts survive switching and reject displaced revisions without moving input", async () => {
  let revision = 7,
    source = "user"
  const app = await fixture({
    [catalog]: () => ({ body: { revision, entries: [definition("Setup", revision, source), definition("Other", 7)] } }),
    [runs]: { body: [] },
  })
  const choose = async (name: string, n: number, label = "用户") => {
    await app.waitUntil(() => app.enabled("id:choose-workflow"))
    await app.press("id:choose-workflow")
    await app.waitFor("id:choose-workflow-search")
    await app.press("role:option[" + name + "  ·  " + label + " · r" + n + "]")
  }
  await choose("Setup", 7)
  await app.clear("id:workflow-args")
  await app.type("id:workflow-args", '{"path":"first"}')
  await choose("Other", 7)
  expect(app.value("id:workflow-args")).toBe("{}")
  await app.clear("id:workflow-args")
  await app.type("id:workflow-args", '{"unfinished":')
  expect(app.enabled("id:start-workflow")).toBe(false)
  await choose("Setup", 7)
  expect(app.value("id:workflow-args")).toBe('{"path":"first"}')
  expect(app.enabled("id:start-workflow")).toBe(true)
  revision = 8
  await app.press("id:reload-pane")
  await app.waitFor("id:workflow-args-error")
  expect(app.enabled("id:start-workflow")).toBe(false)
  expect(app.value("id:workflow-args")).toBe('{"path":"first"}')
  await choose("Setup", 8)
  expect(app.value("id:workflow-args")).toBe("{}")
  await choose("Other", 7)
  expect(app.value("id:workflow-args")).toBe('{"unfinished":')
  revision = 7
  source = "project"
  await app.press("id:reload-pane")
  await choose("Setup", 7, "项目")
  expect(app.value("id:workflow-args")).toBe("{}")
  expect(app.requests().every((req) => req.method === "GET")).toBe(true)
})

test("workflow JSON keeps straight delimiters and user-supplied typography verbatim", async () => {
  const app = await fixture({
    [catalog]: { body: { revision: 7, entries: [definition("Setup", 7)] } },
    [runs]: { body: [] },
  })
  await app.waitUntil(() => app.enabled("id:choose-workflow"))
  await app.press("id:choose-workflow")
  await app.press("role:option[Setup  ·  用户 · r7]")
  const args = JSON.stringify({ title: "“原文” -- don't replace", path: 'a"b', note: "it’s fine" })
  await app.clear("id:workflow-args")
  await app.type("id:workflow-args", args)
  expect(app.value("id:workflow-args")).toBe(args)
  expect(app.enabled("id:start-workflow")).toBe(true)
})

test("run selection requests only its own events and preserves newer detail through stale list reads", async () => {
  let reads = 0
  const app = await fixture({
    [catalog]: { body: { revision: 1, entries: [] } },
    [runs]: { body: [run("a", 1), run("b", 1)] },
    [runs + "/a"]: { body: run("a", 2) },
    [runs + "/a/events?since=0"]: { body: [{ run_id: "a", sequence: 2, type: "phase", name: "preflight_completed" }] },
    [runs + "/b"]: () => ({ body: run("b", ++reads === 1 ? 5 : 3) }),
    [runs + "/b/events?since=0"]: {
      body: [{ run_id: "b", sequence: 3, type: "phase", name: "step_reserved", output: "never-render" }],
    },
    [runs + "/b/events?since=3"]: { body: [{ run_id: "b", sequence: 5, type: "phase", name: "unknown_phase" }] },
    [runs + "/b/events?since=5"]: { body: [{ run_id: "a", sequence: 6, type: "phase", name: "step_reserved" }] },
  })
  await app.waitFor("id:workflow-phase-2")
  expect(app.requests().some((r) => r.url.includes("/b/events"))).toBe(false)
  await app.press("id:workflow-run-b")
  await app.waitFor("id:workflow-phase-3")
  expect(app.count("id:workflow-phase-2")).toBe(0)
  await app.press("id:reload-pane")
  await app.waitFor("id:workflow-phase-5")
  expect(app.texts().join().includes("500")).toBe(true)
  expect(app.texts().join().includes("never-render")).toBe(false)
  expect(app.texts().join().includes("unknown_phase")).toBe(false)
  await app.press("id:reload-pane")
  await app.waitFor("id:workflow-run-warning")
  expect(app.count("id:workflow-phase-6")).toBe(0)
  expect(app.texts().join().includes("500")).toBe(true)
})

test("translated workflow panel keeps a disappeared selection instead of expanding someone else's run", async () => {
  let visible = true
  const app = await fixture(
    {
      [catalog]: { body: { revision: 1, entries: [] } },
      [runs]: () => ({ body: visible ? [run("a", 1)] : [run("b", 1)] }),
      [runs + "/a"]: { body: run("a", 2) },
      [runs + "/a/events?since=0"]: { body: [] },
    },
    "en-US",
  )
  await app.waitFor("id:workflow-run-id")
  expect(app.texts().join().includes("编排运行")).toBe(false)
  visible = false
  await app.press("id:reload-pane")
  await app.waitFor("id:workflow-run-warning")
  expect(app.count("id:workflow-run-id")).toBe(0)
  expect(app.requests().some((r) => r.url.includes("/b/events"))).toBe(false)
})

test("confirming a pinned workflow redacts handles from the dialog and follows the returned run", async () => {
  const entry = {
    ...definition("Setup", 7),
    argument_schema: { type: "object", properties: { source: { "x-bamboo-secret": true } } },
  }
  const args = { source: { $secret: "opaque-handle" }, format: "pdf" }
  let started = false
  const app = await fixture({
    [catalog]: { body: { revision: 7, entries: [entry] } },
    [runs]: () => ({ body: started ? [run("started", 1)] : [] }),
    ["POST " + runs]: (request) => {
      expect(JSON.parse(request.body!)).toEqual({ workflow_id: "Setup", revision: 7, args })
      started = true
      return { body: run("started", 1) }
    },
    [runs + "/started"]: { body: run("started", 2) },
    [runs + "/started/events?since=0"]: {
      body: [{ run_id: "started", sequence: 2, type: "phase", name: "step_reserved" }],
    },
  })
  await app.waitUntil(() => app.enabled("id:choose-workflow"))
  await app.press("id:choose-workflow")
  await app.press("role:option[Setup  ·  用户 · r7]")
  await app.clear("id:workflow-args")
  await app.type("id:workflow-args", JSON.stringify(args))
  await app.press("id:start-workflow")
  await app.waitFor("id:confirm")
  expect(started).toBe(false)
  const preview = app.texts().find((text) => text.includes("[redacted]")) ?? ""
  expect(preview.includes("pdf")).toBe(true)
  expect(preview.includes("opaque-handle")).toBe(false)
  await app.press("id:confirm")
  await app.waitFor("id:workflow-phase-2")
  expect(started).toBe(true)
  expect(JSON.stringify(app.storage()).includes("opaque-handle")).toBe(false)
  expect(app.requests().filter((r) => r.method === "POST").length).toBe(1)
})

for (const [caseName, response, zh, fr] of [
  [
    "invalid receipt",
    { body: { invalid: true } },
    "编排响应不符合当前支持的接口格式。",
    "Format de réponse du workflow non pris en charge.",
  ],
  [
    "malformed JSON",
    { body: "ERR private response" },
    "无法确认 Bamboo 返回的数据，请刷新",
    "Réponse de Bamboo non vérifiée. Actualisez la page.",
  ],
  ["forbidden", { status: 403 }, "Bamboo 返回 HTTP 403", "Bamboo a renvoyé HTTP 403"],
  [
    "conflict",
    { status: 409 },
    "会话已变更，请核对最新设置后重试",
    "La session a changé. Vérifiez les paramètres et réessayez.",
  ],
] as const)
  test("a workflow " + caseName + " follows the language and never restarts the run", async () => {
    const args = '{"filename":"$&{{title}}"}'
    const app = await fixture({
      [catalog]: { body: { revision: 7, entries: [definition("Setup", 7)] } },
      [runs]: { body: [] },
      ["POST " + runs]: response,
    })
    await app.waitUntil(() => app.enabled("id:choose-workflow"))
    await app.press("id:choose-workflow")
    await app.press("role:option[Setup  ·  用户 · r7]")
    await app.clear("id:workflow-args")
    await app.type("id:workflow-args", args)
    await app.press("id:start-workflow")
    await app.waitFor("id:confirm")
    await app.press("id:confirm")
    await app.waitFor("text:" + zh)
    const requests = app.requests().length
    await app.press("id:workflow-language")
    await app.waitFor("text:" + fr)
    expect(app.value("id:workflow-args")).toBe(args)
    expect(app.requests().length).toBe(requests)
    expect(app.requests().filter((r) => r.method === "POST").length).toBe(1)
    expect(app.texts().join("|").includes("ERR")).toBe(false)
  })
