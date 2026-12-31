import { open, test, expect, type App, type OpenOptions } from "nsh/test"
const api = "http://127.0.0.1:19321/api/v1/",
  session = api + "sessions/s1",
  compact = session + "/compact",
  history = compact + "/history",
  review = compact + "/review"
const owner = {
  schema_version: 1,
  server: { product: "bamboo" },
  api: { canonical_base_path: "/api/v1" },
  auth: { password_enabled: false, device_auth_enabled: false, policy: "open", request_state: "local_bypass" },
}
const born = "2026-12-01T00:00:00Z",
  detail = {
    id: "s1",
    kind: "root",
    created_at: born,
    activity: "idle",
    is_running: false,
    has_pending_question: false,
  }
const status = { session_id: "s1", configured_strategy: "message_summary", active: null, applied: null }
const recovery = {
  strategy: "message_summary",
  phase: "pre-turn",
  reason: "above_target",
  dispatch: "awaiting_choice",
  estimated_input_tokens: 9500,
  verified_input_tokens: 9000,
  trigger_tokens: 8500,
  input_limit: 10000,
  target_tokens: 5000,
  projected_tokens: 7000,
  deferred: false,
  can_continue: true,
  can_compress_less: true,
}
const active = {
  id: "attempt",
  strategy: "message_summary",
  elapsed_ms: 800,
  phase: "validating",
  background: false,
  cancellable: false,
  recovery,
}
const original = {
  session_id: "s1",
  revision: "r1",
  capabilities: { edit: true, pin: true, reopen: true, restore: true, rebuild: true },
  current: { content: "摘要一", updated_at: born, tokens: 5 },
  versions: [{ content: "初始", version: 0, updated_at: born }],
  events: [
    {
      id: "event",
      created_at: born,
      strategy: "summary",
      messages: 2,
      first: "source",
      last: "reply",
      source_tokens: 48,
      summary_tokens: 5,
      latency_ms: 22,
      parts: [{ key: "piece", first: "source", last: "reply", tokens: 5, reused: false }],
    },
  ],
  sources: [
    {
      event: "event",
      id: "source",
      role: "user",
      preview: "检查原始约束",
      pinned: false,
      can_pin: true,
      truncated: false,
    },
  ],
}
const start = (extra: Exclude<OpenOptions["network"], string | undefined | null> = {}, clock?: OpenOptions["clock"]) =>
  open("./InspectorFixture.tsx", {
    clock,
    platform: "macos",
    width: 430,
    height: 850,
    network: {
      [api + "bootstrap"]: { body: owner },
      [session]: { body: { session: detail } },
      [compact]: { body: status },
      [history]: { body: original },
      ...extra,
    },
  })
test("inspection is lazy and clears sensitive data on access loss", async () => {
  const app = await start()
  expect(app.requests().length).toBe(0)
  await app.press("id:inspector-history")
  await app.waitFor("text:摘要一")
  await app.press("id:owner")
  expect(app.count("text:摘要一")).toBe(0)
  expect(app.requests().length).toBe(1)
})
async function openManualConfirmation(app: App) {
  await app.press("id:inspector-compact")
  await app.waitUntil(() => app.shows("id:compact-manual") && app.enabled("id:compact-manual"))
  await app.press("id:compact-manual")
  await app.waitUntil(() => app.shows("id:confirm") && app.enabled("id:confirm"))
  expect(app.requests().map(r => [r.method, r.url])).toEqual([["GET", compact]])
}
test("manual compression never posts a chat and refreshes only after confirmation", async () => {
  const app = await start({ ["POST " + compact]: { body: { session_id: "s1", status: "unchanged" } } })
  await openManualConfirmation(app)
  await app.press("id:confirm")
  await app.waitFor("text:刷新 1")
  await app.waitFor("text:当前上下文无需压缩。")
  const writes = app.requests().filter((r) => r.method !== "GET")
  expect(writes.map((r) => r.url)).toEqual([compact])
})
const boundDetail = {
  ...detail,
  root_mode_birth_token: "a".repeat(64),
  root_mode_transition_epoch: 0,
  root_orchestration_only: false,
  thinking_mode: "standard",
}
const unchanged = { body: { session_id: "s1", status: "unchanged" } }
for (const [state, known, fresh, permitted] of [
  ["matching", true, boundDetail, true],
  ["changed", true, { ...boundDetail, root_mode_birth_token: "b".repeat(64) }, false],
  ["missing", true, detail, false],
  ["new token", false, boundDetail, false],
  ["incomplete mode", true, { ...boundDetail, root_mode_transition_epoch: null }, false],
  ["legacy null", false, { ...detail, root_mode_birth_token: null }, true],
] as const) {
  test("a bound inspector checks the session before a manual action: " + state, async () => {
    const app = await start({
      [session]: { body: { session: fresh } },
      ["POST " + compact]: unchanged,
    })
    if (known) {
      await app.keyboard.press("meta+b")
      await app.waitFor("text:Generation 1")
    }
    await openManualConfirmation(app)
    await app.press("id:confirm")
    await app.waitUntil(() => !!app.count("text:当前状态已变更，请刷新后再操作。") || !!app.count("text:刷新 1"))
    expect(app.requests().filter(r => r.url === session).length).toBe(1)
    expect(app.requests().filter(r => r.method === "POST").map(r => r.url)).toEqual(permitted ? [compact] : [])
    expect(app.count("text:刷新 1")).toBe(permitted ? 1 : 0)
  })
}
test("a bound inspector clears an open confirmation on same-time actor replacement", async () => {
  const app = await start({ [session]: { body: { session: boundDetail } }, ["POST " + compact]: unchanged })
  await app.keyboard.press("meta+b")
  await app.waitFor("text:Generation 1")
  await openManualConfirmation(app)
  await app.keyboard.press("meta+b")
  await app.waitFor("text:Generation 2")
  expect(app.count("id:confirm") + app.count("id:compact-manual")).toBe(0)
  expect(app.count("id:inspector-compact")).toBe(1)
  expect(app.requests().some(r => r.method !== "GET" || r.url === session)).toBe(false)
})
test("a bound inspector never writes across a login change during the session proof", async () => {
  // Hold the proof until re-entry. Keep the pending-status poll on the app
  // clock so runner latency cannot look like another compaction check.
  let checking = false, returned = false, release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const app = await start({
    [session]: async () => {
      checking = true
      await gate
      returned = true
      return { body: { session: boundDetail } }
    },
    ["POST " + compact]: unchanged,
  }, { time: Date.now() })
  await app.keyboard.press("meta+b")
  await app.waitFor("text:Generation 1")
  await openManualConfirmation(app)
  try {
    await app.press("id:confirm")
    await app.waitUntil(() => checking)
    await app.keyboard.press("meta+i")
    await app.waitFor("id:inspector-reconnect")
    await app.press("id:inspector-reconnect")
    await app.waitFor("id:inspector-compact")
  } finally { release() }
  await app.waitUntil(() => returned)
  // Let the new visit complete a read after the old proof returns.
  await app.press("id:inspector-history")
  await app.waitFor("text:摘要一")
  expect(app.count("text:刷新 0")).toBe(1)
  expect(app.requests().map(r => r.url)).toEqual([compact, api + "bootstrap", session, api + "bootstrap", history])
  expect(app.requests().some(r => r.method !== "GET")).toBe(false)
})
test("changed session lifetime and running session both fence manual compression", async () => {
  const app = await start({ [session]: { body: { session: { ...detail, created_at: "different" } } } })
  await app.press("id:inspector-compact")
  await app.waitFor("id:compact-manual")
  await app.press("id:run")
  expect(app.enabled("id:compact-manual")).toBe(false)
  await app.press("id:run")
  await app.press("id:compact-manual")
  await app.press("id:confirm")
  await app.waitFor("text:当前状态已变更，请刷新后再操作。")
  expect(app.requests().some((r) => r.method !== "GET")).toBe(false)
})
test("compaction recovery is constrained to this exact active attempt and this turn", async () => {
  const path = compact + "/attempt/recovery"
  const app = await start({
    [compact]: { body: { ...status, active } },
    ["POST " + path]: { body: { status: "accepted", scope: "this_turn" } },
  })
  await app.press("id:run")
  await app.press("id:inspector-compact")
  await app.waitFor("id:compact-compress_less")
  await app.press("id:compact-compress_less")
  await app.press("id:confirm")
  await app.waitFor("text:已提交本轮选择。")
  expect(JSON.parse(app.requests().find((r) => r.url === path)!.body!)).toEqual({ action: "compress_less" })
})
test("the open inspector follows all six languages without changing recovery options or sending requests", async () => {
  let polls = 0, release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const app = await start({
    [compact]: async () => {
      if (++polls === 2) await gate
      return { body: { ...status, active } }
    },
  }, { time: Date.now() })
  await app.press("id:inspector-compact")
  await app.waitFor("text:核对输入 · 1 秒")
  await app.press("id:locale")
  await app.waitFor("text:Context management")
  await app.waitFor("text:Summary history")
  await app.waitFor("text:Message text summary")
  await app.waitUntil(() => app.enabled("id:compact-compress_less"))
  await app.press("id:compact-compress_less")
  await app.waitFor("text:Keep more of the original context for this turn only.")
  await app.press("id:cancel")
  for (const [label, go, kit] of [
    ["本輪減少壓縮", "本輪不壓縮，繼續執行", "搜尋 · 自動換行"],
    ["このターンの圧縮を減らす", "このターンは圧縮せずに続行", "検索 · 行の折り返し"],
    ["Moins compresser pour ce tour", "Continuer ce tour sans compression", "Rechercher · Retour à la ligne"],
    ["इस बार कम संपीड़ित करें", "इस बार बिना संपीड़न के जारी रखें", "खोजें · पंक्तियाँ लपेटें"],
    ["本轮减少压缩", "本轮不压缩，继续执行", "搜索 · 换行"],
  ]) {
    await app.press("id:locale")
    await app.waitFor("text:" + label)
    await app.waitFor("text:" + go)
    await app.waitFor("text:" + kit)
    expect(app.enabled("id:compact-compress_less")).toBe(true)
    expect(app.enabled("id:compact-continue")).toBe(true)
  }
  expect(app.shows("text:输入 9000 · 上限 10000 · 目标 5000")).toBe(true)
  // Advance the same clock explicitly to verify the temporarily disabled state.
  try {
    await app.clock!.fastForward(1_801)
    await app.waitUntil(() => polls === 2)
    expect(app.shows("text:本轮不压缩，继续执行")).toBe(true)
    expect(app.enabled("id:compact-compress_less")).toBe(false)
    expect(app.enabled("id:compact-continue")).toBe(false)
  } finally { release() }
  await app.waitUntil(() => app.enabled("id:compact-compress_less") && app.enabled("id:compact-continue"))
  expect(app.requests().some((r) => r.method !== "GET")).toBe(false)
})
test("an inconsistent projection never offers recovery commands", async () => {
  const app = await start({
    [compact]: { body: { ...status, active: { ...active, recovery: { ...recovery, projected_tokens: 9000 } } } },
  })
  await app.press("id:inspector-compact")
  await app.waitFor("text:核对输入 · 1 秒")
  expect(app.count("id:compact-continue")).toBe(0)
  expect(app.count("id:compact-compress_less")).toBe(0)
})
test("history pin sends a guarded user source once and reads the acknowledged revision", async () => {
  let saved = false
  const app = await start({
    [history]: () => ({
      body: saved ? { ...original, revision: "r2", sources: [{ ...original.sources[0], pinned: true }] } : original,
    }),
    ["POST " + history]: (r) => {
      expect(JSON.parse(r.body!)).toEqual({ revision: "r1", action: "pin", source: "source", pinned: true })
      saved = true
      return { body: { session_id: "s1", status: "updated" } }
    },
  })
  await app.press("id:inspector-history")
  await app.waitFor("text:摘要一")
  await app.press("id:summary-tab")
  await app.press("role:option[压缩记录与来源]")
  await app.waitFor("text:检查原始约束")
  await app.press("id:summary-pin")
  await app.press("id:confirm")
  await app.waitFor("text:取消固定")
  expect(saved).toBe(true)
})
test("destructive history reopening is explicit and a stale revision is never retried", async () => {
  const app = await start({ ["POST " + history]: { status: 409 } })
  await app.press("id:inspector-history")
  await app.waitFor("id:summary-reopen")
  await app.press("id:summary-reopen")
  await app.press("id:cancel")
  expect(app.requests().length).toBe(1)
  await app.press("id:summary-reopen")
  await app.press("id:confirm")
  await app.waitFor("id:summary-error")
  expect(app.requests().filter((r) => r.method === "POST").length).toBe(1)
  expect(app.enabled("id:summary-reopen")).toBe(false)
})
test("review discloses the provider and uses only the prior review ticket and revision", async () => {
  const data = {
    ...original,
    model_review: {
      provider: "Bamboo",
      model: "fast",
      ticket: "secret-reference",
      sources: 1,
      partial: false,
      attempt: null,
      status: "idle",
    },
  }
  const app = await start({
    [history]: { body: data },
    ["POST " + review]: { body: { session_id: "s1", revision: "r1", attempt: "new" } },
  })
  await app.press("id:inspector-history")
  await app.waitFor("text:摘要一")
  await app.press("id:summary-tab")
  await app.press("role:option[摘要核对与模型复核]")
  await app.waitFor("text:Bamboo · fast")
  expect(app.texts().join("").includes("secret-reference")).toBe(false)
  await app.press("id:summary-model")
  await app.press("id:confirm")
  await app.waitUntil(() => app.requests().filter((r) => r.url === history).length === 2)
  expect(JSON.parse(app.requests().find((r) => r.url === review)!.body!)).toEqual({
    revision: "r1",
    ticket: "secret-reference",
    previous: null,
  })
})
test("invalid cache counts stay unknown", async () => {
  const app = await start({
    [session + "/cache-diagnostics"]: {
      body: {
        schema_version: 1,
        session_id: "s1",
        enabled: true,
        partial: false,
        calls: [{ ended_at: born, status: "success", input: 5, read: 12345, creation: 661, transition: "unchanged" }],
      },
    },
  })
  await app.press("id:inspector-cache")
  await app.waitFor("text:— · 前缀稳定")
  expect(app.texts().join("").includes("12345")).toBe(false)
})
const supervisor = "bamboo-default-supervisor",
  scopeUrl = api + "supervisor/default/scope",
  directory = api + "supervisor/default/sessions"
const ref = { session_id: supervisor, incarnation_id: "11111111-1111-4111-8111-111111111111" },
  scope = { supervisor: ref, state_revision: 4, allowed_projects: ["a"] },
  caps = { project_scope_v1: true, supervised_root_create_v1: true, project_scope_http_write_v1: true }
const auth = { kind: "existing_access", http_registration: false, code: null, required: true, available: true }
const catalog = {
  projects: [
    { id: "a", name: "旧项目", status: "active" },
    { id: "b", name: "新项目", status: "active" },
  ],
}
test("current user management never offers legacy grants", async () => {
  const app = await start({
    [scopeUrl]: {
      body: {
        scope,
        code: "current_user_scope_ready",
        capabilities: { ...caps, supervisor_current_user_scope_v1: true },
        owner_authorization: auth,
        management_access: {
          kind: "current_user",
          default_all_projects: true,
          default_all_sessions: true,
          requires_project_authorization: false,
          requires_session_attachment: false,
          orchestration_revision: 4,
        },
      },
    },
    [api + "projects"]: { body: catalog },
    [directory]: {
      body: {
        scope,
        capabilities: { managed_sessions_http_v1: true, supervisor_current_user_scope_v1: true },
        management_access: { kind: "current_user", requires_session_attachment: false },
        sessions: [
          {
            session_id: "root",
            kind: "root",
            target_created_at: born,
            target_project_id: "a",
            enabled: true,
            authorized: true,
          },
        ],
      },
    },
  })
  await app.press("id:supervisor")
  await app.press("id:inspector-supervisor")
  await app.waitFor("text:主会话 · 旧项目 · 已授权")
  expect(app.count("id:scope-add")).toBe(0)
  expect(app.count("id:scope-drop-a")).toBe(0)
  expect(app.requests().every((r) => r.method === "GET")).toBe(true)
})
test("legacy Supervisor changes display the full set, bind the incarnation and verify a new snapshot", async () => {
  let current = scope
  const app = await start({
    [api + "sessions/" + supervisor]: { body: { session: { ...detail, id: supervisor } } },
    [scopeUrl]: () => ({
      body: { scope: current, code: "project_scope_configured", capabilities: caps, owner_authorization: auth },
    }),
    [api + "projects"]: { body: catalog },
    [directory]: () => ({ body: { scope: current, capabilities: { managed_sessions_http_v1: true }, sessions: [] } }),
    ["PUT " + scopeUrl]: (r) => {
      expect(JSON.parse(r.body!)).toEqual({
        incarnation_id: ref.incarnation_id,
        expected_state_revision: 4,
        allowed_projects: ["a", "b"],
      })
      current = { ...scope, state_revision: 5, allowed_projects: ["a", "b"] }
      return { body: { receipt: { supervisor: ref, state_revision: 5, changed: true, link_revision: null } } }
    },
  })
  await app.press("id:supervisor")
  await app.press("id:inspector-supervisor")
  await app.waitFor("id:scope-project")
  await app.press("id:scope-project")
  await app.press("role:option[新项目]")
  await app.press("id:scope-add")
  expect(app.requests().every((r) => r.method === "GET")).toBe(true)
  await app.press("id:confirm")
  await app.waitFor("text:已核对项目范围。")
  expect(app.requests().filter((r) => r.method === "PUT").length).toBe(1)
})
