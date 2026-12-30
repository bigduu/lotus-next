import { expect, open, test, type App, type OpenOptions } from "nsh/test"

const origin = "http://127.0.0.1:19387", api = origin + "/api/v1/"
const sessionUrl = api + "sessions/one", list = sessionUrl + "/messages/a/corrections", write = "POST " + list
const bootstrap = {
  schema_version: 1, api: { canonical_base_path: "/api/v1" }, server: { product: "bamboo" },
  auth: { password_enabled: false, device_auth_enabled: false, policy: "open", request_state: "local_bypass" },
  capabilities: [],
}
const now = "2026-12-19T12:00:00Z"
const session = {
  id: "one", title: "测试", kind: "root", created_at: now, activity: "idle", is_running: false,
  project_id: "alpha", root_mode_birth_token: "ab".repeat(32), root_mode_transition_epoch: 0,
  root_tool_authority_revision: 4,
  thinking_mode: "standard", root_orchestration_only: false, workspace_path: "/alpha",
  execution_compatibility: { execution_allowed: true }, permission_mode: "default", has_pending_question: false,
  model: "offline", provider: "test",
}
const detail = (changes = {}) => ({ headers: { etag: '"3"' }, body: { session: { ...session, ...changes } } })
const source = {
  id: "one", target: "opaque", scope: "project", title: "先写测试", can_skip: true, can_withdraw: true, pending: false,
}
type Network = Exclude<NonNullable<OpenOptions["network"]>, string>
function start(extra: Network = {}, locale = "zh-CN", width = 1180) {
  return open("./App.tsx", {
    platform: "macos", width, height: 730,
    storage: {
      "lotus.preferences.v1": JSON.stringify({ locale }),
      "lotus.backend": origin, ["lotus.session." + origin]: "one",
    },
    network: {
      [api + "bootstrap"]: { body: bootstrap },
      [api + "sessions?kind=root&limit=60&offset=0"]: { body: { sessions: [session], total: 1 } },
      [sessionUrl]: detail(),
      [api + "execute/defaults"]: { body: { provider: "test", model: "offline" } },
      [origin + "/v1/bamboo/provider-catalog"]: { body: { providers: [], models: [] } },
      [api + "history/one"]: { body: {
        session_id: "one", is_delta: false, total_message_count: 2, history_start_index: 0,
        next_before_message_id: null, messages: [
          { role: "user", id: "u", content: "问题", created_at: now },
          { role: "assistant", id: "a", content: "回答", created_at: now },
        ],
      } },
      [api + "respond/one/pending"]: { body: { has_pending_question: false } },
      [list]: { body: { items: [source] } },
      ...extra,
    },
  })
}
const menu = "id:message-actions-a", review = "id:message-menu-a-correction"
const confirm = "id:lesson-confirm", withdraw = "id:lesson-withdraw-0", once = "id:lesson-once-0"
const writes = (app: App) => app.requests().filter((r) => r.method === "POST" && r.url === list)
  .map((r) => JSON.parse(r.body!))

async function show(app: App) {
  await app.waitFor(menu)
  await app.press(menu)
  await app.waitFor(review)
  await app.press(review)
  await app.waitFor("id:lesson-dialog")
}

test("lesson review opens on demand and applies only the confirmed reply and lesson", async () => {
  const app = await start({ [write]: { body: { status: "once" } } })
  await app.waitFor(menu)
  await app.press("id:message-actions-u")
  expect(app.count("id:message-menu-u-correction")).toBe(0)
  await app.keyboard.press("escape")
  expect(app.requests().some((r) => r.url === list)).toBe(false)
  await show(app)
  await app.waitFor("text:先写测试")
  expect(app.count("text:opaque")).toBe(0)
  await app.press(withdraw)
  await app.waitFor("text:要在上方标明的范围内撤回这条经验吗？该范围内的其他会话也会受到影响。")
  await app.press("id:lesson-back")
  await app.press(once)
  expect(writes(app)).toEqual([])
  await app.press(confirm)
  await app.waitFor("text:下一条消息将跳过这条经验。")
  expect(app.count(once)).toBe(0)
  expect(app.count(withdraw)).toBe(0)
  expect(writes(app)).toEqual([{ target: source.target, action: "once" }])
})

test("lesson scope, pending and historic eligibility stay distinct on narrow windows", async () => {
  const app = await start({ [list]: { body: { items: [
    { ...source, target: "a", title: "", pending: true, can_skip: false, scope: "global" },
    { ...source, target: "b", can_withdraw: false, scope: "section" },
    { ...source, target: "c", can_withdraw: false, can_skip: false },
  ] } } }, "en-US", 430)
  await show(app)
  await app.waitFor("text:Lesson awaiting sync")
  for (const label of ["Global", "Project", "Section", "This server only supports skipping once.",
    "This older reply is no longer eligible for a one-time skip."]) expect(app.count("text:" + label)).toBe(1)
  expect(app.count(once)).toBe(0)
  expect(app.accessibility(withdraw)?.label).toBe("Retry sync")
  expect(app.count("id:lesson-withdraw-1")).toBe(0)
  expect(app.count("id:lesson-once-1")).toBe(1)
  expect(app.count("id:lesson-once-2")).toBe(0)
  expect(writes(app)).toEqual([])
})

test("a pending withdrawal needs a new explicit choice and confirmation to retry", async () => {
  let sent = 0
  const app = await start({
    [list]: () => ({ body: { items: sent > 1 ? [] : [{ ...source, pending: sent === 1, can_skip: sent === 0 }] } }),
    [write]: () => ++sent === 1 ? { body: { status: "pending" }, delay: 1600 } : { body: { status: "withdrawn" } },
  })
  await show(app)
  await app.waitFor(withdraw)
  await app.press(withdraw)
  await app.press(confirm)
  await app.waitUntil(() => writes(app).length === 1)
  for (const id of ["id:lesson-close", "id:lesson-back", confirm]) {
    expect(app.enabled(id)).toBe(false)
  }
  await app.keyboard.press("escape")
  expect(app.count("id:lesson-dialog")).toBe(1)
  await app.press("id:lesson-backdrop", { position: { x: 4, y: 4 } })
  await app.waitFor("text:已在本机暂停，撤回待同步。")
  expect(app.count(once)).toBe(0)
  expect(app.accessibility(withdraw)?.label).toBe("重试同步")
  await app.press(withdraw)
  expect(sent).toBe(1)
  await app.press(confirm)
  await app.waitFor("text:已撤回这条经验。")
  expect(app.count(withdraw)).toBe(0)
  expect(app.count(once)).toBe(0)
  await app.keyboard.press("escape")
  await app.waitUntil(() => !app.count("id:lesson-dialog"))
  await show(app)
  await app.waitFor("text:没有找到与这条回复匹配的经验。")
  expect(app.count(withdraw)).toBe(0)
  await app.press("id:lesson-backdrop", { position: { x: 4, y: 4 } })
  await app.waitUntil(() => !app.count("id:lesson-dialog"))
  expect(writes(app)).toEqual(Array(2).fill({ target: source.target, action: "withdraw" }))
})

test("late lesson sources cannot replace a reopened dialog", async () => {
  let reads = 0
  const app = await start({
    [list]: () => ++reads === 1
      ? { body: { items: [{ ...source, title: "旧经验" }] }, delay: 1100 }
      : { body: { items: [] } },
  })
  await show(app)
  await app.waitUntil(() => reads === 1)
  await app.keyboard.press("escape")
  await app.waitUntil(() => !app.count("id:lesson-dialog"))
  await show(app)
  await app.waitFor("text:没有找到与这条回复匹配的经验。")
  await app.wait(1150)
  expect(app.count("text:旧经验")).toBe(0)
  expect(writes(app)).toEqual([])
  await app.press("id:lesson-backdrop", { position: { x: 4, y: 4 } })
  await app.waitUntil(() => !app.count("id:lesson-dialog"))
})

test("malformed, ambiguous and redirected lesson lists fail closed", async () => {
  const redirect = origin + "/unexpected"
  for (const response of [
    { body: { items: [source, source] } },
    { body: { items: [{ ...source, pending: true }] } },
    { body: { items: [{ ...source, scope: "other" }] } },
    { status: 307, headers: { location: redirect } },
  ]) {
    const app = await start({ [list]: response })
    await show(app)
    await app.waitFor("text:此回复或当前服务版本无法提供经验列表。")
    expect(app.requests().some((r) => r.url === redirect)).toBe(false)
    expect(app.count(withdraw)).toBe(0)
    expect(writes(app)).toEqual([])
  }
})

test("a mismatched, lost or redirected receipt never replays the lesson decision", async () => {
  const redirect = origin + "/unexpected"
  for (const response of [
    { body: { status: "once" } }, { status: 503 }, { status: 307, headers: { location: redirect } },
  ]) {
    const app = await start({ [write]: response })
    await show(app)
    await app.waitFor(withdraw)
    await app.press(withdraw)
    await app.press(confirm)
    await app.waitFor("text:未能确认处理结果，请重新打开面板查看最新状态。")
    expect(app.requests().some((r) => r.url === redirect)).toBe(false)
    expect(app.count(withdraw)).toBe(0)
    expect(app.count(confirm)).toBe(0)
    expect(writes(app)).toEqual([{ target: source.target, action: "withdraw" }])
  }
})

test("lesson authority is refreshed before confirmation, even with the same session id and revision", async () => {
  for (const updates of [
    { project_id: "beta" }, { root_mode_birth_token: "bc".repeat(32) }, { root_mode_transition_epoch: 1 },
    { execution_compatibility: { execution_allowed: false } }, { parent_session_id: "other" }, { is_running: true },
    { permission_mode: "bypass" }, { created_at: "2026-12-29T12:00:00Z" }, { workspace_path: "/other" },
  ]) {
    let changed = false
    const app = await start({ [sessionUrl]: () => detail(changed ? updates : {}) })
    await show(app)
    await app.waitFor(withdraw)
    await app.press(withdraw)
    changed = true
    await app.press(confirm)
    await app.waitFor("text:此回复或当前服务版本无法提供经验列表。")
    expect(writes(app)).toEqual([])
  }
})

test("lesson actions cannot survive loss of owner or changed source scope", async () => {
  for (const lostOwner of [true, false]) {
    let changed = false
    const app = await start({
      [api + "bootstrap"]: () => ({ body: lostOwner && changed ? { ...bootstrap, auth: {} } : bootstrap }),
      [list]: () => ({ body: { items: [!lostOwner && changed ? { ...source, scope: "global" } : source] } }),
    })
    await show(app)
    await app.waitFor(withdraw)
    await app.press(withdraw)
    changed = true
    await app.press(confirm)
    await app.waitFor("text:此回复或当前服务版本无法提供经验列表。")
    expect(writes(app)).toEqual([])
  }
})

test("lesson actions stay unavailable in restricted conversations", async () => {
  for (const updates of [
    { kind: "child", parent_session_id: "other" }, { execution_compatibility: { execution_allowed: false } },
    { chat_transport: "local-jsonl" }, { root_mode_birth_token: null }, { last_run_status: "suspended" },
  ]) {
    const app = await start({ [sessionUrl]: detail(updates) })
    await app.waitFor(menu)
    await app.press(menu)
    expect(app.count(review)).toBe(0)
    expect(app.requests().some((r) => r.url === list)).toBe(false)
  }
})

test("a reordered list still applies only the selected lesson, hiding other scopes at confirmation", async () => {
  const other = { ...source, title: "另一条", id: "two", scope: "global", target: "other" }
  let reads = 0
  const app = await start({
    [list]: () => ({ body: { items: ++reads === 1 ? [source, other] : [other, source] } }),
    [write]: { body: { status: "withdrawn" } },
  })
  await show(app)
  await app.waitFor("id:lesson-withdraw-1")
  await app.press("id:lesson-withdraw-1")
  expect(app.count("text:先写测试")).toBe(0)
  expect(app.count("text:另一条")).toBe(1)
  expect(app.count("text:全局")).toBe(1)
  await app.press(confirm)
  await app.waitFor("text:已撤回这条经验。")
  expect(app.count(withdraw)).toBe(1)
  expect(app.count("id:lesson-withdraw-1")).toBe(0)
  expect(writes(app)).toEqual([{ target: other.target, action: "withdraw" }])
})

test("a new turn during source revalidation cancels the pending decision", async () => {
  let reads = 0
  const app = await start({
    [list]: () => {
      reads++
      return { body: { items: [source] } }
    },
    [sessionUrl]: () => detail(reads > 1 ? { is_running: true, activity: "running" } : {}),
    [write]: { body: { status: "withdrawn" } },
  })
  await show(app)
  await app.waitFor(withdraw)
  await app.press(withdraw)
  await app.press(confirm)
  await app.waitFor("text:此回复或当前服务版本无法提供经验列表。")
  expect(writes(app)).toEqual([])
})

test("a new tool authority alone invalidates the user's previous choice", async () => {
  let changed = false
  const app = await start({
    [sessionUrl]: () => detail(changed ? { root_tool_authority_revision: 5 } : {}),
    [write]: { body: { status: "withdrawn" } },
  })
  await show(app)
  await app.waitFor(withdraw)
  await app.press(withdraw)
  changed = true
  await app.press(confirm)
  await app.waitUntil(() => !app.count(confirm))
  expect(writes(app)).toEqual([])
  expect(app.count("text:此回复或当前服务版本无法提供经验列表。")).toBe(1)
})

test("supplemental languages keep review and consent usable in a compact dialog", async () => {
  for (const [locale, title, action] of [
    ["zh-TW", "查看這則回覆的經驗", "撤回這則經驗"],
    ["ja-JP", "この返信の教訓を確認", "教訓を取り消す"],
    ["fr-FR", "Examiner les leçons", "Retirer la leçon"],
    ["hi-IN", "सीखों की समीक्षा करें", "सीख वापस लें"],
  ]) {
    const app = await start({}, locale, 430)
    await show(app)
    await app.waitFor(withdraw)
    expect(app.count("text:" + title)).toBe(1)
    expect(app.accessibility(withdraw)?.label).toBe(action)
    await app.press(withdraw)
    await app.waitFor(confirm)
    expect(app.accessibility(confirm)?.label).toBe(action)
    await app.press("id:lesson-close")
    await app.waitUntil(() => !app.count("id:lesson-dialog"))
    expect(writes(app)).toEqual([])
  }
})

test("unverified owners and duplicate persisted reply ids never request corrections", async () => {
  const assistant = { id: "a", role: "assistant", content: "回答", created_at: now }
  for (const routes of [
    { [api + "bootstrap"]: { body: { ...bootstrap, auth: {} } } },
    { [api + "history/one"]: { body: {
      session_id: "one", is_delta: false, total_message_count: 2, history_start_index: 0,
      next_before_message_id: null, messages: [assistant, { ...assistant, hidden_from_ui: true }],
    } } },
  ]) {
    const app = await start(routes)
    await app.waitFor(menu)
    await app.press(menu)
    expect(app.count(review)).toBe(0)
    expect(app.requests().some((r) => r.url === list)).toBe(false)
  }
})
