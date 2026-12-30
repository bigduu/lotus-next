import { test, expect, type App } from "nsh/test"
import { api, bootstrap, chooseContext, composerApp, contextRoutes, knownImageRoute, origin, root, supervisor, supervisorRoutes } from "./composerHarness"
import { lifetime, retentionKey } from "./DraftStorage"

const profile = "a7".repeat(16)
const pickerFile = { name: "report.md", data: new TextEncoder().encode("only the local report") }
const notes = "Please review"
const writes = (app: App) => app.requests().filter((r) => r.method === "POST")
const stored = (app: App) => JSON.parse(app.storage()[retentionKey] || "[]")
const session = api + "sessions/one"
const prepared = async (app: App, file = pickerFile) => {
  await app.waitUntil(() => app.enabled("id:attach-file"))
  app.onPick(() => [file])
  await app.press("id:attach-file")
  await app.waitFor("id:file-confirm")
  await app.press("id:file-confirm")
  await app.waitFor("id:file-0")
}
async function keep(app: App) {
  await app.waitUntil(() => app.enabled("id:save-draft"))
  await app.press("id:save-draft")
  await app.waitUntil(() => !!app.storage()[retentionKey] && app.shows("id:forget-draft"))
}

test("only an explicit local copy restores an image and file after restart, with a fresh destination review", async () => {
  const a = await composerApp("one")
  await a.waitFor("text:First session")
  await prepared(a)
  await a.paste("id:message-input", { files: ["./fixtures/icon.png"] })
  await a.waitFor("id:photo-0")
  await a.type("id:message-input", notes)
  expect(stored(a)).toEqual([])
  await keep(a)
  const [copy] = stored(a)
  expect(copy.resource).toBe("one")
  expect(copy.actor).toBe(root.root_mode_birth_token)
  expect(copy.value.content.files).toEqual([{ name: "report.md", parts: [{ path: "", text: "only the local report" }] }])
  expect(copy.value.content.images.length).toBe(1)
  expect(copy.value.content.text).toBe(notes)
  expect(a.shows("text:blocked")).toBe(true)

  const restart = await composerApp("one", {}, a.storage())
  await restart.waitFor("id:restore-draft")
  expect(restart.value("id:message-input")).toBe("")
  expect(writes(restart)).toEqual([])
  await restart.press("id:restore-draft")
  await restart.waitFor("id:file-0")
  expect(restart.shows("id:photo-0")).toBe(true)
  expect(restart.value("id:message-input")).toBe(notes)
  expect(restart.enabled("id:send")).toBe(false)
  await restart.press("id:file-0")
  await restart.waitFor("id:file-confirm")
  await restart.press("id:file-confirm")
  await restart.waitUntil(() => restart.enabled("id:send"))
  await restart.press("id:send")
  await restart.waitUntil(() => !restart.shows("id:file-0") && !restart.storage()[retentionKey])
  expect(writes(restart).length).toBe(1)
  const body = JSON.parse(writes(restart)[0].body!)
  expect(body.message.includes("only the local report")).toBe(true)
  expect(body.images.length).toBe(1)
  expect(body.session_id).toBe("one")
  expect(body.expected_root_mode.birth_token).toBe(root.root_mode_birth_token)
})

test("a local address alone cannot recover attachments, and recycled actors cannot claim an older copy", async () => {
  const a = await composerApp("one")
  await a.waitFor("text:First session")
  await prepared(a)
  await keep(a)
  const saved = a.storage()
  const denied = await composerApp("one", { [api + "bootstrap"]: { status: 403 } }, saved)
  await denied.waitFor("text:First session")
  expect(denied.shows("id:restore-draft")).toBe(false)
  expect(denied.shows("id:manage-drafts")).toBe(false)
  const recycled = await composerApp("one", {
    [session]: { body: { session: { ...root, root_mode_birth_token: "b3".repeat(32) } } },
  }, saved)
  await recycled.waitFor("text:First session")
  expect(recycled.shows("id:restore-draft")).toBe(false)
  expect(recycled.shows("id:file-0")).toBe(false)
  expect(writes(recycled)).toEqual([])
  const expired = stored(a)
  expired[0].at = Date.now() - lifetime - 1
  const old = await composerApp("one", {}, { ...saved, [retentionKey]: JSON.stringify(expired) })
  await old.waitFor("text:First session")
  expect(old.shows("id:restore-draft")).toBe(false)
  expect(stored(old)).toEqual([])
  await a.press("id:disconnect")
  await a.waitUntil(() => !a.storage()[retentionKey])
})

test("a managed first-image receipt is checked explicitly with the exact body and never resubmitted on restart", async () => {
  const first = await composerApp("", { ["POST " + api + "chat"]: { error: "offline" } }, {}, undefined, profile)
  await first.waitUntil(() => first.enabled("id:attach-photo"))
  await first.paste("id:message-input", { files: ["./fixtures/icon.png"] })
  await first.waitFor("id:photo-0")
  await first.type("id:message-input", notes)
  await keep(first)
  await first.press("id:send")
  await first.waitUntil(() => first.enabled("id:check-delivery"))
  const request = writes(first).find((r) => r.url.endsWith("/chat"))!
  const id = JSON.parse(request.body!).message_id
  expect(stored(first)[0].value.delivery.id).toBe(id)
  expect(first.enabled("id:send")).toBe(false)
  const other = await composerApp("", {}, first.storage(), undefined, "b8".repeat(16))
  await other.waitUntil(() => other.enabled("id:attach-photo"))
  expect(other.shows("id:check-delivery")).toBe(false)
  expect(other.shows("id:restore-draft")).toBe(false)
  await other.press("id:disconnect")
  await other.waitUntil(() => !other.storage()["lotus.backend"])
  expect(stored(other)).toEqual(stored(first))

  let count = 0
  const retry = await composerApp("", {
    ["POST " + api + "chat/recover"]: () => ({
      body: { status: "committed", session_id: "one", message_id: ++count === 1 ? "wrong" : id },
    }),
  }, first.storage(), undefined, profile)
  await retry.waitUntil(() => retry.enabled("id:check-delivery"))
  expect(writes(retry)).toEqual([])
  expect(retry.shows("id:restore-draft")).toBe(false)
  await retry.press("id:check-delivery")
  await retry.waitFor("id:draft-error")
  expect(stored(retry)[0].value.delivery.id).toBe(id)
  await retry.press("id:check-delivery")
  await retry.waitUntil(() => !retry.storage()[retentionKey])
  expect(writes(retry).length).toBe(2)
  for (const check of writes(retry)) {
    expect(check.url.endsWith("/chat/recover")).toBe(true)
    expect(check.body).toBe(request.body)
    expect(new Headers(check.headers).get("Idempotency-Key")).toBe(id)
  }
})

test("a full shelf keeps all four earlier drafts and offers explicit export, deletion and retry", async () => {
  const rows = Array.from({ length: 4 }, (_, n) => ({
    origin, resource: "retained-" + n, actor: root.root_mode_birth_token,
    value: { revision: "copy-" + n, content: { text: "copy " + n, images: [], files: [] } },
    at: Date.now() - 1000,
  }))
  const a = await composerApp("one", {}, { [retentionKey]: JSON.stringify(rows) })
  await a.waitFor("text:First session")
  await prepared(a)
  await a.press("id:save-draft")
  await a.waitFor("id:export-draft")
  expect(stored(a)).toEqual(rows)
  expect(a.shows("id:file-0")).toBe(true)
  await a.press("id:manage-drafts")
  await a.waitFor("id:discard-copy-0")
  await a.press("id:discard-copy-0")
  await a.press("id:confirm")
  await a.waitUntil(() => stored(a).length === 3)
  await keep(a)
  expect(stored(a)[0].resource).toBe("one")
  expect(stored(a).slice(1)).toEqual(rows.slice(1))
})

test("a rejected first chat stays editable and retires the rejected delivery identity", async () => {
  let requests = 0
  const a = await composerApp("", {
    ["POST " + api + "chat"]: (req) => ++requests === 1 ? { status: 503 } : {
      body: { status: "accepted", session_id: "one", message_id: JSON.parse(req.body!).message_id },
    },
    ["POST " + api + "chat/recover"]: { body: { status: "not_admitted" } },
  }, {}, undefined, profile)
  await prepared(a)
  await keep(a)
  await a.press("id:send")
  await a.waitUntil(() => a.enabled("id:check-delivery"))
  await a.press("id:check-delivery")
  await a.waitUntil(() => a.enabled("id:send"))
  expect(a.shows("id:file-0")).toBe(true)
  await a.press("id:send")
  await a.waitUntil(() => !a.storage()[retentionKey])
  const chats = writes(a).filter((r) => r.url.endsWith("/chat"))
  expect(chats.length).toBe(2)
  expect(JSON.parse(chats[0].body!).message_id === JSON.parse(chats[1].body!).message_id).toBe(false)
})

test("a file fitting the picker but exceeding the encoded draft budget is never truncated or submitted", async () => {
  const a = await composerApp("one")
  await a.waitFor("text:First session")
  // 1.6 MB at the picker, over 3 MiB after escaping for local JSON storage.
  await prepared(a, { name: "large.txt", data: new Uint8Array(1_600_000).fill(34) })
  await a.waitUntil(() => a.enabled("id:save-draft"))
  await a.press("id:save-draft")
  await a.waitFor("id:export-draft")
  expect(stored(a)).toEqual([])
  expect(a.shows("id:file-0")).toBe(true)
  expect(writes(a)).toEqual([])
})

test("a quick chat never acquires the saved first-chat scope at the same profile and workspace", async () => {
  const a = await composerApp("", {}, {}, undefined, profile)
  await a.waitUntil(() => a.enabled("id:attach-photo"))
  await a.type("id:message-input", "regular draft")
  await keep(a)
  await a.press("id:local-chat")
  expect(a.value("id:message-input")).toBe("")
  expect(a.shows("id:restore-draft")).toBe(false)
  expect(a.shows("id:forget-draft")).toBe(false)
  await a.press("id:capture")
  expect(a.shows("text:unavailable")).toBe(true)
  await a.press("id:new-chat")
  await a.waitFor("id:forget-draft")
  expect(a.value("id:message-input")).toBe("regular draft")
})

test("only drafts belonging to the active host block its handoff, including inactive sessions", async () => {
  const second = api.replace("19371", "19372")
  const remote = { ...root, title: "Other host" }
  const a = await composerApp("one", {
    [second + "sessions?kind=root&limit=60&offset=0"]: { body: { sessions: [remote], total: 1 } },
    [second + "bootstrap"]: bootstrap,
    [second + "sessions/one"]: { headers: { etag: '"2"' }, body: { session: remote } },
    [second + "history/one"]: { body: { session_id: "one", messages: [] } },
    [second.replace("api/v1/", "v1/bamboo/provider-catalog")]: { body: { providers: [], models: [] } },
  })
  await a.waitFor("text:First session")
  await prepared(a)
  await a.press("id:session-two")
  await a.waitFor("text:Second session")
  expect(a.shows("text:blocked")).toBe(true)
  expect(a.shows("id:manage-drafts")).toBe(true)
  await a.press("id:switch-origin")
  await a.waitFor("text:Other host")
  await a.waitFor("text:ready")
  expect(a.shows("id:manage-drafts")).toBe(false)
  expect(a.shows("id:file-0")).toBe(false)
  await a.press("id:switch-origin")
  await a.waitFor("id:file-0")
  expect(a.shows("text:blocked")).toBe(true)
})

test("losing ownership before sending a local copy never uploads its contents or stores a pending marker", async () => {
  let verified = true
  const a = await composerApp("one", { [api + "bootstrap"]: () => verified ? bootstrap : { status: 403 } })
  await a.waitFor("text:First session")
  await prepared(a)
  await keep(a)
  await a.waitUntil(() => a.enabled("id:send"))
  verified = false
  await a.press("id:send")
  await a.waitUntil(() => a.enabled("id:send"))
  expect(writes(a)).toEqual([])
  expect(stored(a)[0].value.delivery).toBe(undefined)
  expect(a.shows("id:file-0")).toBe(true)
})

const ticketScope = { available: true, readable: true, mutation_enabled: true, binding: { supervisor_session_id: supervisor } }
test("a protected draft cannot turn into a ticket, and remains available for export or edits", async () => {
  const a = await composerApp(supervisor, supervisorRoutes(true, ticketScope))
  await a.waitFor("text:Supervisor")
  await a.press("id:capture")
  await a.press("id:import")
  await a.waitUntil(() => a.value("id:message-input") === "imported")
  await a.press("id:send")
  await a.waitUntil(() => a.shows("text:无法确认为普通对话。请切换为标准模式或使用其他会话。草稿已保留。") || writes(a).length > 0)
  expect(writes(a)).toEqual([])
  expect(a.value("id:message-input")).toBe("imported")
  expect(a.shows("id:check-delivery")).toBe(false)
  await a.press("id:capture")
  expect(a.shows("text:transferable")).toBe(true)
  await keep(a)
  expect(stored(a)[0].value.delivery).toBe(undefined)
  const b = await composerApp(supervisor, supervisorRoutes(false, ticketScope), a.storage())
  await b.waitFor("id:restore-draft")
  await b.press("id:restore-draft")
  await b.waitUntil(() => b.enabled("id:send"))
  await b.press("id:send")
  await b.waitUntil(() => !b.storage()[retentionKey])
  expect(writes(b).length).toBe(1)
  const body = JSON.parse(writes(b)[0].body!)
  expect(body.message).toBe("imported")
  expect(body.expected_root_mode.birth_token).toBe(root.root_mode_birth_token)
})

test("an explicitly saved image must keep its ordinary Root binding until the user removes the copy", async () => {
  const a = await composerApp(supervisor, supervisorRoutes(true, ticketScope))
  await a.waitFor("text:Supervisor")
  await a.paste("id:message-input", { files: ["./fixtures/icon.png"] })
  await a.waitFor("id:photo-0")
  await a.type("id:message-input", "Image only")
  await keep(a)
  await a.waitUntil(() => a.enabled("id:send"))
  await a.press("id:send")
  await a.waitUntil(() => a.shows("text:无法确认为普通对话。请切换为标准模式或使用其他会话。草稿已保留。") || writes(a).length > 0)
  expect(writes(a)).toEqual([])
  expect(stored(a)[0].value.delivery).toBe(undefined)
  await a.press("id:forget-draft")
  await a.press("id:confirm")
  await a.waitUntil(() => !a.storage()[retentionKey] && a.enabled("id:send"))
  expect(a.shows("id:photo-0")).toBe(true)
  expect(a.value("id:message-input")).toBe("Image only")
  await a.press("id:send")
  await a.waitUntil(() => !a.shows("id:photo-0"))
  expect(writes(a).length).toBe(1)
  const body = JSON.parse(writes(a)[0].body!)
  expect(body.expected_root_mode).toBe(undefined)
  expect(body.images.length).toBe(1)
})

test("a user-authorized import is scoped to a single empty destination and never triggers prediction", async () => {
  const a = await composerApp("one")
  await a.waitFor("text:First session")
  await a.press("id:capture")
  await a.press("id:session-two")
  await a.waitFor("text:Second session")
  await a.press("id:import")
  expect(a.value("id:message-input")).toBe("")
  await a.press("id:capture")
  await a.type("id:message-input", "later")
  await a.press("id:import")
  expect(a.value("id:message-input")).toBe("later")
  await a.clear("id:message-input")
  await a.press("id:capture")
  await a.press("id:import")
  await a.waitUntil(() => a.value("id:message-input") === "imported")
  await a.wait(800)
  expect(JSON.stringify(a.requests()).includes("imported")).toBe(false)
  expect(JSON.stringify(a.storage()).includes("imported")).toBe(false)
})

test("a confirmed withdrawal offers the exact text without overwriting newer edits or changing sessions", async () => {
  let pending = true, refuse = true
  const message = { id: "u1", mode: "after_run", text: "withdrawn text", images: [] }
  const a = await composerApp("one", {
    [session + "/guidance"]: () => ({ body: { messages: pending ? [message] : [] } }),
    ["DELETE " + session + "/guidance/u1"]: () => {
      if (refuse) return { status: 409 }
      pending = false
      return { status: 204 }
    },
  })
  await a.waitFor("id:withdraw-u1")
  await a.type("id:message-input", "later")
  await a.press("id:withdraw-u1")
  await a.waitUntil(() => a.enabled("id:withdraw-u1"))
  expect(a.shows("id:restore-withdrawn")).toBe(false)
  refuse = false
  await a.press("id:withdraw-u1")
  await a.waitFor("id:restore-withdrawn")
  expect(a.value("id:message-input")).toBe("later")
  expect(a.enabled("id:restore-withdrawn")).toBe(false)
  await a.press("id:session-two")
  await a.waitFor("text:Second session")
  expect(a.shows("id:restore-withdrawn")).toBe(false)
  await a.press("id:session-one")
  await a.waitFor("id:restore-withdrawn")
  await a.clear("id:message-input")
  await a.press("id:restore-withdrawn")
  await a.waitUntil(() => a.value("id:message-input") === message.text)
  expect(a.shows("id:restore-withdrawn")).toBe(false)
  expect(writes(a).some((r) => r.url === api + "chat")).toBe(false)
})

test("changed attachment references never authorize a withdrawal", async () => {
  let changed = false
  const a = await composerApp("one", {
    [session + "/guidance"]: () => ({ body: {
      messages: [{ id: "photo", text: "same", mode: "after_run", images: [changed ? "second.png" : "first.png"] }],
    } }),
    ["DELETE " + session + "/guidance/photo"]: { status: 204 },
  })
  await a.waitFor("id:withdraw-photo")
  changed = true
  await a.press("id:withdraw-photo")
  await a.waitUntil(() => a.enabled("id:withdraw-photo"))
  expect(a.requests().some((r) => r.method === "DELETE")).toBe(false)
  expect(a.shows("id:restore-withdrawn")).toBe(false)
})

test("withdrawn images are read only through the original session endpoint and require a complete response", async () => {
  let pending = true, complete = false, valid = false
  const item = { id: "photo", text: "queued image", mode: "after_run", images: ["image.gif"] }
  const path = session + "/attachments/image.gif"
  const gif = "GIF89a\x01\x00\x01\x00\x00\x00\x00,\x00\x00\x00\x00\x01\x00\x01\x00\x00\x02\x02D\x01\x00;"
  const a = await composerApp("one", {
    [session + "/guidance"]: () => ({ body: { messages: pending ? [item] : [] } }),
    ["DELETE " + session + "/guidance/photo"]: () => {
      pending = false
      return { status: 204 }
    },
    [path]: () => ({
      headers: { "Content-Type": "image/gif", "Content-Length": String(gif.length + (complete ? 0 : 1)) },
      body: complete && !valid ? "<html>".padEnd(gif.length, " ") : gif,
    }),
  })
  await a.waitFor("id:withdraw-photo")
  await a.press("id:withdraw-photo")
  await a.waitFor("id:restore-withdrawn")
  await a.press("id:restore-withdrawn")
  await a.waitFor("text:未能核对撤回的消息或附件，原稿仍保留。")
  expect(a.value("id:message-input")).toBe("")
  expect(a.shows("id:photo-0")).toBe(false)
  complete = true
  await a.press("id:restore-withdrawn")
  await a.waitUntil(() => a.enabled("id:restore-withdrawn"))
  expect(a.value("id:message-input")).toBe("")
  expect(a.shows("id:photo-0")).toBe(false)
  valid = true
  await a.press("id:restore-withdrawn")
  await a.waitFor("id:photo-0")
  expect(a.value("id:message-input")).toBe(item.text)
  expect(a.shows("id:restore-withdrawn")).toBe(false)
  expect(stored(a)).toEqual([])
})

test("unconfirmed in-memory admission blocks a handoff until an explicit decision, without writing image bytes", async () => {
  const a = await composerApp("one", { ["POST " + api + "chat"]: { error: "offline" } })
  await a.waitFor("text:First session")
  await a.paste("id:message-input", { files: ["./fixtures/icon.png"] })
  await a.waitFor("id:photo-0")
  await a.waitUntil(() => a.enabled("id:send"))
  await a.press("id:send")
  await a.waitUntil(() => a.enabled("id:check-delivery"))
  expect(stored(a)).toEqual([])
  await a.press("id:capture")
  expect(a.shows("text:verify")).toBe(true)
  expect(a.shows("text:blocked")).toBe(true)
  await a.press("id:session-two")
  await a.waitFor("text:Second session")
  expect(a.shows("id:check-delivery")).toBe(false)
  await a.press("id:manage-drafts")
  await a.press("id:discard-copy-0")
  await a.press("id:confirm")
  await a.press("id:session-one")
  await a.waitFor("id:photo-0")
  expect(a.shows("id:check-delivery")).toBe(false)
  expect(stored(a)).toEqual([])
  expect(writes(a).length).toBe(1)
  await a.press("id:send")
  await a.waitUntil(() => a.enabled("id:check-delivery"))
  expect(JSON.parse(writes(a)[0].body!).message_id === JSON.parse(writes(a)[1].body!).message_id).toBe(false)
})

test("an activation failure keeps the original upload and retry ID even when the queue lists it after restart", async () => {
  const path = session + "/guidance"
  let pending: { id: string; text: string; mode: string; images: string[] }[] = []
  const running = { ...root, is_running: true, activity: "running" }
  const routes = {
    ...knownImageRoute,
    [api + "runs/active"]: { body: { sessions: [{ session_id: "one", run_id: "r" }] } },
    [session]: { headers: { etag: '"1"' }, body: { session: running } },
    [path]: () => ({ body: { messages: pending } }),
  }
  const a = await composerApp("one", {
    ...routes,
    ["POST " + path]: (request) => {
      const item = JSON.parse(request.body!)
      pending = [{ ...item, images: ["image.png"] }]
      return { status: 503, body: { activation_retry_required: true, id: item.id } }
    },
  })
  await a.waitFor("id:guide-send")
  await a.paste("id:message-input", { files: ["./fixtures/icon.png"] })
  await a.waitFor("id:photo-0")
  await keep(a)
  await a.waitUntil(() => a.enabled("id:guide-send"))
  await a.press("id:guide-send")
  await a.waitUntil(() => a.enabled("id:check-delivery"))
  const original = writes(a).find((r) => r.url === path)!.body
  const b = await composerApp("one", {
    ...routes,
    ["POST " + path]: () => ({ body: { activation_pending: false, id: pending[0].id } }),
  }, a.storage())
  await b.waitUntil(() => b.enabled("id:check-delivery"))
  await b.press("id:check-delivery")
  await b.waitFor("id:draft-error")
  expect(writes(b)).toEqual([])
  await b.press("id:restore-draft")
  await b.waitFor("id:photo-0")
  await b.waitUntil(() => b.enabled("id:guide-send"))
  await b.press("id:guide-send")
  await b.waitUntil(() => !b.shows("id:photo-0") && !b.storage()[retentionKey])
  expect(writes(b).find((r) => r.url === path)!.body).toBe(original)
})

test("clearing an ordinary draft deletes its previous text copy, without overwriting other sessions", async () => {
  const key = "lotus.composer.recovery.v1"
  const a = await composerApp("one")
  await a.waitFor("text:First session")
  await a.type("id:message-input", "remove only this note")
  await a.waitUntil(() => !!a.storage()[key])
  await a.clear("id:message-input")
  await a.waitUntil(() => !a.storage()[key])
  const b = await composerApp("one", {}, a.storage())
  await b.waitFor("text:First session")
  expect(b.value("id:message-input")).toBe("")
})

test("failed storage reads never delete local records or authorize an import", async () => {
  const a = await composerApp("one", {}, { [retentionKey]: "incomplete" })
  await a.waitFor("text:First session")
  await a.waitFor("id:reload-drafts")
  await a.press("id:capture")
  expect(a.shows("text:unavailable")).toBe(true)
  expect(a.shows("text:blocked")).toBe(true)
  await a.press("id:import")
  expect(a.value("id:message-input")).toBe("")
  await prepared(a)
  expect(a.enabled("id:send")).toBe(false)
  expect(a.shows("id:export-draft")).toBe(true)
  expect(a.storage()[retentionKey]).toBe("incomplete")
  expect(writes(a)).toEqual([])
})

for (const changed of [false, true]) {
  test("a first message recovers with its original prompt and skills, newer context=" + changed, async () => {
    const sent: string[] = [], recovered: string[] = []
    const a = await composerApp("", {
      ...contextRoutes,
      ["POST " + api + "chat"]: request => {
        sent.push(request.body!)
        return { error: "receipt lost" }
      },
      ["POST " + api + "chat/recover"]: request => {
        recovered.push(request.body!)
        return {
          body: { session_id: "one", message_id: JSON.parse(request.body!).message_id, status: "committed" },
        }
      },
    }, {}, undefined, profile)
    await a.waitUntil(() => a.enabled("id:attach-photo"))
    await a.type("id:message-input", "Unconfirmed admission")
    await chooseContext(a, "skill")
    await chooseContext(a, "prompt")
    await a.waitUntil(() => a.enabled("id:send"))
    await a.press("id:send")
    await a.waitUntil(() => a.enabled("id:check-delivery"))
    if (changed) {
      await a.press("id:remove-prompt")
      expect(a.enabled("id:send")).toBe(false)
    }
    expect(JSON.stringify(a.storage()).includes("Private context")).toBe(false)
    expect(stored(a)).toEqual([])
    await a.press("id:check-delivery")
    await a.waitUntil(() => !a.shows("id:check-delivery"))
    expect(sent.length).toBe(1)
    expect(JSON.parse(sent[0]).system_prompt).toBe("Private context")
    expect(JSON.parse(sent[0]).selected_skill_ids).toEqual(["local"])
    expect(recovered).toEqual(sent)
    expect(a.value("id:message-input")).toBe(changed ? "Unconfirmed admission" : "")
    expect(a.shows("id:remove-skill-local")).toBe(changed)
    expect(a.shows("id:remove-prompt")).toBe(false)
  })
}
