import { expect, open, test, type App, type OpenOptions } from "nsh/test"
import { linkAddress } from "./LinkActions"
import { sentMessages } from "./ComposerHistory"
import { parseConversationHistory } from "./ConversationHistory"
import { bootstrap } from "./composerHarness"

const base = "http://127.0.0.1:19369",
  api = base + "/api/v1/",
  endpoint = api + "sessions/one",
  history = api + "history/one"
const created_at = "2026-04-19T12:00:00Z",
  birth = "bc".repeat(32)
const root = {
  id: "one",
  kind: "root",
  title: "界面设计",
  created_at,
  activity: "idle",
  is_running: false,
  thinking_mode: "standard",
  root_orchestration_only: false,
  root_mode_birth_token: birth,
  root_mode_transition_epoch: 0,
  permission_mode: "default",
  has_pending_question: false,
  execution_compatibility: { execution_allowed: true },
  model: "alpha",
  provider: "local",
}
const other = { ...root, id: "other-ID-234", title: "测试记录", root_mode_birth_token: "12".repeat(32) }
const answer = { id: "reply", role: "assistant", content: "结果已生成", created_at }
const user = { id: "u1", role: "user", content: "请核对", created_at }
const detail = (update = {}) => ({ headers: { etag: '"3"' }, body: { session: { ...root, ...update } } })
const page = (messages: unknown[], start = 0, cursor: string | null = null) => ({
  body: {
    session_id: "one",
    messages,
    is_delta: false,
    next_before_message_id: cursor,
    total_message_count: start + messages.length,
    history_start_index: start,
  },
})
const list = api + "sessions?kind=root&limit=60&offset=0"
type Network = Exclude<NonNullable<OpenOptions["network"]>, string>
function start(extra: Network = {}, storage: Record<string, string> = {}, width = 1180) {
  return open("./App.tsx", {
    platform: "macos",
    width,
    height: 812,
    storage: { ...storage, "lotus.backend": base, ["lotus.session." + base]: "one" },
    network: {
      [list]: { body: { sessions: [root, other], total: 2 } },
      [api + "execute/defaults"]: { body: { provider: "local", model: "alpha" } },
      [base + "/v1/bamboo/provider-catalog"]: { body: { providers: [], models: [] } },
      [endpoint]: detail(),
      [history]: page([user, answer]),
      [api + "sessions/" + other.id]: detail(other),
      [api + "history/" + other.id]: {
        body: { session_id: other.id, messages: [{ ...answer, content: "第二个会话" }] },
      },
      [api + "respond/one/pending"]: { body: { has_pending_question: false } },
      [api + "respond/" + other.id + "/pending"]: { body: { has_pending_question: false } },
      ...extra,
    },
  })
}

const command = "654321ab-1234-4abc-9d78-1234567890ab"
const observation = endpoint + "/runs/active/background-commands/" + command
const cancel = endpoint + "/background-command-wait/cancel"
const waitRow = {
  ...answer,
  content: "Moved command `" + command + "` to background monitoring.",
  metadata: {
    source: "runtime",
    runtime_kind: "background_exec_wait",
    exec_session_id: command,
    run_id: "active",
    background_exec_summary: { kind: "test", name: "单元测试" },
  },
}
const waiting = { activity: "waiting_bash", last_run_status: "suspended" }
test("the welcome and restored session respect English preferences from first load", async () => {
  const storage = { "lotus.preferences.v1": JSON.stringify({ locale: "en-US" }) }
  const welcome = await open("./App.tsx", { platform: "macos", width: 1180, height: 812, storage })
  await welcome.waitFor("text:Quick task")
  expect(welcome.shows("text:Recent sessions")).toBe(true)
  expect(welcome.texts().some((line) => /[\u3400-\u9fff]/.test(line))).toBe(false)
  const app = await start({}, storage)
  await app.waitFor("text:结果已生成")
  await app.waitFor("text:Working directory")
  expect(app.shows("text:Recent sessions")).toBe(true)
  expect(app.texts().some((line) => /实时连接中断|工作目录|快速任务/.test(line))).toBe(false)
})
test("background commands are observed only on demand, scoped to one lifetime, and stopped independently", async () => {
  const app = await start({
    [endpoint]: detail(waiting),
    [history]: page([user, waitRow]),
    [observation]: (req) => {
      expect(new Headers(req.headers).get("Bamboo-Session-Created-At")).toBe(created_at)
      return {
        body: {
          schema_version: 1,
          session_id: "one",
          run_id: "active",
          command_id: command,
          session_created_at: created_at,
          observed_at: created_at,
          invocation: { summary: { kind: "test" }, command: "cargo test", script: null },
          observation: {
            status: "running",
            last_output_at: created_at,
            finished_at: null,
            exit_code: null,
            output: "正在编译",
            output_truncated: true,
            error: null,
          },
        },
      }
    },
    ["POST " + cancel]: (req) => {
      expect(JSON.parse(req.body!)).toEqual({ exec_session_id: command })
      return { body: { status: "cancelled", exec_session_id: command } }
    },
  })
  await app.waitFor("id:stop-background-command")
  expect(app.requests().some((req) => req.url === observation)).toBe(false)
  await app.press("id:command-details-reply")
  await app.waitFor("text:正在编译")
  expect(app.shows("text:cargo test")).toBe(true)
  await app.press("id:command-close")
  await app.press("id:stop-background-command")
  await app.waitFor("text:后台命令已停止")
  expect(
    app
      .requests()
      .filter((req) => req.method === "POST")
      .map((req) => req.url),
  ).toEqual([cancel])
})
test("a replaced session cannot receive a stale command cancellation", async () => {
  let changed = false
  const app = await start({
    [endpoint]: () => detail({ ...waiting, root_mode_birth_token: changed ? "a".repeat(64) : birth }),
    [history]: page([waitRow]),
  })
  await app.waitFor("id:stop-background-command")
  changed = true
  await app.press("id:stop-background-command")
  await app.waitFor("text:后台命令状态已变化，请刷新后重试")
  expect(app.requests().some((req) => req.method === "POST")).toBe(false)
})

const migration = endpoint + "/version-migration"
const legacy = { execution_compatibility: { session_version: 1, status: "legacy_compatible", execution_allowed: true } }
const assessment = {
  session_id: "one",
  birth_token: birth,
  session_version: 1,
  current_session_version: 2,
  metadata_version: 4,
  snapshot_sha256: "d".repeat(64),
  eligible: true,
  blockers: [],
}
test("legacy migration requires confirmation and retries the frozen operation after a missing receipt", async () => {
  let previous = "",
    migrated = false
  const app = await start({
    [endpoint]: () =>
      detail(
        migrated
          ? { execution_compatibility: { session_version: 2, status: "current", execution_allowed: true } }
          : legacy,
      ),
    [migration]: { body: assessment },
    ["POST " + migration]: (req) => {
      const data = JSON.parse(req.body!)
      expect(data.expected_snapshot_sha256).toBe(assessment.snapshot_sha256)
      expect(data.expected_metadata_version).toBe(4)
      expect(data.birth_token).toBe(birth)
      if (!previous) {
        previous = req.body!
        return { status: 503 }
      }
      expect(req.body).toBe(previous)
      migrated = true
      return {
        body: {
          status: "committed",
          session_id: "one",
          source_version: 1,
          target_version: 2,
          operation_id: data.operation_id,
          birth_token: birth,
          before_sha256: assessment.snapshot_sha256,
          after_sha256: "e".repeat(64),
        },
      }
    },
  })
  await app.waitFor("id:migration-start")
  await app.press("id:migration-start")
  await app.press("id:cancel")
  expect(app.requests().some((r) => r.method === "POST")).toBe(false)
  await app.press("id:migration-start")
  await app.press("id:confirm")
  await app.waitFor("text:核实迁移结果")
  await app.press("id:migration-start")
  await app.press("id:confirm")
  await app.waitFor("text:会话已迁移到版本 2")
  await app.waitUntil(() => app.count("id:migration-start") === 0)
  expect(app.requests().filter((r) => r.method === "POST").length).toBe(2)
})
test("legacy blockers leave the history readable without exposing a migration write", async () => {
  const app = await start({
    [endpoint]: detail(legacy),
    [migration]: {
      body: { ...assessment, eligible: false, blockers: [{ code: "active", message: "请结束活动运行" }] },
    },
  })
  await app.waitFor("text:请结束活动运行")
  expect(app.shows("text:结果已生成")).toBe(true)
  expect(app.count("id:migration-start")).toBe(0)
  expect(app.requests().some((r) => r.method === "POST")).toBe(false)
})

test("history selection includes missing pages, preserves the previous draft and never sends it", async () => {
  const older = history + "?limit=100&before_message_id=reply"
  const app = await start({ [history]: page([answer], 1, "reply"), [older]: page([user]) }, {}, 430)
  await app.waitFor("text:结果已生成")
  await app.type("id:message-input", "正在编辑")
  await app.press("id:sent")
  await app.waitFor("id:history-entry-0")
  await app.press("id:history-entry-0")
  expect(app.value("id:message-input")).toBe("请核对")
  await app.press("id:sent")
  await app.press("id:history-restore")
  expect(app.value("id:message-input")).toBe("正在编辑")
  expect(app.count("id:user-u1")).toBe(0)
  expect(app.requests().some((r) => r.method === "POST")).toBe(false)
})
test("sent history omits inherited, delivered, failed and scheduled rows unless a user envelope proves origin", () => {
  const messages = [
    user,
    { ...user, id: "inherited", created_at: "2026-04-19T11:00:00Z" },
    { ...user, id: "delivered", metadata: { session_message: { kind: "notice" } } },
    { ...user, id: "failed", is_error: true },
    {
      ...user,
      id: "verified",
      metadata: {
        session_message: {
          id: "verified",
          target_session_id: "one",
          source: { type: "user" },
          kind: "user_input",
          body: { type: "content" },
        },
      },
    },
  ]
  const rows = parseConversationHistory({ base, session: "one" }, page(messages).body).messages
  expect(sentMessages(rows, created_at).map((m) => m.id)).toEqual(["verified", "u1"])
  expect(sentMessages(rows, created_at, true).map((m) => m.id)).toEqual(["verified"])
})

test("same session and birth cannot recover or overwrite text from another creation time", async () => {
  const key = "lotus.composer.recovery.v1"
  const grant = { [api + "bootstrap"]: bootstrap }
  const first = await start(grant)
  await first.waitUntil(() => first.enabled("id:permission"))
  await first.type("id:message-input", "earlier private text")
  await first.waitUntil(() => !!first.storage()[key])
  const nextTime = "2026-04-19T12:00:00.000000001Z"
  const alternate = { ...grant, [endpoint]: detail({ created_at: nextTime }) }
  const next = await start(alternate, first.storage())
  await next.waitUntil(() => next.enabled("id:permission"))
  expect(next.value("id:message-input")).toBe("")
  await next.type("id:message-input", "independent note")
  await next.waitUntil(() => (next.storage()[key] ?? "").includes("independent note"))
  expect(next.storage()[key].includes("earlier private text")).toBe(true)
  const original = await start(grant, next.storage())
  await original.waitUntil(() => original.value("id:message-input") === "earlier private text")
  const replacement = await start(alternate, next.storage())
  await replacement.waitUntil(() => replacement.value("id:message-input") === "independent note")
  for (const app of [first, next, original, replacement])
    expect(app.requests().some((r) => r.method === "POST")).toBe(false)
})

test("a missing creation time is not a wildcard for local text recovery", async () => {
  const key = "lotus.composer.recovery.v1"
  const grant = { [api + "bootstrap"]: bootstrap }
  const legacy = { ...grant, [endpoint]: detail({ created_at: undefined }) }
  const earlier = await start(legacy)
  await earlier.waitUntil(() => earlier.enabled("id:permission"))
  await earlier.type("id:message-input", "older undated draft")
  await earlier.waitUntil(() => !!earlier.storage()[key])
  const dated = await start(grant, earlier.storage())
  await dated.waitUntil(() => dated.enabled("id:permission"))
  expect(dated.value("id:message-input")).toBe("")
  await dated.type("id:message-input", "dated draft only")
  await dated.waitUntil(() => (dated.storage()[key] ?? "").includes("dated draft only"))
  const old = await start(legacy, dated.storage())
  await old.waitUntil(() => old.value("id:message-input") === "older undated draft")
  const onlyDated = JSON.parse(dated.storage()[key]).filter((row: { created?: string }) => row.created === created_at)
  expect(onlyDated.length).toBe(1)
  const unbound = await start(legacy, { [key]: JSON.stringify(onlyDated) })
  await unbound.waitUntil(() => unbound.enabled("id:permission"))
  expect(unbound.value("id:message-input")).toBe("")
  expect(unbound.storage()[key]).toBe(JSON.stringify(onlyDated))
})

test("an unverified owner cannot read or overwrite a saved draft for the same local actor", async () => {
  const key = "lotus.composer.recovery.v1"
  const owner = await start({ [api + "bootstrap"]: bootstrap })
  await owner.waitFor("text:结果已生成")
  await owner.type("id:message-input", "仅供本人继续编辑")
  await owner.waitUntil(() => !!owner.storage()[key])
  const saved = owner.storage()[key]
  const denied = await start({ [api + "bootstrap"]: { status: 403 } }, owner.storage())
  await denied.waitFor("text:结果已生成")
  expect(denied.value("id:message-input")).toBe("")
  await denied.type("id:message-input", "未验证时输入")
  await denied.press("id:session-" + other.id)
  await denied.waitFor("text:第二个会话")
  expect(denied.storage()[key]).toBe(saved)
  const next = await start({ [api + "bootstrap"]: bootstrap }, denied.storage())
  await next.waitUntil(() => next.value("id:message-input") === "仅供本人继续编辑")
  expect(denied.requests().some((request) => request.method === "POST")).toBe(false)
})
test("draft recovery is scoped to local Actor births and persists original text during a recall", async () => {
  const key = "lotus.composer.recovery.v1"
  const grant = { [api + "bootstrap"]: bootstrap }
  const app = await start(grant)
  await app.waitFor("text:结果已生成")
  await app.type("id:message-input", "未发出的内容")
  await app.press("id:sent")
  await app.press("id:history-entry-0")
  await app.waitUntil(() => !!app.storage()[key])
  expect(JSON.parse(app.storage()[key])[0].value).toBe("未发出的内容")
  const next = await start(grant, app.storage())
  await next.waitFor("text:结果已生成")
  await next.waitUntil(() => next.value("id:message-input") === "未发出的内容")
  const recycled = await start({ ...grant, [endpoint]: detail({ root_mode_birth_token: "1".repeat(64) }) }, app.storage())
  await recycled.waitUntil(() => recycled.enabled("id:permission"))
  expect(recycled.value("id:message-input")).toBe("")
  expect(next.requests().some((r) => r.method === "POST")).toBe(false)
})
test("disconnect removes local chat and discussion drafts only for the detached origin", async () => {
  const chat = "lotus.composer.recovery.v1"
  const rooms = "lotus.discussion.drafts.v1"
  const at = Date.now()
  const room = { origin: base, actor: "owner", resource: "group", value: { text: "草稿", ids: [] }, at }
  const elsewhere = { ...room, origin: "http://127.0.0.1:19370" }
  const app = await start({ [api + "bootstrap"]: bootstrap }, { [rooms]: JSON.stringify([room, elsewhere]) })
  await app.waitFor("text:结果已生成")
  await app.type("id:message-input", "未发出的私密内容")
  await app.waitUntil(() => !!app.storage()[chat])
  await app.press("id:more-chat")
  await app.press("id:chat-menu-settings")
  await app.type("id:settings-search", "system")
  await app.press("id:tab-system")
  await app.waitFor("id:disconnect")
  await app.press("id:disconnect")
  await app.press("id:confirm")
  await app.waitUntil(
    () => !app.shows("id:disconnect") && !app.storage()[chat] && JSON.parse(app.storage()[rooms] || "[]").length === 1,
  )
  expect(JSON.parse(app.storage()[rooms])).toEqual([elsewhere])
})
test("session activity and both search surfaces match IDs without changing the active conversation", async () => {
  const app = await start({ [list]: { body: { sessions: [root, { ...other, is_running: true }], total: 2 } } })
  await app.waitFor("id:activity-running")
  await app.press("id:activity-running")
  expect(app.count("id:session-one")).toBe(0)
  expect(app.shows("id:session-" + other.id)).toBe(true)
  await app.press("id:activity-running")
  await app.type("id:search-sessions", "id-234")
  expect(app.count("id:session-one")).toBe(0)
  expect(app.shows("id:session-" + other.id)).toBe(true)
  await app.press("id:clear-search")
  await app.press("id:open-palette")
  await app.type("id:command-query", "id-234")
  await app.keyboard.press("enter")
  await app.waitFor("text:第二个会话")
})
test("scrolling through visible history takes priority while session metadata is loading", async () => {
  const many = Array.from({ length: 32 }, (_, n) => ({ ...answer, id: "m" + n, content: "第 " + n + " 条记录" }))
  let release!: () => void
  const gate = new Promise<void>((resolve) => { release = resolve })
  const app = await start({ [history]: page(many), [endpoint]: async () => { await gate; return detail() } })
  const last = "id:assistant-m31"
  await app.waitUntil(() => visible(app, last))
  await app.scroll(transcript, -580)
  const y = app.layout(last)!.y
  expect(visible(app, last)).toBe(false)
  await app.waitFor(latest)
  release()
  await app.waitFor("text:alpha")
  await app.wait(160)
  expect(Math.abs(app.layout(last)!.y - y) < 2).toBe(true)
  await app.press("id:session-" + other.id)
  await app.waitFor("text:第二个会话")
  await app.press("id:session-one")
  await app.waitUntil(() => Math.abs((app.layout(last)?.y ?? -100) - y) < 2)
}, 20000)
test("switching sessions restores the same historical row and its offset", async () => {
  const many = Array.from({ length: 32 }, (_, n) => ({ ...answer, id: "m" + n, content: "第 " + n + " 条记录" }))
  const app = await start({ [history]: page(many) })
  await app.waitFor("id:assistant-m31")
  await app.scroll("id:transcript", -760)
  const viewport = app.layout("id:transcript")!
  const found = many.find((row) => {
    const y = app.layout("id:assistant-" + row.id)?.y ?? -1
    return y >= viewport.y + 24 && y < viewport.y + viewport.height - 30
  })!
  const selector = "id:assistant-" + found.id
  const y = app.layout(selector)!.y
  await app.press("id:session-" + other.id)
  await app.waitFor("text:第二个会话")
  await app.press("id:session-one")
  await app.waitUntil(() => Math.abs((app.layout(selector)?.y ?? -100) - y) < 2)
})

const transcript = "id:transcript",
  earlier = "id:load-earlier",
  latest = "id:transcript-latest"
function visible(app: App, id: string) {
  const viewport = app.layout(transcript)
  const row = app.layout(id)
  return !!(viewport && row && row.y >= viewport.y - 1 && row.y + row.height <= viewport.y + viewport.height + 1)
}
function mixedHistory(total: number, systemPrefix = false) {
  const network: Network = {}
  const messages = Array.from({ length: total }, (_, i) =>
    i % 2
      ? { ...answer, id: "a" + i, content: "第 " + i + " 组数据\n\n~~~ts\nconst value = " + i + "\n~~~\n\n**核对完成**" }
      : { ...user, id: "u" + i, content: "请检查第 " + i + " 组数据" },
  )
  if (systemPrefix) messages.unshift({ id: "s0", role: "system", content: "hidden system row", created_at })
  for (let end = messages.length; end > 0; end -= 100) {
    const start = Math.max(0, end - 100)
    const chunk = page(messages.slice(start, end), start, start ? messages[start]!.id : null)
    chunk.body.total_message_count = messages.length
    network[end === messages.length ? history : history + "?limit=100&before_message_id=" + messages[end]!.id] = chunk
  }
  return network
}
async function toEdge(app: App, key: "home" | "end") {
  try {
    await app.wheel(transcript, { y: key === "home" ? -100000 : 100000 })
  } catch (error) {
    if ((error as { code?: string }).code !== "ERR_NSH_TEST_UNSUPPORTED") throw error
    // On AppKit, use the host's normal keyboard navigation over the transcript.
    await app.hover(transcript)
    await app.keyboard.press(key)
  }
  if (key === "home") await app.waitUntil(() => visible(app, earlier))
}
test("history navigation leaves the focused editor and the unsent draft alone", async () => {
  const app = await start(mixedHistory(200))
  const input = "id:message-input",
    last = "id:assistant-a199"
  await app.waitUntil(() => visible(app, last))
  await app.type(input, "未发草稿")
  await app.hover(transcript)
  await app.keyboard.press("home")
  await app.keyboard.press("pageup")
  await app.wait(180)
  expect(visible(app, last)).toBe(true)
  expect(app.count(latest)).toBe(0)
  await app.keyboard.press("tab")
  await toEdge(app, "home")
  await app.waitFor(latest)
  await toEdge(app, "end")
  await app.waitUntil(() => visible(app, last) && !app.count(latest))
  expect(app.value(input)).toBe("未发草稿")
  expect(app.requests().some((r) => r.url === api + "chat")).toBe(false)
}, 20000)
for (const count of [100, 200]) {
  test("one End after a system-only history page restores following · " + count, async () => {
    const app = await start(mixedHistory(count, true))
    const last = "id:assistant-a" + (count - 1)
    const following = () => visible(app, last) && !app.count(latest)
    await app.waitUntil(following)
    await app.type("id:message-input", "未发草稿")
    await app.keyboard.press("tab")
    for (let cursor = count - 100; cursor >= 0; cursor -= 100) {
      await toEdge(app, "home")
      await app.waitFor(latest)
      await app.press(earlier)
      if (cursor) await app.waitFor("id:assistant-a1")
      else await app.waitUntil(() => !app.count(earlier))
      // Let the rows and the header settle before the next independent key.
      await app.wait(180)
      expect(visible(app, last)).toBe(false)
      expect(app.count(latest)).toBe(1)
      await toEdge(app, "end")
      await app.waitUntil(following)
      await app.wait(240)
      expect(following()).toBe(true)
    }
    expect(app.value("id:message-input")).toBe("未发草稿")
    expect(app.requests().some((r) => r.url === api + "chat")).toBe(false)
    expect(app.requests().filter((r) => r.url.includes("before_message_id=")).length).toBe(count / 100)
    expect(app.shows("text:hidden system row")).toBe(false)
  }, 24000)
}
test("one End resumes following after a stationary viewport resize", async () => {
  const app = await start(mixedHistory(100, true))
  const following = () => visible(app, "id:assistant-a99") && !app.count(latest)
  await app.waitUntil(following)
  await app.type("id:message-input", "未发草稿")
  await app.keyboard.press("tab")
  for (const height of [970, 740]) {
    await toEdge(app, "home")
    await app.waitFor(latest)
    const before = app.layout(transcript)!.height
    await app.setViewport(1180, height)
    await app.waitUntil(() => app.layout(transcript)!.height !== before)
    await app.wait(180)
    expect(visible(app, earlier)).toBe(true)
    expect(app.count(latest)).toBe(1)
    await toEdge(app, "end")
    await app.waitUntil(following)
    await app.wait(240)
    expect(following()).toBe(true)
  }
  expect(app.value("id:message-input")).toBe("未发草稿")
  expect(app.requests().some((r) => r.url.includes("before_message_id=") || r.url === api + "chat")).toBe(false)
}, 24000)
test("mixed history keeps the same message in place through all five pages and returns to latest", async () => {
  const app = await start(mixedHistory(500), {}, 1550)
  const last = "id:assistant-a499"
  await app.waitUntil(() => visible(app, last), { timeout: 10000 })
  for (let cursor = 400; cursor > 0; cursor -= 100) {
    await toEdge(app, "home")
    const first = "id:assistant-a" + (cursor + 1)
    const y = app.layout(first)!.y
    await app.press(earlier)
    await app.waitUntil(() => !!app.layout("id:assistant-a" + (cursor - 99)), { timeout: 10000 })
    // Markdown and code can finish measuring several frames after the page is inserted.
    await app.wait(180)
    await app.waitUntil(() => Math.abs((app.layout(first)?.y ?? -100) - y) < 2)
    expect(visible(app, last)).toBe(false)
  }
  expect(app.count(earlier)).toBe(0)
  expect(app.accessibility(latest)?.role).toBe("button")
  expect(app.accessibility(latest)?.label).toBe("滚动到底部")
  await app.press(latest)
  await app.waitUntil(() => visible(app, last))
  expect(app.count(latest)).toBe(0)

  // A return while following should survive the reflow of the newly mounted Markdown.
  await app.press("id:session-" + other.id)
  await app.waitFor("text:第二个会话")
  await app.waitUntil(() => !app.count(last))
  await app.press("id:session-one")
  await app.waitUntil(() => visible(app, last), { timeout: 10000 })
  await app.wait(350)
  expect(visible(app, last)).toBe(true)
  expect(app.count(latest)).toBe(0)
  expect(app.requests().filter((r) => r.url.includes("before_message_id=")).length).toBe(4)

  // Returning to a row on the newest page should not download the other four again.
  await app.scroll(transcript, -520)
  await app.waitFor(latest)
  const recent = Array.from({ length: 12 }, (_, i) => "id:assistant-a" + (499 - i * 2)).find((id) => visible(app, id))!
  const y = app.layout(recent)!.y
  await app.press("id:session-" + other.id)
  await app.waitFor("text:第二个会话")
  await app.press("id:session-one")
  await app.waitUntil(() => Math.abs((app.layout(recent)?.y ?? -100) - y) < 2, { timeout: 10000 })
  expect(app.requests().filter((r) => r.url.includes("before_message_id=")).length).toBe(4)
}, 60000)

const priorPage = history + "?limit=100&before_message_id=u100"
function holdPage(routes: Network, failFirst = false, url = priorPage) {
  const response = routes[url]
  let attempts = 0
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  routes[url] = async (request) => {
    attempts++
    if (failFirst && attempts === 1) return { status: 503 }
    await gate
    return typeof response === "function" ? response(request) : response
  }
  return { release, attempts: () => attempts }
}
function searchableHistory(): Network {
  return {
    ...mixedHistory(200),
    [api + "bootstrap"]: {
      body: {
        schema_version: 1,
        api: { canonical_base_path: "/api/v1" },
        server: { product: "bamboo" },
        auth: { policy: "open", password_enabled: false, device_auth_enabled: false, request_state: "local_bypass" },
        capabilities: ["sessions.content_search.v1"],
      },
    },
    ["POST " + api + "sessions/content/search"]: {
      body: {
        matches: ["a17", "a101", "missing"].map((message_id) => ({
          session_id: "one",
          message_id,
          session_title: root.title,
          content_preview: "历史内容 " + message_id,
        })),
      },
    },
  }
}
async function jumpTo(app: App, id: string) {
  await app.press("id:open-palette")
  await app.type("id:command-query", "历史")
  await app.waitFor("id:found-" + id)
  await app.press("id:found-" + id)
}
test("distant replies keep their readable text and menu until a search reveals the original code", async () => {
  const app = await start(searchableHistory(), {}, 1440)
  await app.waitUntil(() => visible(app, "id:assistant-a199"))
  await toEdge(app, "home")
  await app.press(earlier)
  await app.waitUntil(() => !!app.layout("id:assistant-a1"), { timeout: 10000 })
  await app.wait(320)
  const accessible = app.accessibility("id:transcript-text-a17")
  expect(accessible?.role).toBe("text")
  for (const section of ["第 17 组数据", "const value = 17", "核对完成"])
    expect(accessible?.label?.includes(section)).toBe(true)
  expect(app.layout("id:assistant-a17")).toBe(null)
  expect(app.accessibility("id:message-actions-a17")?.role).toBe("button")
  expect(app.count("id:user-u16")).toBe(1)
  await jumpTo(app, "a17")
  await app.waitUntil(() => visible(app, "id:assistant-a17"))
  expect(app.count("id:transcript-text-a17")).toBe(0)
  await app.press("id:message-actions-a17")
  await app.waitFor("id:message-menu-a17-copy")
  await app.press("id:message-menu-a17-copy")
  const raw = "第 17 组数据\n\n~~~ts\nconst value = 17\n~~~\n\n**核对完成**"
  await app.waitUntil(() => app.clipboard() === raw)
  expect(app.requests().filter((r) => r.url === priorPage).length).toBe(1)
  expect(app.requests().some((r) => r.method !== "GET" && r.url !== api + "sessions/content/search")).toBe(false)
}, 30000)

test("an interior reading offset that no longer fits stays in the same reply on a wider display", async () => {
  const content = Array.from({ length: 26 }, (_, n) =>
    "第 " + n + " 段。" + "The next few words wrap at narrower widths. ".repeat(8) + "\n\n~~~ts\nconst chapter = " + n + "\n~~~",
  ).join("\n\n")
  const tail = Array.from({ length: 32 }, (_, i) => ({ ...answer, id: "tail" + i }))
  const app = await start({
    ...searchableHistory(),
    [history]: page([{ ...answer, id: "a17", content }, ...tail]),
  }, {}, 952)
  const id = "id:assistant-a17"
  await app.waitUntil(() => visible(app, "id:assistant-tail31"))
  await jumpTo(app, "a17")
  await app.waitUntil(() => Math.abs((app.layout(id)?.y ?? -500) - app.layout(transcript)!.y) < 2)
  await app.wait(180)
  const offset = app.layout(id)!.height - 300
  await app.scroll(transcript, offset)
  await app.wait(240)
  expect(Math.abs(app.layout(transcript)!.y - app.layout(id)!.y - offset) < 3).toBe(true)
  await app.press("id:session-" + other.id)
  await app.waitFor("text:第二个会话")
  await app.setViewport(1500, 890)
  await app.press("id:session-one")
  await app.waitUntil(() => !!app.layout(id))
  await app.wait(440)
  const restored = app.layout(id)!, viewport = app.layout(transcript)!
  expect(restored.height < offset).toBe(true)
  expect(restored.y < viewport.y && restored.y + restored.height > viewport.y + 20).toBe(true)
}, 35000)

test("a distant tool disclosure and failed image keep their state without a second read", async () => {
  const image = endpoint + "/attachments/history.gif"
  const rows = Array.from({ length: 100 }, (_, i) =>
    i === 17 ? {
      ...answer,
      id: "a17",
      tool_calls: [{ id: "calc", function: { name: "calc", arguments: '{"number":37}' } }],
      content_parts: [{ type: "image_url", image_url: { url: "bamboo-attachment://one/history.gif" } }],
    } : { ...answer, id: "a" + i },
  )
  const older = page(rows)
  older.body.total_message_count = 200
  const app = await start({ ...searchableHistory(), [priorPage]: older, [image]: { status: 503 } })
  await app.waitUntil(() => visible(app, "id:assistant-a199"))
  await jumpTo(app, "a17")
  await app.waitUntil(() => visible(app, "id:tool-calc"))
  await app.press("id:tool-calc")
  await app.waitFor('text:{"number":37}')
  await app.press(latest)
  await app.waitUntil(() => visible(app, "id:assistant-a199"))
  await app.wait(240)
  expect(app.count('text:{"number":37}')).toBe(1)
  await jumpTo(app, "a17")
  await app.waitUntil(() => visible(app, "id:tool-calc"))
  expect(app.count('text:{"number":37}')).toBe(1)
  expect(app.requests().filter((r) => r.url === image).length).toBe(1)
  expect(app.requests().filter((r) => r.url === priorPage).length).toBe(1)
}, 30000)

test("history search survives late measurements and a missing result restores auto-follow", async () => {
  const app = await start(searchableHistory())
  const last = "id:assistant-a199",
    match = "id:assistant-a17"
  await app.waitUntil(() => visible(app, last))
  await jumpTo(app, "a17")
  await app.waitUntil(() => visible(app, match))
  await app.setViewport(1380, 890)
  await app.wait(180)
  expect(visible(app, match)).toBe(true)
  expect(visible(app, last)).toBe(false)
  await app.press(latest)
  await app.waitUntil(() => visible(app, last))
  await jumpTo(app, "missing")
  await app.waitFor("text:未找到对应的历史消息，请刷新搜索结果")
  await app.waitUntil(() => visible(app, last) && !app.count(latest))
  expect(app.requests().filter((r) => r.url === priorPage).length).toBe(1)
}, 30000)

test("returning to a centered match restores the visible rows from the preceding page", async () => {
  const routes = { ...searchableHistory(), ...mixedHistory(300) }
  const app = await start(routes)
  await app.waitUntil(() => visible(app, "id:assistant-a299"))
  await jumpTo(app, "a17")
  await app.waitUntil(() => visible(app, "id:assistant-a17"), { timeout: 10000 })
  const match = "id:assistant-a101"
  await jumpTo(app, "a101")
  await app.waitUntil(() => visible(app, match))
  await app.wait(300)
  expect(visible(app, "id:user-u100")).toBe(true)
  const y = app.layout(match)!.y
  await app.press("id:session-" + other.id)
  await app.waitFor("text:第二个会话")
  await app.press("id:session-one")
  await app.waitUntil(() => visible(app, match), { timeout: 10000 })
  await app.wait(300)
  expect(Math.abs(app.layout(match)!.y - y) < 2).toBe(true)
  expect(app.requests().filter(r => r.url === priorPage).length).toBe(2)
}, 30000)

for (const change of ["revoke", "cancel", "refresh"]) {
  test("multi-page lookup cuts off the old cursor on " + change, async () => {
    const routes = { ...searchableHistory(), ...mixedHistory(400) }
    const pending = holdPage(routes, false, history + "?limit=100&before_message_id=u300")
    const newest = routes[history]
    let refreshed = false
    routes[history] = request => {
      const response = refreshed ? mixedHistory(300)[history] : newest
      return typeof response === "function" ? response(request) : response
    }
    const app = await open("./ChatFixture.tsx", {
      platform: "macos", width: 1200, height: 920,
      storage: { "lotus.backend": base, ["lotus.session." + base]: "one" },
      network: {
        [list]: { body: { sessions: [root], total: 1 } },
        [api + "execute/defaults"]: { body: { provider: "local", model: "alpha" } },
        [base + "/v1/bamboo/provider-catalog"]: { body: { providers: [], models: [] } },
        [endpoint]: detail(),
        [api + "respond/one/pending"]: { body: { has_pending_question: false } },
        ...routes,
      },
    })
    await app.waitUntil(() => visible(app, "id:assistant-a399"))
    await app.press("id:look-up-history")
    try {
      await app.waitUntil(() => pending.attempts() === 1)
      if (change === "cancel") await app.press(latest)
      if (change === "revoke") {
        await app.press("id:owner")
        await app.waitFor("text:无管理权限")
      }
      if (change === "refresh") {
        refreshed = true
        await app.press("id:reload-session")
        await app.waitFor("id:user-u200")
      }
    } finally {
      pending.release()
    }
    await app.waitUntil(() => app.enabled(earlier))
    await app.wait(180)
    expect(app.requests().filter(r => r.url.includes("before_message_id=")).length).toBe(1)
    expect(app.count("id:user-u100")).toBe(0)
    expect(app.count("id:user-u200")).toBe(change === "revoke" ? 0 : 1)
    expect(app.count("id:user-u300")).toBe(change === "refresh" ? 0 : 1)
  }, 30000)
}

for (const cancel of [false, true]) {
  test("multi-page lookup publishes the contiguous prefix once · " + (cancel ? "cancel" : "complete"), async () => {
    const routes = { ...searchableHistory(), ...mixedHistory(400) }
    const request = holdPage(routes)
    const app = await start(routes)
    const last = "id:assistant-a399"
    await app.waitUntil(() => visible(app, last))
    await jumpTo(app, "a17")
    let intermediate = false
    try {
      await app.waitUntil(() => request.attempts() === 1)
      await app.wait(180)
      // Earlier pages cause offsets to change as NSH replaces placeholders.
      // The first two reads must not move the viewport during the last read.
      intermediate = !!app.count("id:user-u100") || !!app.count("id:user-u200") || !visible(app, last)
      if (cancel) await app.press(latest)
    } finally {
      request.release()
    }
    expect(intermediate).toBe(false)
    await app.waitUntil(() => !!app.count("id:user-u0"), { timeout: 10000 })
    await app.waitUntil(() => visible(app, cancel ? last : "id:assistant-a17"), { timeout: 10000 })
    await app.wait(180)
    expect(visible(app, last)).toBe(cancel)
    expect(visible(app, "id:assistant-a17")).toBe(!cancel)
    expect(app.requests().filter((r) => r.url.includes("before_message_id=")).length).toBe(3)
  }, 30000)
}

test("a late history search cannot override return to latest", () => checkLatePage("search"), 20000)
test("a late manual page cannot override return to latest", () => checkLatePage("manual"), 20000)

async function checkLatePage(source: "search" | "manual") {
  const routes = searchableHistory()
  const request = holdPage(routes)
  const app = await start(routes)
  const last = "id:assistant-a199", match = "id:message-actions-a17"
  const bottomGap = () => {
    const viewport = app.layout(transcript)!, row = app.layout(last)!
    return viewport.y + viewport.height - row.y - row.height
  }
  await app.waitUntil(() => visible(app, last))
  let gap: number
  try {
    if (source === "search") await jumpTo(app, "a17")
    else {
      await toEdge(app, "home")
      await app.press(earlier)
    }
    await app.waitUntil(() => request.attempts() === 1)
    expect(app.enabled(earlier)).toBe(false)
    await app.press(latest)
    await app.waitUntil(() => !app.count(latest) && visible(app, last))
    expect(app.count(match)).toBe(0)
    gap = bottomGap()
  } finally {
    request.release()
  }
  // The new menu mounts before the previous page's Markdown is parked.
  // Check the tail throughout insertion and measure its final gap after
  // the first offscreen reply from the original page has a placeholder.
  let lostLatest = false
  await app.waitUntil(() => {
    if (!visible(app, last)) lostLatest = true
    return app.count(match) === 1 && !app.count(earlier) && !!app.layout("id:transcript-text-a101")?.height
  })
  expect(lostLatest).toBe(false)
  const anchored = () => visible(app, last) && Math.abs(bottomGap() - gap) < 2
  await app.waitUntil(anchored)
  await app.wait(180)
  expect(anchored()).toBe(true)
  expect(visible(app, match)).toBe(false)
  expect(app.count(latest)).toBe(0)
  expect(request.attempts()).toBe(1)
}

for (const action of ["scrolling up", "searching again"]) {
  test("return to latest yields to " + action + " before the late page arrives", async () => {
    const routes = searchableHistory(), request = holdPage(routes)
    const app = await start(routes)
    const first = "id:user-u100", last = "id:assistant-a199", next = "id:assistant-a101"
    await app.waitUntil(() => visible(app, last))
    let y = 0
    try {
      await jumpTo(app, "a17")
      await app.waitUntil(() => request.attempts() === 1)
      expect(app.enabled(earlier)).toBe(false)
      await app.press(latest)
      await app.waitUntil(() => !app.count(latest) && visible(app, last))
      if (action === "scrolling up") {
        await toEdge(app, "home")
        await app.waitFor(latest)
        y = app.layout(first)!.y
        expect(visible(app, first)).toBe(true)
      } else await jumpTo(app, "a101")
    } finally {
      request.release()
    }
    await app.waitUntil(() => app.count("id:message-actions-a17") === 1 && !app.count(earlier))
    const ready = () => action === "scrolling up"
      ? visible(app, first) && Math.abs(app.layout(first)!.y - y) < 2
      : visible(app, next)
    await app.waitUntil(ready)
    await app.wait(180)
    expect(ready()).toBe(true)
    expect(visible(app, "id:message-actions-a17")).toBe(false)
    expect(visible(app, last)).toBe(false)
    expect(app.count(latest)).toBe(1)
    expect(request.attempts()).toBe(1)
  }, 20000)
}

test("failed history pagination can retry and cannot move another session on a late result", async () => {
  const routes = mixedHistory(200)
  const request = holdPage(routes, true)
  const app = await start(routes)
  await app.waitUntil(() => visible(app, "id:assistant-a199"))
  await toEdge(app, "home")
  await app.press(earlier)
  await app.waitFor("text:未能加载更早消息，请重试。")
  await app.waitUntil(() => app.enabled(earlier))
  expect(visible(app, earlier)).toBe(true)
  await app.press(earlier)
  await app.waitUntil(() => request.attempts() === 2)
  await app.press("id:session-" + other.id)
  await app.waitFor("text:第二个会话")
  request.release()
  await app.wait(180)
  expect(app.count("id:assistant-a17")).toBe(0)
  expect(app.count(latest)).toBe(0)
  expect(visible(app, "id:assistant-reply")).toBe(true)
}, 20000)

test("link choices normalize web addresses and block credentials, deceptive controls and unsafe schemes", () => {
  expect(linkAddress("https://example.org/docs")?.web).toBe(true)
  expect(linkAddress("mailto:contact@example.org")?.web).toBe(false)
  for (const bad of [
    "file:///tmp/a",
    "https://name:secret@example.org",
    "javascript:alert(1)",
    "https://example.org/\ninvalid",
    "mailto:me@example.org?subject=x%0aBCC:test",
  ])
    expect(linkAddress(bad)).toBe(null)
})
test("only assistant replies get rich controls, while message copy and tool details keep their original source", async () => {
  const sample = (label: string) => '~~~lotus-jsx\nconst [v,setV]=useState(3)\nreturn <Stack><Metric label="' +
    label + '" value={v} unit="GBP"/><Button onClick={() => setV(7)}>Update</Button></Stack>\n~~~'
  const content = sample("Assistant")
  const app = await start({ [history]: page([
    { ...user, content: sample("User") },
    { ...answer, content, tool_calls: [{ id: "observation", function: { name: "read_file", arguments: "{}" } }] },
    { id: "output", role: "tool", tool_call_id: "observation", content: sample("Tool") },
  ]) })
  const button = "id:assistant-reply-region-0-1-button"
  await app.waitFor(button)
  await app.press(button)
  await app.waitFor("text:7 GBP")
  await app.press("id:tool-observation")
  expect(app.count("text:Update")).toBe(1)
  expect(app.count("id:user-u1")).toBe(1)
  await app.press("id:message-actions-reply")
  await app.press("id:message-menu-reply-copy")
  await app.waitUntil(() => app.clipboard() === content)
  expect(app.requests().some(request => request.url === api + "chat")).toBe(false)
  expect(app.value("id:message-input")).toBe("")
})

test("a chat link waits for an explicit destination and cancel leaves the conversation untouched", async () => {
  const app = await start({ [history]: page([{ ...answer, content: "[查看网页](https://example.org/docs)" }]) })
  await app.waitFor("id:assistant-reply")
  await app.press("text:查看网页", { position: { x: 22, y: 10 } })
  await app.waitFor("id:link-open")
  await app.press("id:link-open")
  await app.waitFor("id:link-internal")
  expect(app.shows("id:link-external")).toBe(true)
  await app.keyboard.press("escape")
  await app.waitUntil(() => !app.shows("id:link-internal"))
  await app.press("id:link-cancel")
  expect(app.requests().some((req) => req.url.includes("browser/sessions"))).toBe(false)
})

test("explicit external and Lotus link destinations invoke only the chosen transport", async () => {
  const url = "https://example.org/docs"
  const browser = api + "browser/sessions/one"
  const first = {
    url: "about:blank",
    page_epoch: 13,
    active_tab_id: "start",
    profile_mode: "clean",
    storage_shared: false,
  }
  const app = await start({
    [history]: page([{ ...answer, content: "[查看文档](" + url + ")" }]),
    ["PUT " + browser]: { body: first },
    ["POST " + browser + "/tabs"]: (request) => {
      expect(JSON.parse(request.body!)).toEqual({ expected_epoch: 13, url })
      return { body: { ...first, url, page_epoch: 14, active_tab_id: "opened" } }
    },
  })
  await app.waitFor("text:查看文档")
  await app.press("text:查看文档", { position: { x: 18, y: 8 } })
  await app.press("id:link-open")
  await app.press("id:link-external")
  await app.waitUntil(() => app.openedUrls().length === 1)
  expect(app.openedUrls()).toEqual([url])
  expect(app.requests().some((r) => r.url.startsWith(browser))).toBe(false)
  await app.press("text:查看文档", { position: { x: 18, y: 8 } })
  await app.press("id:link-open")
  await app.press("id:link-internal")
  await app.waitFor("id:browser-url")
  await app.waitUntil(() => app.value("id:browser-url") === url)
  expect(app.openedUrls()).toEqual([url])
  expect(app.requests().filter((r) => r.method === "POST" && r.url === browser + "/tabs").length).toBe(1)
})

test("untrusted command observations cannot display output or degrade to a generic stop", async () => {
  const app = await start({
    [endpoint]: detail(waiting),
    [history]: page([waitRow]),
    [observation]: {
      body: {
        schema_version: 1,
        session_id: "one",
        run_id: "active",
        command_id: command,
        session_created_at: "2026-04-19T12:00:00.000000001Z",
        observed_at: created_at,
        observation: {
          status: "running",
          last_output_at: created_at,
          finished_at: null,
          exit_code: null,
          output: "不属于此会话",
          output_truncated: false,
          error: null,
        },
      },
    },
    ["POST " + cancel]: { body: { status: "cancelled", exec_session_id: "another" } },
  })
  await app.waitFor("id:command-details-reply")
  await app.press("id:command-details-reply")
  await app.waitFor("text:无法确认这条命令的详情，请刷新重试")
  expect(app.count("text:不属于此会话")).toBe(0)
  await app.press("id:command-close")
  await app.press("id:stop-background-command")
  await app.waitFor("text:未确认后台命令已停止，请刷新状态")
  expect(
    app
      .requests()
      .filter((r) => r.method === "POST")
      .map((r) => r.url),
  ).toEqual([cancel])
})

test("a migration receipt for the expected snapshot cannot approve a replaced Actor", async () => {
  let committed = false
  const app = await start({
    [endpoint]: () =>
      detail(
        committed
          ? {
              root_mode_birth_token: "e".repeat(64),
              execution_compatibility: { session_version: 2, status: "current", execution_allowed: true },
            }
          : legacy,
      ),
    [migration]: { body: assessment },
    ["POST " + migration]: (req) => {
      committed = true
      return {
        body: {
          status: "committed",
          session_id: "one",
          source_version: 1,
          target_version: 2,
          operation_id: JSON.parse(req.body!).operation_id,
          birth_token: birth,
          before_sha256: assessment.snapshot_sha256,
          after_sha256: "e".repeat(64),
        },
      }
    },
  })
  await app.waitFor("id:migration-start")
  await app.press("id:migration-start")
  await app.press("id:confirm")
  await app.waitFor("text:核实迁移结果")
  expect(app.shows("text:会话已迁移到版本 2")).toBe(false)
  expect(app.requests().filter((r) => r.method === "POST").length).toBe(1)
})
