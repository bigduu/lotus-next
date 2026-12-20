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

const path = api + "projects/p1/scan"
const project = { id: "p1", name: "项目一", status: "active", revision: 2 }
const scanStatus = {
  project_id: "p1",
  mode: "off",
  model: null,
  model_required: false,
  available: true,
  in_flight: false,
}
async function scan(routes: Network = {}, manual = false) {
  const app = await open("./RuntimeFixture.tsx", {
    width: 610,
    clock: manual ? {} : undefined,
    height: 860,
    network: {
      [api + "bootstrap"]: { body: bootstrap },
      [api + "bamboo/config"]: config,
      [api + "projects"]: {
        body: {
          projects: [
            project,
            { ...project, id: "p2", name: "项目二" },
            { ...project, id: "old", name: "归档项目", status: "archived" },
          ],
        },
      },
      [path]: { body: scanStatus },
      ...routes,
    },
  })
  expect(app.shows("id:scan-refresh")).toBe(false)
  await app.press("id:owner")
  await app.waitUntil(() => app.enabled("id:scan-refresh"))
  expect(app.requests().some((r) => r.url === path)).toBe(false)
  await app.press("id:scan-refresh")
  return app
}
test("active projects are selectable and scan commands require review and matching readback", async () => {
  let mode = "off"
  const app = await scan({
    [path]: () => ({ body: { ...scanStatus, mode } }),
    ["POST " + path]: (r) => {
      const action = JSON.parse(r.body!).action
      mode = action === "disable" ? "off" : action === "pause" ? "paused" : "enabled"
      return { body: { ...scanStatus, mode } }
    },
  })
  await app.waitUntil(() => app.enabled("id:scan-primary"))
  await app.press("id:scan-project")
  await app.waitFor("role:option[项目二]")
  expect(app.shows("role:option[归档项目]")).toBe(false)
  await app.keyboard.press("escape")
  await app.press("id:scan-primary")
  await app.waitFor("id:cancel")
  await app.press("id:cancel")
  expect(app.requests().filter((r) => r.method === "POST").length).toBe(0)
  for (const action of ["enable", "pause", "resume", "disable"]) {
    await app.press("id:scan-" + (action === "disable" ? "disable" : "primary"))
    await app.waitFor("id:confirm")
    await app.press("id:confirm")
    await app.waitFor("text:已核对项目扫描状态。")
    const calls = app.requests().filter((r) => r.url === path)
    expect(calls.slice(-3).map((r) => r.method)).toEqual(["GET", "POST", "GET"])
    expect(JSON.parse(calls[calls.length - 2].body!)).toEqual({ action })
  }
})

for (const [reason, s] of [
  ["model", { model_required: true }],
  ["dispatch", { available: false }],
] as const)
  test("scan requires " + reason, async () => {
    const app = await scan({ [path]: { body: { ...scanStatus, ...s } } })
    await app.waitFor("id:scan-primary")
    expect(app.enabled("id:scan-primary")).toBe(false)
  })
test("switching projects fetches the new status and rejects wrong project IDs", async () => {
  const app = await scan({ [api + "projects/p2/scan"]: { body: scanStatus } })
  await app.waitFor("id:scan-primary")
  await app.press("id:scan-project")
  await app.press("role:option[项目二]")
  await app.waitFor("id:scan-notice")
  expect(app.shows("id:scan-primary")).toBe(false)
})
for (const outcome of ["changed", "archived", "lost"] as const)
  test("scan control fails closed when " + outcome, async () => {
    let reviewed = false
    const app = await scan({
      [api + "projects"]: () => ({
        body: { projects: [{ ...project, status: reviewed && outcome === "archived" ? "archived" : "active" }] },
      }),
      [path]: () => ({ body: { ...scanStatus, mode: reviewed && outcome === "changed" ? "paused" : "off" } }),
      ["POST " + path]: { body: { ...scanStatus, mode: "enabled" } },
    })
    await app.waitUntil(() => app.enabled("id:scan-primary"))
    await app.press("id:scan-primary")
    await app.waitFor("id:confirm")
    reviewed = true
    await app.press("id:confirm")
    await app.waitFor("id:scan-notice")
    expect(app.shows("id:scan-primary")).toBe(false)
    expect(app.requests().filter((r) => r.method === "POST").length).toBe(outcome === "lost" ? 1 : 0)
  })

test("stale polling cannot override the new project or continue after leaving system settings", async () => {
  let reads = 0
  const app = await scan(
    {
      [path]: () => (++reads === 1 ? { body: scanStatus } : { delay: 1700, body: { ...scanStatus, mode: "enabled" } }),
      [api + "projects/p2/scan"]: { body: { ...scanStatus, project_id: "p2", mode: "paused" } },
    },
    true,
  )
  await app.waitFor("id:scan-primary")
  await app.clock!.fastForward(8001)
  await app.waitUntil(() => reads === 2)
  await app.press("id:scan-project")
  await app.press("role:option[项目二]")
  await app.waitFor("text:恢复扫描")
  await app.wait(2100)
  expect(app.shows("text:恢复扫描")).toBe(true)
  await app.press("id:owner")
  const count = app.requests().length
  await app.clock!.fastForward(16000)
  expect(app.requests().length).toBe(count)
})

test("unsupported scanning hides controls and never reveals server text", async () => {
  const app = await scan({ [path]: { status: 404, body: { error: "private-detail" } } })
  await app.waitFor("text:" + uiZhCn.project_scan_unsupported)
  expect(app.shows("id:scan-primary")).toBe(false)
  expect(app.texts().join("").includes("private-detail")).toBe(false)
})
