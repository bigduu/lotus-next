import { expect, open, test } from "nsh/test"
import { managedOrigin } from "./Transport"

const base = managedOrigin + "/api/v1/"
const endpoint = base + "sessions/one"
const session = {
  id: "one",
  title: "Restored chat",
  kind: "root",
  parent_session_id: null,
  running_child_count: 0,
  root_mode_birth_token: "1b".repeat(32),
  root_mode_transition_epoch: 0,
  created_at: "2026-04-19T12:00:00Z",
  activity: "idle",
  last_run_status: "error",
  is_running: false,
  thinking_mode: "standard",
  root_orchestration_only: false,
  permission_mode: "default",
  has_pending_question: false,
  execution_compatibility: { execution_allowed: true },
  model_ref: { provider: "old", model: "sample" },
  reasoning_effort: "high",
  message_count: 1,
}
const replacement = { provider: "replacement", model: "sample" }

function launch(mode: "empty" | "same-name" | "conflict" | "side", birth = () => session.root_mode_birth_token) {
  let changed = mode === "side"
  const catalog = mode !== "empty"
  return open("./ImportedChatFixture.tsx", {
    width: 900, height: 720, platform: "macos",
    storage: { "lotus.preferences.v1": JSON.stringify({ completion: true }) },
    network: {
      [base + "chat/draft-completion"]: { body: { suffix: " not expected" } },
      [base + "bootstrap"]: { body: {
        schema_version: 1, api: { canonical_base_path: "/api/v1" }, server: { product: "bamboo" },
        auth: { policy: "open", password_enabled: false, device_auth_enabled: false, request_state: "local_bypass" },
        capabilities: [],
      } },
      [base + "sessions?kind=root&limit=60&offset=0"]: { body: {
        sessions: [session], total: 1, features: mode === "side" ? ["session_side_chat"] : [],
      } },
      [endpoint + "/side-chat"]: { body: { source_generation: "one", side_chat: null } },
      ["POST " + endpoint + "/side-chat/turns"]: { error: "lost" },
      [base + "execute/defaults"]: { body: catalog ? replacement : {} },
      [managedOrigin + "/v1/bamboo/provider-catalog"]: { body: {
        providers: catalog ? [{ id: "replacement", display_name: "Local", enabled: true }] : [],
        models: catalog ? [{ reference: replacement }] : [],
      } },
      [endpoint]: () => ({
        headers: { etag: changed ? '"3"' : '"2"' },
        body: { session: { ...session, root_mode_birth_token: birth(), model_ref: changed ? replacement : session.model_ref } },
      }),
      [base + "history/one"]: { body: {
        session_id: "one", projection: "messages", is_delta: false, truncated: false, total_message_count: 1,
        history_start_index: 0, next_before_message_id: null,
        messages: [{ id: "old", role: "assistant", content: "History", created_at: session.created_at }],
      } },
      [base + "respond/one/pending"]: { body: { has_pending_question: false } },
      ["PATCH " + endpoint]: (req) => {
        expect(new Headers(req.headers).get("if-match")).toBe('"2"')
        expect(JSON.parse(req.body!)).toEqual({ model_ref: replacement })
        if (mode === "conflict") return { status: 412, body: {} }
        changed = true
        return { headers: { etag: '"3"' }, body: { session: { ...session, model_ref: replacement } } }
      },
    },
  })
}

async function imported(mode: "empty" | "same-name" | "conflict") {
  const app = await launch(mode)
  await app.waitFor("id:imported-model-hint")
  await app.waitFor("text:Predictions on")
  await app.waitFor("text:Online")
  await app.type("id:message-input", "Keep the original draft")
  await app.wait(850)
  expect(app.enabled("id:send")).toBe(false)
  expect(app.shows("id:resume-turn")).toBe(false)
  await app.press("id:send-from-keyboard")
  expect(app.requests().some((r) => r.method === "POST" || r.method === "PATCH")).toBe(false)
  return app
}

for (const away of [false, true]) {
  test("return protects a detached draft until explicitly discarded, switched away=" + away, async () => {
    let birth = session.root_mode_birth_token
    const app = await launch("empty", () => birth)
    await app.waitFor("text:Online")
    await app.waitFor("text:Return ready")
    await app.type("id:message-input", "Keep my old text")
    birth = "ac".repeat(32)
    await app.press("id:refresh-imported")
    await app.waitFor("id:copy-detached")
    await app.waitFor("text:Online")
    expect(app.value("id:message-input")).toBe("")
    if (away) {
      await app.press("id:switch-imported")
      await app.waitFor("text:Reopen chat")
      expect(app.shows("id:copy-detached")).toBe(false)
    }
    expect(app.shows("text:Return blocked")).toBe(true)
    if (away) await app.press("id:switch-imported")
    await app.waitFor("id:drop-detached")
    await app.press("id:drop-detached")
    await app.waitFor("text:Return ready")
    expect(app.requests().some(r => r.method === "POST")).toBe(false)
  })

  test("return protects a lost side receipt even with an empty question, switched away=" + away, async () => {
    const app = await launch("side")
    await app.waitUntil(() => app.enabled("id:side-question"))
    await app.waitFor("text:Return ready")
    await app.type("id:side-question", "receipt outstanding")
    await app.waitUntil(() => app.enabled("id:side-send"))
    await app.press("id:side-send")
    await app.waitFor("id:side-acknowledge")
    await app.clear("id:side-question")
    expect(app.value("id:side-question")).toBe("")
    if (away) {
      await app.press("id:switch-imported")
      await app.waitFor("text:Reopen chat")
    }
    expect(app.shows("text:Return blocked")).toBe(true)
    if (away) await app.press("id:switch-imported")
    await app.waitFor("id:side-acknowledge")
    await app.press("id:side-acknowledge")
    await app.press("id:confirm")
    await app.waitFor("text:Return ready")
    expect(app.requests().filter(r => r.method === "POST" && r.url === endpoint + "/side-chat/turns").length).toBe(1)
  })

  test("return protects an unsent side quote until it is removed, switched away=" + away, async () => {
    const app = await launch("side")
    await app.waitUntil(() => app.enabled("id:side-question"))
    await app.waitFor("text:Return ready")
    await app.press("id:quote-message")
    await app.waitFor("text:History")
    await app.press("text:History")
    if (away) {
      await app.press("id:switch-imported")
      await app.waitFor("text:Reopen chat")
    }
    expect(app.shows("text:Return blocked")).toBe(true)
    if (away) await app.press("id:switch-imported")
    await app.waitUntil(() => app.enabled("id:side-question"))
    await app.press("id:quote-message")
    await app.press("text:不引用消息")
    await app.waitFor("text:Return ready")
    expect(app.requests().some(r => r.method === "POST")).toBe(false)
  })
}

test("a slash command must not replace a side draft edited after a lost receipt", async () => {
  const app = await launch("side")
  await app.waitUntil(() => app.enabled("id:side-question"))
  await app.type("id:side-question", "first question")
  await app.waitUntil(() => app.enabled("id:side-send"))
  await app.press("id:side-send")
  await app.waitFor("id:side-acknowledge")
  await app.clear("id:side-question")
  await app.type("id:side-question", "unfinished follow-up")
  await app.type("id:message-input", "/side second")
  await app.waitUntil(() => app.enabled("id:send"))
  await app.press("id:send")
  expect(app.shows("id:side-acknowledge")).toBe(true)
  expect(app.value("id:side-question")).toBe("unfinished follow-up")
  expect(app.value("id:message-input")).toBe("/side second")
  expect(app.requests().filter(r => r.method === "POST" && r.url === endpoint + "/side-chat/turns").length).toBe(1)
})

test("an imported conversation without a provider leads to setup and never submits on Enter", async () => {
  const app = await imported("empty")
  await app.press("id:imported-model-setup")
  await app.waitFor("text:providers")
  expect(app.value("id:message-input")).toBe("Keep the original draft")
})

for (const mode of ["same-name", "conflict"] as const) {
  test("imported chats require the chosen provider identity even for the same model name: " + mode, async () => {
    const app = await imported(mode)
    await app.press("id:model-effort-picker")
    await app.waitFor("id:model-option-replacement-sample")
    await app.press("id:model-option-replacement-sample")
    await app.waitUntil(() => app.requests().some((r) => r.method === "PATCH") && app.enabled("id:model-effort-picker"))
    await app.waitUntil(() => app.count("id:imported-model-hint") === (mode === "conflict" ? 1 : 0))
    if (mode === "same-name") {
      await app.waitUntil(() => app.enabled("id:send"))
      await app.waitFor("id:resume-turn")
    } else {
      expect(app.enabled("id:send")).toBe(false)
      expect(app.shows("id:resume-turn")).toBe(false)
    }
    expect(app.value("id:message-input")).toBe("Keep the original draft")
    expect(app.requests().filter((r) => r.method === "PATCH").length).toBe(1)
    expect(app.requests().some((r) => r.method === "POST")).toBe(false)
  })
}
