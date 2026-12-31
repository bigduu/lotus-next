import { test, expect, type App } from "nsh/test"
import { api, composerApp, knownImageRoute, origin, root, type Routes } from "./composerHarness"
import { retentionKey } from "./DraftStorage"
import { callable, first as writer, network, origin as skillOrigin } from "./skillHarness"

const sid = "local-chat-456a4efa-dc7c-42e2-b5ef-b9c1383a824a"
const path = api + "sessions/" + sid
const profile = "ab".repeat(16)
const session = {
  id: sid, title: "Quick original", kind: "root", pinned: false, model: "alpha", provider: "local",
  created_at: "2026-12-19T09:59:30.123Z", activity: "terminal", is_running: false,
  live_model_selection: false, chat_transport: "local-jsonl", permission_mode: "default",
  thinking_mode: "standard", root_orchestration_only: false, has_pending_question: false,
}
const fixture: Routes = {
  ...knownImageRoute,
  [api + "execute/defaults"]: { body: { provider: "local", model: "alpha", default_session_permission_mode: "auto" } },
  [api + "sessions?kind=root&limit=60&offset=0"]: { body: { sessions: [session, root], total: 2 } },
  [path]: { body: { session } },
  [api + "history/" + sid]: { body: { session_id: sid, messages: [
    { id: "a", role: "assistant", created_at: session.created_at, content: "private previous answer" },
  ] } },
}
const open = (more: Routes = {}, selected = sid) => composerApp(selected, { ...fixture, ...more }, {}, undefined, profile)
const posts = (a: App) => a.requests().filter(r => r.method === "POST" && r.url.endsWith("/api/v1/chat"))
async function add(a: App) {
  await a.paste("id:message-input", { files: ["./fixtures/icon.png"] })
  await a.waitUntil(() => a.shows("id:photo-0") || a.shows("text:快速对话仅支持纯文字"))
  expect(a.shows("id:photo-0")).toBe(true)
}
async function move(a: App) {
  await a.waitUntil(() => a.enabled("id:move-photos"))
  await a.press("id:move-photos")
  await a.waitFor("id:return-photos")
  expect(a.shows("text:本机快速对话 · 仅支持纯文字")).toBe(false)
  expect(a.shows("text:private previous answer")).toBe(false)
  expect(a.shows("id:photo-0")).toBe(true)
  expect(a.shows("id:attach-file")).toBe(false)
}
async function ready(a: App) {
  await a.waitFor("text:Quick original")
  await a.type("id:message-input", "Look here")
  await add(a)
  expect(a.enabled("id:send")).toBe(false)
  expect(a.shows("id:move-photos")).toBe(true)
  expect(posts(a).length).toBe(0)
}

async function photoSkills(review: boolean, routes: Routes = {}) {
  const skills = Object.entries(network(routes)).map(([url, route]) => [url.replace(skillOrigin, origin), route])
  const a = await composerApp(review ? sid : "", {
    ...fixture, ...Object.fromEntries(skills),
  }, {}, "./ConnectedAppFixture.tsx")
  if (review) {
    await a.waitFor("id:quick-photo")
    await ready(a)
    await move(a)
  } else {
    await a.waitUntil(() => a.shows("id:message-input") && a.enabled("id:message-input"))
    await a.type("id:message-input", "Ordinary draft")
    await add(a)
  }
  await a.waitUntil(() => a.enabled("id:send"))
  await a.press("id:show-settings")
  await a.waitFor("id:tab-skills")
  await a.press("id:tab-skills")
  await a.waitFor("id:catalog-card-0")
  await a.press("id:catalog-card-0")
  await a.waitFor("id:skill-apply")
  await a.waitUntil(() => a.enabled("id:catalog-toggle"))
  return a
}

for (const action of ["send", "return"]) test("photo skills · a transfer stays ready to " + action, async () => {
  const a = await photoSkills(true)
  expect(a.enabled("id:skill-apply")).toBe(false)
  await a.press("id:settings-back")
  await a.waitFor("id:return-photos")
  expect(a.enabled("id:return-photos")).toBe(true)
  expect(a.enabled("id:send")).toBe(true)
  expect(a.value("id:message-input")).toBe("Look here")
  expect(a.shows("id:photo-0")).toBe(true)
  expect(posts(a).length).toBe(0)
  if (action === "return") {
    await a.press("id:return-photos")
    await a.waitFor("id:move-photos")
    expect(a.value("id:message-input")).toBe("Look here")
    expect(a.shows("id:photo-0")).toBe(true)
    expect(posts(a).length).toBe(0)
  } else {
    await a.press("id:send")
    await a.waitUntil(() => posts(a).length === 1 && !a.shows("id:return-photos"))
    const body = JSON.parse(posts(a)[0].body!)
    expect(body.session_id).toBe(undefined)
    expect(body.message).toBe("Look here")
    expect(body.images.length).toBe(1)
    expect(body.selected_skill_ids).toBe(undefined)
  }
})

test("photo skills · an ordinary image draft still accepts a verified skill", async () => {
  const a = await photoSkills(false)
  await a.press("id:skill-apply")
  await a.waitFor("id:remove-skill-writer")
  expect(a.value("id:message-input")).toBe("Ordinary draft")
  expect(a.shows("id:photo-0")).toBe(true)
  expect(a.enabled("id:send")).toBe(true)
  expect(posts(a).length).toBe(0)
})

test("photo skills · late verification cannot attach to a different transfer", async () => {
  let release!: () => void, reading = false, replied = false
  const held = new Promise<void>((resolve) => { release = resolve })
  const a = await photoSkills(false, {
    [callable]: async () => {
      reading = true
      await held
      replied = true
      return { body: { skills: [writer] } }
    },
  })
  try {
    await a.press("id:skill-apply")
    await a.waitUntil(() => reading)
    await a.press("id:settings-back")
    await a.waitFor("id:session-" + sid)
    await a.press("id:session-" + sid)
    await a.waitFor("id:quick-photo")
    await ready(a)
    await move(a)
  } finally {
    release()
  }
  await a.waitUntil(() => replied && a.enabled("id:send"))
  await a.press("id:return-photos")
  await a.waitFor("id:move-photos")
  expect(a.shows("id:remove-skill-writer")).toBe(false)
  expect(a.value("id:message-input")).toBe("Look here")
  expect(a.shows("id:photo-0")).toBe(true)
  expect(posts(a).length).toBe(0)
})

test("a text-only photo draft can be removed without a write or a change of transport", async () => {
  const a = await open()
  await ready(a)
  expect(a.shows("id:quick-photo")).toBe(true)
  expect(a.shows("id:image-route")).toBe(false)
  await a.press("id:remove-photo-0")
  await a.waitUntil(() => a.enabled("id:send"))
  expect(a.shows("text:本机快速对话 · 仅支持纯文字")).toBe(true)
  expect(a.shows("id:move-photos")).toBe(false)
  expect(a.value("id:message-input")).toBe("Look here")
  expect(posts(a).length).toBe(0)
})

for (const quick of [false, true]) test("photo transfer · preserve the draft behind a recall · Quick=" + quick, async () => {
  const source = quick ? session : root
  const a = await open({
    [api + "history/" + source.id]: { body: { session_id: source.id, messages: [
      { id: "sent", role: "user", created_at: source.created_at, content: "Earlier question" },
    ] } },
    ["POST " + api + "chat"]: { status: 400, body: { error: { code: "local_chat_unsupported_input" } } },
  }, source.id)
  await a.waitFor("text:" + source.title)
  await a.type("id:message-input", "Unsent draft")
  await a.press("id:sent")
  await a.waitFor("id:history-entry-0")
  await a.press("id:history-entry-0")
  expect(a.value("id:message-input")).toBe("Earlier question")
  await add(a)
  if (!quick) {
    await a.waitUntil(() => a.enabled("id:send"))
    await a.press("id:send")
  }
  await a.waitFor("id:move-photos")
  expect(a.enabled("id:move-photos")).toBe(false)
  await a.press("id:restore-photo-draft")
  expect(a.value("id:message-input")).toBe("Unsent draft")
  expect(a.shows("id:photo-0")).toBe(true)
  await move(a)
  await a.press("id:return-photos")
  await a.waitFor("id:move-photos")
  expect(a.value("id:message-input")).toBe("Unsent draft")
  expect(a.shows("id:photo-0")).toBe(true)
  expect(posts(a).length).toBe(quick ? 0 : 1)
})

const chat = "POST " + api + "chat", recover = chat + "/recover"
const anotherQuick = "local-chat-e57d57ed-4fb2-4606-9bbb-002114bb2280"
const checks = (a: App) => a.requests().filter(r => r.url.endsWith("/chat/recover"))
// The source can still be under review. enabled() throws for an absent button.
const checkReady = (a: App) => a.shows("id:check-delivery") && a.enabled("id:check-delivery")
const refused = { status: 400, body: { error: { code: "local_chat_unsupported_input" } } }
const first = api + "sessions/one"

function expectProtectedSource(a: App, sent: number) {
  expect(a.enabled("id:move-photos")).toBe(false)
  expect(a.shows("id:photo-source-draft")).toBe(true)
  expect(a.shows("id:photo-0")).toBe(true)
  expect(a.value("id:message-input")).toBe("Move only this")
  expect(posts(a).length).toBe(sent)
  expect(checks(a).length).toBe(0)
}

test("another source draft · a detached Quick original stays available until explicitly discarded", async () => {
  let replaced = false
  const a = await open({
    [path]: () => ({ body: { session: replaced ? { ...session, created_at: "2026-12-29T09:05:00Z" } : session } }),
  })
  await a.waitFor("id:quick-photo")
  await a.type("id:message-input", "Earlier detached text")
  replaced = true
  await a.press("id:refresh-current")
  await a.waitFor("id:copy-detached")
  await a.waitFor("id:quick-photo")
  await a.type("id:message-input", "Move only this")
  await add(a)
  expectProtectedSource(a, 0)
  await a.press("id:new-chat")
  await a.waitUntil(() => !a.shows("id:photo-0"))
  await a.press("id:session-quick-photo")
  await a.waitFor("id:copy-detached")
  await a.press("id:drop-detached")
  await move(a)
  await a.waitUntil(() => a.enabled("id:send"))
  await a.press("id:send")
  await a.waitFor("text:First session")
  expect(posts(a).length).toBe(1)
  expect(JSON.parse(posts(a)[0].body!).message).toBe("Move only this")
  expect(posts(a)[0].body!.includes("Earlier detached text")).toBe(false)
})

test("another source draft · a confirmed withdrawal only blocks moving photos from its own chat", async () => {
  let queued = true
  const a = await open({
    [chat]: refused,
    [first + "/guidance"]: () => ({ body: { messages: queued
      ? [{ id: "keep", mode: "after_run", text: "Earlier queue entry", images: [] }] : [] } }),
    ["DELETE " + first + "/guidance/keep"]: () => { queued = false; return { status: 204 } },
  }, "one")
  await a.waitFor("id:withdraw-keep")
  await a.press("id:withdraw-keep")
  await a.waitFor("id:restore-withdrawn")
  await a.type("id:message-input", "Move only this")
  await add(a)
  await a.waitUntil(() => a.enabled("id:send"))
  await a.press("id:send")
  await a.waitFor("id:move-photos")
  expectProtectedSource(a, 1)
  await a.press("id:session-quick-photo")
  await a.waitFor("id:quick-photo")
  await add(a)
  await move(a)
  await a.press("id:session-one")
  await a.waitFor("id:restore-withdrawn")
  expectProtectedSource(a, 1)
  await a.press("id:drop-withdrawn")
  await move(a)
  expect(posts(a).length).toBe(1)
})

for (const kind of ["question", "quote", "receipt"]) test("another source draft · side " + kind, async () => {
  let release: (() => void) | undefined
  const a = await composerApp("one", {
    ...knownImageRoute,
    [api + "sessions?kind=root&limit=60&offset=0"]: {
      body: { sessions: [root], total: 1, features: ["session_side_chat"] },
    },
    [origin + "/v1/bamboo/provider-catalog"]: { body: {
      providers: [{ id: "local", display_name: "Local", enabled: true }],
      models: [{ reference: { provider: "local", model: "alpha" } }],
    } },
    [first + "/side-chat"]: { body: { source_generation: "one", side_chat: null } },
    ["POST " + first + "/side-chat/turns"]: { error: "lost" },
    [api + "history/one"]: { body: {
      session_id: "one", projection: "messages", is_delta: false, truncated: false,
      total_message_count: 1, history_start_index: 0, next_before_message_id: null,
      messages: [{ id: "earlier", role: "assistant", created_at: root.created_at, content: "History" }],
    } },
    [chat]: async () => {
      if (kind === "question") await new Promise<void>(resolve => { release = resolve })
      return refused
    },
  }, {}, "./ImportedChatFixture.tsx", profile)
  await a.waitUntil(() => a.shows("id:side-question") && a.enabled("id:side-question"))
  if (kind === "quote") {
    await a.press("id:quote-message")
    await a.press("text:History")
  }
  if (kind === "receipt") {
    await a.type("id:side-question", "Check first")
    await a.press("id:side-send")
    await a.waitFor("id:side-acknowledge")
    await a.clear("id:side-question")
  }
  await a.type("id:message-input", "Move only this")
  await add(a)
  await a.waitUntil(() => a.enabled("id:send"))
  await a.press("id:send")
  if (kind === "question") {
    try {
      await a.waitUntil(() => !!release)
      await a.type("id:side-question", "Earlier question")
    } finally {
      release?.()
    }
  }
  await a.waitFor("id:move-photos")
  expectProtectedSource(a, 1)
  if (kind === "question") await a.clear("id:side-question")
  if (kind === "quote") {
    await a.press("id:quote-message")
    await a.press("text:不引用消息")
  }
  if (kind === "receipt") {
    await a.press("id:side-acknowledge")
    await a.press("id:confirm")
  }
  await move(a)
  expect(posts(a).length).toBe(1)
})

for (const mode of ["ordinary", "unbound", "recover"]) {
  for (const [reason, destination] of [
    ["original source", "one"], ["another Quick", anotherQuick], ["reserved Quick prefix", "local-chat-invalid"],
    ["missing receipt id", "two"], ["wrong receipt id", "two"],
  ]) {
    test("photo transfer · reject " + reason + " on " + mode + " delivery", async () => {
      const source = reason === "original source" ? "one" : sid
      const body = (request: string, status: string) => ({
        session_id: destination, status, message_id: reason === "missing receipt id" ? undefined :
          reason === "wrong receipt id" ? "unrelated" : JSON.parse(request).message_id,
      })
      const a = await composerApp(source, {
        ...fixture,
        [chat]: r => JSON.parse(r.body!).session_id
          ? { status: 400, body: { error: { code: "local_chat_unsupported_input" } } }
          : mode === "recover" ? { error: "lost" } : { body: body(r.body!, "accepted") },
        [recover]: r => ({ body: body(r.body!, "committed") }),
      }, {}, undefined, mode === "unbound" ? undefined : profile)
      if (source === sid) await ready(a)
      else {
        await a.waitFor("text:First session")
        await a.type("id:message-input", "Look here")
        await add(a)
        await a.waitUntil(() => a.enabled("id:send"))
        await a.press("id:send")
        await a.waitFor("id:move-photos")
      }
      await move(a)
      await a.waitUntil(() => a.enabled("id:send"))
      await a.press("id:send")
      const pending = mode === "unbound" ? "id:first-delivery" : "id:check-delivery"
      await a.waitUntil(() => !a.shows("id:return-photos") ||
        (mode === "unbound" ? a.shows(pending) : checkReady(a)))
      if (mode === "recover") {
        await a.waitUntil(() => checkReady(a))
        await a.press("id:check-delivery")
        await a.waitUntil(() => a.shows("id:draft-error") || !a.shows("id:return-photos"))
        expect(a.shows("id:draft-error")).toBe(true)
      }
      expect(a.shows(pending)).toBe(true)
      expect(a.enabled("id:return-photos")).toBe(false)
      expect(a.enabled("id:send")).toBe(false)
      expect(a.value("id:message-input")).toBe("Look here")
      expect(a.shows("id:photo-0")).toBe(true)
      expect(a.storage()[retentionKey]).toBe(undefined)
      expect(posts(a).length).toBe(source === sid ? 1 : 2)
      expect(checks(a).length).toBe(mode === "recover" ? 1 : 0)
    })
  }
}

test("photo transfer · a later manual check may verify the new ordinary chat without sending again", async () => {
  let correct = false
  const a = await open({
    [chat]: r => ({ body: { status: "accepted", session_id: sid, message_id: JSON.parse(r.body!).message_id } }),
    [recover]: r => ({ body: {
      status: "committed", session_id: correct ? "one" : anotherQuick, message_id: JSON.parse(r.body!).message_id,
    } }),
  })
  await ready(a)
  await move(a)
  await a.waitUntil(() => a.enabled("id:send"))
  await a.press("id:send")
  await a.waitUntil(() => checkReady(a))
  await a.press("id:check-delivery")
  await a.waitFor("id:draft-error")
  expect(a.shows("id:photo-0")).toBe(true)
  correct = true
  await a.press("id:check-delivery")
  await a.waitFor("text:First session")
  expect(a.shows("id:photo-0")).toBe(false)
  expect(a.shows("id:check-delivery")).toBe(false)
  expect(posts(a).length).toBe(1)
  expect(checks(a).map(r => r.body)).toEqual([posts(a)[0].body, posts(a)[0].body])
})

test("edited photos return to the original text-only chat without overwriting an unrelated first draft", async () => {
  const a = await open({}, "")
  await a.waitUntil(() => a.enabled("id:attach-photo"))
  await a.type("id:message-input", "Parked new chat")
  await add(a)
  await a.waitUntil(() => a.enabled("id:save-draft"))
  await a.press("id:save-draft")
  await a.waitUntil(() => a.shows("id:forget-draft") && !a.shows("id:save-draft"))
  const parked = a.storage()[retentionKey]
  await a.press("id:session-quick-photo")
  await ready(a)
  await move(a)
  expect(a.shows("id:forget-draft")).toBe(false)
  await a.type("id:message-input", " with edits")
  await add(a)
  await a.waitFor("id:photo-1")
  const edited = a.value("id:message-input")
  await a.press("id:return-photos")
  await a.waitFor("id:move-photos")
  expect(a.value("id:message-input")).toBe(edited)
  expect(a.shows("id:photo-1")).toBe(true)
  expect(posts(a).length).toBe(0)
  await move(a)
  await a.waitUntil(() => a.enabled("id:send"))
  await a.press("id:send")
  await a.waitFor("text:First session")
  expect(posts(a).length).toBe(1)
  const request = posts(a)[0], body = JSON.parse(request.body!)
  expect(new Headers(request.headers).get("Bamboo-Chat-Mode")).toBe(null)
  expect(body.session_id).toBe(undefined)
  expect(body.workspace_path).toBe(undefined)
  expect(body.project_id).toBe(undefined)
  expect(body.permission_mode).toBe("default")
  expect(body.thinking_mode).toBe("standard")
  expect(body.message).toBe(edited)
  expect(body.images.length).toBe(2)
  expect(request.body!.includes("private previous answer")).toBe(false)
  expect(a.storage()[retentionKey]).toBe(parked)
  await a.press("id:new-chat")
  await a.waitUntil(() => a.value("id:message-input") === "Parked new chat")
  expect(a.shows("id:photo-0")).toBe(true)
  expect(a.shows("id:photo-1")).toBe(false)
  await a.press("id:session-quick-photo")
  await a.waitFor("text:Quick original")
  expect(a.value("id:message-input")).toBe("")
  expect(a.shows("id:photo-0")).toBe(false)
})

test("a reused source cannot inherit the returning review or send its attachments", async () => {
  let changed = false
  const a = await open({
    [path]: () => ({ body: { session: changed ? { ...session, created_at: "2026-12-29T09:05:00Z" } : session } }),
  })
  await ready(a)
  await move(a)
  changed = true
  await a.press("id:return-photos")
  await a.waitFor("id:photo-source-mismatch")
  expect(a.shows("id:return-photos")).toBe(true)
  expect(a.shows("text:本机快速对话 · 仅支持纯文字")).toBe(false)
  expect(a.value("id:message-input")).toBe("Look here")
  expect(posts(a).length).toBe(0)
})

test("a dropped ordinary photo receipt is checked under its first-message ID before returning", async () => {
  const a = await open({
    ["POST " + api + "chat"]: { error: "offline" },
    ["POST " + api + "chat/recover"]: r => ({ body: {
      session_id: "one", message_id: JSON.parse(r.body!).message_id, status: "committed",
    } }),
  })
  await ready(a)
  await move(a)
  await a.waitUntil(() => a.enabled("id:send"))
  await a.press("id:send")
  await a.waitUntil(() => checkReady(a))
  expect(a.enabled("id:return-photos")).toBe(false)
  expect(a.enabled("id:send")).toBe(false)
  expect(a.storage()[retentionKey]).toBe(undefined)
  await a.press("id:check-delivery")
  await a.waitUntil(() => !a.shows("id:photo-0") && !a.shows("id:check-delivery"))
  expect(posts(a).length).toBe(1)
  const check = a.requests().find(r => r.url.endsWith("/chat/recover"))
  expect(check?.body).toBe(posts(a)[0].body)
})

for (const code of ["local_chat_unsupported_input", "unrelated"]) test("only a definite text-only rejection enables the offer · " + code, async () => {
  const a = await open({
    ["POST " + api + "chat"]: { status: 400, body: { error: { code, message: "Unsupported" } } },
  }, "one")
  await a.waitFor("text:First session")
  await a.type("id:message-input", "keep")
  await add(a)
  await a.waitUntil(() => a.enabled("id:send"))
  await a.press("id:send")
  await a.waitUntil(() => posts(a).length === 1 && (a.shows("id:move-photos") || a.shows("text:Bamboo 返回 HTTP 400")))
  expect(a.shows("id:move-photos")).toBe(code === "local_chat_unsupported_input")
  expect(a.shows("id:photo-0")).toBe(true)
  if (code === "local_chat_unsupported_input") {
    expect(a.enabled("id:send")).toBe(false)
    expect(a.shows("id:check-delivery")).toBe(false)
    await move(a)
  }
  expect(posts(a).length).toBe(1)
})

test("review text stays local when editing or removing the last image", async () => {
  const a = await open()
  await ready(a)
  await move(a)
  await a.press("id:remove-photo-0")
  await a.waitUntil(() => !a.shows("id:photo-0"))
  await a.type("id:message-input", "Edited sensitive text")
  await a.wait(900)
  expect(a.requests().some(r => r.url.includes("draft-completion"))).toBe(false)
  expect(JSON.stringify(a.storage()).includes("Edited sensitive text")).toBe(false)
  expect(posts(a).length).toBe(0)
})

test("leaving a reversible draft parks new edits on its source, never in the ordinary editor", async () => {
  const a = await open()
  await ready(a)
  await move(a)
  await a.type("id:message-input", " current")
  const edited = a.value("id:message-input")
  await a.press("id:new-chat")
  await a.waitUntil(() => !a.shows("id:return-photos"))
  expect(a.value("id:message-input")).toBe("")
  expect(a.shows("id:photo-0")).toBe(false)
  await a.press("id:session-quick-photo")
  await a.waitUntil(() => a.shows("id:move-photos") || a.shows("id:return-photos"))
  expect(a.shows("id:move-photos")).toBe(true)
  expect(a.value("id:message-input")).toBe(edited)
  expect(a.shows("id:photo-0")).toBe(true)
  expect(posts(a).length).toBe(0)
})

test("an uncertain ordinary photo draft stays in review when the source is reopened", async () => {
  const a = await open({ ["POST " + api + "chat"]: { error: "offline" } })
  await ready(a)
  await move(a)
  await a.waitUntil(() => a.enabled("id:send"))
  await a.press("id:send")
  await a.waitUntil(() => checkReady(a))
  await a.press("id:new-chat")
  await a.waitUntil(() => !a.shows("id:return-photos"))
  expect(a.shows("id:check-delivery")).toBe(false)
  await a.press("id:session-quick-photo")
  await a.waitUntil(() => checkReady(a))
  expect(a.shows("id:return-photos")).toBe(true)
  expect(a.enabled("id:return-photos")).toBe(false)
  expect(a.enabled("id:send")).toBe(false)
  expect(posts(a).length).toBe(1)
})

for (const reason of ["forbidden", "replaced", "running"]) {
  test("changing the photo source before send leaves the draft unposted · " + reason, async () => {
    let changed = false
    const a = await open({
      [path]: () => !changed ? { body: { session } } : reason === "forbidden" ? { status: 403 } : {
        body: { session: { ...session, ...(reason === "replaced" ? { created_at: "2099-08-01" } : { is_running: true }) } },
      },
    })
    await ready(a)
    await move(a)
    changed = true
    await a.waitUntil(() => a.enabled("id:send"))
    await a.press("id:send")
    await a.waitUntil(() => a.shows("id:photo-source-mismatch") || posts(a).length > 0)
    expect(posts(a).length).toBe(0)
    expect(a.shows("id:check-delivery")).toBe(false)
    expect(a.shows("id:photo-0")).toBe(true)
    expect(a.value("id:message-input")).toBe("Look here")
  })
}

for (const uncertain of [false, true]) test("a suspended photo draft belongs to its profile · pending=" + uncertain, async () => {
  const a = await composerApp(sid, { ...fixture, ["POST " + api + "chat"]: { error: "offline" } }, {}, undefined, profile, true)
  await ready(a)
  await move(a)
  if (uncertain) {
    await a.waitUntil(() => a.enabled("id:send"))
    await a.press("id:send")
    await a.waitFor("id:check-delivery")
  }
  await a.press("id:host-exit")
  await a.press("id:host-other")
  await a.waitFor("text:handshakes-1")
  await a.press("id:session-quick-photo")
  await a.waitFor("text:Quick original")
  expect(a.value("id:message-input")).toBe("")
  expect(a.shows("id:photo-0")).toBe(false)
  expect(a.shows("id:check-delivery")).toBe(false)
  await a.press("id:host-exit")
  await a.press("id:host-return")
  await a.waitFor("text:handshakes-2")
  await a.waitFor("id:return-photos")
  if (uncertain) {
    await a.waitFor("id:check-delivery")
    expect(a.enabled("id:return-photos")).toBe(false)
    expect(a.enabled("id:send")).toBe(false)
  } else {
    await a.waitUntil(() => a.enabled("id:return-photos"))
    await a.press("id:return-photos")
    await a.waitFor("id:move-photos")
  }
  expect(a.value("id:message-input")).toBe("Look here")
  expect(a.shows("id:photo-0")).toBe(true)
  expect(JSON.stringify(a.storage()).includes("Look here")).toBe(false)
  expect(posts(a).length).toBe(uncertain ? 1 : 0)
})

test("a delayed source read cannot upload after a host change", async () => {
  let delay = 0, reading = false
  const a = await composerApp(sid, { ...fixture, [path]: () => {
    if (delay) reading = true
    return { body: { session }, delay }
  } }, {}, undefined, profile, true)
  await ready(a)
  await move(a)
  delay = 630
  await a.waitUntil(() => a.enabled("id:send"))
  await a.press("id:send")
  await a.waitUntil(() => reading)
  delay = 0
  await a.press("id:host-exit")
  await a.press("id:host-other")
  await a.waitFor("text:handshakes-1")
  await a.wait(750)
  expect(a.value("id:message-input")).toBe("")
  expect(a.shows("id:photo-0")).toBe(false)
  expect(posts(a).length).toBe(0)
})

test("clearing the entire review releases a replaced source without transferring content", async () => {
  let changed = false
  const a = await open({
    [path]: () => ({ body: { session: changed ? { ...session, created_at: "2026-12-29T09:05:00Z" } : session } }),
  })
  await ready(a)
  await move(a)
  changed = true
  await a.press("id:return-photos")
  await a.waitFor("id:photo-source-mismatch")
  await a.clear("id:message-input")
  await a.press("id:remove-photo-0")
  await a.press("id:new-chat")
  await a.press("id:session-quick-photo")
  await a.waitUntil(() => a.shows("text:Quick original") || a.shows("id:return-photos"))
  expect(a.shows("id:return-photos")).toBe(false)
  expect(a.value("id:message-input")).toBe("")
  expect(a.shows("id:photo-0")).toBe(false)
  expect(posts(a).length).toBe(0)
})

test("a 400 text-only photo cannot slip into a queue if the source becomes active", async () => {
  let running = false
  const a = await open({
    [api + "sessions/one"]: () => ({ body: { session: running ? { ...root, is_running: true, activity: "running" } : root } }),
    [api + "runs/active"]: () => ({ body: { sessions: running ? [{ session_id: "one", run_id: "r" }] : [] } }),
    [api + "sessions/one/guidance"]: { body: { messages: [] } },
    ["POST " + api + "chat"]: { status: 400, body: { error: { code: "local_chat_unsupported_input" } } },
  }, "one")
  await a.waitFor("text:First session")
  await a.type("id:message-input", "keep")
  await add(a)
  await a.waitUntil(() => a.enabled("id:send"))
  await a.press("id:send")
  await a.waitFor("id:move-photos")
  running = true
  await a.press("id:refresh-current")
  await a.waitFor("id:guide-send")
  await a.waitUntil(() => a.requests().some(r => r.url.endsWith("/one/guidance")))
  expect(a.enabled("id:guide-send")).toBe(false)
  expect(a.enabled("id:move-photos")).toBe(false)
  expect(posts(a).length).toBe(1)
})

test("an unbound ordinary first photo keeps manual review on the source after a lost receipt", async () => {
  const a = await composerApp(sid, { ...fixture, ["POST " + api + "chat"]: { error: "offline" } })
  await ready(a)
  await move(a)
  await a.waitUntil(() => a.enabled("id:send"))
  await a.press("id:send")
  await a.waitFor("id:first-delivery")
  expect(a.enabled("id:return-photos")).toBe(false)
  expect(a.enabled("id:send")).toBe(false)
  await a.type("id:message-input", " edit")
  const edited = a.value("id:message-input")
  await a.press("id:new-chat")
  expect(a.shows("id:first-delivery")).toBe(false)
  expect(a.value("id:message-input")).toBe("")
  await a.press("id:session-quick-photo")
  await a.waitFor("id:first-delivery")
  expect(a.enabled("id:return-photos")).toBe(false)
  expect(a.enabled("id:send")).toBe(false)
  expect(a.value("id:message-input")).toBe(edited)
  expect(a.shows("id:check-delivery")).toBe(false)
  await a.press("id:discard-first-delivery")
  await a.press("id:confirm")
  await a.waitUntil(() => a.enabled("id:return-photos"))
  await a.press("id:return-photos")
  await a.waitUntil(() => a.enabled("id:move-photos"))
  expect(a.value("id:message-input")).toBe(edited)
  expect(a.shows("id:photo-0")).toBe(true)
  expect(a.requests().some(r => r.url.endsWith("/chat/recover"))).toBe(false)
  expect(posts(a).length).toBe(1)
})

for (const change of [403, 404]) {
  test("a Quick caption can be cleared after losing access · " + change, async () => {
    let failed = false
    const a = await open({ [path]: () => failed ? { status: change } : { body: { session } } })
    await ready(a)
    failed = true
    await a.press("id:refresh-current")
    await a.waitFor("text:Bamboo 返回 HTTP " + change)
    await a.press("id:remove-photo-0")
    expect(a.value("id:message-input")).toBe("Look here")
    expect(a.enabled("id:message-input")).toBe(true)
    expect(a.enabled("id:send")).toBe(false)
    await a.clear("id:message-input")
    expect(a.value("id:message-input")).toBe("")
    expect(a.shows("text:ready")).toBe(true)
    expect(posts(a)).toEqual([])
  })
}

for (const change of ["allowed", "read-only", 403, 404]) {
  test("removing a Quick photo releases handoff after refresh · " + change, async () => {
    let refreshed = false
    const next = typeof change === "number" ? { status: change } : { body: { session: {
      ...session, title: "Refreshed Quick chat", execution_compatibility: { execution_allowed: change === "allowed" },
    } } }
    const a = await open({ [path]: () => refreshed ? next : { body: { session } } })
    await a.waitFor("id:quick-photo")
    await add(a)
    await a.waitFor("text:blocked")
    refreshed = true
    await a.press("id:refresh-current")
    await a.waitFor(typeof change === "number" ? "text:Bamboo 返回 HTTP " + change : "text:Refreshed Quick chat")
    expect(a.enabled("id:move-photos")).toBe(change === "allowed")
    expect(a.shows("id:quick-photo")).toBe(change === "allowed")
    expect(a.enabled("id:remove-photo-0")).toBe(true)
    await a.press("id:remove-photo-0")
    expect(a.shows("id:photo-0")).toBe(false)
    expect(a.shows("text:ready")).toBe(true)
    if (change !== "allowed") {
      await a.paste("id:message-input", { files: ["./fixtures/icon.png"] })
      await a.waitFor("text:快速对话仅支持纯文字")
      expect(a.shows("id:photo-0")).toBe(false)
      expect(a.shows("text:ready")).toBe(true)
    }
    expect(posts(a)).toEqual([])
    expect(checks(a)).toEqual([])
  })
}
