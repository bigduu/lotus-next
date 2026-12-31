import { bootstrap } from "./composerHarness"
import { expect, test, open, type OpenOptions } from "nsh/test"
import {
  applyMessageChannelEvent as receive,
  applyMessageChannelControl as control,
  applyMessageHistory as history,
  emptyMessageTranscript,
  messageTranscriptToUi as rows,
  parseMessageHistory,
  messageControlFromFrame,
  messageEventFromFrame,
} from "./messageProjection"
import { validRevision } from "./BambooSession"
import { createReplyReveal, nextPrefix } from "./replyReveal"
import { committedPosition, scrollIntent } from "./transcriptScroll"
import { isPlainReply } from "./transcriptWindow"

test("only saved assistant prose and ordinary code can be parked", () => {
  const row = { id: "a", role: "assistant" as const, created_at: "", historyIndex: 0, content: "已完成" }
  expect(isPlainReply(row)).toBe(true)
  expect(isPlainReply({ ...row, content: "~~~ts\nconst ids = [0, 1]\n~~~" })).toBe(true)
  expect(isPlainReply({ ...row, role: "user" })).toBe(false)
  expect(isPlainReply({ ...row, historyIndex: undefined })).toBe(false)
  expect(isPlainReply({ ...row, tools: [{ id: "q", name: "calc" }] })).toBe(false)
  expect(isPlainReply({ ...row, images: ["history.gif"] })).toBe(false)
  expect(isPlainReply({ ...row, reasoningRef: "one" })).toBe(false)
  expect(isPlainReply({ ...row, reasoning: "note" })).toBe(false)
  for (const content of [
    "~~~lotus-ui\n{}\n~~~", "~~~lotus-jsx\n{}\n~~~", "~~~mermaid\nflowchart LR\n~~~",
    "![image](local)", "[review](file)", "[ref]: target", "https://example.org",
  ]) expect(isPlainReply({ ...row, content })).toBe(false)
})

test("only a unique new assistant occurrence in the same lifetime can take a live reading position", () => {
  const lifetime = { birth: "one", created: "original" }
  const mark = { row: '["live","response"]', liveId: "response", offset: 340, height: 520, lifetime, index: 92 }
  const saved = { id: "response", role: "assistant" as const, content: "ok", created_at: "", historyIndex: 93 }
  expect(committedPosition(mark, { ...lifetime }, [saved])).toEqual({
    row: '[93,"response"]', offset: 340, height: 520, lifetime, index: 93,
  })
  expect(committedPosition(mark, lifetime, [saved, { ...saved, historyIndex: 94 }])).toBe(mark)
  expect(committedPosition(mark, lifetime, [saved], [saved.id, saved.id])).toBe(mark)
  expect(committedPosition(mark, lifetime, [{ ...saved, historyIndex: 20 }])).toBe(mark)
  expect(committedPosition(mark, lifetime, [{ ...saved, role: "user" }])).toBe(mark)
  for (const other of [{ ...lifetime, birth: "two" }, { ...lifetime, created: "later" }, { birth: "one" },
    { created: "original" }, undefined]) expect(committedPosition(mark, other, [saved])).toBe(mark)
})

test("successive AppKit offsets from one reflow keep following unless the user scrolls", () => {
  const bottom = { y: 14678, content: 15872, viewport: 1194 }
  const measured = { y: 13428, content: 16090, viewport: 1194 }
  expect(scrollIntent(bottom, measured, false, false)).toBe("layout")
  expect(scrollIntent(bottom, measured, true, false)).toBe("reading")
  const first = { y: 14896, content: 16445, viewport: 1194 }
  const second = { ...first, y: 14207 }
  expect(scrollIntent(first, second, false, true)).toBe("layout")
  expect(scrollIntent(first, second, true, true)).toBe("reading")
  expect(scrollIntent(first, second, false, false)).toBe("reading")
})
test("the last reflow of a reopened transcript can rebound from beyond the scroll range", () => {
  // AppKit may keep an older offset for a frame after the visible rows shrink.
  const stale = { content: 17004, viewport: 1194, y: 15947 }
  const rebound = { ...stale, y: 15319 }
  expect(scrollIntent(stale, rebound, false, true)).toBe("layout")
  expect(scrollIntent(stale, rebound, true, true)).toBe("reading")
  const end = { ...stale, y: 15810 }
  expect(scrollIntent(end, stale, false, true)).toBe("layout")
  expect(scrollIntent(end, { ...end, y: end.y - 30 }, false, true)).toBe("reading")
})
test("a small upward step leaves the end and a viewport resize cannot resume following", () => {
  const bottom = { y: 14678, content: 15872, viewport: 1194 }
  const reading = { ...bottom, y: 14648 }
  expect(scrollIntent(bottom, reading, false, true)).toBe("reading")
  expect(scrollIntent(reading, { ...reading, viewport: 1224 }, false, false)).toBe("layout")
  expect(scrollIntent(reading, bottom, false, false)).toBe("latest")
})

const created_at = "2026-12-19T03:00:00Z"
const delta = (version: number, offset: number, content: string) => ({
  type: "delta" as const,
  message_id: "answer",
  version,
  offset,
  content,
  created_at,
})
test("UTF-8 deltas render before a line break, reject gaps and reconcile without duplicate rows", () => {
  let state = receive(emptyMessageTranscript(), delta(1, 0, "这"))
  expect(rows(state)[0]?.content).toBe("这")
  state = receive(state, delta(2, 3, "是一段"))
  expect(rows(state)[0]?.content).toBe("这是一段")
  expect(receive(state, delta(3, 100, "错位")).needsReconcile).toBe(true)
  state = receive(state, delta(2, 3, "是一段"))
  state = control(state, { type: "history_committed", version: 3 })
  state = history(state, { messages: [], truncated: false }, 0)
  expect(rows(state)[0]?.content).toBe("这是一段")
  state = history(
    state,
    { messages: [{ id: "answer", role: "assistant", content: "这是一段", created_at }], truncated: false },
    1,
  )
  expect(rows(state).length).toBe(1)
  expect(state.replay.length).toBe(0)
})

test("keep only message projection from the selected session", () => {
  const valid = {
    session_id: "a",
    projection: "messages",
    truncated: false,
    is_delta: false,
    total_message_count: 0,
    messages: [],
  }
  expect(parseMessageHistory("a", valid).messages).toEqual([])
  let rejected = 0
  for (const page of [
    { ...valid, session_id: "b" },
    { ...valid, messages: [{ role: "tool", id: "x", created_at, content: "internal" }] },
  ]) {
    try {
      parseMessageHistory("a", page)
    } catch {
      ++rejected
    }
  }
  expect(rejected).toBe(2)
  expect(messageEventFromFrame({ seq: 1, event: delta(1, 0, "字") })).toEqual(delta(1, 0, "字"))
  expect(messageEventFromFrame({ seq: 1, event: delta(1, -1, "字") })).toBe(null)
  expect(messageControlFromFrame({ seq: 2, control: { type: "terminal" } })).toBe(null)
})

test("show a nine-character marker and short follow-up text on receipt", () => {
  const marker = "LotusNine"
  expect(nextPrefix(marker, 0)).toBe(marker.length)
  const prefix = "previous output ".repeat(10)
  expect(nextPrefix(prefix + marker, prefix.length)).toBe(prefix.length + marker.length)
  expect(nextPrefix("字".repeat(32), 0)).toBe(32)
  expect(nextPrefix("字".repeat(33), 0)).toBe(32)
})

test("split a single long chunk progressively without splitting a joined emoji", () => {
  const source = "这是一段逐步显示的文字".repeat(10)
  const first = nextPrefix(source, 0)
  expect(first > 0 && first < source.length).toBe(true)
  const emoji = "👨‍👩‍👧‍👦"
  expect(nextPrefix(emoji, 0)).toBe(emoji.length)
  for (const cluster of [emoji, "e\u0301", "🇨🇳"]) {
    const firstLine = "a".repeat(31) + cluster
    const end = nextPrefix(firstLine + "b".repeat(60), 0)
    expect(end >= firstLine.length && end < firstLine.length + 60).toBe(true)
  }
})

function revealFixture() {
  let id = 0
  const frames = new Map<number, (now: number) => void>()
  const paints: string[] = []
  const reveal = createReplyReveal(
    (text) => paints.push(text),
    (tick) => {
      frames.set(++id, tick)
      return id
    },
    (key) => { if (key !== undefined) frames.delete(key) },
  )
  function tick(now: number) {
    const callback = frames.get(id)!
    frames.delete(id)
    callback(now)
  }
  return { ...reveal, frames, paints, tick }
}

const table = "[进度](https://example.test)\n\n~~~text\nsummary\n~~~\n\n|项目|说明|\n|:---|---:|\n" +
  "|当前|正在复核输入与输出。|\n".repeat(80)

test("an existing long table appears whole and pending fragments paint together on the next eligible frame", () => {
  const { update, frames, tick, paints } = revealFixture()
  update(table, true)
  expect(paints).toEqual([table])
  expect(frames.size).toBe(0)
  let value = table
  for (const ch of "|新增|**链接** 🧑🏿‍🔧|\n") {
    value += ch
    update(value, true)
  }
  expect(paints.length).toBe(1)
  expect(frames.size).toBe(1)
  tick(30)
  expect(paints).toEqual([table, value])
  expect(frames.size).toBe(0)
  update(value + "|", true)
  tick(40)
  expect(paints.length).toBe(2)
  update(value + "|a|b|", true)
  tick(56)
  expect(paints[2]).toBe(value + "|a|b|")
  expect(frames.size).toBe(0)
  update(value + "|a|b|\n\n后文", true)
  expect(paints[3]).toBe(value + "|a|b|\n\n后文")
})

test("do not defer table edits, completion or reduced motion, or publish queued rows after unmount", () => {
  for (const action of ["rewrite", "commit", "reduce", "close"]) {
    const { update, frames, stop, paints } = revealFixture()
    update(table, false)
    update(table + "|待定", true)
    expect(frames.size).toBe(1)
    const pending = frames.get(1)!
    const final = action === "rewrite" ? table + "|更正|" :
      action === "reduce" ? table + "|待定" : table + "|待定|完成|"
    if (action === "close") stop()
    else update(final, action === "rewrite")
    pending(75)
    expect(frames.size).toBe(0)
    expect(paints).toEqual(action === "close" ? [table] : [table, final])
  }
})

test("a small table and ordinary text after a large table keep short updates immediate", () => {
  const { update, paints, frames } = revealFixture()
  const text = "|a|b|\n|---|---|\n"
  update(text, true)
  update(text + "|一|二|", true)
  expect(paints[1]).toBe(text + "|一|二|")
  update(table, false)
  update(table + "\n说明。", true)
  expect(paints[3]).toBe(table + "\n说明。")
  expect(frames.size).toBe(0)
})

test("a queued prose update can finish as a table without painting extra partial rows", () => {
  const { update, paints, frames, tick } = revealFixture()
  const preamble = "先核对以下项目。\n".repeat(12)
  update(preamble, true)
  expect(frames.size).toBe(1)
  update(preamble + table, true)
  tick(40)
  expect(paints[1]).toBe(preamble + table)
  expect(frames.size).toBe(0)
})

test("paint short appends immediately and coalesce a long backlog into a single frame chain", () => {
  const { update, frames, paints, tick } = revealFixture()
  update("LotusNine", true)
  update("LotusNine 你好", true)
  expect(paints).toEqual(["LotusNine", "LotusNine 你好"])
  expect(frames.size).toBe(0)
  const long = paints[1] + "字".repeat(100)
  update(long, true)
  update(long + "!", true)
  expect(frames.size).toBe(1)
  tick(30)
  expect(paints[2]).toBe(long.slice(0, paints[1].length + 32))
  tick(40)
  expect(paints.length).toBe(3)
  tick(60)
  tick(90)
  tick(120)
  expect(paints[paints.length - 1]).toBe(long + "!")
  expect(frames.size).toBe(0)
})

test("cancel queued text on a shared-prefix rewrite, completion, reduced motion or unmount", () => {
  const long = "a".repeat(150)
  for (const action of ["rewrite", "complete", "reduce", "unmount"]) {
    const { update, stop, frames, paints } = revealFixture()
    update(long, true)
    expect(paints).toEqual([long.slice(0, 32)])
    const stale = frames.get(1)!
    if (action === "unmount") stop()
    else if (action === "rewrite") update("a".repeat(40) + "b".repeat(90), true)
    else update(action === "complete" ? long + "." : long, false)
    expect(frames.size).toBe(0)
    const before = paints.length
    stale(100)
    expect(paints.length).toBe(before)
    expect(frames.size).toBe(0)
    if (action === "rewrite") expect(paints[1]).toBe("a".repeat(40) + "b".repeat(90))
    if (action === "complete") expect(paints[1]).toBe(long + ".")
    if (action === "reduce") expect(paints[1]).toBe(long)
    if (action === "unmount") expect(paints.length).toBe(1)
  }
})

const base = "http://127.0.0.1:19321"
const endpoint = base + "/api/v1/sessions/one"
const session = {
  id: "one",
  title: "初始标题",
  kind: "root",
  activity: "terminal",
  is_running: false,
  thinking_mode: "standard",
  root_orchestration_only: false,
  permission_mode: "auto",
  has_pending_question: false,
  execution_compatibility: { execution_allowed: true },
}
function routes(): Exclude<NonNullable<OpenOptions["network"]>, string> {
  return {
    [base + "/api/v1/sessions?kind=root&limit=60&offset=0"]: { body: { sessions: [session], total: 1 } },
    [base + "/api/v1/execute/defaults"]: { body: { provider: "local", model: "alpha" } },
    [base + "/v1/bamboo/provider-catalog"]: { body: { providers: [], models: [] } },
    [endpoint]: { headers: { etag: '"5"' }, body: { session } },
    [base + "/api/v1/history/one"]: { status: 404 },
    [endpoint + "/history?projection=messages"]: {
      body: {
        session_id: "one",
        projection: "messages",
        is_delta: false,
        truncated: false,
        total_message_count: 1,
        messages: [{ id: "reply", role: "assistant", content: "生成完成", created_at }],
      },
    },
  }
}

test("one chat admission starts a turn and reconciles its history without a second execute", async () => {
  const network = routes()
  network["POST " + base + "/api/v1/chat"] = (request) => {
    const body = JSON.parse(request.body!)
    expect(body.message).toBe("只提交一次")
    expect(new Headers(request.headers).get("idempotency-key")).toBe(body.message_id)
    return { body: { session_id: "one", message_id: body.message_id, status: "started" } }
  }
  const app = await open("./ChatFixture.tsx", { platform: "macos", network, storage: { "lotus.backend": base } })
  await app.waitFor("text:" + base)
  await app.press("id:submit")
  await app.waitFor("text:生成完成")
  expect(app.requests().filter((r) => r.method === "POST").length).toBe(1)
})

// Establish the owner during admission, before the visit starts reading
// any saved draft. The reference button cannot grant access to itself.
function workRoutes() {
  const network = routes()
  network[base + "/api/v1/bootstrap"] = bootstrap
  return network
}

test("work replies require owner and retry the original delivery after a missing receipt", async () => {
  const network = workRoutes()
  const ids: string[] = []
  network["POST " + base + "/api/v1/chat"] = (request) => {
    const body = JSON.parse(request.body!)
    expect(body.message).toBe("回复请求")
    expect(body.session_id).toBe("one")
    expect(body.thread_id).toBe("work-1")
    expect(body.in_reply_to).toBe("request-2")
    expect(body.correlation_id).toBe(body.message_id)
    expect(new Headers(request.headers).get("idempotency-key")).toBe(body.message_id)
    ids.push(body.message_id)
    return {
      body: {
        session_id: "one",
        message_id: body.message_id,
        status: "accepted",
        ...(ids.length > 1 ? { ingress_seq: 2 } : {}),
      },
    }
  }
  const app = await open("./ChatFixture.tsx", {
    platform: "macos",
    network,
    storage: { "lotus.backend": base, ["lotus.session." + base]: "one" },
  })
  await app.waitFor("text:auto")
  await app.waitUntil(() => app.enabled("id:reference-work"))
  await app.press("id:reference-work")
  await app.waitFor("text:核对工单")
  await app.press("id:owner")
  await app.waitFor("text:无管理权限")
  await app.press("id:submit-work")
  expect(app.requests().filter((r) => r.method === "POST").length).toBe(0)
  await app.press("id:owner")
  await app.press("id:submit-work")
  await app.waitFor("text:工单回复尚未确认，请核对会话后使用同一草稿重试")
  expect(app.shows("text:核对工单")).toBe(true)
  await app.press("id:submit-work")
  await app.waitFor("text:未引用工单")
  expect(ids.length).toBe(2)
  expect(ids[0]).toBe(ids[1])
})

test("permission write uses only the observed revision and never replays a conflict", async () => {
  const network = routes()
  network["PATCH " + endpoint] = (request) => {
    expect(JSON.parse(request.body!)).toEqual({ permission_mode: "default" })
    expect(new Headers(request.headers).get("if-match")).toBe('"5"')
    return { status: 412 }
  }
  const app = await open("./ChatFixture.tsx", {
    platform: "macos",
    network,
    storage: { "lotus.backend": base, ["lotus.session." + base]: "one" },
  })
  await app.waitFor("text:auto")
  await app.press("id:restore")
  await app.waitFor("text:会话已变更，请核对最新设置后重试")
  await app.waitFor("text:auto")
  expect(app.requests().filter((r) => r.method === "PATCH").length).toBe(1)
})

test("permission revisions must fit unsigned 64-bit and keep exact quotation", () => {
  expect(validRevision('"18446744073709551615"')).toBe(true)
  for (const revision of ['"18446744073709551616"', 'W/"1"', "1", '"-1"', null]) {
    expect(validRevision(revision)).toBe(false)
  }
})

test("malformed supervisor permission inheritance remains read-only", async () => {
  const network = routes()
  network[endpoint] = {
    headers: { etag: '"4"' },
    body: { session: { ...session, supervisor_dispatch_inherits_permission_mode: "true" } },
  }
  const app = await open("./ChatFixture.tsx", {
    platform: "macos",
    network,
    storage: { "lotus.backend": base, ["lotus.session." + base]: "one" },
  })
  await app.waitFor("text:初始标题")
  await app.waitFor("text:只读")
  await app.press("id:restore")
  expect(app.requests().filter((r) => r.method === "PATCH").length).toBe(0)
})

test("failed starts keep the admitted input and never resume another turn", async () => {
  const network = routes()
  network["POST " + base + "/api/v1/chat"] = (r) => ({
    body: { session_id: "one", message_id: JSON.parse(r.body!).message_id, status: "start_failed" },
  })
  const app = await open("./ChatFixture.tsx", { platform: "macos", network, storage: { "lotus.backend": base } })
  await app.waitFor("text:" + base)
  await app.press("id:submit")
  await app.waitFor("text:消息已接收，运行未启动。请核对会话后再操作。")
  await app.waitFor("text:生成完成")
  expect(app.requests().filter((r) => r.method === "POST").length).toBe(1)
})

for (const action of ["reload-session", "restore", "pin-session", "change-model"])
  test("a recycled Actor cannot inherit an unsent work reply or block input after " + action, async () => {
    let replaced = false
    const network = workRoutes()
    network[endpoint] = () => ({
      headers: { etag: '"5"' },
      body: {
        session: {
          ...session,
          title: replaced ? "New actor" : "Old actor",
          root_mode_birth_token: (replaced ? "ab" : "cd").repeat(32),
          root_mode_transition_epoch: 0,
        },
      },
    })
    const app = await open("./ChatFixture.tsx", {
      platform: "macos",
      network,
      storage: {
        "lotus.backend": base,
        ["lotus.session." + base]: "one",
      },
    })
    await app.waitFor("text:Old actor")
    await app.waitUntil(() => app.enabled("id:reference-work"))
    await app.press("id:reference-work")
    await app.waitFor("text:核对工单")
    replaced = true
    await app.press("id:" + action)
    await app.waitFor("text:New actor")
    await app.waitFor("text:旧稿已隔离")
    expect(app.shows("text:进行中")).toBe(false)
    expect(app.requests().some((req) => req.method === "PATCH")).toBe(false)
    expect(app.shows("text:未引用工单")).toBe(true)
    await app.press("id:submit-work")
    expect(app.requests().filter((r) => r.method === "POST")).toEqual([])
  })

test("pin cannot promote a replacement over a restored work draft after the first read fails", async () => {
  let replaced = false
  let failNext = false
  const network = workRoutes()
  const actor = () => ({
    ...session,
    title: replaced ? "New actor" : "Old actor",
    root_mode_birth_token: (replaced ? "ab" : "cd").repeat(32),
    root_mode_transition_epoch: 0,
    created_at: replaced ? "2026-12-20T03:00:00Z" : created_at,
  })
  network[base + "/api/v1/sessions?kind=root&limit=60&offset=0"] = () => ({ body: { sessions: [actor()], total: 1 } })
  network[endpoint] = () => {
    if (failNext) {
      failNext = false
      return { status: 503 }
    }
    return { headers: { etag: '"5"' }, body: { session: actor() } }
  }
  network["PATCH " + endpoint] = { body: {} }
  const app = await open("./ChatFixture.tsx", {
    platform: "macos",
    network,
    storage: { "lotus.backend": base, ["lotus.session." + base]: "one" },
  })
  await app.waitFor("text:Old actor")
  await app.waitUntil(() => app.enabled("id:reference-work"))
  await app.press("id:reference-work")
  await app.waitFor("text:核对工单")
  replaced = true
  await app.press("id:leave-session")
  await app.waitFor("text:New actor")
  failNext = true
  await app.press("id:return-session")
  await app.waitFor("text:Bamboo 返回 HTTP 503")
  await app.press("id:pin-session")
  await app.waitFor("text:New actor")
  expect(app.requests().some((req) => req.method === "PATCH")).toBe(false)
  await app.waitFor("text:旧稿已隔离")
  await app.waitFor("text:未引用工单")
  await app.press("id:submit-work")
  expect(app.requests().filter((r) => r.method === "POST")).toEqual([])
})

test("reloading the selected row keeps the calling menu busy through its list refresh", async () => {
  const app = await open("./ChatFixture.tsx", {
    platform: "macos",
    network: routes(),
    storage: { "lotus.backend": base, ["lotus.session." + base]: "one" },
  })
  await app.waitFor("text:初始标题")
  await app.press("id:begin-reload")
  await app.waitFor("text:初始标题")
  expect(app.shows("text:进行中")).toBe(true)
  await app.press("id:pin-session")
  expect(app.requests().some((req) => req.method === "PATCH")).toBe(false)
  await app.press("id:end-reload")
  await app.waitFor("text:发送工单回复")
})

test("a ticket reference cannot erase backups from another session lifetime", async () => {
  const network = workRoutes()
  const key = "lotus.composer.recovery.v1", actor = "a6".repeat(32)
  const now = { origin: base, actor, resource: "one", created: created_at, value: "current note", at: Date.now() - 1000 }
  const earlier = { ...now, created: "2026-12-19T02:59:59Z", value: "earlier note" }
  const different = { ...now, actor: "b7".repeat(32), value: "another identity" }
  network[endpoint] = { headers: { etag: '"5"' }, body: { session: {
    ...session, created_at, root_mode_birth_token: actor, root_mode_transition_epoch: 0,
  } } }
  const app = await open("./ChatFixture.tsx", {
    platform: "macos", network,
    storage: { "lotus.backend": base, ["lotus.session." + base]: "one", [key]: JSON.stringify([now, earlier, different]) },
  })
  await app.waitFor("text:初始标题")
  await app.waitUntil(() => app.enabled("id:reference-work"))
  await app.press("id:reference-work")
  await app.waitFor("text:核对工单")
  await app.waitUntil(() => !(app.storage()[key] || "").includes("current note"))
  expect(JSON.parse(app.storage()[key] || "[]")).toEqual([earlier, different])
})

for (const action of ["pin-session", "change-model"])
  test("receiving a creation time during " + action + " cannot authorize a different lifetime", async () => {
    let dated = false, written = false
    const network = workRoutes()
    const actor = { ...session, root_mode_birth_token: "f7".repeat(32), root_mode_transition_epoch: 0,
      model_ref: { provider: "local", model: "alpha" }, pinned: false }
    network[base + "/api/v1/sessions?kind=root&limit=60&offset=0"] = {
      body: { sessions: [{ ...actor, created_at }], total: 1 },
    }
    network[endpoint] = () => ({ headers: { etag: written ? '"6"' : '"5"' }, body: { session: {
      ...actor, created_at: dated ? created_at : undefined,
      ...(written && action === "pin-session" ? { pinned: true } : {}),
      ...(written && action === "change-model" ? { model_ref: { provider: "local", model: "beta" } } : {}),
    } } })
    network["PATCH " + endpoint] = () => {
      written = true
      return { body: {} }
    }
    const app = await open("./ChatFixture.tsx", {
      platform: "macos", network, storage: { "lotus.backend": base, ["lotus.session." + base]: "one" },
    })
    await app.waitFor("text:初始标题")
    await app.waitUntil(() => app.enabled("id:reference-work"))
    await app.press("id:reference-work")
    await app.waitFor("text:核对工单")
    dated = true
    await app.press("id:" + action)
    await app.waitUntil(() => !app.shows("text:进行中"))
    expect(app.requests().some(request => request.method === "PATCH")).toBe(false)
    await app.waitFor("text:旧稿已隔离")
    expect(app.shows("text:未引用工单")).toBe(true)
    expect(app.requests().some(request => request.method === "POST")).toBe(false)
  })
