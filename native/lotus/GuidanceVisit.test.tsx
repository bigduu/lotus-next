import { expect, test, type App } from "nsh/test"
import { api, composerApp, root } from "./composerHarness"

const detail = api + "sessions/one", queue = detail + "/guidance"
const input = "id:message-input", send = "id:guide-send", toggle = "id:toggle-peer"
const text = "split advice"
const writes = (app: App) => app.requests().filter(r => r.method === "POST")

type Outcome = "accepted" | "preflight" | "503" | "wrong" | "malformed" | "replacement"
type DetailState = "same" | "unreadable" | "replaced" | "denied"

async function split(outcome: Outcome = "accepted", photo = false, draft = text) {
  let running = true, preflight = false, reads = 0, submitted = false
  // Keep the request pending until the test has actually hidden or changed the split.
  let release!: () => void
  const response = new Promise<void>(resolve => { release = resolve })
  let state: DetailState = "same"
  const app = await composerApp("two", {
    [api + "runs/active"]: { body: { sessions: [{ session_id: "one", run_id: "r" }] } },
    [detail]: async () => {
      reads++
      if (preflight) await response
      if (state === "unreadable") return { status: 503 }
      return {
        headers: { etag: '"1"' },
        body: { session: {
          ...root, is_running: running, activity: running ? "running" : "idle",
          created_at: state === "replaced" ? "2026-12-01T12:00:00.000000001Z" : root.created_at,
          execution_compatibility: { execution_allowed: state !== "denied" },
        } },
      }
    },
    [queue]: { body: { messages: [] } },
    ["POST " + queue]: async request => {
      submitted = true
      await response
      return {
        status: outcome === "503" ? 503 : 200, body: {
          id: outcome === "wrong" ? "different" : JSON.parse(request.body!).id,
          activation_pending: outcome === "malformed" ? "false" : false,
        },
      }
    },
  }, {}, "./WithdrawVisitFixture.tsx", "ab".repeat(16))
  await app.waitUntil(() => app.enabled("id:open-peer"))
  await app.press("id:open-peer")
  await app.waitFor(send)
  if (photo) {
    await app.paste(input, { files: ["./fixtures/icon.png"] })
    await app.waitFor("id:photo-0")
  }
  await app.type(input, draft)
  await app.waitUntil(() => app.enabled(send))
  const before = reads
  preflight = outcome === "preflight"
  if (outcome === "replacement") state = "replaced"
  await app.press(send)
  if (outcome === "replacement") await app.waitUntil(() => reads > before)
  else {
    await app.waitUntil(() => preflight ? reads > before : submitted)
    await app.press(toggle)
    expect(app.shows("text:saving")).toBe(true)
  }
  async function refresh(next: DetailState) {
    state = next
    const start = reads
    await app.press("id:refresh-peer")
    await app.waitUntil(() => reads > start + (next === "replaced" ? 1 : 0))
  }
  async function finish() {
    release()
    await app.waitFor("text:settled")
  }
  return { app, finish, refresh, stop() { running = false } }
}

test("split guidance checks the creation witness before posting at the original ID and birth", async () => {
  const { app, finish } = await split("replacement")
  await finish()
  expect(writes(app).length).toBe(0)
})

for (const reopen of [false, true]) {
  test("split guidance receipt clears the submitted draft exactly once, reopen early " + reopen, async () => {
    const { app, stop, refresh, finish } = await split("accepted", reopen)
    if (reopen) await app.press(toggle)
    await finish()
    stop()
    await refresh("same")
    if (!reopen) await app.press(toggle)
    await app.waitUntil(() => app.shows(input) && !app.shows(send))
    if (app.enabled("id:send")) await app.press("id:send")
    await app.waitFor("text:settled")
    expect(writes(app).map(r => r.url.split("/").at(-1))).toEqual(["guidance"])
    expect(app.value(input)).toBe("")
    expect(app.shows("id:photo-0")).toBe(false)
  })
}

for (const outcome of ["preflight", "503", "wrong", "malformed"] as const) {
  test("split guidance keeps the draft without verified acceptance · " + outcome, async () => {
    const { app, finish } = await split(outcome)
    await finish()
    await app.press(toggle)
    await app.waitFor(input)
    expect(app.value(input)).toBe(text)
    expect(writes(app).length).toBe(outcome === "preflight" ? 0 : 1)
  })
}

test("a hidden split guidance receipt cannot clear newer edits", async () => {
  const { app, finish } = await split()
  await app.press("id:edit-peer")
  await finish()
  await app.press(toggle)
  await app.waitFor(input)
  expect(app.value(input)).toBe("later edit")
  expect(writes(app).length).toBe(1)
})

for (const state of ["unreadable", "denied", "replaced"] as const) {
  test("a hidden split guidance receipt requires the original readable session · " + state, async () => {
    const original = state === "replaced" ? "later edit" : text
    const { app, refresh, finish } = await split("accepted", false, original)
    await refresh(state)
    if (state === "unreadable") await app.waitFor("text:not read")
    if (state === "replaced") await app.press("id:edit-peer")
    expect(app.shows("text:saving")).toBe(true)
    await finish()
    await app.press(toggle)
    await app.waitFor(input)
    expect(app.value(input)).toBe(original)
    if (state === "unreadable") {
      expect(app.shows("text:仍无法确认是否送达，请稍后再核对。")).toBe(true)
      expect(app.shows(send)).toBe(false)
    }
    expect(writes(app).length).toBe(1)
  })
}

for (const [label, initial, current, allowed] of [
  ["birth newly supplied", { root_mode_birth_token: undefined }, {}, false],
  ["created newly supplied", { created_at: undefined }, {}, false],
  ["created removed", {}, { created_at: undefined }, false],
  ["birth removed", {}, { root_mode_birth_token: undefined }, false],
  ["original actor", {}, {}, true],
  ["legacy on both reads", { root_mode_birth_token: undefined, created_at: undefined },
    { root_mode_birth_token: undefined, created_at: undefined }, true],
] as const) {
  test("guidance retains both session lifetime fields including their absence · " + label, async () => {
    let check = false, checked = false
    const app = await composerApp("two", {
      [api + "runs/active"]: { body: { sessions: [{ session_id: "one", run_id: "r" }] } },
      [detail]: () => {
        if (check) checked = true
        return { headers: { etag: '"1"' }, body: {
          session: { ...root, is_running: true, activity: "running", ...(check ? current : initial) },
        } }
      },
      [queue]: { body: { messages: [] } },
      ["POST " + queue]: req => ({ body: { id: JSON.parse(req.body!).id, activation_pending: false } }),
    }, {}, "./WithdrawVisitFixture.tsx", "ab".repeat(16))
    await app.waitUntil(() => app.enabled("id:open-peer"))
    await app.press("id:open-peer")
    await app.waitFor(send)
    await app.type(input, text)
    await app.waitUntil(() => app.enabled(send))
    check = true
    await app.press(send)
    await app.waitUntil(() => checked && app.shows("text:settled"))
    expect(writes(app).length).toBe(allowed ? 1 : 0)
    if (!allowed) {
      await app.waitFor("id:copy-detached")
      expect(app.value(input)).toBe("")
    }
  })
}
