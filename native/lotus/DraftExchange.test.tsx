import { expect, test, type App } from "nsh/test"
import { api, chooseContext, composerApp, contextRoutes } from "./composerHarness"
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
