import { expect, test, type App } from "nsh/test"
import { api, composerApp, knownImageRoute, root, supervisor, supervisorRoutes, type Routes } from "./composerHarness"
import { scope } from "./ProjectParityNetwork"

const input = "id:message-input", send = "id:send", retry = "id:supervisor-retry"
const post = "POST " + api + "chat", history = api + "history/" + supervisor
const ready = (app: App, button: string) => app.waitUntil(() => app.shows(button) && app.enabled(button))
const received = (id: string) => ({ session_id: supervisor, message_id: id, ingress_seq: 7, status: "accepted" })
const calls = (app: App) => app.requests().filter(r => r.method === "POST" && r.url === api + "chat")
const content = "工单主栏确认的唯一文字"
function page(id: string) {
  return { body: {
    session_id: supervisor, is_delta: false, history_start_index: 0, next_before_message_id: null,
    total_message_count: id ? 1 : 0,
    messages: id ? [{ id, role: "user", created_at: root.created_at, content }] : [],
  } }
}
async function submit(app: App) {
  await ready(app, input)
  await app.type(input, content)
  await ready(app, send)
  await app.press(send)
}
async function swap(app: App, peer: boolean) {
  await app.press("id:peer")
  await app.waitFor(peer ? "text:split pane" : "text:main pane")
  await app.waitFor("text:Supervisor")
  await ready(app, input)
}

for (const path of ["other pane", "early history", "retry from peer", "late history", "closed peer"]) {
  test("each pane keeps one copy until its own history catches up · " + path, async () => {
    let sent = "", reads = 0, attempts = 0, published = false
    const replay = path === "retry from peer" || path === "late history"
    const app = await composerApp(supervisor, {
      ...supervisorRoutes(true, scope), ...knownImageRoute,
      [post]: req => {
        sent = JSON.parse(req.body!).message_id
        if (++attempts === 1 && replay) return { status: 503 }
        return { headers: { "x-hold": "1" }, body: received(sent) }
      },
      [history]: () => {
        if (!published) return page("")
        // For a replay, the sender is the second pane. The main pane
        // sees an older page until the reader explicitly refreshes.
        reads++
        return page(path === "late history" && reads === 2 ? "" : sent)
      },
    }, { "lotus.preferences.v1": JSON.stringify({ locale: "zh-CN", completion: false }) }, "./SupervisorSendFixture.tsx")
    await app.waitFor("text:Supervisor")
    await submit(app)
    if (replay) {
      await ready(app, retry)
      await swap(app, true)
      await ready(app, retry)
      await app.press(retry)
      await app.waitFor("text:held")
      await swap(app, false)
    } else {
      await app.waitFor("text:held")
      await swap(app, true)
      if (path === "closed peer") await swap(app, false)
    }
    await app.waitFor("id:supervisor-sending")
    expect(app.count("text:" + content)).toBe(1)
    await app.type(input, "Draft after posting")
    published = true
    if (path === "early history") {
      await app.press("id:refresh")
      await swap(app, false)
      await app.waitFor("id:user-" + sent)
      expect(app.count("text:" + content)).toBe(1)
      await swap(app, true)
      expect(app.count("text:" + content)).toBe(1)
    }
    await app.press("id:release")
    await app.waitFor("text:released")
    await ready(app, send)
    expect(app.value(input)).toBe("Draft after posting")
    if (path === "closed peer") await swap(app, true)
    if (path === "late history") {
      await app.waitUntil(() => reads >= 2)
      await swap(app, true)
      await app.waitFor("id:user-" + sent)
      expect(app.count("text:" + content)).toBe(1)
      await swap(app, false)
      expect(app.shows("id:supervisor-saved")).toBe(true)
      expect(app.count("text:" + content)).toBe(1)
      await app.press("id:refresh")
    }
    await app.waitFor("id:user-" + sent)
    expect(app.count("text:" + content)).toBe(1)
    expect(app.shows("id:supervisor-saved") || app.shows("id:supervisor-sending")).toBe(false)
    expect(calls(app).length).toBe(replay ? 2 : 1)
    expect(calls(app).at(-1)?.body).toBe(calls(app)[0].body)
  }, 20000)
}

const title = "计划跟踪专用会话"
const first = { ...root, pinned: false, title_version: 1, title_generated: true, message_count: 1,
  parent_session_id: null, project_id: null, root_session_id: root.id }
const item = { ...first, id: supervisor, title, root_session_id: supervisor, thinking_mode: "ultra", root_orchestration_only: true }

async function openSplit(app: App) {
  await ready(app, "id:more-chat")
  await app.press("id:more-chat")
  await ready(app, "id:chat-menu-split")
  await app.press("id:chat-menu-split")
  await ready(app, "id:second-session")
}

async function splitSupervisor(routes: Routes, selected: () => boolean) {
  const app = await composerApp("one", {
    ...supervisorRoutes(true, scope), ...knownImageRoute,
    [api + "sessions?kind=root&limit=60&offset=0"]: { body: { sessions: [first, item], total: 2 } },
    [api + "sessions/" + supervisor]: { headers: { etag: '"1"' }, body: { session: item } },
    [api + "supervisor/default/approvals"]: { body: { approvals: [] } },
    ["POST " + api + "supervisor/default"]: { body: { session_id: supervisor, incarnation_id: "f0315250-349e-4240-ad0f-d58b94268a11" } },
    ...routes,
  }, { "lotus.preferences.v1": JSON.stringify({ locale: "zh-CN", completion: false }) }, "./ConnectedAppFixture.tsx")
  await app.setViewport(1490, 940)
  await ready(app, "id:supervisor")
  await app.waitFor("id:session-one")
  await openSplit(app)
  await app.press("id:second-session")
  await app.waitFor("id:second-session-search")
  await app.type("id:second-session-search", title)
  await app.waitFor("text:" + title)
  await app.press("text:" + title)
  await app.waitUntil(() => selected() && app.shows("id:second-inspector") && app.enabled("id:second-inspector"))
  return app
}

test("a previously selected split Supervisor displays the confirmed message after reopening", async () => {
  let sent = "", initial = 0
  const app = await splitSupervisor({
    [history]: () => {
      if (!sent) initial++
      return page(sent)
    },
    [post]: req => {
      sent = JSON.parse(req.body!).message_id
      return { body: received(sent) }
    },
  }, () => initial >= 1)
  await app.press("id:close-split")
  await app.waitUntil(() => !app.shows("id:second-pane"))
  await app.press("id:supervisor")
  await app.waitUntil(() => initial >= 2)
  await submit(app)
  await app.waitUntil(() => !!sent && app.shows("id:user-" + sent))
  expect(app.count("text:" + content)).toBe(1)
  await app.press("id:session-one")
  await app.waitUntil(() => !app.shows("id:user-" + sent))
  await openSplit(app)
  await ready(app, "id:second-inspector")
  await app.waitFor("id:user-" + sent)
  expect(app.count("text:" + content)).toBe(1)
  expect(calls(app).length).toBe(1)
}, 30000)

for (const result of ["same lifetime", "new lifetime", "denied"]) {
  test("a split send stays visible in the main pane when its first detail is still pending · " + result, async () => {
    let sent = "", initial = 0, loaded = 0, reading = false, released = false
    let confirm!: () => void, finish!: () => void
    const posting = new Promise<void>(resolve => { confirm = resolve })
    const detail = new Promise<void>(resolve => { finish = resolve })
    const replacement = { ...item, root_mode_birth_token: "71".repeat(32), title: "Replacement" }
    const app = await splitSupervisor({
      [api + "sessions/" + supervisor]: async () => {
        if (sent) {
          reading = true
          await detail
          if (result === "denied") return { status: 403 }
          if (result === "new lifetime") return { headers: { etag: '"2"' }, body: { session: replacement } }
        }
        return { headers: { etag: '"1"' }, body: { session: item } }
      },
      [history]: () => {
        if (!released) initial++
        else loaded++
        return page(released && loaded === 1 ? sent : "")
      },
      [post]: async req => {
        sent = JSON.parse(req.body!).message_id
        await posting
        return { body: received(sent) }
      },
    }, () => initial >= 1)
    try {
      const splitInput = "id:second-pane >> id:message-input", splitSend = "id:second-pane >> id:send"
      await ready(app, splitInput)
      await app.type(splitInput, content)
      await ready(app, splitSend)
      await app.press(splitSend)
      await app.waitFor("id:second-pane >> id:supervisor-sending")
      await app.waitUntil(() => !!sent)
      await app.press("id:supervisor")
      await app.waitUntil(() => reading && initial >= 2)
      expect(app.shows("text:" + content)).toBe(false)
      released = true
      confirm()
      await app.waitUntil(() => loaded >= 1)
      await app.press("id:close-split")
      await app.waitUntil(() => !app.shows("id:second-pane"))
      expect(app.shows("text:" + content)).toBe(false)
      finish()
      if (result === "denied") await app.waitFor("text:Bamboo 返回 HTTP 403")
      else {
        if (result === "new lifetime") await app.waitFor("text:Replacement")
        await ready(app, "id:permission")
      }
      expect(calls(app).length).toBe(1)
      expect(app.count("text:" + content)).toBe(result === "same lifetime" ? 1 : 0)
      expect(app.count("id:supervisor-saved")).toBe(result === "same lifetime" ? 1 : 0)
      expect(app.shows(retry)).toBe(false)
      // After incarnation change the original pane reopens the new actor.
      if (result === "new lifetime") await app.waitUntil(() => loaded === 2)
      expect(loaded).toBe(result === "new lifetime" ? 2 : 1)
    } finally {
      confirm()
      finish()
    }
  }, 30000)
}
