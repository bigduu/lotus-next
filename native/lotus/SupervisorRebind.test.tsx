import { expect, test, type App } from "nsh/test"
import { api, composerApp, knownImageRoute, root, supervisor, supervisorRoutes, type Routes } from "./composerHarness"
import { scope } from "./ProjectParityNetwork"

// Use the normal managed-profile and rebind controls with synthetic storage.
// A loopback address, even with an identical session, is never a recovery key.
const request = "POST " + api + "chat"
const input = "id:message-input", send = "id:send", retry = "id:supervisor-retry"
const attempts = (app: App) => app.requests().filter(r => r.method === "POST" && r.url.endsWith("/chat"))
const acknowledged = (id: string) => ({ session_id: supervisor, message_id: id, ingress_seq: 13, status: "accepted" })
const ready = (app: App, id: string) => app.waitUntil(() => app.shows(id) && app.enabled(id))
async function start(routes: Routes) {
  const app = await composerApp(supervisor, { ...supervisorRoutes(true, scope), ...knownImageRoute, ...routes },
    { "lotus.preferences.v1": JSON.stringify({ locale: "zh-CN", completion: false }) }, undefined, "a7".repeat(16), true)
  await app.waitFor("text:Supervisor")
  await ready(app, input)
  await app.press("id:ticket")
  await app.waitFor("id:ticket-reference")
  await app.type(input, "Private citation")
  await ready(app, send)
  await app.press(send)
  return app
}
async function rebind(app: App, n = 1, other = false) {
  await app.press("id:host-exit")
  await app.waitUntil(() => !app.shows("text:Supervisor"))
  await app.press(other ? "id:host-other" : "id:host-return")
  await app.waitFor("text:handshakes-" + n)
  await app.waitFor("text:Supervisor")
  await ready(app, input)
}

test("an unconfirmed work message only rejoins its original verified profile", async () => {
  let calls = 0
  const app = await start({ [request]: req => ++calls === 1 ? { status: 503 }
    : { body: acknowledged(JSON.parse(req.body!).message_id) } })
  await ready(app, retry)
  await app.press("id:capture")
  await app.waitFor("text:unavailable")
  expect(JSON.stringify(app.storage()).includes("Private citation")).toBe(false)
  await rebind(app, 1, true)
  expect(app.shows(retry) || app.shows("text:Private citation") || app.shows("id:ticket-reference")).toBe(false)
  expect(app.value(input)).toBe("")
  await app.waitFor("text:ready")
  await rebind(app, 2)
  await ready(app, retry)
  await app.waitFor("text:blocked")
  expect(app.shows("text:Private citation")).toBe(true)
  expect(app.value(input)).toBe("")
  expect(attempts(app).length).toBe(1)
  await app.press(retry)
  await app.waitFor("id:supervisor-saved")
  expect(attempts(app).length).toBe(2)
  expect(attempts(app)[1].body).toBe(attempts(app)[0].body)
})

test("an interrupted request resumes for manual review only and the old transport cannot settle a new attempt", async () => {
  let release!: () => void
  const hold = new Promise<void>(resolve => { release = resolve })
  let calls = 0
  const app = await start({ [request]: async req => {
    if (++calls > 1) return { status: 503 }
    await hold
    return { body: acknowledged(JSON.parse(req.body!).message_id) }
  } })
  try {
    await app.waitUntil(() => calls === 1)
    await app.waitFor("id:supervisor-sending")
    await app.type(input, "Independent text")
    await rebind(app)
    await ready(app, retry)
    expect(calls).toBe(1)
    expect(app.value(input)).toBe("Independent text")
    await app.press(retry)
    await app.waitUntil(() => calls === 2 && app.shows(retry) && app.enabled(retry))
  } finally { release() }
  await app.press("id:refresh-current")
  await ready(app, retry)
  expect(app.shows("id:supervisor-saved")).toBe(false)
  expect(app.value(input)).toBe("Independent text")
  expect(app.enabled(send)).toBe(false)
  expect(attempts(app)[1].body).toBe(attempts(app)[0].body)
})

test("a recreated Supervisor in the same profile never inherits a work receipt", async () => {
  let changed = false
  const app = await start({
    [request]: { status: 503 },
    [api + "sessions/" + supervisor]: () => ({ headers: { etag: '"1"' }, body: { session: {
      ...root, id: supervisor, title: "Supervisor", root_orchestration_only: true, thinking_mode: "ultra",
      root_mode_birth_token: changed ? "e3".repeat(32) : root.root_mode_birth_token,
    } } }),
  })
  await ready(app, retry)
  changed = true
  await rebind(app)
  await app.waitFor("text:ready")
  expect(app.shows(retry) || app.shows("text:Private citation") || app.shows("id:ticket-reference")).toBe(false)
  expect(app.value(input)).toBe("")
  expect(attempts(app).length).toBe(1)
})

for (const order of ["natural", "primary first", "primary first with edits"]) {
  test("a hidden pane cannot park a restored work message as an ordinary draft during an engine interruption · " + order, async () => {
    const primaryFirst = order !== "natural", edited = order.endsWith("edits")
    let posts = 0
    const app = await composerApp("one", {
      ...supervisorRoutes(true, scope), ...knownImageRoute,
      [request]: req => ++posts === 1 ? { status: 503 } : { body: acknowledged(JSON.parse(req.body!).message_id) },
      [api + "sessions?kind=root&limit=60&offset=0"]: {
        body: { sessions: [root, { ...root, id: supervisor, title: "Supervisor" }], total: 2 },
      },
    }, { "lotus.preferences.v1": JSON.stringify({ locale: "zh-CN", completion: false }) },
    "./SupervisorSendFixture.tsx", "a7".repeat(16))
    await app.waitFor("text:First session")
    await app.press("id:peer")
    await app.waitFor("text:Supervisor")
    await ready(app, input)
    await app.type(input, "From the right pane")
    await ready(app, send)
    await app.press(send)
    await ready(app, retry)
    expect(app.value(input)).toBe("From the right pane")
    if (edited) await app.type(input, " new draft")
    const next = edited ? app.value(input) : ""
    await app.press("id:peer")
    await app.waitFor("text:First session")
    await app.press(primaryFirst ? "id:host-primary" : "id:host")
    await app.waitFor("text:Reconnect")
    await app.press("id:host")
    await app.waitFor("text:First session")
    await ready(app, "id:peer")
    await app.press("id:peer")
    await app.waitFor("text:Supervisor")
    await ready(app, retry)
    expect(app.value(input)).toBe(next)
    if (!edited) expect(JSON.stringify(app.storage()).includes("From the right pane")).toBe(false)
    await app.press(retry)
    await app.waitFor("id:supervisor-saved")
    expect(app.value(input)).toBe(next)
    expect(app.enabled(send)).toBe(edited)
    expect(attempts(app)[1].body).toBe(attempts(app)[0].body)
    expect(posts).toBe(2)
  })
}
