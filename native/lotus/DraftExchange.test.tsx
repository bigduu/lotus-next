import { expect, test, type App } from "nsh/test"
import { api, chooseContext, composerApp, contextRoutes, root, type Routes } from "./composerHarness"
import { managedOrigin } from "./Transport"
import { exchangeLimit, exportDraft } from "../../src/shared/utils/draftExchange"

const image = {
  name: "item.png", type: "image/png", size: 68,
  base64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
}
const web = { format: "lotus-draft", version: 1, status: "draft", text: "Review this", images: [image], files: [] }
const report = { name: "notes.md", parts: [{ path: "", text: "Prepared locally" }] }
const file = (content: unknown) => ({ name: "Lotus-draft.json", data: new TextEncoder().encode(JSON.stringify(content)) })
const writes = (app: App) => app.requests().filter(request => request.method === "POST")
async function show(app: App) {
  await app.waitUntil(() => app.enabled("id:draft-exchange"))
  await app.press("id:draft-exchange")
  await app.waitFor("id:exchange-dialog")
}

const recoveryKey = "lotus.composer.recovery.v1"
const previous = "Unsent before restarting"
async function delayedRecovery(saved = true, routes: Routes = {}) {
  const profile = "a7".repeat(16)
  const record = {
    origin: managedOrigin, resource: root.id, actor: profile + ":" + root.root_mode_birth_token,
    created: root.created_at, value: previous, at: Date.now(),
  }
  const app = await composerApp("", routes, saved ? { [recoveryKey]: JSON.stringify([record]) } : {}, undefined, profile, true)
  await app.waitUntil(() => app.enabled("id:draft-exchange"))
  await app.press("id:defer-recovery")
  await app.press("id:session-one")
  await app.waitFor("text:Release recovery")
  expect(app.value("id:message-input")).toBe("")
  return app
}

async function fill(app: App) {
  await show(app)
  app.onPick(() => [file({ ...web, images: [] })])
  await app.press("id:exchange-choose")
  await app.waitFor("id:exchange-fill")
  await app.press("id:exchange-fill")
}

test("a delayed automatic draft cannot be replaced by typing, picking, history or a ticket", async () => {
  const app = await delayedRecovery()
  const controls = ["message-input", "attach-photo", "attach-file", "sent"]
  const enabled = () => controls.map(id => app.enabled("id:" + id))
  if (app.enabled("id:message-input")) await app.type("id:message-input", "early edit")
  expect(enabled()).toEqual([false, false, false, false])
  // This fixture invokes the handler directly, independently of the disabled editor.
  await app.press("id:ticket")
  await app.press("id:defer-recovery")
  await app.waitUntil(() => app.value("id:message-input") === previous)
  expect(app.shows("id:clear-ticket-reference")).toBe(false)
  expect(enabled()).toEqual([true, true, true, true])
  expect(app.storage()[recoveryKey]?.includes(previous)).toBe(true)
  expect(writes(app)).toEqual([])
  await app.type("id:message-input", "reviewed edit")
  await app.waitUntil(() => !!app.storage()[recoveryKey]?.includes("reviewed edit"))
})

test("a failed read keeps the editor protected until the same visit retries", async () => {
  const app = await delayedRecovery()
  await app.press("id:fail-recovery")
  await app.waitFor("id:reload-drafts")
  expect(app.enabled("id:message-input")).toBe(false)
  expect(app.enabled("id:attach-photo")).toBe(false)
  await app.press("id:reload-drafts")
  await app.waitUntil(() => app.value("id:message-input") === previous)
  expect(app.enabled("id:message-input")).toBe(true)
  expect(app.storage()[recoveryKey]?.includes(previous)).toBe(true)
  expect(writes(app)).toEqual([])
})

test("an empty automatic slot permits ordinary input after the read", async () => {
  const app = await delayedRecovery(false)
  expect(app.enabled("id:message-input")).toBe(false)
  await app.press("id:defer-recovery")
  await app.waitUntil(() => app.enabled("id:message-input"))
  await app.type("id:message-input", "first edit")
  await app.waitUntil(() => !!app.storage()[recoveryKey]?.includes("first edit"))
  expect(writes(app)).toEqual([])
})

for (const change of [403, 404, 503, "quick"] as const) {
  test("a slow automatic read rechecks the actual destination after a refresh · " + change, async () => {
    let hidden = false
    const app = await delayedRecovery(true, {
      [api + "sessions/one"]: () => !hidden ? { headers: { etag: '"1"' }, body: { session: root } }
        : change === "quick" ? { body: { session: { ...root, chat_transport: "local-jsonl", title: "Converted" } } }
        : { status: change },
    })
    hidden = true
    await app.press("id:refresh-current")
    await app.waitFor(change === "quick" ? "text:Converted" : "text:Bamboo 返回 HTTP " + change)
    await app.press("id:defer-recovery")
    await app.waitFor("text:Delay recovery")
    await app.press("id:capture")
    expect([app.value("id:message-input"), app.storage()[recoveryKey]?.includes(previous)]).toEqual(["", true])
    expect(app.shows("id:review-recovery")).toBe(false)
    hidden = false
    await app.press("id:refresh-current")
    await app.waitUntil(() => app.value("id:message-input") === previous)
    expect(writes(app)).toEqual([])
  })
}

test("draft exchange cannot erase a delayed automatic recovery", async () => {
  const app = await delayedRecovery()
  const early = app.enabled("id:draft-exchange")
  if (early) await fill(app)
  await app.press("id:defer-recovery")
  await app.waitUntil(() => app.value("id:message-input") === previous || !app.storage()[recoveryKey])
  expect([app.value("id:message-input"), !!app.storage()[recoveryKey], early]).toEqual([previous, true, false])
  await show(app)
  expect(app.shows("id:exchange-export")).toBe(true)
  expect(app.shows("id:exchange-choose")).toBe(false)
  expect(writes(app)).toEqual([])
})

test("draft exchange enables import once delayed recovery proves the draft is empty", async () => {
  const app = await delayedRecovery(false)
  expect(app.enabled("id:draft-exchange")).toBe(false)
  await app.press("id:capture")
  expect(app.shows("text:unavailable")).toBe(true)
  await app.press("id:defer-recovery")
  await fill(app)
  expect(app.value("id:message-input")).toBe(web.text)
  expect(app.storage()[recoveryKey]).toBe(undefined)
  expect(writes(app)).toEqual([])
})

test("draft exchange waits for a new recovery after switching during the old read", async () => {
  const app = await delayedRecovery()
  await app.press("id:session-two")
  await app.waitFor("text:Second session")
  expect(app.enabled("id:draft-exchange")).toBe(false)
  await app.press("id:defer-recovery")
  await fill(app)
  expect(app.value("id:message-input")).toBe(web.text)
  await app.press("id:session-one")
  await app.waitUntil(() => app.value("id:message-input") === previous)
  expect(writes(app)).toEqual([])
})

test("draft exchange treats a failed automatic read as unknown until retry", async () => {
  const app = await delayedRecovery()
  await app.press("id:fail-recovery")
  await app.waitFor("id:reload-drafts")
  expect(app.shows("id:draft-exchange")).toBe(false)
  expect(app.storage()[recoveryKey]?.includes(previous)).toBe(true)
  await app.press("id:defer-recovery")
  await app.press("id:reload-drafts")
  await app.waitFor("text:Release recovery")
  expect(app.enabled("id:draft-exchange")).toBe(false)
  await app.press("id:defer-recovery")
  await app.waitUntil(() => app.value("id:message-input") === previous)
  await show(app)
  expect(app.shows("id:exchange-choose")).toBe(false)
  expect(writes(app)).toEqual([])
})

test("draft exchange cannot reuse a ready editor or confirmation for a new profile on the same chat", async () => {
  const app = await composerApp("one", {}, {}, undefined, "a7".repeat(16), true)
  await app.waitUntil(() => app.enabled("id:draft-exchange"))
  await app.press("id:capture")
  await app.waitFor("text:transferable")
  await app.press("id:host-exit")
  await app.press("id:defer-recovery")
  await app.press("id:host-other")
  await app.waitFor("text:Release recovery")
  expect(app.enabled("id:draft-exchange")).toBe(false)
  await app.press("id:defer-recovery")
  await app.waitUntil(() => app.enabled("id:draft-exchange"))
  await app.press("id:import")
  expect(app.value("id:message-input")).toBe("")
  await fill(app)
  expect(app.value("id:message-input")).toBe(web.text)
  expect(writes(app)).toEqual([])
})

test("draft exchange keeps transferred profiles eligible and text-only chats private", async () => {
  const imported = await composerApp("one", {}, {}, "./ImportedChatFixture.tsx", "a".repeat(32))
  await fill(imported)
  expect(imported.value("id:message-input")).toBe(web.text)
  expect(writes(imported)).toEqual([])
  const quick = await composerApp("one", {
    [api + "sessions/one"]: { body: { session: { ...root, chat_transport: "local-jsonl" } } },
  }, {}, undefined, "a7".repeat(16))
  await quick.waitFor("text:First session")
  expect(quick.shows("id:draft-exchange")).toBe(false)
  await quick.press("id:new-chat")
  await quick.waitUntil(() => quick.enabled("id:draft-exchange"))
  expect(writes(quick)).toEqual([])
})

test("a Web draft previews decoded bytes, requires confirmation and grants no destination or send", async () => {
  const app = await composerApp("one")
  await show(app)
  // The layout-only test engine rejects every platform image decode. AppKit
  // runs headlessly too, but draws the scene and must accept the actual PNG.
  const renders = await app.screenshot().then(() => true, error => {
    if (!String(error).includes("a screenshot needs a real platform")) throw error
    return false
  })
  const data = atob(image.base64)
  const corrupt = btoa(data.slice(0, 41) + "\0\0" + data.slice(43))
  app.onPick(() => [file({ ...web, images: [{ ...image, base64: corrupt }] })])
  await app.press("id:exchange-choose")
  await app.waitFor("id:exchange-status")
  expect(app.shows("id:exchange-fill")).toBe(false)
  let size = 0
  app.onPick(request => {
    size = request.maxSize ?? 0
    return [file({ ...web, files: [report] })]
  })
  await app.press("id:exchange-choose")
  if (!renders) {
    await app.waitFor("id:exchange-status")
    expect(app.shows("id:exchange-fill")).toBe(false)
    app.onPick(() => [file({ ...web, images: [], files: [report] })])
    await app.press("id:exchange-choose")
  }
  await app.waitFor("id:exchange-fill")
  expect(size).toBe(exchangeLimit)
  expect(app.texts().some(text => text.includes("Prepared locally"))).toBe(true)
  expect(app.value("id:message-input")).toBe("")
  expect(writes(app)).toEqual([])
  await app.press("id:exchange-fill")
  if (renders) await app.waitFor("id:photo-0")
  await app.waitFor("id:file-0")
  expect(app.value("id:message-input")).toBe(web.text)
  expect(app.enabled("id:send")).toBe(false)
  await show(app)
  expect(app.shows("id:exchange-choose")).toBe(false)
  expect(app.shows("id:exchange-export")).toBe(true)
  await app.press("id:exchange-close")
  expect(writes(app)).toEqual([])
})

test("pending delivery stays read-only and rejected selections cannot leave a stale confirmation", async () => {
  const app = await composerApp("one")
  await show(app)
  const pending = { ...web, images: [], status: "unconfirmed" }
  app.onPick(() => [file(pending)])
  await app.press("id:exchange-choose")
  await app.waitFor("id:exchange-read-only")
  expect(app.texts()).toContain(web.text)
  expect(app.shows("id:exchange-fill")).toBe(false)
  app.onPick(() => [file({ ...web, images: [] })])
  await app.press("id:exchange-choose")
  await app.waitFor("id:exchange-fill")
  app.onPick(() => [file({ ...web, files: [{ ...report, destination: "elsewhere" }] })])
  await app.press("id:exchange-choose")
  await app.waitFor("id:exchange-status")
  expect(app.shows("id:exchange-fill")).toBe(false)
  app.onPick(() => null)
  await app.press("id:exchange-choose")
  await app.press("id:exchange-close")
  expect(app.value("id:message-input")).toBe("")
  expect(writes(app)).toEqual([])
})

test("an unsaved send without a receipt can only export a read-only copy", async () => {
  const app = await composerApp("one", { ["POST " + api + "chat"]: { error: "offline" } })
  await app.waitFor("text:First session")
  await app.type("id:message-input", "possible delivery")
  await app.waitUntil(() => app.enabled("id:send"))
  await app.press("id:send")
  await app.waitUntil(() => app.enabled("id:check-delivery"))
  await show(app)
  await app.waitFor("id:exchange-read-only")
  expect(app.shows("id:exchange-export")).toBe(true)
  expect(app.shows("id:exchange-choose")).toBe(false)
  expect(app.shows("id:exchange-fill")).toBe(false)
  expect(writes(app).length).toBe(1)
})

test("a transferred file is strictly local and never appears without verified owner access", async () => {
  const app = await composerApp("one", { [api + "bootstrap"]: { status: 403 } })
  await app.waitFor("text:First session")
  expect(app.shows("id:draft-exchange")).toBe(false)
  expect(writes(app)).toEqual([])
})

test("native output omits file authority, local identity and image IDs in the same Web format", async () => {
  const input = {
    text: web.text, files: [{ ...report, destination: "private workspace" }],
    images: [{ ...image, id: "local identifier" }], actor: "secret",
  }
  const json = await exportDraft(input, false, async () => ({ width: 1, height: 1 }))
  expect(json).toBe(JSON.stringify({ ...web, files: [report] }))
})

for (const kind of ["prompt", "skill"] as const) {
  test("removing a " + kind + " after losing a receipt keeps an imported draft read-only", async () => {
    const app = await composerApp("one", { ...contextRoutes, ["POST " + api + "chat"]: { error: "offline" } })
    await app.waitFor("text:First session")
    await show(app)
    app.onPick(() => [file({ ...web, images: [] })])
    await app.press("id:exchange-choose")
    await app.waitFor("id:exchange-fill")
    await app.press("id:exchange-fill")
    await chooseContext(app, kind)
    await app.waitUntil(() => app.enabled("id:send"))
    await app.press("id:send")
    const remove = kind === "prompt" ? "id:remove-prompt" : "id:remove-skill-local"
    await app.waitUntil(() => writes(app).length > 0 && app.enabled(remove))
    const sent = JSON.parse(writes(app)[0].body!)
    expect(sent.message).toBe(web.text)
    if (kind === "prompt") expect(sent.system_prompt).toBe("Private context")
    else expect(sent.selected_skill_ids).toEqual(["local"])
    await app.press(remove)
    await show(app)
    expect(app.shows("id:exchange-read-only")).toBe(true)
    expect(app.shows("id:exchange-export")).toBe(true)
    await app.press("id:exchange-close")
    expect(app.enabled("id:send")).toBe(false)
    expect(app.enabled("id:check-delivery")).toBe(true)
    expect(app.value("id:message-input")).toBe(web.text)
    expect(JSON.stringify(app.storage()).includes("Private context")).toBe(false)
    expect(writes(app).length).toBe(1)
  })
}
