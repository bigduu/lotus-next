import { expect, test, open, type App, type OpenOptions } from "nsh/test"
import { parseConversationHistory } from "./ConversationHistory"
import {
  emptyMessageTranscript,
  applyMessageHistory,
  prependHistory,
  readHistoryPrefix,
  applyMessageChannelEvent,
  messageTranscriptToUi,
} from "./messageProjection"
import { projectActivity, blankActivity } from "./ChatActivity"
import { pendingQuestion, pendingChildren } from "./SessionActions"
import { checkedPreview } from "./MessageOperations"
const target = { base: "http://127.0.0.1:19321", session: "one" }
const api = target.base + "/api/v1/",
  path = api + "sessions/one",
  history = api + "history/one",
  pending = api + "respond/one/pending"
const created_at = "2026-12-18T21:00:00Z"
const user = { id: "u", role: "user", created_at, content: "请回答" }
const assistant = { id: "a", role: "assistant", created_at, content: "示例" }
const call = { id: "c", function: { name: "read", arguments: '{"path":"package.json"}' } }
const result = { role: "tool", id: "r", tool_call_id: "c", content: "tool output", tool_success: true }
const hidden = "never-render"
const ref = "1." + "a".repeat(43)
function page(messages: unknown[] = [user, assistant]) {
  return {
    session_id: "one",
    messages,
    total_message_count: messages.length,
    is_delta: false,
    history_start_index: 0,
    next_before_message_id: null,
    truncated: false,
  }
}
const root = {
  id: "one",
  title: "测试",
  kind: "root",
  is_running: false,
  has_pending_question: false,
  activity: "terminal",
  thinking_mode: "standard",
  root_orchestration_only: false,
  execution_compatibility: { execution_allowed: true },
  root_mode_birth_token: "original",
}
const permission = {
  has_pending_question: true,
  interaction_kind: "permission",
  tool_call_id: "call",
  question: "Approve?",
  options: [],
  allow_custom: false,
  permission_request: {
    request_id: "call",
    session_id: "one",
    request_generation: "g",
    policy_revision: 7,
    tool_name: "read",
    permission_type: "read",
    operation_summary: "读取文本",
    resource: "a.txt",
    allowed_decisions: ["allow_once", "deny_once", "allow_session"],
    suggested_matchers: [{ kind: "exact_resource", id: "exact_resource" }],
  },
}
const preview = {
  session_id: "one",
  target_message_id: "u",
  preview_token: "a".repeat(64),
  messages_removed: 1,
  later_messages: [{ role: "assistant", message_id: "a", excerpt: "旧回答" }],
  files: [{ action: "restore_modified", path: "test.txt" }],
}
type Network = Exclude<NonNullable<OpenOptions["network"]>, string>
function run(routes: Network = {}, session = {}, delta?: string | string[]) {
  return open("./ConversationFixture.tsx", {
    host: Array.isArray(delta) ? { params: { parts: JSON.stringify(delta) } } : delta ? { params: { delta } } : undefined,
    width: 880,
    height: 830,
    platform: "macos",
    network: {
      [path]: { headers: { etag: '"8"' }, body: { session: { ...root, ...session } } },
      [api + "bootstrap"]: { body: { server: { version: "2026.12.14" } } },
      [api + "subagents/snapshot"]: { body: { schema_version: 1, approvals: [] } },
      [path + "/loop"]: { body: { session_id: "one", loop: null } },
      [path + "/guidance"]: { body: { messages: [] } },
      [history]: { body: page() },
      ...routes,
    },
  })
}
function fails(callback: () => unknown) {
  let failed = false
  try {
    callback()
  } catch {
    failed = true
  }
  expect(failed).toBe(true)
}

test("project only visible, linked evidence and same-session images", () => {
  const image = (url: string) => ({ type: "image_url", image_url: { url } })
  const data = parseConversationHistory(
    target,
    page([
      { ...user, role: "system", content: hidden },
      { ...assistant, metadata: { hidden_from_ui: true }, content: hidden },
      {
        ...user,
        content_parts: [
          image("https://example.invalid/" + hidden),
          image("bamboo-attachment://two/token"),
          image("bamboo-attachment://one/image"),
          image("bamboo-attachment://one/../token"),
        ],
      },
      {
        ...assistant,
        tool_calls: [call, { ...call, id: "private", function: { name: "browser", arguments: hidden } }],
      },
      result,
      { ...result, tool_call_id: "private", content: hidden },
      { ...result, tool_call_id: "missing", content: hidden },
    ]),
  )
  expect(data.messages.length).toBe(2)
  expect(data.messages[0].images).toEqual([path + "/attachments/image"])
  expect(data.messages[1].tools?.[0].result).toBe("tool output")
  expect(data.messages[1].tools?.[1].hidden).toBe(true)
  expect(JSON.stringify(data).includes(hidden)).toBe(false)
  fails(() => parseConversationHistory(target, { ...page(), session_id: "other" }))
})
test("preserve expanded windows, merged live evidence and reject stale cursors", () => {
  const older = parseConversationHistory(target, page([user]))
  const newer = parseConversationHistory(target, {
    ...page([{ ...assistant, reasoning: "thinking" }]),
    history_start_index: 1,
    total_message_count: 2,
    next_before_message_id: "a",
  })
  const state = applyMessageHistory(emptyMessageTranscript(), newer, 0)
  const combined = prependHistory(state, older, "a")
  expect(combined.window?.before).toBe(null)
  const tail = applyMessageHistory(combined, newer, 0)
  const live = applyMessageChannelEvent(tail, {
    type: "snapshot",
    version: 1,
    history_committed: false,
    messages: [{ ...assistant, content: "示例答案" }],
  })
  expect(messageTranscriptToUi(live).map((m) => m.content)).toEqual(["请回答", "示例答案"])
  expect(messageTranscriptToUi(live)[1].reasoning).toBe("thinking")
  fails(() => prependHistory(combined, older, "a"))
  fails(() => prependHistory(state, older, "no"))
})
function previousPage(index: number, before: string | null = index ? "p" + index : null) {
  return parseConversationHistory(target, {
    ...page([{ ...user, id: "u" + index }]), history_start_index: index,
    total_message_count: 6, next_before_message_id: before,
  })
}

test("a search prefix stops reading immediately and preserves live content at publication", async () => {
  const newest = previousPage(5)
  const requested: string[] = []
  const prefix = await readHistoryPrefix(newest.window!, async cursor => {
    requested.push(cursor)
    return previousPage(5 - requested.length)
  }, edge => !edge.ids.includes("u3"))
  expect(requested).toEqual(["p5", "p4"])
  expect(prefix.window).toEqual({ start: 3, before: "p3", ids: ["u3", "u4"] })
  const current = applyMessageChannelEvent(applyMessageHistory(emptyMessageTranscript(), newest, 0), {
    type: "snapshot", version: 1, history_committed: false, messages: [assistant],
  })
  const full = prependHistory(current, prefix, "p5")
  expect(messageTranscriptToUi(full).map(m => m.id)).toEqual(["u3", "u4", "u5", "a"])
  fails(() => prependHistory(full, prefix, "p5"))
})

for (const defect of ["gap", "cycle", "missing"]) {
  test("a search prefix rejects invalid history before reading another page · " + defect, async () => {
    const requested: string[] = []
    const prefix = await readHistoryPrefix(previousPage(5).window!, async cursor => {
      requested.push(cursor)
      if (cursor === "p5") return previousPage(4)
      if (defect === "cycle") return previousPage(3, "p5")
      if (defect === "gap") return previousPage(2)
      return { messages: [], truncated: false }
    }, () => true).catch(() => null)
    expect(prefix).toBe(null)
    expect(requested).toEqual(["p5", "p4"])
  })
}

test("stream tools require a linked start, deny private payloads and drop stale runs", () => {
  let state = blankActivity()
  function receive(event: Record<string, unknown>) {
    state = projectActivity("one", state, { ch: "agent.one", seq: 1, event })
  }
  receive({ type: "execution_started", session_id: "one", run_id: "current" })
  receive({ type: "reasoning_token", content: hidden, run_id: "old" })
  receive({ type: "tool_start", tool_call_id: "abc", tool_name: "read", arguments: { path: "file" } })
  receive({ type: "tool_complete", tool_call_id: "abc", result: { success: true, result: "Bearer " + hidden } })
  receive({ type: "tool_complete", tool_call_id: "other", result: { success: true, result: hidden } })
  expect(state.tools.length).toBe(1)
  expect(state.tools[0].hidden).toBe(true)
  expect(JSON.stringify(state).includes(hidden)).toBe(false)
  expect(projectActivity("one", state, { ch: "agent.one", seq: 2, control: { type: "gap" } }).tools).toEqual([])
})
test("reasoning is loaded only on disclosure and Markdown cannot fetch arbitrary images", async () => {
  const app = await run({
    [history]: {
      body: {
        ...page([
          user,
          { ...assistant, tool_calls: [call], content: "![preview](https://example.invalid/image.jpg)" },
          result,
        ]),
        reasoning_refs: { 1: ref },
      },
    },
    [path + "/history/reasoning/" + ref]: { body: { reference: ref, reasoning: "思考示例" } },
  })
  await app.waitFor("id:reasoning-a")
  expect(app.requests().some((r) => r.url.includes("reasoning/"))).toBe(false)
  await app.press("id:reasoning-a")
  await app.waitFor("text:思考示例")
  await app.press("id:tool-c")
  await app.waitFor("text:tool output")
  expect(app.requests().every((r) => r.url.startsWith(target.base + "/"))).toBe(true)
})
test("clarifications post only the expected question identifier and user selection", async () => {
  const q = {
    has_pending_question: true,
    interaction_kind: "clarification",
    question: "选择颜色",
    options: ["蓝色"],
    allow_custom: true,
    tool_call_id: "ask",
  }
  const app = await run(
    {
      [pending]: { body: q },
      ["POST " + api + "respond/one"]: { body: { success: true, auto_resume_status: "started" } },
    },
    { has_pending_question: true },
  )
  await app.waitFor("id:answer-0")
  await app.press("id:answer-0")
  await app.waitFor("text:refresh 1")
  const writes = app.requests().filter((r) => r.method === "POST")
  expect(writes.length).toBe(1)
  expect(JSON.parse(writes[0].body!)).toEqual({ response: "蓝色", expected_tool_call_id: "ask" })
})
for (const stale of [false, true])
  test("permission preflight and explicit exact-resource confirmation, stale=" + stale, async () => {
    let reads = 0
    const decision = {
      request_id: "call",
      request_generation: "g",
      expected_policy_revision: 7,
      decision: "allow_session",
      matcher_id: "exact_resource",
    }
    const app = await run(
      {
        [pending]: () => ({
          body:
            stale && reads++ > 0
              ? { ...permission, permission_request: { ...permission.permission_request, policy_revision: 8 } }
              : permission,
        }),
        ["POST " + path + "/permission-decisions"]: {
          body: {
            success: true,
            replayed: false,
            receipt: { session_id: "one", decision },
            resume: { success: true, auto_resume_status: "started" },
            auto_resume_status: "started",
          },
        },
      },
      { has_pending_question: true },
    )
    await app.waitFor("id:permission-allow_session")
    await app.press("id:permission-allow_session")
    expect(app.requests().some((r) => r.method === "POST")).toBe(false)
    await app.press("id:confirm")
    await app.waitFor("text:refresh 1")
    const writes = app.requests().filter((r) => r.method === "POST")
    expect(writes.length).toBe(stale ? 0 : 1)
    if (!stale) expect(JSON.parse(writes[0].body!)).toEqual(decision)
  })
test("permissions never downgrade to clarifications, nor expose credential prompts", () => {
  fails(() => pendingQuestion("two", permission))
  fails(() => pendingQuestion("one", { ...permission, interaction_kind: "clarification" }))
  const out = pendingQuestion("one", {
    ...permission,
    permission_request: { ...permission.permission_request, resource: "api_key=" + hidden },
  })
  expect(out?.permission?.choices).toEqual(["deny_once"])
  expect(JSON.stringify(out).includes(hidden)).toBe(false)
})
test("running guidance posts one UUID and withdraws only that queued message", async () => {
  let entries: any[] = []
  const app = await run(
    {
      [path + "/guidance"]: () => ({ body: { messages: entries } }),
      ["POST " + path + "/guidance"]: (r) => {
        const item = JSON.parse(r.body!)
        entries = [item]
        return { body: { id: item.id, activation_pending: false } }
      },
      ["DELETE " + path + "/guidance/*"]: () => {
        entries = []
        return { status: 204 }
      },
    },
    { is_running: true },
  )
  await app.waitFor("id:guide-text")
  await app.type("id:guide-text", "说明")
  await app.press("id:guide-send")
  await app.waitFor("text:refresh 1")
  expect(entries.length).toBe(1)
  expect(entries[0].mode).toBe("after_round")
  expect(app.count("text:说明")).toBe(1)
  const id = entries[0].id, action = "id:withdraw-" + id
  await app.waitUntil(() => app.shows(action) && app.enabled(action))
  await app.press(action)
  await app.waitFor("text:refresh 2")
  expect(app.shows(action)).toBe(false)
  expect(
    app
      .requests()
      .filter((r) => r.method === "DELETE")
      .map((r) => r.url),
  ).toEqual([path + "/guidance/" + id])
})
test("loop start requires explicit confirmation and fresh status", async () => {
  const app = await run({
    ["POST " + path + "/loop"]: {
      body: { session_id: "one", loop: { state: "scheduled", next_fire_at: null, last_run_status: null } },
    },
  })
  await app.waitFor("id:loop-edit")
  await app.press("id:loop-edit")
  await app.type("id:loop-text", "每日检查")
  expect(app.requests().some((r) => r.method === "POST")).toBe(false)
  await app.press("id:confirm")
  await app.waitFor("text:refresh 1")
  const writes = app.requests().filter((r) => r.method === "POST")
  expect(writes.length).toBe(1)
  expect(JSON.parse(writes[0].body!)).toEqual({ action: "start", prompt: "每日检查", interval_seconds: 300 })
})
for (const cancel of [true, false])
  test("checkpoint is previewed, bound to its token and never falls back to restore, cancel=" + cancel, async () => {
    const app = await run({
      ["POST " + path + "/checkpoint/preview"]: { body: preview },
      ["POST " + path + "/checkpoint/confirm"]: { body: { ...preview, success: true, restore_files: true } },
    })
    await app.waitFor("id:message-actions-u")
    await app.press("id:message-actions-u")
    await app.press("id:message-menu-u-restore")
    await app.waitFor("id:modal")
    expect(app.texts().join().includes("test.txt")).toBe(true)
    await app.press(cancel ? "id:cancel" : "id:confirm")
    if (!cancel) await app.waitFor("text:refresh 1")
    const writes = app.requests().filter((r) => r.method === "POST")
    expect(writes.length).toBe(cancel ? 1 : 2)
    if (!cancel)
      expect(JSON.parse(writes[1].body!)).toEqual({ target_message_id: "u", preview_token: preview.preview_token })
  })
test("a mismatched checkpoint or unknown file action is never applicable", () => {
  fails(() => checkedPreview(target, "u", { ...preview, session_id: "other" }))
  fails(() => checkedPreview(target, "u", { ...preview, files: [{ path: "x", action: "delete" }] }))
})
test("regeneration forks from the question, resumes only its destination and retains the source", async () => {
  const app = await run({
    ["POST " + path + "/fork"]: { body: { session: { id: "branch" } } },
    [api + "sessions/branch"]: { body: { session: { ...root, id: "branch", permission_mode: "default" } } },
    ["POST " + api + "chat"]: { body: { session_id: "branch", status: "started", run_id: "new" } },
  })
  await app.waitFor("id:message-actions-a")
  await app.press("id:message-actions-a")
  await app.press("id:message-menu-a-regenerate")
  await app.press("id:confirm")
  await app.waitFor("text:selected branch")
  const writes = app.requests().filter((r) => r.method === "POST")
  expect(writes.length).toBe(2)
  expect(JSON.parse(writes[0].body!)).toEqual({ up_to_message_id: "u" })
  expect(JSON.parse(writes[1].body!)).toEqual({ action: "resume", session_id: "branch", execution: {} })
})
test("goal command stages an explicit confirmation, preserves casing and clears the matching draft after acknowledgement", async () => {
  const app = await run({
    ["POST " + api + "chat"]: {
      body: { session_id: "one", status: "started", goal_command: { action: "set_prompt", should_execute: false } },
    },
  })
  await app.waitFor("id:goal-edit")
  await app.type("id:guide-text", "/goal Audit README")
  await app.press("id:submit-command")
  await app.waitFor("id:confirm")
  expect(app.requests().some((r) => r.method === "POST")).toBe(false)
  await app.press("id:confirm")
  await app.waitFor("text:refresh 1")
  const writes = app.requests().filter((r) => r.method === "POST")
  expect(writes.length).toBe(1)
  const data = JSON.parse(writes[0].body!)
  expect(data.message).toBe("/goal Audit README")
  expect(data.message_id).toBe(new Headers(writes[0].headers).get("idempotency-key"))
})
test("loop command stages fixed interval in the same loop form", async () => {
  const app = await run({
    ["POST " + path + "/loop"]: {
      body: { session_id: "one", loop: { state: "scheduled", next_fire_at: null, last_run_status: null } },
    },
  })
  await app.waitFor("id:loop-edit")
  await app.type("id:guide-text", "/loop 90s Check status")
  await app.press("id:submit-command")
  await app.waitFor("id:confirm")
  await app.press("id:confirm")
  await app.waitFor("text:refresh 1")
  const writes = app.requests().filter((r) => r.method === "POST")
  expect(writes.length).toBe(1)
  expect(JSON.parse(writes[0].body!)).toEqual({ action: "start", interval_seconds: 90, prompt: "Check status" })
})
test("goal configuration carries the visible revision, requires readback and never runs a turn", async () => {
  let gold: unknown = undefined
  const app = await run({
    [history]: () => ({ body: { ...page(), gold_config: gold } }),
    ["PATCH " + path]: (req) => {
      gold = JSON.parse(req.body!).gold_config
      return { body: { session: root } }
    },
  })
  await app.waitFor("id:goal-edit")
  await app.press("id:goal-edit")
  await app.type("id:goal-text", "核对所有变更")
  expect(app.requests().some((r) => r.method === "PATCH")).toBe(false)
  await app.press("id:confirm")
  await app.waitFor("text:refresh 1")
  const writes = app.requests().filter((r) => r.method !== "GET")
  expect(writes.length).toBe(1)
  expect(new Headers(writes[0].headers).get("if-match")).toBe('"8"')
  expect(app.requests().filter((r) => r.url === history).length).toBe(3)
})
test("editing an automatic goal preserves its per-round evaluation setting", async () => {
  let gold = { enabled: true, goal: "原始目标", auto_continue_enabled: true, post_round_evaluation_enabled: true }
  const app = await run({
    [history]: () => ({ body: { ...page(), gold_config: gold } }),
    ["PATCH " + path]: (req) => {
      gold = JSON.parse(req.body!).gold_config
      return { body: { session: root } }
    },
  })
  await app.waitFor("text:目标 · 已启用")
  await app.press("id:goal-edit")
  await app.type("id:goal-text", "核对每轮结果")
  await app.press("id:confirm")
  await app.waitFor("text:refresh 1")
  expect(gold.goal.includes("核对每轮结果")).toBe(true)
  expect(gold.post_round_evaluation_enabled).toBe(true)
})
test("first turn edits create a default-permission draft without a chat submission", async () => {
  const app = await run({ ["POST " + api + "sessions"]: { body: { session: { id: "new-draft" } } } })
  await app.waitFor("id:message-actions-u")
  await app.press("id:message-actions-u")
  await app.press("id:message-menu-u-edit")
  await app.press("id:confirm")
  await app.waitFor("text:selected new-draft")
  const writes = app.requests().filter((r) => r.method !== "GET")
  expect(writes.length).toBe(1)
  expect(JSON.parse(writes[0].body!).permission_mode).toBe("default")
  expect(app.texts().includes("请回答")).toBe(true)
})
test("scoped pagination issues one cursor query and prepends earlier messages", async () => {
  const older = history + "?limit=100&before_message_id=1.witness"
  const app = await run({
    [history]: {
      body: {
        ...page([assistant]),
        history_start_index: 1,
        total_message_count: 2,
        next_before_message_id: "1.witness",
      },
    },
    [older]: { body: page([user]) },
  })
  await app.waitFor("id:load-earlier")
  await app.press("id:load-earlier")
  await app.waitFor("id:user-u")
  expect(app.count("id:load-earlier")).toBe(0)
  expect(app.requests().filter((r) => r.url === older).length).toBe(1)
})
const area = "id:transcript",
  latest = "id:transcript-latest"
const historyRows = Array.from({ length: 24 }, (_, i) => ({ ...assistant, id: "h" + i }))
function endVisible(app: App, selector: string) {
  const viewport = app.layout(area),
    row = app.layout(selector)
  return !!(viewport && row && row.y + row.height >= viewport.y && row.y + row.height <= viewport.y + viewport.height + 1)
}
async function readEarlier(app: App) {
  await app.scroll(area, -620)
  await app.waitFor(latest)
  const row = historyRows.map((r) => "id:assistant-" + r.id).find((id) => endVisible(app, id))!
  const y = app.layout(row)!.y
  return () => Math.abs(app.layout(row)!.y - y) < 2
}
test("tool expansion and viewport resize preserve the bottom or the reader's chosen row", async () => {
  const app = await run({
    [history]: { body: page([...historyRows, { ...assistant, tool_calls: [call] }, result, { ...user, id: "last" }]) },
  })
  const atEnd = () => endVisible(app, "id:user-last")
  await app.waitUntil(atEnd)
  await app.press("id:tool-c")
  await app.waitFor("text:tool output")
  await app.waitUntil(atEnd)
  const samePosition = await readEarlier(app)
  await app.setViewport(856, 850)
  await app.wait(180)
  expect(samePosition()).toBe(true)
  expect(atEnd()).toBe(false)
  await app.press(latest)
  await app.waitUntil(atEnd)
}, 20000)
test("a streaming Markdown reply follows the end, holds the reading position, then follows again", async () => {
  const app = await run({ [history]: { body: page(historyRows) } })
  const atEnd = () => endVisible(app, "id:assistant-live")
  await app.waitFor("id:assistant-h23")
  await app.press("id:next-delta")
  await app.waitFor("text:已完成 1")
  await app.waitUntil(atEnd)
  const samePosition = await readEarlier(app)
  await app.press("id:next-delta")
  await app.waitFor("text:已完成 2")
  expect(samePosition()).toBe(true)
  expect(atEnd()).toBe(false)
  await app.press(latest)
  await app.waitUntil(atEnd)
  await app.press("id:next-delta")
  await app.waitFor("text:已完成 3")
  await app.waitUntil(atEnd)
  expect(app.count(latest)).toBe(0)
}, 20000)
const longReply = Array.from({ length: 12 }, (_, i) =>
  "第 " + (i + 1) + " 段\n\n~~~ts\nconst n = " + (i + 1) + "\n~~~\n\n已完成 " + (i + 1) + "\n\n",
).join("")
test("typing and a paused reader survive a growing linked table and its saved reply", async () => {
  const parts = [
    "[进度](https://example.test/summary)\n\n~~~text\nsummary\n~~~\n\n|项目|说明|\n|---|---|\n" +
      Array.from({ length: 80 }, (_, i) => "|项目 " + i + "|复核输入与输出|\n").join(""),
    "|新增|",
    "已验证|\n\n检查结束。",
  ]
  let committed = false
  const saved = { ...assistant, id: "live", content: parts.join("") }
  const app = await run({ [history]: () => ({ body: page(committed ? [...historyRows, saved] : historyRows) }) }, {}, parts)
  const reply = "id:assistant-live", field = "id:guide-text"
  await app.waitFor("id:assistant-h23")
  await app.keyboard.press("mod+j")
  await app.waitFor("text:项目 79")
  await app.waitUntil(() => endVisible(app, reply))
  await app.scroll(area, -320)
  await app.waitFor(latest)
  await app.type(field, "草稿a")
  const offset = () => app.layout(reply)!.y - app.layout(area)!.y
  const y = offset()
  expect(y < 0).toBe(true)
  await app.keyboard.press("mod+j")
  await app.waitFor("text:新增")
  await app.keyboard.press("backspace")
  expect(app.value(field)).toBe("草稿")
  await app.keyboard.press("mod+j")
  await app.waitFor("text:检查结束。")
  await app.waitFor("text:已验证")
  expect(Math.abs(offset() - y) < 2).toBe(true)
  committed = true
  await app.keyboard.press("mod+k")
  await app.waitFor("text:refresh 1")
  await app.waitUntil(() => Math.abs(offset() - y) < 2)
  await app.waitFor("text:已验证")
  expect(app.count("text:项目 79")).toBe(1)
  expect(app.texts().join(" ").includes("summary")).toBe(true)
  expect(app.texts().join(" ").includes("进度")).toBe(true)
  expect(app.shows(latest)).toBe(true)
  expect(app.value(field)).toBe("草稿")
  await app.keyboard.press("backspace")
  expect(app.value(field)).toBe("草")
  expect(app.requests().some(r => r.method !== "GET")).toBe(false)
  expect(app.openedUrls()).toEqual([])
}, 30000)

test("a reader inside a streaming reply returns to the same offset after history commits", async () => {
  let committed = false
  const saved = { ...assistant, id: "live", content: longReply }
  const app = await run({ [history]: () => ({ body: page(committed ? [...historyRows, saved] : historyRows) }) })
  const reply = "id:assistant-live"
  await app.waitFor("id:assistant-h23")
  await app.press("id:long-delta")
  await app.waitFor("text:已完成 12")
  await app.waitUntil(() => endVisible(app, reply))
  await app.scroll(area, -330)
  await app.waitFor(latest)
  const y = app.layout(reply)!.y
  expect(y < app.layout(area)!.y).toBe(true)
  await app.press("id:leave")
  committed = true
  await app.press("id:committed")
  await app.waitFor("text:已完成 12")
  await app.waitUntil(() => Math.abs(app.layout(reply)!.y - y) < 2)
  await app.wait(160)
  expect(app.shows(latest)).toBe(true)
  expect(Math.abs(app.layout(reply)!.y - y) < 2).toBe(true)
}, 20000)
test("a live reading position stays inside the committed reply after widening the window", async () => {
  let committed = false
  const content = "The words in this reply wrap across a narrow window. ".repeat(110) + "\n\n已完成长段"
  const saved = { ...assistant, id: "live", content, created_at: "2026-12-18T21:00:01Z" }
  // Later messages keep an overshoot from being clamped back into this reply.
  const later = Array.from({ length: 44 }, (_, i) => ({ ...assistant, id: "later" + i }))
  const app = await run({
    [history]: () => ({ body: page(committed ? [...historyRows, saved, ...later] : historyRows) }),
  }, {}, content)
  const reply = "id:assistant-live"
  await app.waitFor("id:assistant-h23")
  await app.setViewport(420, 830)
  await app.press("id:next-delta")
  await app.waitFor("text:已完成长段")
  await app.waitUntil(() => endVisible(app, reply))
  await app.scroll(area, -300)
  await app.waitFor(latest)
  const before = app.layout(reply)!
  const offset = app.layout(area)!.y - before.y
  expect(offset > 0 && offset < before.height).toBe(true)
  await app.press("id:leave")
  await app.setViewport(1100, 830)
  committed = true
  await app.press("id:committed")
  await app.waitUntil(() => !!app.layout("id:assistant-later43") && !!app.layout(reply))
  await app.wait(240)
  const restored = app.layout(reply)!, top = app.layout(area)!.y
  expect(restored.height < offset).toBe(true)
  expect(restored.y + restored.height - top).toBeGreaterThan(20)
  expect(restored.y < top && app.shows(latest)).toBe(true)
  // The measured row also includes its action menu, just below the text.
  expect(Math.abs((top - restored.y) / restored.height - offset / before.height) < 0.05).toBe(true)
}, 20000)
for (const [source, change] of [
  ["live", "changed"], ["live", "removed"], ["live", "added"],
  ["saved", "changed"], ["saved", "older"], ["saved", "same"],
]) {
  test("a transcript reading mark checks both lifetime fields · " + source + " " + change, async () => {
    let returned = false
    const before = change === "added" ? undefined : created_at
    const after = change === "removed" ? undefined : change === "same" ? before : "2026-12-19T21:00:00Z"
    const reply = { ...assistant, id: "live", content: longReply }
    const messages = source === "live" ? [...historyRows, reply] : historyRows
    const refreshed = page([...messages, { ...user, id: "newest" }])
    const otherPage = { ...refreshed, history_start_index: 50, next_before_message_id: "earlier",
      total_message_count: 50 + refreshed.messages.length, truncated: true }
    const app = await run({
      [path]: () => ({ body: { session: { ...root, created_at: returned ? after : before } } }),
      [history]: () => ({ body: !returned ? page(historyRows) : change === "older" ? otherPage : refreshed }),
      [history + "?limit=100&before_message_id=earlier"]: { status: 409 },
    })
    await app.waitUntil(() => endVisible(app, "id:assistant-h23"))
    if (source === "live") {
      await app.press("id:long-delta")
      await app.waitFor("text:已完成 12")
      await app.waitUntil(() => endVisible(app, "id:assistant-live"))
      await app.scroll(area, -330)
      await app.waitFor(latest)
      expect(app.layout("id:assistant-live")!.y < app.layout(area)!.y).toBe(true)
    }
    const held = source === "saved" ? await readEarlier(app) : undefined
    await app.press("id:leave")
    returned = true
    await app.press("id:committed")
    await app.waitUntil(() => !!app.layout("id:user-newest"))
    await app.wait(240)
    expect(app.requests().filter(r => r.url === path).length).toBe(2)
    expect(app.requests().filter(r => r.url.includes("before_message_id=")).length).toBe(0)
    expect(app.shows(latest)).toBe(change === "same")
    expect(endVisible(app, "id:user-newest")).toBe(change !== "same")
    if (change === "same") expect(held?.()).toBe(true)
  }, 20000)
}
test("a mounted transcript drops a reading mark when only the creation time changes", async () => {
  const app = await run({ [history]: { body: page(historyRows) } }, { created_at })
  const last = "id:assistant-h23"
  await app.waitUntil(() => endVisible(app, last))
  await readEarlier(app)
  await app.press("id:replace-actor")
  await app.wait(180)
  expect(app.count(latest)).toBe(0)
  expect(endVisible(app, last)).toBe(true)
})
test("a switched conversation cannot confirm an old checkpoint", async () => {
  const app = await run({ ["POST " + path + "/checkpoint/preview"]: { body: preview } })
  await app.waitFor("id:message-actions-u")
  await app.press("id:message-actions-u")
  await app.press("id:message-menu-u-restore")
  await app.waitFor("id:confirm")
  await app.press("id:cancel")
  await app.press("id:leave")
  expect(app.count("id:confirm")).toBe(0)
  expect(app.requests().filter((r) => r.method === "POST").length).toBe(1)
})
for (const interrupted of [true, false])
  test(
    "resume the exact interrupted or failed execution without appending user text, interrupted=" + interrupted,
    async () => {
      const app = await run(
        {
          ["POST " + path + "/messages/truncate"]: { body: { session_id: "one", success: true, messages_removed: 2 } },
          ["POST " + api + "chat"]: { body: { session_id: "one", status: "started", run_id: "confirmed" } },
        },
        interrupted ? { resume_interrupted: true } : { last_run_status: "error" },
      )
      await app.waitFor("id:goal-edit")
      await app.press(interrupted ? "id:interrupted" : "id:fail")
      await app.press("id:resume-turn")
      expect(app.requests().some((r) => r.method === "POST")).toBe(false)
      await app.press("id:confirm")
      await app.waitFor("text:refresh 1")
      const writes = app.requests().filter((r) => r.method === "POST")
      expect(writes.length).toBe(interrupted ? 1 : 2)
      if (!interrupted) expect(JSON.parse(writes[0].body!)).toEqual({ mode: "error_retry" })
      expect(JSON.parse(writes[writes.length - 1].body!)).toEqual({
        action: "resume",
        session_id: "one",
        execution: interrupted ? { resume_interrupted: true } : {},
      })
    },
  )
test("failed queue activation retains the image and retry ID even if the queue contains the request", async () => {
  let first = true
  let entries: unknown[] = []
  const app = await run(
    {
      [path + "/guidance"]: () => ({ body: { messages: entries } }),
      ["POST " + path + "/guidance"]: (req) => {
        const item = JSON.parse(req.body!)
        entries = [{ ...item, images: [] }]
        if (first) {
          first = false
          return { status: 503, body: { activation_retry_required: true, id: item.id } }
        }
        return { body: { activation_pending: false, id: item.id } }
      },
    },
    { is_running: true },
  )
  await app.waitFor("id:guide-send")
  await app.press("id:attach")
  await app.press("id:guide-send")
  await app.waitFor("text:refresh 1")
  expect(app.texts().includes("images 1")).toBe(true)
  await app.press("id:guide-send")
  await app.waitFor("text:refresh 2")
  expect(app.texts().includes("images 0")).toBe(true)
  const writes = app.requests().filter((r) => r.method === "POST")
  expect(writes.length).toBe(2)
  expect(writes[0].body).toBe(writes[1].body)
  expect(JSON.parse(writes[0].body!).images.length).toBe(1)
})
test("queue cancellation remains available when history already contains the bubble", async () => {
  let queued = true
  const app = await run({
    [path + "/guidance"]: () => ({
      body: { messages: queued ? [{ id: "u", text: user.content, mode: "after_round" }] : [] },
    }),
    ["DELETE " + path + "/guidance/u"]: () => {
      queued = false
      return { status: 204 }
    },
  })
  await app.waitFor("id:withdraw-u")
  expect(app.count("text:" + user.content)).toBe(1)
  await app.press("id:withdraw-u")
  await app.waitFor("text:refresh 1")
  expect(app.count("id:withdraw-u")).toBe(0)
  expect(app.count("text:" + user.content)).toBe(1)
})
test("references are bound to absolute occurrences and legacy duplicate rows remain visible", () => {
  const pageData = parseConversationHistory(target, {
    ...page([assistant, assistant, { ...assistant, id: "" }]),
    reasoning_refs: { 0: ref, 1: ref },
  })
  expect(pageData.messages.length).toBe(3)
  expect(pageData.messages.filter((m) => m.reasoningRef).length).toBe(1)
  expect(pageData.messages[1].reasoningRef).toBe(ref)
})

const childRow = {
  parent_session_id: "one",
  child_session_id: "child",
  request_id: "request",
  child_attempt: 2,
  version: 1723523446572134,
  tool_name: "Write",
  permission: "edit",
  resource: "result.txt",
  state: "pending",
}
const childSnapshot = api + "subagents/snapshot"
const childId = JSON.stringify(["one", "child", 2, "request"])
const snapshot = (...approvals: unknown[]) => ({ body: { schema_version: 1, approvals } })
function waitForChildAction(app: App, id: string) {
  return app.waitUntil(() => app.shows(id) && app.enabled(id))
}
async function openChildConfirmation(app: App, id: string) {
  await app.press(id)
  await waitForChildAction(app, "id:confirm")
  expect(app.requests().some((r) => r.method === "POST")).toBe(false)
}
test("child approvals require unique pending authority and complete identity", () => {
  const rows = [
    childRow,
    { ...childRow, parent_session_id: "other" },
    { ...childRow, state: "decision_recorded" },
    { ...childRow, state: "delivered" },
  ]
  expect(pendingChildren("one", snapshot(...rows).body).length).toBe(1)
  for (const invalid of [
    { version: 0 },
    { child_attempt: -1 },
    { child_attempt: 2 ** 32 },
    { version: 2 ** 54 },
    { request_id: null },
    { approved: true },
  ])
    fails(() => pendingChildren("one", snapshot({ ...childRow, ...invalid }).body))
  fails(() => pendingChildren("one", snapshot(childRow, childRow).body))
  fails(() => pendingChildren("one", { schema_version: 1, children: [childRow] }))
})
for (const approved of [false, true])
  test("child approval restored on mount and posted with exact durable identity, approved=" + approved, async () => {
    const app = await run({
      [childSnapshot]: snapshot(childRow),
      ["POST " + api + "child-approval/child"]: { body: { delivered: true } },
    })
    const id = "id:" + (approved ? "approve-" : "decline-") + childId
    await waitForChildAction(app, id)
    await openChildConfirmation(app, id)
    await app.press("id:confirm")
    await app.waitFor("text:refresh 1")
    const writes = app.requests().filter((r) => r.method === "POST")
    expect(writes.length).toBe(1)
    expect(JSON.parse(writes[0].body!)).toEqual({
      parent_session_id: "one",
      child_attempt: 2,
      request_id: "request",
      expected_version: childRow.version,
      approved,
    })
    expect(app.count(id)).toBe(0)
  })
for (const change of [
  { state: "decision_recorded" },
  { child_attempt: 3 },
  { version: 42 },
  { tool_name: "Other" },
  { resource: "different" },
  { permission: "execute" },
  { parent_session_id: "other" },
  { child_session_id: "two" },
  { request_id: "replacement" },
])
  test("child approval blocks stale " + Object.keys(change)[0], async () => {
    let edited = false
    const app = await run({ [childSnapshot]: () => snapshot(edited ? { ...childRow, ...change } : childRow) })
    const id = "id:approve-" + childId
    await waitForChildAction(app, id)
    await openChildConfirmation(app, id)
    edited = true
    await app.press("id:confirm")
    await app.waitFor("text:refresh 1")
    expect(app.requests().some((r) => r.method === "POST")).toBe(false)
  })
test("child stream requests only invalidate the snapshot and changes dismiss resolved decisions", async () => {
  let rows: unknown[] = []
  const app = await run({ [childSnapshot]: () => snapshot(...rows) })
  await app.waitFor("id:user-u")
  rows = [childRow]
  await app.press("id:child-request")
  const id = "id:approve-" + childId
  await app.waitFor(id)
  expect(app.texts().join(" ").includes("untrusted")).toBe(false)
  await app.press("id:child-change")
  await app.press(id)
  await app.waitFor("id:confirm")
  rows = [{ ...childRow, state: "delivered" }]
  await app.waitUntil(() => !app.shows(id))
  expect(app.count("id:confirm")).toBe(0)
  expect(app.count(id)).toBe(0)
})
test("child approvals with concealed resources cannot be granted", async () => {
  const app = await run({ [childSnapshot]: snapshot({ ...childRow, resource: "api_key=" + hidden }) })
  const id = "id:approve-" + childId
  await app.waitFor(id)
  expect(app.texts().join("").includes(hidden)).toBe(false)
  expect(app.enabled(id)).toBe(false)
  expect(app.count("id:confirm")).toBe(0)
})
test("shell permission displays command, directory and exact resource, and detects resource-only changes", async () => {
  let resource = "shell:exact:git-status"
  const app = await run(
    {
      [pending]: () => ({
        body: {
          ...permission,
          tool_arguments: { cmd: "git status", workdir: "/work" },
          permission_request: { ...permission.permission_request, tool_name: "exec_command", resource },
        },
      }),
    },
    { has_pending_question: true },
  )
  await app.waitFor("id:permission-allow_session")
  expect(app.texts().includes("git status")).toBe(true)
  expect(app.texts().includes("工作目录 · /work")).toBe(true)
  expect(app.texts().includes("授权资源 · " + resource)).toBe(true)
  await app.press("id:permission-allow_session")
  expect(app.texts().filter((t) => t.includes(resource)).length).toBe(2)
  resource = "shell:other"
  await app.press("id:confirm")
  await app.waitFor("text:refresh 1")
  expect(app.requests().some((r) => r.method === "POST")).toBe(false)
})

test("a child approval cannot survive replacement of the same Root scope", async () => {
  let reads = 0
  const app = await run({
    [childSnapshot]: () => ++reads === 1 ? snapshot(childRow) : { ...snapshot(), delay: 500 },
  })
  const id = "id:approve-" + childId
  await app.waitFor(id)
  await app.press("id:child-scope")
  await app.press(id)
  await app.waitFor("id:confirm")
  await app.waitFor("text:scope replaced")
  expect(app.count("id:confirm")).toBe(0)
  expect(app.count(id)).toBe(0)
  await app.waitUntil(() => reads === 2)
  expect(app.requests().some(r => r.method === "POST")).toBe(false)
})

test("replacing a Root scope during an approval recheck blocks the previous write", async () => {
  let reads = 0
  const app = await run({
    [childSnapshot]: () => ++reads === 2 ? { ...snapshot(childRow), delay: 1600 } :
      reads === 1 ? snapshot(childRow) : snapshot(),
    ["POST " + api + "child-approval/child"]: { body: { delivered: true } },
  })
  const id = "id:approve-" + childId
  await waitForChildAction(app, id)
  await app.press("id:child-scope")
  await openChildConfirmation(app, id)
  await app.press("id:confirm")
  await app.waitFor("text:scope replaced")
  await app.waitFor("text:refresh 1")
  expect(app.count(id)).toBe(0)
  expect(app.requests().some(r => r.method === "POST")).toBe(false)
})
