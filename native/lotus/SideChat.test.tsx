import { expect, test, type App, type OpenOptions } from "nsh/test"
import { sideReference } from "./SideReference"
import { api, bootstrap, composerApp, root, type Routes } from "./composerHarness"

const list = api + "sessions?kind=root&limit=60&offset=0", detail = api + "sessions/one"
const endpoint = detail + "/side-chat", history = api + "history/one"
const original = { id: "m", role: "user", content: "原文", created_at: root.created_at }
test("a side reference accepts displayed assistant text across Markdown and rejects unrelated selections", () => {
  const answer = { ...original, role: "assistant" as const, historyIndex: 5, content: "Review **two** files today" }
  const ids = [answer.id]
  const excerpt = "Review two files"
  const selected = sideReference(answer, ids, excerpt)
  expect(selected?.text).toBe(excerpt)
  expect(selected?.original).toBe(answer.content)
  expect(selected?.index).toBe(5)
  expect(sideReference(answer, ids, "Review three files")).toBeUndefined()
  expect(sideReference({ ...answer, role: "user" }, ids, excerpt)).toBeUndefined()
  expect(sideReference(answer, [answer.id, answer.id], excerpt)).toBeUndefined()
  expect(sideReference(answer, ids)?.text).toBe(answer.content)
})

async function askAbout(app: App, message: string) {
  const trigger = "id:message-actions-" + message
  const action = "id:message-menu-" + message + "-side"
  await app.waitUntil(() => app.enabled(trigger))
  await app.press(trigger)
  await app.waitFor(action)
  await app.press(action)
}

const words = "原文的引用\n/goal stay quoted"
const turn = {
  id: "t", message: "问题", answer: words, status: "completed",
  quote: { message_id: original.id, text: original.content },
}
const chat = { id: "c", model: { model: "alpha", provider: "local" }, turns: [turn], preview: "" }
const source = { source_generation: "first", side_chat: chat }
const page = (messages = [original]) => ({
  session_id: "one", is_delta: false, history_start_index: 0, total_message_count: messages.length,
  next_before_message_id: null, messages,
})
const editor = "id:message-input", quote = "id:side-quote-t", locate = "id:side-source-t"
const shown = (app: App) => app.shows("id:side-question")
const completion = api + "chat/draft-completion"
const verifiedCompletion = new WeakSet<App>()
const writes = (app: App) => app.requests().filter(r => r.method !== "GET")
  .slice(verifiedCompletion.has(app) ? 1 : 0)
  .map(({ method, url, body }) => ({ method, url, body }))
const noWrite = (app: App) => expect(writes(app)).toEqual([])
const visit = async (routes: Routes = {}, width = 1120, locale = "zh-CN", draft = "", clock?: OpenOptions["clock"]) => {
  const app = await composerApp("one", {
    [list]: { body: { sessions: [root], total: 1, features: ["session_side_chat"] } },
    [history]: { body: page() },
    [endpoint]: { body: source },
    ["POST " + completion]: { body: { suffix: "" } },
    ...routes,
  }, { "lotus.preferences.v1": JSON.stringify({ locale, completion: true }) }, "./ConnectedAppFixture.tsx",
    undefined, false, clock)
  await app.waitFor("text:First session")
  if (draft) {
    await app.type(editor, draft)
    // A focused, ordinary draft can request completion before the side panel
    // opens. Verify that request in full instead of racing the 700 ms timer.
    if (draft.length > 1 && !draft.startsWith("/")) {
      await app.waitUntil(() => writes(app).length > 0)
      expect(writes(app)).toEqual([{ method: "POST", url: completion, body: JSON.stringify({ draft, session_id: "one" }) }])
      verifiedCompletion.add(app)
    }
  }
  await app.setViewport(width, 760)
  if (width < 768) {
    await app.press("id:more-chat")
    await app.press("id:chat-menu-side")
  } else await app.press("id:side-chat")
  await app.waitFor("id:side-question")
  noWrite(app)
  return app
}

for (const width of [360, 1280]) test("side response appends once to an editable main draft at " + width, async () => {
  const app = await visit({}, width, "zh-CN", "先保留我的内容")
  await app.waitFor("text:问题")
  await app.type("id:side-question", "另一个未发送问题")
  expect(app.enabled(quote)).toBe(true)
  expect(app.accessibility(quote)?.label).toBe("引用到主输入框")
  await app.press(quote)
  const result = "先保留我的内容\n\n> 原文的引用\n> /goal stay quoted"
  await app.waitUntil(() => app.value(editor) === result)
  expect(shown(app)).toBe(width >= 768)
  await app.keyboard.press("x")
  expect(app.value(editor)).toBe(result + "x")
  if (width > 768) {
    expect(app.value("id:side-question")).toBe("另一个未发送问题")
    await app.press("id:close-panel")
    await app.waitFor("id:side-question", { state: "gone" })
  }
  // Exercise both timers with a focused main editor and the panel closed.
  await app.type(editor, "")
  await app.keyboard.press("meta+down")
  await app.keyboard.press("y")
  expect(app.value(editor)).toBe(result + "xy")
  await app.wait(1100)
  expect(JSON.stringify(app.storage()).includes("stay quoted")).toBe(false)
  expect(JSON.stringify(app.storage()).includes("另一个未发送问题")).toBe(false)
  noWrite(app)
})

for (const [width, destination] of [[360, "main"], [1280, "main"], [1280, "side"]] as const)
  test("the next key after a side quote goes to the " + destination + " editor at " + width, async () => {
    const app = await visit({}, width, "zh-CN", "甲", {})
    const question = "id:side-question", clock = app.clock!
    await app.waitFor(quote)
    await app.type(question, "乙")
    await app.waitUntil(() => app.enabled(quote))
    // Hold the next display frame while the verified quote becomes visible.
    // Device targets own their frames and still exercise the same keystrokes.
    try {
      clock.pause()
    } catch (error) {
      if ((error as { code?: string }).code !== "ERR_NSH_TEST_UNSUPPORTED") throw error
    }
    await app.press(quote)
    const result = "甲\n\n> 原文的引用\n> /goal stay quoted"
    await app.waitUntil(() => app.value(editor) === result)
    if (destination === "side") {
      await app.waitUntil(() => app.enabled(question))
      await app.type(question, "丙")
      expect(app.value(question)).toBe("乙丙")
      // Cross the frame that used to move focus away from the user's new edit.
      await clock.runFor(20)
    }
    await app.keyboard.press("x")
    expect(app.value(editor)).toBe(destination === "main" ? result + "x" : result)
    expect(shown(app)).toBe(width === 1280)
    if (shown(app)) expect(app.value(question)).toBe(destination === "side" ? "乙丙x" : "乙")
    noWrite(app)
  })

test("a side reference can reveal an older, verified main message without changing the draft", async () => {
  const older = history + "?limit=100&before_message_id=1.page"
  const rows = Array.from({ length: 30 }, (_, n) => ({ ...original, id: "r" + n, content: "row " + n }))
  const app = await visit({
    [history]: { body: { ...page(rows), history_start_index: 1, total_message_count: rows.length + 1,
      next_before_message_id: "1.page" } },
    [older]: { body: page() },
  }, 420, "zh-CN", "还没写完")
  await app.waitFor("text:问题")
  await app.press(locate)
  await app.waitUntil(() => !shown(app))
  await app.waitFor("id:user-m")
  await app.waitUntil(() => {
    const row = app.layout("id:user-m"), viewport = app.layout("id:transcript")
    return !!row && !!viewport && row.y >= viewport.y - 1 && row.y < viewport.y + viewport.height
  })
  expect(app.value(editor)).toBe("还没写完")
  expect(app.requests().filter(r => r.url === older).length).toBe(1)
  noWrite(app)
})

for (const change of ["body", "index", "role", "scope", "clear", "control", "saved"]) {
  test("a queued side source checks its original identity after history refresh · " + change, async () => {
    const older = history + "?limit=100&before_message_id=1.page"
    const saved = change === "saved"
    let release!: () => void, refresh = false
    const gate = new Promise<void>(resolve => { release = resolve })
    const baseline = Array.from({ length: 16 }, (_, n) => ({ ...original, id: "r" + n, content: "row " + n }))
    const app = await composerApp("one", {
      [list]: { body: { sessions: [root], total: 1, features: ["session_side_chat"] } },
      [endpoint]: { body: source },
      [detail]: () => ({ headers: { etag: '"1"' }, body: { session: refresh && change === "scope"
        ? { ...root, title: "Updated", permission_mode: "auto" } : root } }),
      [history]: () => {
        const messages = [...baseline, original]
        if (refresh) {
          messages[0] = { ...messages[0], content: "refreshed" }
          if (change === "body") messages[16] = { ...original, content: "different" }
          if (change === "role") messages[16] = { ...original, role: "assistant" }
          if (change === "index" || saved) messages.splice(14, 0, messages.pop()!)
        }
        return { body: { ...page(messages), history_start_index: 1, total_message_count: messages.length + 1,
          next_before_message_id: "1.page" } }
      },
      [older]: async () => {
        await gate
        return { body: page([{ ...original, id: "older", content: "Older" }]) }
      },
    }, { "lotus.preferences.v1": JSON.stringify({ locale: "zh-CN", completion: false }) }, "./SideSeekFixture.tsx")
    await app.waitFor("id:side-question")
    await app.type(editor, "未发送")
    if (!saved) {
      await askAbout(app, "m")
    }
    const reveal = saved ? locate : "id:side-reveal-pending"
    await app.waitFor(reveal)
    const target = change === "role" ? "id:assistant-m" : "id:user-m"
    const visible = (id: string) => {
      const row = app.layout(id), viewport = app.layout("id:transcript")
      return !!row && !!viewport && row.y >= viewport.y && row.y + row.height <= viewport.y + viewport.height
    }
    try {
      await app.press("id:show-first")
      await app.waitUntil(() => visible("id:load-earlier") && app.enabled("id:load-earlier"))
      await app.press("id:load-earlier")
      await app.waitUntil(() => app.requests().some(r => r.url === older))
      await app.press(reveal)
      await app.waitFor("text:Queued")
      if (change === "clear") await app.press("id:side-unquote")
      refresh = true
      await app.press("id:refresh-current")
      await app.waitFor("text:refreshed")
      if (change === "scope") await app.waitFor("text:Updated")
      await app.waitFor(target)
      expect(visible(target)).toBe(false)
    } finally {
      release()
    }
    await app.waitFor("id:user-older")
    await app.waitFor("text:Idle")
    await app.waitFor(target)
    if (change === "control" || saved) await app.waitUntil(() => visible(target))
    else await app.wait(225)
    expect(visible(target)).toBe(change === "control" || saved)
    expect(app.value(editor)).toBe("未发送")
    expect(JSON.stringify(app.storage()).includes(original.content)).toBe(false)
    expect(app.requests().filter(r => r.url === older).length).toBe(1)
    noWrite(app)
  })
}

for (const error of ["generation", "chat", "turn", "answer", "status", "duplicate", "offline"]) {
  test("quote waits for a matching side reply · " + error, async () => {
    let count = 0
    const replacement = {
      generation: { ...source, source_generation: "new" },
      chat: { ...source, side_chat: { ...chat, id: "new" } },
      turn: { ...source, side_chat: { ...chat, turns: [{ ...turn, id: "other" }] } },
      answer: { ...source, side_chat: { ...chat, turns: [{ ...turn, answer: "updated" }] } },
      status: { ...source, side_chat: { ...chat, turns: [{ ...turn, status: "failed" }] } },
      duplicate: { ...source, side_chat: { ...chat, turns: [turn, turn] } },
      offline: null,
    }[error]
    const app = await visit({
      [endpoint]: () => ++count === 1 ? { body: source } : replacement ? { body: replacement } : { error: "offline" },
    }, 1120, "zh-CN", "保留")
    await app.waitFor(quote)
    await app.press(quote)
    await app.waitFor("text:找不到原消息。")
    expect(app.value(editor)).toBe("保留")
    expect(app.count(quote)).toBe(0)
    expect(count).toBe(2)
    noWrite(app)
  })
}

for (const [cause, change] of [
  ["workspace", { workspace_path: "/other" }], ["model", { model: "changed" }],
  ["authority", { root_tool_authority_revision: 18 }], ["root", { root_mode_birth_token: "45".repeat(32) }],
  ["parent", { parent_session_id: "other" }],
] as const) {
  test("a changed main conversation requires reopening the side chat · " + cause, async () => {
    let changed = false
    const app = await visit({
      [detail]: () => ({ headers: { etag: '"1"' }, body: { session: changed ? { ...root, ...change } : root } }),
    }, 1120, "zh-CN", "简短")
    await app.waitFor(quote)
    changed = true
    await app.press(quote)
    await app.waitFor("text:找不到原消息。")
    expect(app.value(editor)).toBe("简短")
    noWrite(app)
  })
}

test("a slow read never overwrites a newer draft", async () => {
  let calls = 0
  const app = await visit({
    [endpoint]: () => ({ body: source, delay: ++calls === 1 ? 0 : 650 }),
  }, 1280, "zh-CN", "甲")
  await app.waitFor(quote)
  await app.press(quote)
  await app.waitUntil(() => calls === 2)
  await app.type(editor, "乙")
  const pending = app.value(editor)
  await app.waitFor("text:主草稿暂时不可引用，已保留原内容。")
  expect(app.value(editor)).toBe(pending)
  noWrite(app)
})

test("closing a pending side panel cancels an insertion even on immediate reopen", async () => {
  let calls = 0
  const app = await visit({
    [endpoint]: () => ({ body: source, delay: ++calls === 2 ? 650 : 0 }),
  }, 1280, "zh-CN", "甲")
  await app.waitFor(quote)
  await app.press(quote)
  await app.waitUntil(() => calls === 2)
  await app.press("id:close-panel")
  await app.press("id:side-chat")
  await app.waitFor(quote)
  await app.wait(750)
  expect(app.value(editor)).toBe("甲")
  noWrite(app)
})

test("an existing slash command stays separate from an answer", async () => {
  const app = await visit({}, 1280, "zh-CN", "/goal hello")
  await app.waitFor(quote)
  expect(app.enabled(quote)).toBe(false)
  expect(app.value(editor)).toBe("/goal hello")
  noWrite(app)
})

test("the main input never receives a partial reply", async () => {
  const app = await visit({ [endpoint]: { body: {
    ...source, side_chat: { ...chat, turns: [{ ...turn, status: "interrupted" }] },
  } } })
  await app.waitFor("text:问题")
  expect(app.count(quote)).toBe(0)
  noWrite(app)
})

test("a root that does not advertise side chat can read a legacy reply without transferring it", async () => {
  const app = await visit({ [list]: { body: { sessions: [root], total: 1 } } })
  await app.waitFor("text:问题")
  expect(app.count(quote)).toBe(0)
  expect(app.count(locate)).toBe(0)
  noWrite(app)
})

for (const [locale, label] of [
  ["zh-CN", "引用到主输入框"], ["en-US", "Quote in main draft"],
  ["fr-FR", "Citer dans le brouillon principal"], ["hi-IN", "मुख्य ड्राफ़्ट में उद्धृत करें"],
  ["ja-JP", "メインの下書きに引用"], ["zh-TW", "引用到主輸入框"],
]) {
  test("compact quote controls have translated accessible labels · " + locale, async () => {
    const app = await visit({}, 360, locale)
    await app.waitFor(quote)
    expect(app.accessibility(quote)?.label).toBe(label)
    for (const selector of [quote, locate]) {
      const frame = app.layout(selector)!
      expect(frame.width > 0 && frame.x >= 0 && frame.x + frame.width <= 360).toBe(true)
    }
    noWrite(app)
  })
}

test("the owner can lose access during a read without releasing the answer", async () => {
  let authorized = true, action = false
  const app = await visit({
    [api + "bootstrap"]: () => authorized ? bootstrap : { status: 403, body: {} },
    [endpoint]: () => {
      if (action) authorized = false
      return { body: source }
    },
  }, 1280, "zh-CN", "保留")
  await app.waitFor(quote)
  action = true
  await app.press(quote)
  await app.waitFor("text:找不到原消息。")
  expect(app.count(quote)).toBe(0)
  expect(app.value(editor)).toBe("保留")
  noWrite(app)
})

test("a removed main message never guesses at a matching excerpt", async () => {
  const app = await visit({ [history]: { body: page([{ ...original, id: "other" }]) } }, 420)
  await app.waitFor(locate)
  await app.press(locate)
  await app.waitFor("text:找不到原消息。")
  expect(app.value(editor)).toBe("")
  noWrite(app)
})

test("repeated message identifiers are not navigation targets", async () => {
  const app = await visit({ [history]: { body: page([original, { ...original, content: "另一条消息" }]) } }, 420)
  await app.waitFor(locate)
  await app.press(locate)
  await app.waitFor("text:找不到原消息。")
  noWrite(app)
})

test("an explicit side-chat question can quote a message outside the recent picker", async () => {
  const replies = Array.from({ length: 22 }, (_, n) => ({
    ...original, id: "m" + n, content: "消息 " + n,
  }))
  const app = await visit({
    [history]: { body: page([...replies, original]) },
    ["POST " + endpoint + "/turns"]: { error: "offline" },
  }, 1280, "zh-CN", "主草稿")
  await app.waitFor("id:side-question")
  await app.type("id:side-question", "保留问题")
  await app.press("id:close-panel")
  await askAbout(app, "m0")
  await app.waitFor("id:side-reference")
  expect(app.value("id:side-question")).toBe("保留问题")
  expect(app.value(editor)).toBe("主草稿")
  noWrite(app)
  await app.waitUntil(() => app.enabled("id:side-send"))
  await app.press("id:side-send")
  await app.waitUntil(() => writes(app).length > 0)
  expect(writes(app).map(r => [r.method, r.url])).toEqual([["POST", endpoint + "/turns"]])
  const payload = JSON.parse(writes(app)[0].body!)
  expect(payload.message).toBe("保留问题")
  expect(payload.quote).toEqual({ message_id: "m0", text: "消息 0" })
  expect(app.value(editor)).toBe("主草稿")
})

test("starting a side question never replaces an unsent one with a slash command", async () => {
  const app = await visit({}, 1280)
  await app.type("id:side-question", "我写了一半")
  await app.press("id:close-panel")
  await app.type(editor, "/side 不替换")
  await app.press("id:send")
  await app.waitFor("id:side-question")
  expect(app.value("id:side-question")).toBe("我写了一半")
  expect(app.value(editor)).toBe("/side 不替换")
  noWrite(app)
})

for (const mismatch of ["message", "quote", "generation", "reopened"]) {
  test("a side receipt cannot acknowledge another question · " + mismatch, async () => {
    let id = ""
    const response = () => ({
      ...chat,
      turns: [turn, {
        ...turn, id, message: mismatch === "message" || mismatch === "reopened" ? "另一个问题" : "待核对的原提问",
        quote: mismatch === "quote" ? turn.quote : null, answer: "其他回执",
      }],
    })
    const app = await visit({
      [endpoint]: () => ({ body: id ? { ...source, side_chat: response() } : source }),
      ["POST " + endpoint + "/turns"]: req => {
        id = JSON.parse(req.body!).id
        return mismatch === "reopened" ? { error: "lost" } : {
          body: { side_chat: response(), source_generation: mismatch === "generation" ? "other" : "first" },
        }
      },
    }, 1280)
    await app.waitFor(quote)
    await app.type("id:side-question", "待核对的原提问")
    await app.waitUntil(() => app.enabled("id:side-send"))
    await app.press("id:side-send")
    await app.waitUntil(() => !!id && app.enabled("id:side-question"))
    if (mismatch === "reopened") {
      await app.press("id:close-panel")
      await app.press("id:side-chat")
      await app.waitFor("id:side-question")
      await app.waitUntil(() => app.requests().filter(req => req.url === endpoint).length >= 2 && app.enabled("id:side-question"))
    }
    expect(app.value("id:side-question")).toBe("待核对的原提问")
    expect(app.requests().filter(req => req.method === "POST").length).toBe(1)
    expect(app.value(editor)).toBe("")
  })
}
test("long quotes share the exact visible UTF-8 prefix and never submit without review", async () => {
  const message = { ...original, content: "🙂".repeat(1023) + "a界🌙" }
  const app = await visit({
    [history]: { body: page([message]) },
    ["POST " + endpoint + "/turns"]: { error: "lost" },
  }, 1280)
  await app.waitFor(quote)
  await app.press("id:close-panel")
  await askAbout(app, "m")
  await app.waitFor("id:side-quote-prefix")
  const expected = message.content.slice(0, -2)
  expect(app.texts().includes(expected)).toBe(true)
  noWrite(app)
  await app.type("id:side-question", "引用已核对")
  await app.waitUntil(() => app.enabled("id:side-send"))
  await app.press("id:side-send")
  const submit = () => app.requests().filter(r => r.method === "POST")
  await app.waitUntil(() => submit().length === 1)
  expect(JSON.parse(submit()[0].body!).quote).toEqual({ message_id: "m", text: expected })
})

for (const replaced of [false, true]) {
  test("a restored side panel waits for the lifetime of its main conversation · " + replaced, async () => {
    const other = { ...root, id: "two", title: "Second session", root_mode_birth_token: "45".repeat(32) }
    let withheld = false, started = false, release = () => {}
    const gate = new Promise<void>(r => { release = r })
    const app = await visit({
      [list]: { body: { sessions: [root, other], total: 2, features: ["session_side_chat"] } },
      [detail]: async () => {
        if (withheld) {
          started = true
          await gate
        }
        const session = withheld && replaced ? { ...root, root_mode_birth_token: "89".repeat(32) } : root
        return { headers: { etag: '"1"' }, body: { session } }
      },
      [endpoint]: () => ({ body: withheld && replaced ? { ...source, side_chat: null } : source }),
    }, 1280)
    await app.waitFor(quote)
    await app.type("id:side-question", "仅第一段对话")
    await app.press("id:session-two")
    await app.waitFor("text:Second session")
    await app.waitFor(quote, { state: "gone" })
    const reads = () => app.requests().filter(r => r.url === endpoint).length
    const before = reads()
    withheld = true
    try {
      await app.press("id:session-one")
      await app.waitUntil(() => started)
      expect(shown(app)).toBe(false)
      expect(reads()).toBe(before)
    } finally {
      release()
    }
    if (replaced) {
      await app.waitUntil(() => app.requests().filter(r => r.url === detail).length >= 3)
      await app.waitFor("id:side-loading", { state: "gone" })
      await app.waitUntil(() => shown(app) || app.shows("id:side-chat"))
      if (!shown(app)) await app.press("id:side-chat")
      await app.waitFor("id:side-question")
      expect(app.value("id:side-question")).toBe("")
      expect(app.count(quote)).toBe(0)
    } else {
      await app.waitFor(quote)
      expect(app.value("id:side-question")).toBe("仅第一段对话")
    }
    noWrite(app)
  })
}

test("a slow quote read cannot strand the last running side reply", async () => {
  let checking = false, finished = false
  const app = await visit({
    [endpoint]: () => {
      const tail = { ...turn, id: "tail", quote: null, status: finished ? "completed" : "running",
        answer: finished ? "末尾已完成" : "" }
      const delay = checking && !finished ? 1850 : 0
      if (checking) finished = true
      return { delay, body: { ...source, side_chat: { ...chat, turns: [turn, tail], preview: "尾部片段" } } }
    },
  }, 1280)
  await app.waitFor(quote)
  expect(app.shows("text:尾部片段")).toBe(true)
  checking = true
  await app.press(quote)
  await app.waitUntil(() => !!app.value(editor), { timeout: 5000 })
  await app.waitFor("text:末尾已完成", { timeout: 4200 })
  expect(app.enabled("id:side-question")).toBe(true)
  expect(app.value(editor)).toBe("> 原文的引用\n> /goal stay quoted")
  noWrite(app)
})

const selectable = "one two three four five six seven eight nine ten"
for (const role of ["user", "assistant"]) {
  test("selecting part of a main " + role + " quotes only those characters", async () => {
    const content = role === "assistant" ? "WideWords".repeat(7) : selectable
    const app = await visit({
      [history]: { body: page([{ ...original, content, role }]) },
    }, 1280)
    await app.waitFor(quote)
    await app.press("id:close-panel")
    await app.drag("id:" + role + "-m", { x: -63 })
    const action = "id:side-ask-selected"
    await app.waitFor(action)
    // On a locked Mac, NSH 0.11.1 can deliver the synthetic center press
    // above this popup. Stay inside the lower half of the selection action.
    const button = app.layout(action)!
    expect(button.hidden || button.clipped).toBe(false)
    expect(button.width > 0 && button.height >= 32).toBe(true)
    await app.press(action, { position: { x: button.width / 2, y: button.height * 0.75 } })
    await app.waitFor("id:side-reference")
    const reference = app.texts("id:side-reference")
    expect(reference.length).toBe(1)
    const picked = reference[0]
    expect(picked.length >= 3 && picked.length < content.length && content.includes(picked)).toBe(true)
    noWrite(app)
  })
}
test("selecting part of a side answer never appends the whole answer", async () => {
  const app = await visit({
    [endpoint]: { body: { ...source, side_chat: { ...chat, turns: [{ ...turn, answer: selectable }] } } },
  }, 1280, "zh-CN", "原草稿")
  await app.waitFor(quote)
  await app.drag("id:side-answer-t", { x: -56 })
  await app.waitFor("id:side-return-selected")
  await app.press("id:side-return-selected")
  const prefix = "原草稿\n\n> "
  await app.waitUntil(() => !!app.value(editor)?.startsWith(prefix))
  const result = app.value(editor)!.slice(prefix.length)
  expect(selectable.includes(result) && result.length > 0 && result !== selectable).toBe(true)
  noWrite(app)
})

// An older host may support side questions without the capability used
// for quoting into the main editor. An unavailable initial bootstrap also
// leaves that transfer disabled. Neither case may skip the send preflight.
for (const [cause, change, allow] of [
  ["startup offline", { model_ref: { provider: "other", model: "alpha" } }, false],
  ["startup recovered", {}, true],
  ["provider", { provider: "other" }, false],
  ["model", { model: "other" }, false],
  ["project", { project_id: "other" }, false],
  ["workspace", { workspace_path: "/other" }, false],
  ["permission", { permission_mode: "auto" }, false],
  ["inherited permission", { supervisor_dispatch_inherits_permission_mode: true }, false],
  ["mode", { thinking_mode: "ultra", root_orchestration_only: true }, false],
  ["epoch", { root_mode_transition_epoch: 8 }, false],
  ["authority", { root_tool_authority_revision: 17 }, false],
  ["parent", { parent_session_id: "new-parent" }, false],
  ["token", { root_mode_birth_token: "51".repeat(32) }, false],
  ["legacy", { title: "New title" }, true],
] as const) {
  test("first side question rechecks its destination without a transfer grant · " + cause, async () => {
    const startup = cause.startsWith("startup")
    const initial = { ...root, root_tool_authority_revision:
      cause === "legacy" || cause === "epoch" ? undefined : root.root_tool_authority_revision }
    let sending = false, checked = false
    const app = await visit({
      [api + "bootstrap"]: () => startup && !sending ? { status: 503 } : bootstrap,
      [list]: { body: { sessions: [initial], total: 1, features: startup ? ["session_side_chat"] : [] } },
      [detail]: () => {
        if (sending) checked = true
        return { headers: { etag: sending ? '"2"' : '"1"' },
          body: { session: sending ? { ...initial, ...change } : initial } }
      },
      [endpoint]: { body: { source_generation: "first", side_chat: null } },
      ["POST " + endpoint + "/turns"]: { error: "offline" },
    })
    await app.waitUntil(() => app.enabled("id:side-question"))
    await app.type("id:side-question", "keep first question")
    await app.waitUntil(() => app.enabled("id:side-send"))
    sending = true
    await app.press("id:side-send")
    await app.waitUntil(() => checked && app.enabled("id:side-question"))
    expect(app.value("id:side-question")).toBe("keep first question")
    expect(writes(app).map(req => req.url)).toEqual(allow ? [endpoint + "/turns"] : [])
    expect(app.shows("id:side-acknowledge")).toBe(allow)
  })
}

for (const change of ["permission", "model"]) {
  test("a stale side pane explains how to recheck a changed session · " + change, async () => {
    let changed = false, page = 0, reads = 0
    const next = { ...root, title: "Fresh title", ...(change === "permission" ? { permission_mode: "auto" }
      : { model_ref: { provider: "replacement", model: "alpha" } }) }
    const app = await composerApp("one", {
      [list]: { body: { sessions: [root], total: 1, features: [] } },
      [history]: () => ({ body: { session_id: "one", messages: [
        { id: "tick", role: "assistant", content: "Read " + ++page, created_at: root.created_at },
      ] } }),
      [detail]: () => ({ body: { session: changed ? next : root }, headers: { etag: changed ? '"2"' : '"1"' } }),
      [endpoint]: () => {
        reads++
        return { body: { source_generation: "first", side_chat: null } }
      },
      ["POST " + endpoint + "/turns"]: { error: "offline" },
    }, { "lotus.preferences.v1": JSON.stringify({ locale: "en-US", completion: false }) }, "./RichAnswerVisitFixture.tsx")
    await app.waitFor("text:First session")
    await app.setViewport(1280, 760)
    await app.press("id:side-chat")
    const question = "id:side-question", send = "id:side-send"
    await app.waitFor(question)
    await app.waitUntil(() => app.enabled(question))
    await app.type(question, "Keep my question")
    changed = true
    await app.keyboard.press("mod+j")
    await app.waitFor("text:Read 2")
    await app.waitFor("text:Fresh title")
    for (const reload of [false, true]) {
      const before = reads
      if (reload) await app.press("id:reload-pane")
      await app.waitUntil(() => (!reload || reads > before) && app.enabled(send))
      await app.press(send)
      await app.waitUntil(() => app.enabled(question) && app.shows("id:panel-error"))
      noWrite(app)
      expect(app.value(question)).toBe("Keep my question")
      expect(app.shows("text:The main chat settings changed. Reopen the main chat and review the side chat before sending.")).toBe(true)
    }
    await app.press("id:close-panel")
    await app.press("id:side-chat")
    await app.waitFor(question)
    await app.waitUntil(() => app.enabled(send))
    expect(app.value(question)).toBe("Keep my question")
    noWrite(app)
    await app.press(send)
    await app.waitFor("id:side-acknowledge")
    expect(writes(app).map(r => r.url)).toEqual([endpoint + "/turns"])
  })
}

for (const changed of ["before return", "during receipt check", "unchanged"]) {
  test("an unconfirmed first side turn stays bound across session switches · changed=" + changed, async () => {
    const other = { ...root, id: "two", title: "Second session", root_mode_birth_token: "45".repeat(32) }
    let returning = false, retrying = false, switched = false, reads = 0
    const app = await visit({
      [list]: { body: { sessions: [root, other], total: 2, features: ["session_side_chat"] } },
      [detail]: () => ({ headers: { etag: returning ? '"2"' : '"1"' },
        body: { session: switched ? { ...root, provider: "other" } : root } }),
      [endpoint]: () => {
        reads++
        if (retrying && changed === "during receipt check") switched = true
        return { body: { source_generation: "first", side_chat: null } }
      },
      ["POST " + endpoint + "/turns"]: { error: "lost" },
    }, 1280)
    await app.waitUntil(() => app.enabled("id:side-question"))
    await app.type("id:side-question", "keep first question")
    await app.waitUntil(() => app.enabled("id:side-send"))
    await app.press("id:side-send")
    await app.waitFor("id:side-acknowledge")
    const original = writes(app)
    expect(original.length).toBe(1)
    await app.press("id:session-two")
    await app.waitFor("id:manage-drafts")
    returning = true
    switched = changed === "before return"
    await app.press("id:session-one")
    await app.waitFor("id:side-acknowledge")
    await app.waitUntil(() => app.enabled("id:side-send"))
    const before = reads
    retrying = true
    await app.press("id:side-send")
    await app.waitUntil(() => reads > before && app.enabled("id:side-question"))
    expect(writes(app)).toEqual(changed === "unchanged" ? [...original, ...original] : original)
    expect(app.shows("text:主会话设置已变更。请重新进入主会话，打开侧聊核对后再发送。")).toBe(false)
    expect(app.value("id:side-question")).toBe("keep first question")
    expect(app.shows("id:side-acknowledge")).toBe(true)
  })
}

test("an existing side chat keeps its own model after the main route was changed", async () => {
  const app = await visit({
    [detail]: { headers: { etag: '"3"' }, body: { session: { ...root, provider: "other", model: "beta" } } },
    ["POST " + endpoint + "/turns"]: { error: "offline" },
  })
  await app.waitFor(quote)
  await app.type("id:side-question", "continue")
  await app.waitUntil(() => app.enabled("id:side-send"))
  await app.press("id:side-send")
  await app.waitFor("id:side-acknowledge")
  expect(writes(app).length).toBe(1)
  const payload = JSON.parse(writes(app)[0].body!)
  expect(payload.expected_chat_id).toBe(chat.id)
  expect(payload.previous_turn_id).toBe(turn.id)
  expect(payload.model).toBeUndefined()
  expect(payload.provider).toBeUndefined()
})

for (const failure of ["owner", "actor", "receipt-owner"]) {
  test("a changed host cannot authorize a side question or clear the draft · " + failure, async () => {
    let action = false, wrote = false
    const app = await visit({
      [api + "bootstrap"]: () => action && (failure === "owner" || (failure === "receipt-owner" && wrote))
        ? { status: 403 } : bootstrap,
      [detail]: () => ({ headers: { etag: '"1"' }, body: { session: action && failure === "actor"
        ? { ...root, root_mode_birth_token: "44".repeat(32) } : root } }),
      ["POST " + endpoint + "/turns"]: req => {
        wrote = true
        const message = JSON.parse(req.body!)
        return { body: { ...source, side_chat: { ...chat, turns: [turn,
          { ...message, status: "completed", answer: "不应显示", quote: null }] } } }
      },
    }, 1280)
    await app.waitFor(quote)
    await app.type("id:side-question", "原问题")
    await app.waitUntil(() => app.enabled("id:side-send"))
    action = true
    await app.press("id:side-send")
    await app.waitUntil(() => app.enabled("id:side-question"))
    expect(wrote).toBe(failure === "receipt-owner")
    expect(app.value("id:side-question")).toBe("原问题")
    expect(app.shows("text:不应显示")).toBe(false)
  })
}
for (const change of ["generation", "chat", "message", "quote", "matched"]) {
  test("a lost side receipt survives an empty draft until verified · " + change, async () => {
    let id = ""
    const other = { ...root, id: "two", title: "Second session", root_mode_birth_token: "45".repeat(32) }
    const app = await visit({
      [list]: { body: { sessions: [root, other], total: 2, features: ["session_side_chat"] } },
      [endpoint]: () => ({ body: id ? {
        source_generation: change === "generation" ? "next" : source.source_generation,
        side_chat: {
          ...chat, id: change === "chat" ? "replacement" : chat.id,
          turns: [turn, { ...turn, id, message: change === "message" ? "别的问题" : "我已发送",
            quote: change === "quote" ? turn.quote : null, answer: "重开已读取" }],
        },
      } : source }),
      ["POST " + endpoint + "/turns"]: req => {
        id = JSON.parse(req.body!).id
        return { error: "lost" }
      },
    }, 1280)
    await app.waitFor(quote)
    await app.type("id:side-question", "我已发送")
    await app.waitUntil(() => app.enabled("id:side-send"))
    await app.press("id:side-send")
    await app.waitFor("id:side-acknowledge")
    await app.clear("id:side-question")
    await app.press("id:close-panel")
    await app.press("id:side-chat")
    await app.waitFor("text:重开已读取")
    await app.waitUntil(() => app.enabled("id:side-question"))
    expect(app.value("id:side-question")).toBe("")
    expect(app.shows("id:side-acknowledge")).toBe(change !== "matched")
    await app.press("id:session-two")
    await app.waitFor("text:Second session")
    await app.waitFor("id:side-question", { state: "gone" })
    expect(app.shows("id:manage-drafts")).toBe(change !== "matched")
    expect(app.requests().filter(req => req.method === "POST").length).toBe(1)
  })
}

test("clearing an unconfirmed question preserves its review across sessions until explicitly dismissed", async () => {
  const other = { ...root, id: "two", title: "Second session", root_mode_birth_token: "45".repeat(32) }
  const app = await visit({
    [list]: { body: { sessions: [root, other], total: 2, features: ["session_side_chat"] } },
    ["POST " + endpoint + "/turns"]: { error: "lost" },
  }, 1280)
  await app.waitFor(quote)
  await app.type("id:side-question", "重看")
  await app.waitUntil(() => app.enabled("id:side-send"))
  await app.press("id:side-send")
  await app.waitUntil(() => app.enabled("id:side-question"))
  await app.clear("id:side-question")
  expect(app.value("id:side-question")).toBe("")
  await app.press("id:session-two")
  await app.waitFor("id:manage-drafts")
  await app.press("id:session-one")
  await app.waitFor("id:side-acknowledge")
  await app.press("id:side-acknowledge")
  await app.press("id:cancel")
  expect(app.shows("id:side-acknowledge")).toBe(true)
  await app.press("id:side-acknowledge")
  await app.press("id:confirm")
  await app.waitFor("id:side-acknowledge", { state: "gone" })
  await app.press("id:session-two")
  await app.waitFor("text:Second session")
  await app.waitFor("id:side-question", { state: "gone" })
  expect(app.shows("id:manage-drafts")).toBe(false)
  expect(app.requests().filter(req => req.method === "POST").length).toBe(1)
})

// Only the native field editor implements Undo. In the layout runtime,
// re-enter the cleared text through onChange and check the same policies.
const nativeUndo = (app: App) => app.screenshot().then(() => true, e => {
  if (!String(e).includes("a screenshot needs a real platform")) throw e
  return false
})

test("undo after clearing a side quote cannot restore it as an ordinary draft", async () => {
  const app = await visit({}, 1280, "zh-CN", "原有草稿")
  await app.waitFor(quote)
  await app.press(quote)
  await app.waitFor("id:save-draft")
  const before = app.value(editor)!
  await app.type(editor, "x")
  await app.keyboard.press("meta+a")
  await app.keyboard.press("backspace")
  expect(app.value(editor)).toBe("")
  if (await nativeUndo(app)) await app.keyboard.press("meta+z")
  else await app.type(editor, before)
  expect(app.value(editor)?.includes(before)).toBe(true)
  expect(app.shows("id:save-draft")).toBe(true)
  noWrite(app)
})

test("native editor history cannot reintroduce a side quote after leaving the main conversation", async () => {
  const other = { ...root, id: "two", title: "Second session", root_mode_birth_token: "45".repeat(32) }
  const app = await visit({
    [list]: { body: { sessions: [root, other], total: 2, features: ["session_side_chat"] } },
  }, 1280, "zh-CN", "另一份旧稿")
  await app.waitFor(quote)
  await app.press(quote)
  await app.waitFor("id:save-draft")
  await app.type(editor, "x")
  expect(app.value(editor)?.includes("> /goal stay quoted")).toBe(true)
  await app.keyboard.press("meta+a")
  await app.keyboard.press("backspace")
  expect(app.value(editor)).toBe("")
  await app.press("id:session-two")
  await app.waitFor(quote, { state: "gone" })
  await app.waitUntil(() => app.count("text:Second session") === 2 && app.shows(editor) && app.enabled(editor))
  expect(app.value(editor)).toBe("")
  noWrite(app)
  await app.type(editor, "other")
  // This new ordinary draft is eligible for prediction. Let it fire before
  // Undo so the cost of taking the native screenshot cannot decide the race.
  await app.waitUntil(() => writes(app).length > 0)
  const native = await nativeUndo(app)
  await app.keyboard.press("meta+z")
  await app.keyboard.press("meta+z")
  expect(app.value(editor)).toBe(native ? "" : "other")
  expect(app.shows("id:save-draft")).toBe(false)
  expect(writes(app)).toEqual([{ method: "POST", url: completion, body: JSON.stringify({ draft: "other", session_id: "two" }) }])
})

for (const status of ["failed", "stopped", "interrupted"]) {
  test("a deliberate retry uses the recorded side turn and keeps both drafts · " + status, async () => {
    let latest = { ...turn, status, answer: "" }
    let request: Record<string, unknown> | undefined
    const snapshot = () => ({ ...source, side_chat: { ...chat, turns: [latest] } })
    const app = await visit({
      [endpoint]: () => ({ body: snapshot() }),
      ["POST " + endpoint + "/turns"]: req => {
        request = JSON.parse(req.body!)
        latest = { ...turn, id: String(request!.id), answer: "重试完成" }
        return { body: snapshot() }
      },
    }, 1280, "zh-CN", "主会话草稿")
    await app.waitFor("id:side-retry-t")
    await app.type("id:side-question", "问题")
    await app.press("id:side-retry-t")
    await app.waitFor("text:重试完成")
    expect(request).toEqual({
      id: request?.id, expected_chat_id: chat.id, previous_turn_id: turn.id, source_generation: source.source_generation,
    })
    expect(!!request?.id && request?.id !== turn.id).toBe(true)
    expect(app.value(editor)).toBe("主会话草稿")
    expect(app.value("id:side-question")).toBe("问题")
    expect(app.shows("id:side-retry-" + request?.id)).toBe(false)
    expect(writes(app).map(r => [r.method, r.url])).toEqual([["POST", endpoint + "/turns"]])
  })
}

test("a lost retry reuses its request id and only retries the last failed side turn", async () => {
  const seen: string[] = []
  const failed = { ...turn, status: "failed", answer: "" }
  const app = await visit({
    [endpoint]: { body: { ...source, side_chat: { ...chat, turns: [{ ...failed, id: "older" }, failed] } } },
    ["POST " + endpoint + "/turns"]: req => {
      seen.push(JSON.parse(req.body!).id)
      return { error: "lost" }
    },
  }, 1280)
  await app.waitFor("id:side-retry-t")
  expect(app.shows("id:side-retry-older")).toBe(false)
  await app.press("id:side-retry-t")
  await app.waitFor("id:side-acknowledge")
  await app.press("id:side-retry-t")
  await app.waitUntil(() => seen.length === 2)
  expect(seen[0] === seen[1] && !!seen[0]).toBe(true)
})

test("a changed side tip requires review before retrying", async () => {
  let changed = false
  const app = await visit({
    [endpoint]: () => ({ body: { ...source, side_chat: { ...chat, turns: [
      { ...turn, status: changed ? "completed" : "failed", answer: changed ? "已由其他客户端重试" : "" },
    ] } } }),
  }, 1280)
  await app.waitFor("id:side-retry-t")
  changed = true
  await app.press("id:side-retry-t")
  await app.waitFor("id:side-retry-t", { state: "gone" })
  noWrite(app)
})

for (const replaced of [false, true]) {
  test("a selected answer across a poll checks snapshot identity · " + replaced, async () => {
    let next = false
    const app = await visit({
      [endpoint]: () => ({ body: { ...source, source_generation: next && replaced ? "new" : "first", side_chat: { ...chat,
        turns: [{ ...turn, answer: selectable },
          { ...turn, id: "tail", quote: null, status: next ? "completed" : "running", answer: next ? "第二轮完成" : "" }],
      } } }),
    }, 1280)
    await app.waitFor(quote)
    await app.drag("id:side-answer-t", { x: -56 })
    await app.waitFor("id:side-return-selected")
    next = true
    await app.waitFor("text:第二轮完成", { timeout: 6500 })
    await app.waitUntil(() => app.enabled("id:side-return-selected"))
    await app.press("id:side-return-selected")
    if (replaced) {
      await app.waitFor("text:找不到原消息。")
      expect(app.value(editor)).toBe("")
    } else {
      await app.waitUntil(() => !!app.value(editor))
      const text = app.value(editor)!
      expect(text.startsWith("> ") && text.length > 2 && text !== "> " + selectable).toBe(true)
    }
    noWrite(app)
  })
}

test("a visible quote that ends in a space at the byte limit is still exactly sendable", async () => {
  const content = "🙂".repeat(1023) + "界 end"
  const app = await visit({
    [history]: { body: page([{ ...original, content }]) },
    ["POST " + endpoint + "/turns"]: { error: "lost" },
  }, 1280)
  await app.waitFor(quote)
  await app.press("id:close-panel")
  await askAbout(app, "m")
  await app.waitFor("id:side-quote-prefix")
  await app.waitFor("id:side-reveal-pending")
  await app.type("id:side-question", "提问")
  await app.waitUntil(() => app.enabled("id:side-send"))
  await app.press("id:side-send")
  const call = () => app.requests().find(r => r.method === "POST")
  await app.waitUntil(() => !!call())
  expect(JSON.parse(call()!.body!).quote.text).toBe(content.slice(0, -3))
})

test("IME composition blocks appending a side answer until composition ends", async () => {
  const app = await visit({}, 1280, "zh-CN", "原稿")
  await app.waitFor(quote)
  await app.compose(editor, "zhong")
  expect(app.enabled(quote)).toBe(false)
  await app.compose(editor, "")
  await app.waitUntil(() => app.enabled(quote))
  expect(app.value(editor)).toBe("原稿")
  noWrite(app)
})

for (const mode of ["ordinary", "retype", "sent", "leave"]) {
  test("predictions and local draft recovery respect native edit history with the panel closed · " + mode, async () => {
    const other = { ...root, id: "two", title: "Second session", root_mode_birth_token: "45".repeat(32) }
    const app = await visit({
      [list]: { body: { sessions: [root, other], total: 2, features: ["session_side_chat"] } },
    }, 1280)
    await app.waitFor(quote)
    if (mode !== "ordinary") {
      await app.press(quote)
      await app.waitFor("id:save-draft")
      if (mode === "sent") {
        await app.press("id:send")
        await app.waitUntil(() => app.value(editor) === "" && app.enabled(editor))
      } else {
        await app.clear(editor)
        if (mode === "leave") {
          await app.press("id:session-two")
          await app.waitFor("id:side-question", { state: "gone" })
          await app.press("id:session-one")
          await app.waitFor("id:side-question")
        }
      }
    }
    await app.press("id:close-panel")
    await app.waitFor("id:side-question", { state: "gone" })
    const fresh = "ordinary everyday text typed in my editor"
    await app.type(editor, fresh)
    // Cross the prediction debounce with the editor focused and panel closed.
    const predictions = () => app.requests().filter(r => r.url === api + "chat/draft-completion")
    if (mode === "retype") await app.wait(1200)
    else await app.waitUntil(() => predictions().length > 0 && JSON.stringify(app.storage()).includes(fresh))
    expect(app.shows("id:save-draft")).toBe(mode === "retype")
    expect(predictions().length === 0).toBe(mode === "retype")
    expect(JSON.stringify(app.storage()).includes(fresh)).toBe(mode !== "retype")
    expect(JSON.stringify(app.storage()).includes("stay quoted")).toBe(false)
    expect(predictions().some(r => r.body?.includes("stay quoted"))).toBe(false)
  })
}
