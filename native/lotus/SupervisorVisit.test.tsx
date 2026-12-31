import { expect, test, type App } from "nsh/test"
import { api, composerApp, knownImageRoute, root, supervisor, supervisorRoutes, type Routes } from "./composerHarness"
import { scope } from "./ProjectParityNetwork"

const post = "POST " + api + "chat", ticket = api + "tickets/scope"
const info = api + "sessions/" + supervisor, history = api + "history/" + supervisor
const held = { "x-hold": "1" }, input = "id:message-input", send = "id:send"
const retry = "id:supervisor-retry", sending = "id:supervisor-sending"
const calls = (app: App) => app.requests().filter(req => req.method === "POST" && req.url === api + "chat")
const message = (app: App, index = 0) => JSON.parse(calls(app)[index].body!)
const received = (id: string) => ({ session_id: supervisor, message_id: id, ingress_seq: 7, status: "accepted" })
const ready = (app: App, button: string) => app.waitUntil(() => app.shows(button) && app.enabled(button))
async function start(routes: Routes = {}) {
  const app = await composerApp(supervisor, {
    ...supervisorRoutes(true, scope), ...knownImageRoute, ...routes,
  }, { "lotus.preferences.v1": JSON.stringify({ locale: "zh-CN", completion: false }) }, "./SupervisorSendFixture.tsx")
  await connected(app)
  return app
}
async function connected(app: App) {
  await app.waitFor("text:Supervisor")
  await app.waitFor("text:online")
  await ready(app, input)
}
async function submit(app: App, content = "Original request") {
  await app.type(input, content)
  await ready(app, send)
  await app.press(send)
}
async function release(app: App) {
  await app.press("id:release")
  await app.waitFor("text:released")
}
const blocked = "text:无法确认工单发送目标。请核对会话和工单后重试。"

for (const phase of ["scope", "receipt"]) {
  test("a new login at the same origin cannot inherit a Supervisor " + phase, async () => {
    const app = await start({
      [ticket]: { body: scope, headers: phase === "scope" ? held : undefined },
      [post]: { status: 503, headers: held },
    })
    await submit(app)
    await app.waitFor("text:held")
    await app.press("id:replace")
    await app.waitFor("text:replaced")
    await app.waitUntil(() => !app.shows("text:Supervisor"))
    await app.press("id:connect")
    await connected(app)
    await release(app)
    expect(app.value(input)).toBe("")
    expect(app.shows(retry) || app.shows(sending) || app.shows("text:Original request")).toBe(false)
    expect(calls(app).length).toBe(phase === "scope" ? 0 : 1)
  })
}

for (const failed of [false, true]) {
  test("a late Supervisor receipt stays with the first chat after switching, failed=" + failed, async () => {
    const app = await start({ [post]: req => failed ? { status: 503, headers: held }
      : { body: received(JSON.parse(req.body!).message_id), headers: held } })
    await submit(app)
    await app.waitFor("text:held")
    await app.waitFor(sending)
    await app.type(input, "My next draft")
    await app.press("id:away")
    await app.waitFor("text:First session")
    await ready(app, input)
    await app.type(input, "Different chat")
    await release(app)
    expect(app.shows(retry) || app.shows(sending) || app.shows("text:Original request")).toBe(false)
    expect(app.value(input)).toBe("Different chat")
    await app.press("id:back")
    await connected(app)
    await app.waitFor(failed ? retry : "id:supervisor-saved")
    expect(app.value(input)).toBe("My next draft")
    expect(app.enabled(send)).toBe(!failed)
    expect(calls(app).length).toBe(1)
  })
}

test("a pending citation keeps its original scope revision even before the first POST", async () => {
  const app = await start({ [ticket]: { body: { ...scope, binding: { ...scope.binding, binding_revision: 2 } } } })
  await app.press("id:cite")
  await app.waitFor("id:ticket-reference")
  await submit(app)
  await app.waitFor(blocked)
  expect(calls(app).length).toBe(0)
  expect(app.value(input)).toBe("Original request")
  expect(app.shows("id:ticket-reference")).toBe(true)
})

test("leaving during an explicit retry invalidates its read even after returning to the same actor", async () => {
  let count = 0
  const app = await start({
    [ticket]: () => ({ body: scope, headers: ++count === 2 ? held : undefined }),
    [post]: { status: 503 },
  })
  await submit(app)
  await ready(app, retry)
  await app.press(retry)
  await app.waitFor("text:held")
  await app.press("id:away")
  await app.waitFor("text:First session")
  await app.press("id:back")
  await connected(app)
  await release(app)
  await ready(app, retry)
  expect(calls(app).length).toBe(1)
  expect(app.value(input)).toBe("")
})

test("a first split after login shares the pending Supervisor delivery", async () => {
  const app = await composerApp(supervisor, {
    ...supervisorRoutes(true, scope), ...knownImageRoute, [post]: { status: 503 },
  }, {}, "./SupervisorSendFixture.tsx", "a7".repeat(16))
  await connected(app)
  await app.press("id:replace")
  await app.waitFor("text:replaced")
  await app.waitUntil(() => !app.shows("text:Supervisor"))
  await app.press("id:connect")
  await connected(app)
  await submit(app)
  await ready(app, retry)
  await app.press("id:away")
  await app.waitFor("text:First session")
  await app.press("id:peer")
  await app.waitFor("text:split pane")
  await connected(app)
  await app.type(input, "Next draft")
  expect(app.enabled(send)).toBe(false)
  await ready(app, retry)
  const attempts = () => app.requests().filter(r => r.method === "POST" && r.url.endsWith("/chat"))
  expect(attempts().length).toBe(1)
  await app.press(retry)
  await ready(app, retry)
  expect(attempts().length).toBe(2)
  expect(attempts()[1].body).toBe(attempts()[0].body)
  expect(app.value(input)).toBe("Next draft")
})

for (const replay of [false, true])
  test("a changed image route during the last Supervisor read prevents a POST · replay=" + replay, async () => {
    let hold = false, changed = false
    const settings = api + "bamboo/settings/provider-instances"
    const config = knownImageRoute[settings].body
    const session = { ...root, id: supervisor, title: "Supervisor", root_orchestration_only: true, thinking_mode: "ultra" }
    const app = await start({
      [settings]: () => ({ body: !changed ? config : {
        ...config, instances: config.instances.map(item => ({
          ...item, config: { ...item.config, target_provider: "changed" },
        })),
      } }),
      [info]: () => ({ headers: { etag: '"1"', ...(hold ? held : {}) }, body: { session } }),
      [post]: { status: 503 },
    })
    await app.paste(input, { files: ["./fixtures/icon.png"] })
    await app.waitFor("id:photo-0")
    hold = !replay
    await submit(app)
    if (replay) {
      await ready(app, retry)
      hold = true
      await app.press(retry)
    }
    await app.waitFor("text:held")
    changed = true
    await app.press("id:reload-route")
    await app.waitFor("text:route updated")
    await release(app)
    await app.waitUntil(() => calls(app).length > Number(replay) || app.shows("text:无法确认图片发送目标。草稿已保留，请核对模型后再发送。"))
    expect(calls(app).length).toBe(Number(replay))
    expect(app.value(input)).toBe("Original request")
    expect(app.shows("id:photo-0")).toBe(true)
  })

test("a split pane may write its own next draft but shares delivery admission", async () => {
  const app = await start({ [post]: req => ({ body: received(JSON.parse(req.body!).message_id), headers: held }) })
  await submit(app)
  await app.waitFor("text:held")
  await app.press("id:peer")
  await app.waitFor("text:split pane")
  await connected(app)
  await app.waitFor(sending)
  await app.type(input, "Peer draft")
  expect(app.enabled(send)).toBe(false)
  await app.keyboard.press("enter")
  await release(app)
  await ready(app, send)
  expect(app.value(input)).toBe("Peer draft")
  await app.press("id:peer")
  await app.waitFor("text:main pane")
  expect(app.value(input)).toBe("")
  expect(calls(app).length).toBe(1)
})

test("the previous actor's message and late receipt do not enter a reused Supervisor ID", async () => {
  let old = true
  const app = await start({
    [info]: () => ({ headers: { etag: '"1"' }, body: { session: {
      ...root, id: supervisor, root_orchestration_only: true, thinking_mode: "ultra",
      title: old ? "Supervisor" : "New actor", created_at: old ? root.created_at : "2026-12-03T00:00:00Z",
    } } }),
    [post]: { status: 503, headers: held },
  })
  await submit(app)
  await app.waitFor("text:held")
  old = false
  await app.press("id:refresh")
  await app.waitFor("text:New actor")
  await release(app)
  expect(app.value(input)).toBe("")
  expect(app.shows(sending) || app.shows(retry) || app.shows("text:Original request")).toBe(false)
  await app.waitFor("text:clean")
  expect(calls(app).length).toBe(1)
})

test("a history row appearing before the response is shown once and stays reconciled across pages", async () => {
  let phase = 0
  let posted = ""
  const app = await start({
    [post]: req => {
      posted = JSON.parse(req.body!).message_id
      return { headers: held, body: received(posted) }
    },
    [history]: () => {
      const item = phase === 1 ? { role: "assistant", id: posted, content: "Not proof" }
        : phase === 2 ? { role: "user", id: posted, content: "Original request" }
        : { role: "assistant", id: "later", content: "Recent page" }
      return { body: { session_id: supervisor, is_delta: false, history_start_index: phase === 3 ? 7 : 0,
        next_before_message_id: phase === 3 ? "later" : null, total_message_count: phase === 3 ? 8 : phase ? 1 : 0,
        messages: phase ? [{ ...item, created_at: root.created_at }] : [],
      } }
    },
  })
  await submit(app)
  await app.waitFor("text:held")
  await app.waitFor(sending)
  phase = 1
  await app.press("id:refresh")
  await app.waitFor("id:assistant-" + posted)
  expect(app.shows(sending)).toBe(true)
  phase = 2
  await app.press("id:refresh")
  await app.waitFor("id:user-" + posted)
  expect(app.shows(sending)).toBe(false)
  expect(app.count("text:Original request")).toBe(1)
  phase = 3
  await app.press("id:refresh")
  await app.waitFor("id:load-earlier")
  expect(app.shows(sending) || app.shows("text:Original request")).toBe(false)
  await release(app)
  await app.waitUntil(() => !app.shows("text:unsaved"))
  expect(app.shows("id:supervisor-saved") || app.shows("text:Original request")).toBe(false)
  expect(message(app).message_id).toBe(posted)
  expect(calls(app).length).toBe(1)
})

for (const edited of [false, true]) {
  test("retry in a second pane retires the first pane's exact recovered draft only · edited=" + edited, async () => {
    let first = true
    const app = await start({ [post]: req => {
      if (first) { first = false; return { status: 503 } }
      return { body: received(JSON.parse(req.body!).message_id) }
    } })
    await submit(app)
    await ready(app, retry)
    expect(app.value(input)).toBe("Original request")
    if (edited) await app.type(input, "extra")
    const previous = app.value(input)
    await app.press("id:peer")
    await app.waitFor("text:split pane")
    await connected(app)
    await app.type(input, "Peer draft")
    await ready(app, retry)
    await app.press(retry)
    await app.waitFor("id:supervisor-saved")
    expect(app.value(input)).toBe("Peer draft")
    await app.press("id:peer")
    await app.waitFor("text:main pane")
    await connected(app)
    expect(app.value(input)).toBe(edited ? previous : "")
    expect(app.enabled(send)).toBe(edited)
    expect(message(app, 1)).toEqual(message(app))
    expect(calls(app).length).toBe(2)
  })
}

test("manual local retention during a slow scope check takes precedence over sending", async () => {
  const app = await start({ [ticket]: { headers: held, body: scope }, [post]: { status: 503 } })
  await app.paste(input, { files: ["./fixtures/icon.png"] })
  await app.waitFor("id:photo-0")
  await submit(app)
  await app.waitFor("text:held")
  await ready(app, "id:save-draft")
  await app.press("id:save-draft")
  await app.waitFor("id:forget-draft")
  await release(app)
  await app.waitUntil(() => !!calls(app).length || app.shows(blocked))
  expect(calls(app).length).toBe(0)
  expect(app.value(input)).toBe("Original request")
  expect(app.shows("id:forget-draft")).toBe(true)
})

test("quitting from another chat warns about work in progress and cancelling preserves its review", async () => {
  const app = await start({ [post]: { status: 503, headers: held } })
  await submit(app)
  await app.waitFor("text:held")
  await app.press("id:away")
  await app.waitFor("text:First session")
  await app.press("id:quit")
  await app.waitFor("id:modal")
  expect(app.shows("text:exited") || app.shows("text:Original request")).toBe(false)
  await app.press("id:cancel")
  await release(app)
  await app.press("id:back")
  await connected(app)
  await ready(app, retry)
  await app.press("id:quit")
  await ready(app, "id:confirm")
  await app.press("id:confirm")
  await app.waitFor("text:exited")
  expect(calls(app).length).toBe(1)
})

test("escaping an exit warning keeps the window open and an acknowledged receipt permits normal exit", async () => {
  const app = await start({ [post]: req => ({ body: received(JSON.parse(req.body!).message_id), headers: held }) })
  await submit(app)
  await app.waitFor("text:held")
  await app.press("id:quit")
  await app.waitFor("id:modal")
  await app.keyboard.press("escape")
  await app.waitUntil(() => !app.shows("id:modal"))
  await release(app)
  await app.waitFor("id:supervisor-saved")
  expect(app.shows("text:exited")).toBe(false)
  await app.press("id:quit")
  await app.waitFor("text:exited")
  expect(app.shows("id:modal")).toBe(false)
  expect(calls(app).length).toBe(1)
})

test("stream reconnection and a history check do not silently post an unconfirmed work message", async () => {
  let reads = 0
  const app = await start({
    [post]: { error: "offline" },
    [history]: () => { reads++; return { body: { session_id: supervisor, messages: [] } } },
  })
  await submit(app)
  await ready(app, retry)
  const before = reads
  await app.press("id:offline")
  await app.waitUntil(() => reads > before && app.shows("text:online"))
  await ready(app, retry)
  const connectedReads = reads
  await app.press("id:supervisor-check")
  await app.waitUntil(() => reads > connectedReads)
  expect(calls(app).length).toBe(1)
  expect(app.enabled(send)).toBe(false)
  expect(app.value(input)).toBe("Original request")
})

test("a stale owner cannot post a work citation through a late scope or detail read", async () => {
  let reviewing = false
  const app = await start({
    [info]: () => ({ headers: { etag: '"1"', ...(reviewing ? held : {}) }, body: { session: {
      ...root, id: supervisor, title: "Supervisor", thinking_mode: "ultra", root_orchestration_only: true,
    } } }),
    [post]: { status: 503 },
  })
  await app.press("id:cite")
  await app.waitFor("id:ticket-reference")
  reviewing = true
  await submit(app)
  await app.waitFor("text:held")
  await app.press("id:replace")
  await app.waitFor("text:replaced")
  await app.waitUntil(() => !app.shows("text:Supervisor"))
  await release(app)
  expect(app.shows(retry) || app.shows("id:ticket-reference")).toBe(false)
  expect(calls(app).length).toBe(0)
})

for (const legacy of [false, true]) {
  test("a remounted composer cannot finish an earlier work preflight · legacy=" + legacy, async () => {
    const app = await start({
      [ticket]: legacy ? { status: 404, headers: held } : { body: scope, headers: held },
      [post]: req => ({ body: received(JSON.parse(req.body!).message_id) }),
    })
    await submit(app)
    await app.waitFor("text:held")
    await app.press("id:peer")
    await app.waitFor("text:split pane")
    await connected(app)
    await app.press("id:peer")
    await app.waitFor("text:main pane")
    await connected(app)
    await release(app)
    await app.waitUntil(() => !!calls(app).length || app.enabled(send))
    expect(calls(app).length).toBe(0)
    expect(app.value(input)).toBe("Original request")
  })
}

test("a quit confirmation prevents a preflight still on the network from sending", async () => {
  const app = await start({ [ticket]: { body: scope, headers: held }, [post]: { status: 503 } })
  await submit(app)
  await app.waitFor("text:held")
  await app.press("id:quit")
  await ready(app, "id:confirm")
  await app.press("id:confirm")
  await app.waitFor("text:exited")
  await release(app)
  expect(calls(app).length).toBe(0)
  expect(app.value(input)).toBe("Original request")
})

test("another pane learning of an old actor's replacement cannot retire the new actor's review", async () => {
  let changed = false
  const app = await start({
    [info]: () => ({ headers: { etag: '"1"' }, body: { session: {
      ...root, id: supervisor, title: changed ? "Recreated" : "Supervisor",
      root_orchestration_only: true, thinking_mode: "ultra",
      root_mode_birth_token: changed ? "b4".repeat(32) : root.root_mode_birth_token,
    } } }),
    [post]: { status: 503 },
  })
  changed = true
  await app.press("id:peer")
  await app.waitFor("text:Recreated")
  await ready(app, input)
  await submit(app)
  await ready(app, retry)
  await app.press("id:refresh")
  await app.waitFor("text:primary Recreated")
  expect(app.shows(retry)).toBe(true)
  expect(app.enabled(send)).toBe(false)
  expect(app.value(input)).toBe("Original request")
  expect(calls(app).length).toBe(1)
})
