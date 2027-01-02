import { expect, test, type App } from "nsh/test"
import { api, composerApp, knownImageRoute, root, supervisor, supervisorRoutes, type Routes } from "./composerHarness"
import { scope } from "./ProjectParityNetwork"

const input = "id:message-input", send = "id:supervisor-send-work", queue = "id:guide-send"
const info = api + "sessions/" + supervisor, ticket = api + "tickets/scope"
const post = "POST " + api + "chat"
const writes = (app: App) => app.requests().filter(r => r.method === "POST")
const ready = (app: App, button: string) => app.waitUntil(() => app.shows(button) && app.enabled(button))
async function start(ultra: boolean, extra: Routes = {}) {
  const session = {
    ...root, id: supervisor, title: "Supervisor", thinking_mode: ultra ? "ultra" : "standard",
    root_orchestration_only: ultra, is_running: true, activity: "running",
  }
  const app = await composerApp(supervisor, {
    ...supervisorRoutes(ultra, scope), ...knownImageRoute,
    [info]: { headers: { etag: '"1"' }, body: { session } },
    [api + "runs/active"]: { body: { sessions: [{ session_id: supervisor, run_id: "current" }] } },
    [info + "/guidance"]: { body: { messages: [] } },
    [post]: req => ({ body: {
      session_id: supervisor, status: "queued", message_id: JSON.parse(req.body!).message_id, ingress_seq: 9,
    } }),
    ...extra,
  }, { "lotus.preferences.v1": JSON.stringify({ locale: "zh-CN", completion: false }) })
  await ready(app, "id:stop")
  await ready(app, input)
  return app
}

for (const mode of ["standard", "ultra", "reference"]) {
  test("running Supervisor has an explicit work route without reinterpreting ordinary Enter · " + mode, async () => {
    const app = await start(mode === "ultra")
    if (mode === "reference") {
      await app.press("id:ticket")
      await app.waitFor("id:ticket-reference")
    }
    await app.type(input, "Continue with priority B")
    await ready(app, send)
    expect(app.shows(queue)).toBe(mode === "standard")
    await app.keyboard.press("enter")
    if (mode === "standard") {
      expect(app.value(input)).toBe("Continue with priority B")
      expect(writes(app)).toEqual([])
      await app.press(send)
    }
    await app.waitFor("id:supervisor-saved")
    const out = writes(app)
    expect(out.length).toBe(1)
    expect(out[0].url).toBe(api + "chat")
    const body = JSON.parse(out[0].body!)
    expect(body.message).toBe("Continue with priority B")
    expect(body.message_id).toBe(body.correlation_id)
    expect(body.in_reply_to).toBe(mode === "reference" ? "r" : undefined)
    expect(app.value(input)).toBe("")
    expect(app.enabled("id:stop")).toBe(true)
  })
}

test("a running Ultra Supervisor cannot route a negotiating draft to guidance or to a new binding", async () => {
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  let seen = false, changed = false
  const app = await start(true, { [ticket]: async () => {
    seen = true
    await gate
    return { body: changed ? { ...scope, binding: { ...scope.binding, binding_revision: 2 } } : scope }
  } })
  try {
    await app.type(input, "Hold this")
    await app.waitUntil(() => seen)
    expect(app.shows(queue)).toBe(false)
    expect(app.enabled(send)).toBe(false)
    await app.keyboard.press("enter")
    expect(app.value(input)).toBe("Hold this")
    expect(writes(app)).toEqual([])
  } finally { release() }
  await ready(app, send)
  changed = true
  await app.press(send)
  await app.waitFor("text:无法确认工单发送目标。请核对会话和工单后重试。")
  expect(writes(app)).toEqual([])
  expect(app.value(input)).toBe("Hold this")
})

test("a running work read error allows deliberate read-only rechecking", async () => {
  let readyNow = false
  const app = await start(true, { [ticket]: () => readyNow ? { body: scope } : { status: 503 } })
  await app.type(input, "Review before sending")
  await ready(app, "id:supervisor-reload-work")
  expect(app.shows(queue)).toBe(false)
  await app.keyboard.press("enter")
  readyNow = true
  await app.press("id:supervisor-reload-work")
  await ready(app, send)
  expect(writes(app)).toEqual([])
  expect(app.value(input)).toBe("Review before sending")
})

test("a pre-scope running Supervisor keeps the existing guidance picker", async () => {
  const app = await start(true, { [ticket]: { status: 404 } })
  await app.type(input, "Legacy")
  await ready(app, queue)
  expect(app.shows(send)).toBe(false)
  await app.keyboard.press("enter")
  expect(writes(app)).toEqual([])
  expect(app.value(input)).toBe("Legacy")
})

test("running work cannot capture a protected import or add it to guidance", async () => {
  const app = await start(true)
  await app.press("id:capture")
  await app.press("id:import")
  await app.waitUntil(() => app.value(input) === "imported")
  await app.waitFor(send)
  expect(app.enabled(send)).toBe(false)
  expect(app.shows(queue)).toBe(false)
  await app.keyboard.press("enter")
  expect(writes(app)).toEqual([])
  expect(app.value(input)).toBe("imported")
})
