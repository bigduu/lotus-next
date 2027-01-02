import { expect, test, type App } from "nsh/test"
import { api, composerApp, knownImageRoute, origin, root, supervisor, supervisorRoutes, type Routes } from "./composerHarness"
import { automaticTextLimit } from "./LocalRecovery"
import { scope } from "./ProjectParityNetwork"
import { createExitReview, type ExitReview } from "./DesktopExit"

const warning = "还有草稿只保存在内存中，退出后将丢失。请先返回草稿，另存需要的内容。"
const input = "id:message-input", photo = "id:photo-0", text = "local text in progress"
const ready = (app: App, id: string) => app.waitUntil(() => app.shows(id) && app.enabled(id))
const sent = (app: App) => app.requests().filter(r => r.method === "POST" && r.url === api + "chat")
const quick = "local-chat-456a4efa-dc7c-42e2-b5ef-b9c1383a824a"

async function start(id: string, routes: Routes = {}, storage: Record<string, string> = {}) {
  const session = { ...root, id: quick, title: "Quick", chat_transport: "local-jsonl" }
  const app = await composerApp(id, {
    ...knownImageRoute, ...supervisorRoutes(true, scope),
    ...(id === supervisor ? {} : { [api + "sessions?kind=root&limit=60&offset=0"]: { body: { sessions: [root, session], total: 2 } } }),
    [api + "sessions/" + quick]: { body: { session } },
    [api + "history/" + quick]: { body: { session_id: quick, messages: [] } },
    ...routes,
  }, { ...storage, "lotus.preferences.v1": JSON.stringify({ locale: "zh-CN", completion: false }) }, "./SupervisorSendFixture.tsx")
  if (id) await app.waitFor("text:" + (id === quick ? "Quick" : id === supervisor ? "Supervisor" : "First session"))
  await ready(app, input)
  return app
}
async function paste(app: App) {
  await app.paste(input, { files: ["./fixtures/icon.png"] })
  await app.waitFor(photo)
}
async function warn(app: App) {
  await app.press("id:quit")
  await app.waitUntil(() => app.shows("id:modal") || app.shows("text:exited"))
  expect(app.shows("text:exited")).toBe(false)
  await ready(app, "id:confirm")
  expect(app.texts()).toContain(warning)
}
async function quit(app: App) {
  await app.press("id:quit")
  await app.waitUntil(() => app.shows("id:modal") || app.shows("text:exited"))
  expect(app.shows("text:exited")).toBe(true)
  expect(app.shows("id:modal")).toBe(false)
}

for (const next of [false, true]) {
  test("quit reviews a photo still in the editor after a work reply · new draft=" + next, async () => {
    const app = await start(supervisor, {
      ["POST " + api + "chat"]: req => next
        ? { headers: { "x-hold": "1" }, body: { session_id: supervisor, ingress_seq: 3,
          message_id: JSON.parse(req.body!).message_id, status: "accepted" } }
        : { status: 400 },
    })
    await paste(app)
    await app.type(input, "sent first")
    await ready(app, "id:send")
    await app.press("id:send")
    if (next) {
      await app.waitFor("text:held")
      await app.waitFor("id:supervisor-sending")
      await paste(app)
      await app.type(input, text)
      await app.press("id:release")
      await app.waitFor("id:supervisor-saved")
    } else await app.waitFor("text:工单消息未被接受。草稿已恢复。")
    await warn(app)
    await app.keyboard.press("escape")
    await app.waitUntil(() => !app.shows("id:modal"))
    expect(app.value(input)).toBe(next ? text : "sent first")
    expect(app.shows(photo)).toBe(true)
    expect(sent(app).length).toBe(1)
  })
}

for (const where of ["new", "quick", "hidden", "split", "split text", "file"]) {
  test("quit protects temporary input · " + where, async () => {
    const app = await start(where === "new" ? "" : where === "quick" ? quick : "one")
    if (where.startsWith("split")) {
      await app.press("id:peer")
      await app.waitFor("text:split pane")
      await ready(app, input)
    }
    if (where === "hidden" || where === "split") await paste(app)
    else if (where === "file") {
      app.onPick(() => [{ name: "draft.md", data: new TextEncoder().encode(text) }])
      await ready(app, "id:attach-file")
      await app.press("id:attach-file")
      await app.waitFor("id:file-confirm")
      await app.press("id:file-confirm")
      await app.waitFor("id:file-0")
    } else await app.type(input, text)
    if (where.startsWith("split") || where === "hidden") {
      await app.press(where.startsWith("split") ? "id:peer" : "id:back")
      await app.waitFor(where.startsWith("split") ? "text:main pane" : "text:Supervisor")
      expect(app.shows(photo)).toBe(false)
    }
    await warn(app)
    await app.press("id:confirm")
    await app.waitFor("text:exited")
    expect(sent(app).length).toBe(0)
  })
}

for (const state of ["cleared", "stored", "edited", "parked", "text"]) {
  test("quit distinguishes recoverable and edited drafts · " + state, async () => {
    const app = await start("one")
    if (state === "text") await app.type(input, text)
    else {
      await paste(app)
      if (state === "cleared") await app.press("id:remove-photo-0")
      else {
        await ready(app, "id:save-draft")
        await app.press("id:save-draft")
        await app.waitFor("id:forget-draft")
        if (state === "edited") await app.type(input, text)
        if (state === "parked") {
          await app.press("id:back")
          await app.waitFor("text:Supervisor")
        }
      }
    }
    if (state === "edited") await warn(app)
    else await quit(app)
    expect(sent(app).length).toBe(0)
  })
}

for (const kind of ["side", "detached"] as const) {
  test("quit protects a separate draft in the active and parked session · " + kind, async () => {
    let replaced = false
    const app = await start("one", {
      [api + "sessions?kind=root&limit=60&offset=0"]: { body: { sessions: [root], total: 1, features: ["session_side_chat"] } },
      [api + "sessions/one"]: () => ({ headers: { etag: '"1"' },
        body: { session: replaced ? { ...root, root_mode_birth_token: "52".repeat(32) } : root } }),
    })
    if (kind === "side") {
      await app.type(input, "/side " + text)
      await ready(app, "id:send")
      await app.press("id:send")
      await app.waitUntil(() => app.value(input) === "")
    } else {
      await app.type(input, text)
      replaced = true
      await app.press("id:refresh")
      await app.waitFor("id:copy-detached")
    }
    await warn(app)
    await app.keyboard.press("escape")
    await app.waitUntil(() => !app.shows("id:modal"))
    await app.press("id:back")
    await app.waitFor("text:Supervisor")
    await warn(app)
    expect(app.texts().some(label => label.includes(text))).toBe(false)
    await app.keyboard.press("escape")
    await app.waitUntil(() => !app.shows("id:modal"))
    await app.press("id:away")
    await app.waitFor("text:First session")
    if (kind === "detached") {
      await ready(app, "id:drop-detached")
      await app.press("id:drop-detached")
      await app.waitUntil(() => !app.shows("id:drop-detached"))
      await quit(app)
    } else await warn(app)
    expect(sent(app).length).toBe(0)
  })
}

test("a quit confirmation cannot cover an edit in another pane or a replacement while flushing", () => {
  const first = Symbol(), second = Symbol()
  let marks = [first, second]
  let accepted: ExitReview | undefined
  const review = createExitReview({
    work: { pending: () => undefined, stopCheck: () => { throw Error("no pending send") } },
    interruptions: () => [],
    drafts: () => marks,
  })
  const proceed = (scope: ExitReview) => { accepted = scope }
  expect(review.blocked()).toBe(true)
  expect(review.intercept(proceed)).toBe(true)
  expect(review.drafts()).toBe(true)
  marks = [first, Symbol()]
  review.confirm()
  expect(accepted).toBe(undefined)
  expect(review.intercept(proceed)).toBe(true)
  review.confirm()
  marks = [first]
  expect(review.intercept(proceed, accepted)).toBe(false)
  marks = [second]
  expect(review.intercept(proceed, accepted)).toBe(true)
  review.cancel()
  marks = []
  expect(review.blocked()).toBe(false)
  expect(review.intercept(proceed)).toBe(false)
})

for (const where of ["before", "after"]) {
  for (const limit of ["free", "full", "long"]) {
    test("quit checks the actual automatic save · " + limit + " · " + where + " switching", async () => {
      const older = Array.from({ length: 4 }, (_, index) => ({
        origin, resource: "other-" + index, actor: root.root_mode_birth_token,
        created: root.created_at, value: "earlier-" + index, at: Date.now() - 1000,
      }))
      const key = "lotus.composer.recovery.v1"
      const app = await start("one", {}, limit === "full" ? { [key]: JSON.stringify(older) } : {})
      const value = limit === "long" ? "x".repeat(automaticTextLimit + 1) : "last change before switching"
      if (limit === "long") await app.paste(input, { text: value })
      else await app.type(input, value)
      expect(app.value(input)).toBe(value)
      if (where === "after") {
        await app.press("id:back")
        await app.waitFor("text:Supervisor")
        await ready(app, input)
      }
      if (limit === "free") {
        await quit(app)
        expect(JSON.parse(app.storage()[key] || "[]")[0]?.value).toBe(value)
      } else {
        await warn(app)
        await app.press("id:cancel")
        if (where === "after") {
          await app.press("id:away")
          await app.waitFor("text:First session")
        }
        expect(app.value(input)?.length).toBe(value.length)
        if (limit === "full") expect(JSON.parse(app.storage()[key])).toEqual(older)
      }
      expect(sent(app).length).toBe(0)
    })
  }
}
