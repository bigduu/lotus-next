import { uiEnUs } from "../../src/shared/i18n/resources/ui-en-US"
import { open, test, expect, type OpenOptions } from "nsh/test"
import { uiZhCn } from "../../src/shared/i18n/resources/ui-zh-CN"

const base = "http://127.0.0.1:19321",
  api = base + "/api/v1/"
const bootstrap = {
  schema_version: 1,
  server: { product: "bamboo" },
  api: { canonical_base_path: "/api/v1" },
  auth: { password_enabled: false, device_auth_enabled: false, policy: "open", request_state: "local_bypass" },
}
const root = {
  id: "one",
  title: "已选择会话",
  kind: "root",
  activity: "idle",
  is_running: false,
  permission_mode: "default",
  has_pending_question: false,
  execution_compatibility: { execution_allowed: true },
  root_mode_birth_token: "1b".repeat(32),
  root_mode_transition_epoch: 2,
  root_orchestration_only: false,
  thinking_mode: "standard",
  reasoning_effort: "high",
  created_at: "2026-12-01T10:00:00Z",
  project_id: null,
  parent_session_id: null,
  pinned: false,
  running_child_count: 0,
}
const config = {
  body: { context_management: { strategy: "summary" }, features: { ticket_mutation: true, ticket_dispatch: true } },
}
type Network = Exclude<NonNullable<OpenOptions["network"]>, string>
const endpoint = api + "sessions/one"
const pending = api + "respond/one/pending"
async function session(overrides = {}, extra: Network = {}) {
  const s = { ...root, ...overrides }
  const app = await open("./RuntimeMaintenanceFixture.tsx", {
    width: 770,
    height: 860,
    storage: { "lotus.backend": base, ["lotus.session." + base]: s.id },
    network: {
      [api + "bootstrap"]: { body: bootstrap },
      [api + "sessions?kind=root&limit=60&offset=0"]: { body: { sessions: [s], total: 1 } },
      [base + "/v1/bamboo/provider-catalog"]: { body: { providers: [], models: [] } },
      [api + "execute/defaults"]: { body: { provider: "local", model: "alpha" } },
      [api + "bamboo/config"]: config,
      [pending]: { body: { has_pending_question: false } },
      [api + "sessions/" + s.id]: { headers: { etag: '"2"' }, body: { session: s } },
      [api + "history/" + s.id]: {
        body: {
          session_id: s.id,
          messages: [{ id: "first", role: "user", content: "原始消息", created_at: s.created_at }],
        },
      },
      ...extra,
    },
  })
  await app.waitFor("text:原始消息")
  await app.waitFor("id:system-clear-current")
  await app.waitUntil(() => app.enabled("id:runtime-refresh"))
  return app
}
for (const [reason, overrides] of [
  ["supervisor", { id: "bamboo-default-supervisor" }],
  ["Ultra", { thinking_mode: "ultra", root_orchestration_only: true }],
  ["waiting", { has_pending_question: true }],
  ["running", { is_running: true, activity: "running" }],
  ["missing identity", { root_mode_birth_token: undefined }],
] as const)
  test("system clear protects " + reason, async () => {
    const app = await session(overrides)
    expect(app.enabled("id:system-clear-current")).toBe(false)
    expect(app.requests().some((r) => r.method !== "GET")).toBe(false)
  })
for (const [reason, reply] of [
  [
    "live clarification",
    {
      body: {
        has_pending_question: true,
        interaction_kind: "clarification",
        question: "continue?",
        options: ["yes", "no"],
        allow_custom: false,
        tool_call_id: "call-1",
      },
    },
  ],
  ["permission request", { body: { has_pending_question: false, permission_request: {} } }],
  ["revoked access", { status: 403 }],
  ["invalid response", { body: {} }],
  ["selection changed", { delay: 900, body: { has_pending_question: false } }],
] as const)
  test("system clear refuses a stale idle detail: " + reason, async () => {
    const app = await session({}, { [pending]: reply })
    await app.waitUntil(() => app.enabled("id:system-clear-current"))
    await app.press("id:system-clear-current")
    await app.waitFor("id:confirm")
    await app.press("id:confirm")
    await app.waitUntil(() => app.requests().some((r) => r.url === pending))
    if (reason === "selection changed") await app.press("id:replace-selection")
    await app.waitFor("text:" + uiZhCn.conversation_clear_state_unavailable)
    await app.waitFor("text:ready")
    expect(app.requests().some((r) => r.method !== "GET")).toBe(false)
    expect(app.shows("text:原始消息")).toBe(true)
  })

for (const outcome of ["confirmed", "recreated", "unknown", "revoked"] as const)
  test("current-session maintenance " + outcome, async () => {
    let cleared = false,
      reviewed = false
    const app = await session(
      {},
      {
        [api + "bootstrap"]: () => (reviewed && outcome === "revoked" ? { status: 403 } : { body: bootstrap }),
        [endpoint]: () => ({
          headers: { etag: '"2"' },
          body: {
            session: {
              ...root,
              message_count: cleared ? 0 : 1,
              created_at: reviewed && outcome === "recreated" ? "2026-12-12T03:00:00Z" : root.created_at,
            },
          },
        }),
        [api + "history/one"]: () => ({
          body: {
            session_id: "one",
            messages:
              cleared && outcome !== "unknown"
                ? []
                : [{ id: "first", role: "user", content: "原始消息", created_at: root.created_at }],
          },
        }),
        ["POST " + endpoint + "/clear"]: () => {
          cleared = true
          return { body: { session_id: "one", success: true } }
        },
      },
    )
    await app.waitUntil(() => app.enabled("id:system-clear-current"))
    await app.press("id:system-clear-current")
    await app.waitFor("id:confirm")
    expect(app.shows("text:" + uiZhCn.conversation_clear_impact)).toBe(true)
    await app.press("id:cancel")
    expect(cleared).toBe(false)
    await app.press("id:system-clear-current")
    await app.waitFor("id:confirm")
    reviewed = true
    await app.press("id:confirm")
    await app.waitFor("id:system-clear-notice")
    await app.waitFor("text:ready")
    const writes = app.requests().filter((r) => r.method !== "GET")
    expect(writes.map((r) => r.url)).toEqual(
      outcome === "revoked" || outcome === "recreated" ? [] : [endpoint + "/clear"],
    )
    expect(app.shows("text:原始消息")).toBe(outcome !== "confirmed")
    expect(app.shows("text:" + uiZhCn.conversation_clear_confirmed)).toBe(outcome === "confirmed")
    if (outcome !== "confirmed") {
      expect(app.enabled("id:system-clear-current")).toBe(false)
      await app.press("id:system-refresh-current")
      await app.waitFor("text:ready")
      expect(app.requests().filter((r) => r.method === "POST").length).toBe(writes.length)
      if (outcome !== "unknown") expect(app.enabled("id:system-clear-current")).toBe(false)
    }
  })

for (const [outcome, reply, description] of [
  [
    "conflicting authority",
    { status: 409, body: { error: { code: "session_clear_authority_conflict" } } },
    uiEnUs.conversation_clear_authority_conflict,
  ],
  [
    "acknowledged but unverified",
    { body: { session_id: "one", success: true } },
    uiEnUs.conversation_clear_readback_failed,
  ],
] as const)
  test("system clear preserves the English recovery path for " + outcome, async () => {
    const app = await session({}, { ["POST " + endpoint + "/clear"]: reply })
    await app.press("id:select-english")
    await app.waitFor("text:" + uiEnUs.conversation_clear_action)
    await app.waitUntil(() => app.enabled("id:system-clear-current"))
    await app.press("id:system-clear-current")
    await app.waitFor("id:confirm")
    await app.press("id:confirm")
    await app.waitFor("id:system-clear-notice")
    expect(app.shows("text:" + description)).toBe(true)
    expect(app.shows("text:原始消息")).toBe(true)
    expect(app.enabled("id:system-clear-current")).toBe(false)
    await app.press("id:system-refresh-current")
    await app.waitFor("text:ready")
    expect(
      app
        .requests()
        .filter((r) => r.method !== "GET")
        .map((r) => r.url),
    ).toEqual([endpoint + "/clear"])
  })

test("owner settings ignore legacy project scan capabilities and never poll the Host", async () => {
  const app = await open("./RuntimeFixture.tsx", {
    width: 610,
    height: 860,
    network: {
      [api + "bootstrap"]: { body: bootstrap },
      [api + "bamboo/config"]: config,
      [api + "projects"]: { body: { projects: [{ id: "p1", name: "项目一", status: "active", revision: 2 }] } },
    },
  })
  await app.press("id:owner")
  await app.waitFor("text:完整摘要")
  expect(app.shows("id:scan-refresh")).toBe(false)
  expect(app.shows("id:scan-primary")).toBe(false)
  expect(app.requests().some((r) => r.url.includes("/scan"))).toBe(false)
})
