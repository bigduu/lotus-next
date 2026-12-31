import { expect, test, type App } from "nsh/test"
import { api, bootstrap, chooseContext, composerApp, contextRoutes, origin, root, type Routes } from "./composerHarness"
import { retentionKey } from "./DraftStorage"

const chat = "POST " + api + "chat"
const input = "id:message-input"
const warning = "id:first-delivery"
const discard = "id:discard-first-delivery"
const text = "Unconfirmed first question"
const sends = (a: App) => a.requests().filter(r => r.url === api + "chat")
const idle = (a: App) => a.waitUntil(() => a.enabled("id:attach-photo"))
const id = (a: App, n: number) => JSON.parse(sends(a)[n].body!).message_id
function privateOnly(a: App) {
  expect(a.requests().some(r => r.url.endsWith("/chat/recover"))).toBe(false)
  expect(a.storage()[retentionKey] ?? "").toBe("")
  const stored = JSON.stringify(a.storage())
  for (const value of [text, id(a, 0), "Private context", "private-file-body", "iVBORw0"])
    expect(stored.includes(value)).toBe(false)
}
async function start(routes: Routes = {}) {
  const a = await composerApp("", {
    ...contextRoutes,
    [origin + "/v1/bamboo/provider-catalog"]: { body: {
      providers: [{ id: "local", enabled: true, display_name: "Local" }],
      models: ["alpha", "beta"].map(model => ({ reference: { provider: "local", model } })),
    } },
    [chat]: { error: "lost" },
    ...routes,
  })
  await idle(a)
  await a.type(input, text)
  return a
}
async function loseReceipt(a: App) {
  await a.waitUntil(() => a.enabled("id:send"))
  await a.press("id:send")
  await a.waitUntil(() => sends(a).length === 1)
  await idle(a)
}

for (const change of ["text", "image", "file", "prompt", "skill", "model", "permission", "effort"]) {
  test("Unbound first · a changed " + change + " cannot mint a second delivery", async () => {
    const a = await start()
    if (change === "image") {
      await a.paste(input, { files: ["./fixtures/icon.png"] })
      await a.waitFor("id:photo-0")
    } else if (change === "file") {
      a.onPick(() => [{ name: "note.txt", data: new TextEncoder().encode("private-file-body") }])
      await a.press("id:attach-file")
      await a.waitFor("id:file-confirm")
      await a.press("id:file-confirm")
      await a.waitFor("id:file-0")
    } else if (change === "prompt" || change === "skill") await chooseContext(a, change)
    await loseReceipt(a)
    if (change === "image") await a.press("id:remove-photo-0")
    else if (change === "file" || change === "text") await a.type(input, " changed")
    else if (change === "prompt") await a.press("id:remove-prompt")
    else if (change === "skill") await a.press("id:remove-skill-local")
    else if (change === "permission") {
      await a.press("id:permission")
      await a.press("id:permissions-bypass")
      await a.waitFor("text:仅强制确认")
    } else {
      await a.press("id:model-effort-picker")
      if (change === "effort") {
        await a.waitFor("id:effort-levels")
        await a.press("id:effort-levels")
        await a.waitFor("id:effort-option-ultra")
        await a.press("id:effort-option-ultra")
        await a.waitFor("text:Ultra")
      } else {
        await a.waitFor("id:model-picker-model")
        await a.press("id:model-picker-model")
        await a.waitFor("id:model-option-local-beta")
        await a.press("id:model-option-local-beta")
        await a.waitFor("text:beta")
      }
    }
    if (a.enabled("id:send")) await a.press("id:send")
    await idle(a)
    expect(sends(a).map(r => JSON.parse(r.body!).message_id)).toEqual([id(a, 0)])
    expect(a.enabled("id:send")).toBe(false)
    expect(a.shows(warning)).toBe(true)
    expect(a.shows("id:check-delivery")).toBe(false)
    expect(a.shows("id:save-draft")).toBe(false)
    await a.press("id:capture")
    await a.waitFor("text:unavailable")
    privateOnly(a)
  })
}

test("Unbound first · explicit retry only reuses the very same payload and ID in this visit", async () => {
  let calls = 0
  const a = await start({
    [chat]: r => ++calls === 1 ? { status: 503 } :
      { body: { status: "accepted", session_id: "one", message_id: JSON.parse(r.body!).message_id } },
  })
  await a.paste(input, { files: ["./fixtures/icon.png"] })
  await a.waitFor("id:photo-0")
  await loseReceipt(a)
  await a.press("id:session-two")
  await a.waitFor("text:Second session")
  expect(a.shows(warning)).toBe(false)
  await a.press("id:new-chat")
  await a.waitFor("id:photo-0")
  expect(a.shows(warning)).toBe(true)
  expect(sends(a).length).toBe(1)
  await a.press("id:send")
  await a.waitFor("text:First session")
  expect(sends(a).length).toBe(2)
  expect(sends(a)[0].body).toBe(sends(a)[1].body)
  expect(new Headers(sends(a)[1].headers).get("Idempotency-Key")).toBe(id(a, 0))
  expect(a.shows(warning)).toBe(false)
  privateOnly(a)
})

test("Unbound first · a retry without the original message receipt cannot clear the draft", async () => {
  let calls = 0
  const a = await start({
    [chat]: () => ++calls === 1 ? { status: 503 } : { body: { status: "accepted", session_id: "one" } },
  })
  await loseReceipt(a)
  await a.press("id:send")
  await a.waitUntil(() => sends(a).length === 2)
  await idle(a)
  expect(id(a, 1)).toBe(id(a, 0))
  expect(a.shows(warning)).toBe(true)
  expect(a.value(input)).toBe(text)
  privateOnly(a)
})

test("Unbound first · editing and cancel keep the receipt until an explicit discard", async () => {
  const a = await start()
  await loseReceipt(a)
  await a.type(input, " revision")
  const revised = a.value(input)
  await a.keyboard.press("enter")
  await idle(a)
  expect(sends(a).length).toBe(1)
  await a.press(discard)
  await a.press("id:cancel")
  expect(a.enabled("id:send")).toBe(false)
  await a.press(discard)
  await a.waitFor("id:confirm")
  await a.press("id:confirm")
  await a.waitUntil(() => a.enabled("id:send"))
  expect(a.value(input)).toBe(revised)
  expect(a.shows(warning)).toBe(false)
  expect(sends(a).length).toBe(1)
  await a.press("id:send")
  await a.waitUntil(() => sends(a).length === 2)
  expect(id(a, 0) === id(a, 1)).toBe(false)
  privateOnly(a)
})

test("Unbound first · pending edits stay out of automatic draft predictions", async () => {
  const predict = api + "chat/draft-completion"
  const a = await start({ ["POST " + predict]: { body: { suffix: "suggestion" } } })
  await loseReceipt(a)
  const count = () => a.requests().filter(r => r.url === predict).length
  const before = count()
  await a.type(input, " revised")
  await a.wait(950)
  expect(count()).toBe(before)
  await a.press(discard)
  await a.waitFor("id:confirm")
  await a.press("id:confirm")
  await a.type(input, " fresh")
  await a.waitUntil(() => count() > before)
  privateOnly(a)
})

test("Unbound first · an unverified visitor can only check history manually", async () => {
  const a = await start({ [api + "bootstrap"]: { status: 403 } })
  await loseReceipt(a)
  expect(a.enabled("id:send")).toBe(false)
  expect(a.shows("id:check-delivery")).toBe(false)
  await a.press(discard)
  await a.waitFor("id:confirm")
  await a.press("id:confirm")
  await a.waitUntil(() => a.enabled("id:send"))
  expect(sends(a).length).toBe(1)
  await a.press("id:send")
  await a.waitUntil(() => sends(a).length === 2)
  expect(id(a, 0) === id(a, 1)).toBe(false)
  privateOnly(a)
})

for (const status of [403, 503, "replaced"] as const) {
  test("Unbound first · a failed owner recheck does not resend a previous draft · " + status, async () => {
    let allowed = true
    const verified = (version: string) => ({
      body: { ...bootstrap.body, server: { ...bootstrap.body.server, version } },
    })
    const a = await start({
      [api + "bootstrap"]: () => allowed ? verified("2026.12.41") : status === "replaced" ? verified("2026.12.42") : { status },
    })
    await loseReceipt(a)
    allowed = false
    await a.press("id:send")
    await idle(a)
    expect(sends(a).length).toBe(1)
    expect(a.shows(warning)).toBe(true)
    expect(a.enabled("id:send")).toBe(false)
    expect(a.value(input)).toBe(text)
    await a.press(discard)
    await a.waitFor("id:confirm")
    await a.press("id:confirm")
    await a.waitUntil(() => a.enabled("id:send"))
    expect(sends(a).length).toBe(1)
    privateOnly(a)
  })
}

test("Unbound first · switching connections never replays a first draft back to the same URL", async () => {
  const second = api.replace("19371", "19372")
  const other = { ...root, title: "Other host" }
  const a = await start({
    [second + "sessions?kind=root&limit=60&offset=0"]: { body: { sessions: [other], total: 1 } },
    [second + "bootstrap"]: bootstrap,
    [second + "sessions/one"]: { headers: { etag: '"2"' }, body: { session: other } },
    [second + "history/one"]: { body: { session_id: "one", messages: [] } },
    [second.replace("api/v1/", "v1/bamboo/provider-catalog")]: { body: { providers: [], models: [] } },
  })
  await loseReceipt(a)
  await a.press("id:switch-origin")
  await a.waitFor("text:Other host")
  expect(a.shows(warning)).toBe(false)
  await a.press("id:switch-origin")
  await a.waitFor("text:First session")
  await a.press("id:new-chat")
  await idle(a)
  expect(a.value(input)).toBe("")
  expect(a.shows(warning)).toBe(false)
  expect(sends(a).length).toBe(1)
  privateOnly(a)
})
