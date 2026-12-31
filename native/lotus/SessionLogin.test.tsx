import { expect, test, type App } from "nsh/test"
import { api, bootstrap, composerApp, origin, root, type Routes } from "./composerHarness"

const list = api + "sessions?kind=root&limit=60&offset=0"
const detail = api + "sessions/one", quote = "id:side-quote-t", input = "id:message-input"
const row = { ...root, pinned: false, title_version: 1, title_generated: true, message_count: 1,
  parent_session_id: null, project_id: null, root_session_id: root.id }
const second = { ...row, id: "two", title: "Second session", root_session_id: "two", root_mode_birth_token: "97".repeat(32) }
const turn = { id: "t", message: "Question", status: "completed", answer: "Private reply" }
const side = { id: "thread", model: { model: root.model, provider: root.provider }, turns: [turn], preview: "" }
const editor = "id:side-question"
const automatic = "lotus.composer.recovery.v1"

function start(routes: Routes = {}, storage: Record<string, string> = {}, managedProfile?: string) {
  return composerApp(root.id, {
    [list]: { body: { sessions: [row, second], total: 2, features: ["session_side_chat"] } },
    [detail]: { headers: { etag: '"1"' }, body: { session: row } },
    [api + "sessions/two"]: { headers: { etag: '"1"' }, body: { session: second } },
    [detail + "/side-chat"]: { body: { source_generation: "first", side_chat: side } },
    ["http://127.0.0.1:19372/api/v1/bootstrap"]: bootstrap,
    ...routes,
  }, { "lotus.preferences.v1": JSON.stringify({ completion: false }), ...storage }, "./SessionLoginFixture.tsx", managedProfile)
}

async function change(app: App, who: "other" | "replaced" | "undo") {
  await app.keyboard.press(who === "other" ? "mod+i" : who === "undo" ? "mod+u" : "mod+j")
  await app.waitUntil(() => app.storage()["fixture.login"] === who)
}

for (const split of [false, true]) {
  test("a login replacement retires side notes, quoted input and both panes · split " + split, async () => {
    const app = await start()
    await app.setViewport(1460, 850)
    await app.waitUntil(() => app.enabled("id:permission"))
    await app.press("id:side-chat")
    await app.waitFor(quote)
    await app.type(editor, "Unsent side note")
    await app.press(quote)
    await app.waitUntil(() => app.value(input) === "> Private reply")
    await change(app, "other")
    expect(app.value(input)).toBe("> Private reply")
    expect(app.value(editor)).toBe("Unsent side note")
    if (split) {
      await app.press("id:close-panel")
      await app.waitFor(editor, { state: "gone" })
      await app.press("id:more-chat")
      await app.press("id:chat-menu-split")
      await app.waitFor("id:close-split")
      await app.waitUntil(() => app.count(input) === 2)
    }
    await change(app, "replaced")
    await app.waitFor("id:connect")
    expect(app.count(input) + app.count(editor) + app.count("id:send") + app.count("id:close-split")).toBe(0)
    expect(app.count("id:session-one") + app.count("id:session-two") + app.count("text:Private reply")).toBe(0)
    await change(app, "undo")
    expect(app.count(input) + app.count(editor) + app.count("id:send")).toBe(0)
    expect(app.requests().every(r => r.method === "GET")).toBe(true)
  })
}

test("a different login already on the same service cannot resume the local anonymous draft", async () => {
  const draft = "Original local text"
  const saved = JSON.stringify([{ origin, resource: root.id, actor: root.root_mode_birth_token,
    created: root.created_at, at: Date.now() - 500, value: draft }])
  const app = await start({}, { [automatic]: saved })
  await app.waitUntil(() => app.value(input) === draft)
  await change(app, "replaced")
  await app.waitFor("id:connect")
  await app.press("id:connect")
  await app.waitFor("id:session-one")
  await app.press("id:session-one")
  await app.waitUntil(() => app.enabled("id:permission"))
  expect(app.value(input)).toBe("")
  expect(app.count("id:review-recovery") + app.count("id:restore-draft")).toBe(0)
  expect(app.storage()[automatic]).toBe(saved)
  expect(app.requests().every(r => r.method === "GET")).toBe(true)
})

const profile = "a7".repeat(16)

async function openSplit(app: App) {
  await app.press("id:more-chat")
  await app.waitFor("id:chat-menu-split")
  await app.press("id:chat-menu-split")
  await app.waitUntil(() => app.count(input) === 2 && app.enabled("id:second-inspector"))
}

for (const split of [false, true]) {
  test("the other login cannot take over a suspended managed draft · split " + split, async () => {
    const app = await start({}, {}, profile)
    await app.setViewport(1460, 850)
    await app.waitUntil(() => app.enabled("id:permission"))
    await app.type(input, "First account only")
    if (split) await openSplit(app)
    await change(app, "replaced")
    await app.waitFor("id:connect")
    await app.press("id:connect")
    await app.waitFor("id:session-one")
    await app.press("id:session-one")
    await app.waitUntil(() => app.enabled("id:permission"))
    expect(app.value(input)).toBe("")
    expect(app.count("id:review-recovery") + app.count("id:restore-draft")).toBe(0)
    expect(app.count("id:second-pane")).toBe(0)
    expect(app.requests().every(r => r.method === "GET")).toBe(true)
  })
}

for (const split of [false, true]) {
  test("a second login on a bound profile hides drafts until an explicit return · split " + split, async () => {
    const app = await start({}, {}, profile)
    await app.setViewport(1460, 850)
    await app.waitUntil(() => app.enabled("id:permission"))
    await app.type(input, "Private main note")
    if (split) await openSplit(app)
    await change(app, "other")
    expect(app.count(input)).toBe(split ? 2 : 1)
    await change(app, "replaced")
    await app.waitFor("id:connect")
    expect(app.count(input) + app.count("id:session-one") + app.count("id:session-two")).toBe(0)
    await change(app, "undo")
    expect(app.count(input) + app.count("id:session-two")).toBe(0)
    await app.press("id:connect")
    await app.waitUntil(() => app.count(input) === 1 && app.value(input) === "Private main note")
    // Disconnect closes the split layout. Reopening it is a user action.
    if (split) {
      await openSplit(app)
      await app.press("id:close-split")
      await app.waitUntil(() => app.count(input) === 1)
    }
    expect(app.value(input)).toBe("Private main note")
    expect(app.requests().every(r => r.method === "GET")).toBe(true)
  })
}

for (const action of ["batch pin", "generate title"]) {
  for (const replace of [true, false]) {
    test("managed sidebar rechecks the login at confirmation · " + action + " · changed " + replace, async () => {
      const app = await start({
        ["POST " + api + "sessions/two/regenerate-title?wait=true"]: { status: 403 },
        ["PATCH " + api + "sessions/two"]: { status: 403 },
      }, {}, profile)
      await app.setViewport(1460, 850)
      await app.waitUntil(() => app.enabled("id:permission"))
      if (action === "batch pin") {
        await app.press("id:select-sessions")
        await app.waitFor("id:select-session-two")
        await app.press("id:select-session-two")
        await app.press("id:batch-actions")
        await app.waitFor("id:batch-pin")
        await app.press("id:batch-pin")
      } else {
        await app.press("id:more-two")
        await app.waitFor("id:actions-two-generate")
        await app.press("id:actions-two-generate")
      }
      await app.waitFor("id:confirm")
      await app.waitUntil(() => app.enabled("id:confirm"))
      const writes = () => app.requests().filter(r => r.method !== "GET")
      if (replace) {
        await change(app, "replaced")
        await app.waitFor("id:connect")
        expect(app.count("id:confirm") + app.count("id:session-two")).toBe(0)
        expect(writes()).toEqual([])
      } else {
        await app.press("id:confirm")
        await app.waitUntil(() => !!writes().length)
        expect(writes().map(r => r.method)).toEqual([action === "batch pin" ? "PATCH" : "POST"])
      }
    })
  }
}

for (const page of ["general", "mcp"]) {
  test("replacement opens the connection form from settings · " + page, async () => {
    const app = await start({
      [api + "mcp/servers"]: { body: { servers: [{ id: "local", name: "Previous server", enabled: true,
        config: { transport: { type: "stdio", command: "fixture" } }, runtime: { status: "ready" } }] } },
    })
    await app.waitUntil(() => app.enabled("id:settings"))
    await app.press("id:settings")
    await app.waitFor("id:tab-mcp")
    if (page === "mcp") {
      await app.press("id:tab-mcp")
      await app.waitFor("text:Previous server")
      await app.press("id:catalog-card-0")
      await app.waitFor("id:catalog-action-edit")
      await app.press("id:catalog-action-edit")
      await app.waitFor("id:catalog-field-deny")
      await app.type("id:catalog-field-deny", "local draft")
    }
    await change(app, "replaced")
    await app.waitFor("id:connect")
    await app.waitUntil(() => app.enabled("id:connect"))
    expect(app.shows("text:登录状态已变化。请核对服务地址，再重新连接。")).toBe(true)
    expect(app.count("id:catalog-field-deny") + app.count("id:confirm") + app.count("text:Previous server")).toBe(0)
    expect(app.requests().every(r => r.method === "GET")).toBe(true)
  })
}

for (const action of ["connect", "disconnect", "unfinished"]) {
  test("connection settings retire confirmation and input with the active login · " + action, async () => {
    const app = await start()
    await app.waitUntil(() => app.enabled("id:permission"))
    await app.press("id:settings")
    await app.waitFor("id:tab-system")
    await app.press("id:tab-system")
    await app.waitUntil(() => app.enabled("id:connect"))
    await app.type("id:auth-value", "test-only")
    if (action !== "unfinished") {
      await app.press("id:" + action)
      await app.waitFor("id:confirm")
    }
    await change(app, "replaced")
    await app.waitFor("id:disconnect", { state: "gone" })
    expect(app.count("id:confirm")).toBe(0)
    expect(app.value("id:auth-value")).toBe("")
    expect(app.requests().every(r => r.method === "GET")).toBe(true)
  })
}

for (const status of [200, 503]) {
  test("a delayed title result cannot refresh a retired connection · " + status, async () => {
    let hold!: () => void, started = false, done = false
    const release = new Promise<void>(resolve => { hold = resolve })
    const url = api + "sessions/two/regenerate-title?wait=true"
    const app = await start({
      ["POST " + url]: async () => {
        started = true
        await release
        done = true
        return { status, body: { session_id: "two", status: "updated" } }
      },
    })
    await app.waitUntil(() => app.enabled("id:permission"))
    await app.press("id:more-two")
    await app.waitFor("id:actions-two-generate")
    await app.press("id:actions-two-generate")
    await app.waitFor("id:confirm")
    try {
      await app.press("id:confirm")
      await app.waitUntil(() => started)
      await change(app, "replaced")
      await app.waitFor("id:connect")
    } finally { hold() }
    await app.waitUntil(() => done && app.enabled("id:connect"))
    expect(app.shows("text:登录状态已变化。请核对服务地址，再重新连接。")).toBe(true)
    expect(app.count("id:session-two")).toBe(0)
    expect(app.requests().filter(r => r.method !== "GET").map(r => r.url)).toEqual([url])
  })
}

for (const id of ["one", "two"]) {
  test("a pending sidebar edit cannot issue a write after another login · " + id, async () => {
    let release!: () => void, hold = false, reading = false, returned = false
    const gate = new Promise<void>(resolve => { release = resolve })
    const app = await start({
      [api + "sessions/" + id]: async () => {
        if (hold) {
          reading = true
          await gate
          returned = true
        }
        return { headers: { etag: '"1"' }, body: { session: id === "one" ? row : second } }
      },
    })
    await app.waitUntil(() => app.enabled("id:permission"))
    await app.press("id:more-" + id)
    await app.waitFor("id:actions-" + id + "-pin")
    hold = true
    try {
      await app.press("id:actions-" + id + "-pin")
      await app.waitUntil(() => reading)
      await change(app, "replaced")
      await app.waitFor("id:connect")
    } finally { release() }
    await app.waitUntil(() => returned)
    await change(app, "undo")
    expect(app.count("id:more-" + id) + app.count("id:session-" + id)).toBe(0)
    expect(app.requests().every(r => r.method === "GET")).toBe(true)
  })
}
