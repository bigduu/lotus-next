import { expect, test, type App } from "nsh/test"
import { api, composerApp, knownImageRoute, root, supervisor, supervisorRoutes } from "./composerHarness"
import { scope } from "./ProjectParityNetwork"
import { chatLimitBytes } from "../../src/lib/chatImagePolicy"
import { limitPreviews, receivedPreview, type Outgoing } from "./SupervisorPreviews"
import type { Attachment } from "./attachments"

const input = "id:message-input", send = "id:send", retry = "id:supervisor-retry"
const saved = "id:supervisor-saved", compact = "id:supervisor-photo-summary"
const icon = "./fixtures/icon.png"
const messages = (app: App) => app.requests().filter(r => r.method === "POST" && r.url === api + "chat")
const ready = (app: App, target: string) => app.waitUntil(() => app.shows(target) && app.enabled(target))
async function sendPhotos(app: App, text: string, count: number) {
  await ready(app, input)
  await app.paste(input, { files: Array.from({ length: count }, () => icon) })
  await app.waitFor("id:photo-" + (count - 1))
  await app.type(input, text)
  await ready(app, send)
  await app.press(send)
}

for (const response of [200, 400, 503]) {
  test("only confirmed rows awaiting history share the image preview allowance · " + response, async () => {
    let calls = 0, received = "", visible = false
    let release!: () => void
    const wait = new Promise<void>(resolve => { release = resolve })
    const app = await composerApp(supervisor, {
      ...supervisorRoutes(true, scope), ...knownImageRoute,
      ["POST " + api + "chat"]: async req => {
        const id = JSON.parse(req.body!).message_id
        if (++calls === 1) received = id
        if (calls === 2) {
          await wait
          if (response !== 200) return { status: response }
        }
        return { body: { session_id: supervisor, message_id: id, ingress_seq: calls, status: "accepted" } }
      },
      [api + "history/" + supervisor]: () => ({ body: {
        session_id: supervisor, is_delta: false, history_start_index: 0, next_before_message_id: null,
        total_message_count: visible ? 1 : 0, messages: visible ? [
          { id: received, role: "user", created_at: root.created_at, content: "First work" },
        ] : [],
      } }),
    }, { "lotus.preferences.v1": JSON.stringify({ locale: "zh-CN", completion: false }) })
    await app.waitFor("text:Supervisor")
    try {
      await sendPhotos(app, "First work", 8)
      await app.waitFor(saved)
      expect(app.shows("id:supervisor-photo-7")).toBe(true)
      await sendPhotos(app, "Second work", 1)
      await app.waitUntil(() => calls === 2 && app.shows("id:supervisor-sending"))
      expect(app.shows(compact)).toBe(false)
      expect(app.count("id:supervisor-photo-0")).toBe(2)
      await app.type(input, "Future draft")
    } finally { release() }
    if (response !== 200) {
      await ready(app, retry)
      expect(app.shows(compact)).toBe(false)
      expect(app.count("id:supervisor-photo-0")).toBe(2)
      expect(app.shows("id:supervisor-photo-7")).toBe(true)
      await app.press(retry)
    }
    await app.waitUntil(() => app.count(saved) === 2)
    expect(app.count(compact)).toBe(1)
    // AppKit can name a pasted bitmap image.png. The upload, not its
    // original path on the test runner, establishes the displayed names.
    const photos: { name: string }[] = JSON.parse(messages(app)[0].body!).images
    expect(photos.length).toBe(8)
    expect(photos[0].name.length > 0).toBe(true)
    expect(app.texts()).toContain(["8 张图片", ...new Set(photos.map(photo => photo.name))].join(" · "))
    expect(app.shows("id:supervisor-photo-7")).toBe(false)
    expect(app.count("id:supervisor-photo-0")).toBe(1)
    expect(app.count("text:First work")).toBe(1)
    expect(app.count("text:Second work")).toBe(1)
    expect(app.value(input)).toBe("Future draft")
    visible = true
    await app.press("id:refresh-current")
    await app.waitFor("id:user-" + received)
    expect(app.count("text:First work")).toBe(1)
    expect(app.shows(compact)).toBe(false)
    expect(app.count(saved)).toBe(1)
    expect(app.count("id:supervisor-photo-0")).toBe(1)
    expect(messages(app).length).toBe(response === 200 ? 2 : 3)
    expect(messages(app).at(-1)?.body).toBe(messages(app)[1].body)
  }, 30000)
}

function delivery(id: string, images: Attachment[]): Outgoing {
  return {
    id, text: id, owner: "actor", origin: api, current: () => true, state: "sending",
    destination: "prior destination", route: "prior route",
    binding: { scope_id: "scope", supervisor_session_id: supervisor, binding_revision: 1, epoch: 2 },
    options: { permission: "default", effort: "auto", ultra: true, images,
      reference: { work_id: "work", id: "question", title: "Cited request" }, prompt: "prior context" },
    recall: { original: "prior text", recalled: id },
    restored: { images }, retire: () => { void images.length },
  }
}

test("accepted previews share one encoded byte allowance and release indirect photo references", () => {
  // Two individually valid photo sizes exactly fill the 25 MiB envelope.
  // No decoding, UI or network is needed to check the byte boundary.
  const bytes = chatLimitBytes / 2
  const image = { id: "image", name: "private/folder/picture.png", type: "image/png",
    size: bytes * 3 / 4, base64: "A".repeat(bytes) }
  const small = { ...image, id: "small", size: 3, base64: "QUJD", name: "" }
  const older = delivery("older", [image]), recent = delivery("recent", [image])
  const first = receivedPreview(older)
  expect("restored" in first || "retire" in first || "recall" in first || "binding" in first).toBe(false)
  expect("prompt" in first.options).toBe(false)
  const full = limitPreviews([first, receivedPreview(recent)])
  expect(full[0].options.images?.length).toBe(1)
  expect(full[1].options.images?.length).toBe(1)
  const newer = receivedPreview(delivery("newer", [small]))
  const compacted = limitPreviews([...full, newer])
  const compact = compacted[0]
  if (compact.state !== "saved") throw Error("Earlier receipt was removed")
  expect(compact.names).toEqual(["picture.png"])
  expect(compact.text).toBe("older")
  expect(compact.options).toEqual({ reference: { title: "Cited request" } })
  expect(JSON.stringify(compact).length < 512).toBe(true)
  expect(compacted[1].options.images?.[0]).toBe(image)
  expect(compacted[2].options.images?.[0]).toBe(small)
  expect(older.options.images?.[0]).toBe(image)
})

test("an over-budget batch keeps all outstanding payloads and counts unnamed photos", () => {
  const image = { id: "image", name: "", type: "image/png", size: 3, base64: "QUJD" }
  const previous = receivedPreview(delivery("older", [image, image]))
  const next = receivedPreview(delivery("newer", Array.from({ length: 7 }, () => image)))
  for (const state of ["sending", "unconfirmed", "rejected", "start_failed"] as const) {
    const waiting = { ...delivery("awaiting", [image]), state }
    const items = limitPreviews([previous, next, waiting])
    const first = items[0]
    if (first.state !== "saved") throw Error("Earlier receipt was removed")
    expect(first.names).toEqual(["", ""])
    expect(first.options.images).toBe(undefined)
    expect(items[1].options.images?.length).toBe(7)
    expect(items[2]).toBe(waiting)
    expect(items[2].options.images?.[0]).toBe(image)
  }
})
