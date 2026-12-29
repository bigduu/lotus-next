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

async function imported(mode: "empty" | "same-name" | "conflict") {
  let changed = false
  const catalog = mode !== "empty"
  const app = await open("./ImportedChatFixture.tsx", {
    width: 900, height: 720, platform: "macos",
    storage: { "lotus.preferences.v1": JSON.stringify({ completion: true }) },
    network: {
      [base + "chat/draft-completion"]: { body: { suffix: " not expected" } },
      [base + "bootstrap"]: { body: {
        schema_version: 1, api: { canonical_base_path: "/api/v1" }, server: { product: "bamboo" },
        auth: { policy: "open", password_enabled: false, device_auth_enabled: false, request_state: "local_bypass" },
        capabilities: [],
      } },
      [base + "sessions?kind=root&limit=60&offset=0"]: { body: { sessions: [session], total: 1 } },
      [base + "execute/defaults"]: { body: catalog ? replacement : {} },
      [managedOrigin + "/v1/bamboo/provider-catalog"]: { body: {
        providers: catalog ? [{ id: "replacement", display_name: "Local", enabled: true }] : [],
        models: catalog ? [{ reference: replacement }] : [],
      } },
      [endpoint]: () => ({
        headers: { etag: changed ? '"3"' : '"2"' },
        body: { session: { ...session, model_ref: changed ? replacement : session.model_ref } },
      }),
      [base + "history/one"]: { body: {
        session_id: "one", projection: "messages", is_delta: false, truncated: false, total_message_count: 1,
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
