import { expect, test, type App } from "nsh/test"
import { api, bootstrap, composerApp, root, type Routes } from "./composerHarness"
import { managedOrigin } from "./Transport"
import { retentionKey } from "./DraftStorage"
import { flushBeforeQuit } from "./DesktopUpdates"

const profile = "a7".repeat(16)
const start = (session: string, routes: Routes = {}, storage: Record<string, string> = {}) =>
  composerApp(session, routes, storage, undefined, profile, true)
const sessions = api + "sessions?kind=root&limit=60&offset=0"
const chatWrites = (app: App) => app.requests().filter((r) => r.url.endsWith("/chat") && r.method === "POST")
const text = "private project notes"

async function attach(app: App) {
  await app.waitUntil(() => app.enabled("id:attach-file"))
  app.onPick(() => [{ name: "local.md", data: new TextEncoder().encode("local document") }])
  await app.press("id:attach-file")
  await app.waitFor("id:file-confirm")
  await app.press("id:file-confirm")
  await app.waitFor("id:file-0")
  await app.paste("id:message-input", { files: ["./fixtures/icon.png"] })
  await app.waitFor("id:photo-0")
  await app.type("id:message-input", text)
}
async function bind(app: App, n: number, other = false) {
  await app.press(other ? "id:host-other" : "id:host-return")
  await app.waitFor("text:handshakes-" + n)
}

async function splitDraft(routes: Routes) {
  const app = await start("one", routes)
  await app.waitFor("text:First session")
  await app.press("id:peer-open")
  await app.waitFor("text:two|||false")
  await app.press("id:peer-new")
  await app.press("id:peer-toggle")
  await attach(app)
  await app.waitUntil(() => app.enabled("id:send"))
  await app.press("id:send")
  await app.waitUntil(() => chatWrites(app).length === 1)
  return app
}

async function expectEmptySplitDraft(app: App) {
  await app.waitFor("text:two|||false")
  await app.press("id:peer-new")
  await app.waitFor("text:|||false")
  expect(app.value("id:message-input")).toBe("")
  expect(app.shows("id:first-delivery")).toBe(false)
  expect(app.shows("id:file-0")).toBe(false)
  expect(app.shows("id:photo-0")).toBe(false)
}

for (const early of [false, true]) {
  test("split first delivery stays manual across a verified restart " + (early ? "before receipt" : "after 503"), async () => {
    const app = await splitDraft({
      ["POST " + api + "chat"]: request => early
        ? { delay: 1200, body: { status: "accepted", session_id: "two", message_id: JSON.parse(request.body!).message_id } }
        : { status: 503 },
    })
    if (early) expect(app.enabled("id:attach-file")).toBe(false)
    else {
      await app.waitUntil(() => app.shows("id:discard-first-delivery") && app.enabled("id:discard-first-delivery"))
      expect(app.enabled("id:send")).toBe(true)
    }
    await app.press("id:host-exit")
    await app.press("id:peer-toggle")
    await bind(app, 1)
    await app.waitUntil(() => app.enabled("id:peer-open"))
    expect(app.value("id:message-input")).toBe("")
    expect(app.shows("id:first-delivery")).toBe(false)
    await app.press("id:peer-toggle")
    await app.waitUntil(() => app.shows("id:attach-file") && app.enabled("id:attach-file"))
    if (early) await app.wait(1250)
    expect(app.value("id:message-input")).toBe(text)
    expect(app.shows("id:file-0")).toBe(true)
    expect(app.shows("id:photo-0")).toBe(true)
    expect(app.shows("id:first-delivery")).toBe(true)
    expect(app.shows("id:check-delivery")).toBe(false)
    expect(app.enabled("id:send")).toBe(false)
    await app.clear("id:message-input")
    await app.press("id:remove-photo-0")
    await app.press("id:remove-file-0")
    await app.waitFor("text:|||true")
    await app.type("id:message-input", "new draft")
    await app.keyboard.press("enter")
    await app.press("id:discard-first-delivery")
    await app.press("id:cancel")
    expect(app.enabled("id:send")).toBe(false)
    await app.press("id:discard-first-delivery")
    await app.press("id:confirm")
    await app.waitUntil(() => app.enabled("id:send"))
    expect(app.value("id:message-input")).toBe("new draft")
    await app.clear("id:message-input")
    await app.waitFor("text:|||false")
    expect(chatWrites(app).length).toBe(1)
    expect(app.requests().some(r => r.url.endsWith("/chat/recover"))).toBe(false)
    const stored = JSON.stringify(app.storage())
    for (const value of [text, "local document", "iVBORw0", JSON.parse(chatWrites(app)[0].body!).message_id])
      expect(stored.includes(value)).toBe(false)
  })
}

test("split first delivery stays private while the owner is unavailable or a different profile is active", async () => {
  let denied = false
  const app = await splitDraft({
    [api + "bootstrap"]: () => denied ? { status: 403 } : bootstrap,
    ["POST " + api + "chat"]: { status: 503 },
  })
  await app.waitFor("id:first-delivery")
  await app.press("id:host-exit")
  denied = true
  await bind(app, 1)
  await app.waitFor("text:|||true")
  expect(app.shows("id:first-delivery")).toBe(false)
  expect(app.shows("id:photo-0")).toBe(false)
  denied = false
  await app.press("id:host-exit")
  await bind(app, 2, true)
  await app.press("id:peer-open")
  await expectEmptySplitDraft(app)
  await app.press("id:host-exit")
  await bind(app, 3)
  await app.waitFor("id:first-delivery")
  expect(app.value("id:message-input")).toBe(text)
  expect(app.shows("id:file-0")).toBe(true)
  expect(app.shows("id:photo-0")).toBe(true)
  expect(app.enabled("id:send")).toBe(false)
  expect(chatWrites(app).length).toBe(1)
})

test("split first delivery denied by the server stays blocked and cannot follow a credential takeover", async () => {
  let credential = false
  const app = await splitDraft({
    [api + "bootstrap"]: req => !credential ? bootstrap : { body: { ...bootstrap.body, auth: {
      policy: "credential_required", password_enabled: false, device_auth_enabled: true,
      request_state: new Headers(req.headers).get("authorization") ? "authenticated" : "required",
    } } },
    ["POST " + api + "chat"]: { status: 403 },
  })
  await app.waitFor("id:first-delivery")
  expect(app.enabled("id:send")).toBe(false)
  await app.press("id:host-exit")
  credential = true
  await app.press("id:host-auth")
  await app.waitFor("text:handshakes-1")
  await app.press("id:peer-open")
  await expectEmptySplitDraft(app)
  await app.press("id:host-exit")
  credential = false
  await bind(app, 2)
  await app.waitFor("text:|||false")
  expect(chatWrites(app).length).toBe(1)
})

test("split first delivery with a receipt leaves no warning or draft after restart", async () => {
  const app = await splitDraft({
    ["POST " + api + "chat"]: request =>
      ({ body: { status: "accepted", session_id: "two", message_id: JSON.parse(request.body!).message_id } }),
  })
  await app.waitFor("text:two|||false")
  await app.press("id:host-exit")
  await bind(app, 1)
  await expectEmptySplitDraft(app)
  expect(chatWrites(app).length).toBe(1)
})

test("offline navigation cannot overwrite a different managed draft with the blank editor", async () => {
  const app = await start("")
  await attach(app)
  await app.press("id:session-one")
  await app.waitFor("text:First session")
  await app.press("id:host-exit")
  await app.press("id:new-chat")
  await bind(app, 1)
  await app.press("id:new-chat")
  expect(app.value("id:message-input")).toBe(text)
  expect(app.shows("id:file-0")).toBe(true)
  expect(app.shows("id:photo-0")).toBe(true)
  expect(JSON.stringify(app.storage()).includes(text)).toBe(false)
  expect(chatWrites(app)).toEqual([])
})

test("another managed profile cannot inherit the current text, image or reviewed file even at the same Actor", async () => {
  const app = await start("one")
  await app.waitFor("text:First session")
  await attach(app)
  await app.press("id:host-exit")
  await bind(app, 1, true)
  await app.press("id:session-one")
  await app.waitFor("text:First session")
  expect(app.value("id:message-input")).toBe("")
  expect(app.shows("id:file-0")).toBe(false)
  expect(app.shows("id:photo-0")).toBe(false)
  expect(app.shows("text:blocked")).toBe(false)
  await app.type("id:message-input", "second profile")
  await app.press("id:host-exit")
  await bind(app, 2)
  await app.press("id:session-one")
  await app.waitFor("text:First session")
  expect(app.value("id:message-input")).toBe(text)
  expect(app.shows("id:file-0")).toBe(true)
  expect(app.shows("id:photo-0")).toBe(true)
  expect(chatWrites(app)).toEqual([])
})

test("a failed reconnect cannot expose an earlier delivery to another profile or make it sendable", async () => {
  let fail = false
  const app = await start("", {
    [sessions]: () => fail ? { status: 503 } : { body: { sessions: [root], total: 1 } },
    ["POST " + api + "chat"]: { error: "offline" },
  })
  await app.waitUntil(() => app.enabled("id:message-input"))
  await app.type("id:message-input", text)
  await app.waitUntil(() => app.enabled("id:save-draft"))
  await app.press("id:save-draft")
  await app.waitUntil(() => app.enabled("id:send") && !!app.storage()[retentionKey])
  await app.press("id:send")
  await app.waitUntil(() => app.enabled("id:check-delivery"))
  const receipt = app.storage()[retentionKey]
  expect(JSON.parse(receipt)[0].value.delivery.id).toBe(JSON.parse(chatWrites(app)[0].body!).message_id)
  await app.press("id:host-exit")
  fail = true
  await bind(app, 1, true)
  expect(app.enabled("id:send")).toBe(false)
  expect(app.value("id:message-input")).toBe("")
  expect(app.shows("id:check-delivery")).toBe(false)
  expect(app.storage()[retentionKey]).toBe(receipt)
  await app.press("id:host-exit")
  fail = false
  await bind(app, 2)
  await app.waitUntil(() => app.enabled("id:check-delivery"))
  expect(app.enabled("id:send")).toBe(false)
  expect(app.value("id:message-input")).toBe(text)
  expect(app.storage()[retentionKey]).toBe(receipt)
  expect(chatWrites(app).length).toBe(1)
})

test("a ticket in another profile cannot suppress recovery for an ordinary draft on the same Actor", async () => {
  const app = await start("one")
  await app.waitFor("text:First session")
  await app.type("id:message-input", text)
  const saved = () => JSON.stringify(app.storage())
  await app.waitUntil(() => saved().includes(text))
  await app.press("id:host-exit")
  await bind(app, 1, true)
  await app.press("id:session-one")
  await app.waitFor("text:First session")
  await app.press("id:ticket")
  await app.waitFor("id:ticket-reference")
  await app.type("id:message-input", "ticket reply")
  await app.wait(420)
  expect(saved().includes(text)).toBe(true)
  expect(saved().includes("ticket reply")).toBe(false)
  await app.press("id:host-exit")
  await bind(app, 2)
  await app.waitFor("text:First session")
  expect(app.value("id:message-input")).toBe(text)
  await app.wait(420)
  expect(saved().includes(text)).toBe(true)
  await app.type("id:message-input", " updated")
  await app.wait(420)
  expect(saved().includes(text + " updated")).toBe(true)
  expect(saved().includes("ticket reply")).toBe(false)
  expect(chatWrites(app)).toEqual([])
})

test("a blank session in another profile cannot make a detached ticket reply persist", async () => {
  const app = await start("one")
  await app.waitFor("text:First session")
  await app.press("id:ticket")
  await app.waitFor("id:ticket-reference")
  await app.type("id:message-input", "ticket reply")
  await app.press("id:clear-ticket-reference")
  await app.wait(420)
  const saved = () => JSON.stringify(app.storage())
  expect(saved().includes("ticket reply")).toBe(false)
  await app.press("id:host-exit")
  await bind(app, 1, true)
  await app.press("id:session-one")
  await app.waitFor("text:First session")
  expect(app.value("id:message-input")).toBe("")
  await app.press("id:host-exit")
  await bind(app, 2)
  await app.waitFor("text:First session")
  expect(app.value("id:message-input")).toBe("ticket reply")
  await app.wait(420)
  expect(saved().includes("ticket reply")).toBe(false)
  expect(chatWrites(app)).toEqual([])
})

for (const ticket of [false, true]) {
  test("disconnect only clears the current profile, suspended reply used a ticket=" + ticket, async () => {
    const app = await start("one")
    await app.waitFor("text:First session")
    if (ticket) {
      await app.press("id:ticket")
      await app.waitFor("id:ticket-reference")
    } else {
      await app.type("id:message-input", "saved ")
      await app.waitUntil(() => JSON.stringify(app.storage()).includes("saved "))
    }
    await app.type("id:message-input", text)
    if (ticket) await app.press("id:clear-ticket-reference")
    await app.press("id:host-exit")
    await bind(app, 1, true)
    await app.press("id:session-one")
    await app.waitFor("text:First session")
    await app.type("id:message-input", "discard when disconnecting")
    await app.press("id:disconnect")
    await app.press("id:host-exit")
    await bind(app, 2)
    await app.waitFor("text:First session")
    expect(app.value("id:message-input")).toBe((ticket ? "" : "saved ") + text)
    await app.wait(420)
    expect(JSON.stringify(app.storage()).includes(text)).toBe(!ticket)
    await app.press("id:host-exit")
    await bind(app, 3, true)
    await app.press("id:session-one")
    await app.waitFor("text:First session")
    expect(app.value("id:message-input")).toBe("")
    expect(JSON.stringify(app.storage()).includes("discard when disconnecting")).toBe(false)
    expect(chatWrites(app)).toEqual([])
  })
}

for (const during of [false, true]) {
  test("reviewing a late initial backup keeps the new edit through quit and restart, write pending=" + during, async () => {
    const key = "lotus.composer.recovery.v1"
    const previous = {
      origin: managedOrigin, resource: root.id, actor: profile + ":" + root.root_mode_birth_token,
      created: root.created_at, at: Date.now() - 500, value: "separate text",
    }
    let release!: () => void
    const detail = new Promise<void>(resolve => { release = resolve })
    const app = await start("", {
      [api + "sessions/one"]: async () => {
        await detail
        return { headers: { etag: '"1"' }, body: { session: root } }
      },
    }, { [key]: JSON.stringify([previous]) })
    await app.waitUntil(() => app.enabled("id:draft-exchange"))
    await app.press("id:session-one")
    await app.waitUntil(() => app.enabled("id:message-input"))
    await app.type("id:message-input", text)
    release()
    await app.waitFor("id:review-recovery")
    if (during) await app.press("id:defer-recovery")
    await app.press("id:review-recovery")
    await app.waitFor("text:separate text")
    await app.press("id:confirm")
    if (during) await app.waitFor("text:Release recovery")
    else await app.waitUntil(() => app.enabled("id:message-input"))
    expect(app.value("id:message-input")).toBe(text)
    await app.press("id:host-close")
    if (during) await app.press("id:defer-recovery")
    await app.waitFor("id:another-text")
    expect(chatWrites(app)).toEqual([])
    const restart = await start("one", {}, app.storage())
    await restart.waitFor("text:First session")
    await restart.waitUntil(() => restart.enabled("id:message-input"))
    expect(restart.value("id:message-input")).toBe(text)
  })
}

for (const changedText of [false, true]) {
  test("suspended edits cannot replace another autosave with changed " + (changedText ? "text" : "timestamp"), async () => {
    const key = "lotus.composer.recovery.v1"
    const app = await start("one")
    await app.waitFor("text:First session")
    await app.waitUntil(() => app.enabled("id:message-input"))
    await app.type("id:message-input", "previous ")
    await app.waitUntil(() => JSON.stringify(app.storage()).includes("previous "))
    await app.type("id:message-input", text)
    await app.press("id:host-exit")
    await app.press(changedText ? "id:another-text" : "id:another-time")
    await app.waitFor("text:Replaced")
    const before = app.storage()[key]
    await bind(app, 1)
    await app.waitFor("id:review-recovery")
    expect(app.value("id:message-input")).toBe("previous " + text)
    await app.press("id:review-recovery")
    await app.waitFor("id:prior-recovery-text")
    expect(app.storage()[key]).toBe(before)
    await app.press("id:confirm")
    await app.waitUntil(() => app.enabled("id:message-input"))
    expect(app.value("id:message-input")).toBe("previous " + text)
    await app.press("id:host-close")
    await app.waitUntil(() => !app.shows("text:First session"))
    expect(JSON.parse(app.storage()[key] ?? "[]")[0]?.value).toBe("previous " + text)
    expect(chatWrites(app)).toEqual([])
  })
}

test("a revoked visit cannot flush a debounced edit into the next profile", async () => {
  const app = await start("one")
  await app.waitFor("text:First session")
  await app.type("id:message-input", text)
  await app.press("id:host-exit")
  await app.wait(420)
  expect(JSON.stringify(app.storage()).includes(text)).toBe(false)
  await bind(app, 1, true)
  await app.press("id:session-one")
  await app.waitFor("text:First session")
  await app.wait(420)
  expect(JSON.stringify(app.storage()).includes(text)).toBe(false)
  expect(app.value("id:message-input")).toBe("")
  await app.press("id:host-exit")
  await bind(app, 2)
  await app.waitFor("text:First session")
  expect(app.value("id:message-input")).toBe(text)
})

test("late connection reads cannot publish the former profile after another exit", async () => {
  let requests = 0
  const app = await start("one", {
    [sessions]: () => ({ body: { sessions: [root], total: 1 }, delay: ++requests === 2 ? 480 : 0 }),
  })
  await app.waitFor("text:First session")
  await app.type("id:message-input", text)
  await app.press("id:host-exit")
  await app.press("id:host-return")
  await app.waitUntil(() => requests === 2)
  await app.press("id:host-exit")
  await app.waitFor("text:handshakes-1")
  expect(app.enabled("id:message-input")).toBe(false)
  expect(app.value("id:message-input")).toBe("")
  await bind(app, 2)
  await app.waitFor("text:First session")
  expect(app.value("id:message-input")).toBe(text)
  expect(chatWrites(app)).toEqual([])
})

test("a new visit must also verify its owner before reading the same profile's private draft", async () => {
  let owner = true
  const app = await start("one", {
    [api + "bootstrap"]: () => owner ? bootstrap : { status: 403 },
  })
  await app.waitFor("text:First session")
  await attach(app)
  await app.press("id:host-exit")
  owner = false
  await bind(app, 1)
  expect(app.enabled("id:message-input")).toBe(false)
  expect(app.value("id:message-input")).toBe("")
  expect(app.shows("id:file-0")).toBe(false)
  expect(app.shows("id:photo-0")).toBe(false)
  await app.press("id:host-exit")
  owner = true
  await bind(app, 2)
  await app.waitFor("text:First session")
  expect(app.value("id:message-input")).toBe(text)
  expect(app.shows("id:file-0")).toBe(true)
  expect(app.shows("id:photo-0")).toBe(true)
})

test("a split draft and side question stay with their original profile and block return if the pane cannot reconnect", async () => {
  let fail = false, reads = 0
  const app = await start("one", {
    [sessions]: () => fail && ++reads === 2 ? { status: 503 } : { body: { sessions: [root], total: 1 } },
  })
  await app.waitFor("text:First session")
  await app.press("id:peer-open")
  await app.waitFor("text:two|||false")
  await app.press("id:peer-type")
  await app.waitFor("text:two|private split|private side|true")
  await app.press("id:host-exit")
  await bind(app, 1, true)
  await app.waitFor("text:|||false")
  await app.press("id:host-exit")
  fail = true
  await bind(app, 2)
  await app.waitUntil(() => reads === 2)
  expect(app.shows("text:|||true")).toBe(true)
  fail = false
  await app.press("id:peer-open")
  await app.waitFor("text:two|private split|private side|true")
  expect(JSON.stringify(app.storage()).includes("private split")).toBe(false)
  expect(JSON.stringify(app.storage()).includes("private side")).toBe(false)
  expect(chatWrites(app)).toEqual([])
})

test("disconnect clears an offline split draft only on the confirmed profile", async () => {
  let fail = false, reads = 0
  const app = await start("one", {
    [sessions]: () => fail && ++reads === 2 ? { status: 503 } : { body: { sessions: [root], total: 1 } },
  })
  await app.waitFor("text:First session")
  for (const other of [false, true]) {
    if (other) await bind(app, 1, true)
    await app.press("id:peer-open")
    await app.waitFor("text:two|||false")
    await app.press("id:peer-type")
    await app.waitFor("text:two|private split|private side|true")
    await app.press("id:host-exit")
  }
  fail = true
  await bind(app, 2)
  await app.waitUntil(() => reads === 2 && app.enabled("id:peer-open"))
  expect(app.shows("text:|||true")).toBe(true)
  await app.press("id:disconnect")
  await app.waitUntil(() => !app.enabled("id:message-input"))
  expect(app.shows("text:|||false")).toBe(true)
  fail = false
  await bind(app, 3)
  await app.press("id:peer-open")
  await app.waitFor("text:two|||false")
  await app.press("id:host-exit")
  await bind(app, 4, true)
  await app.waitFor("text:two|private split|private side|true")
  expect(chatWrites(app)).toEqual([])
})

test("a confirmed disconnect also clears the active split and its side question before reconnect", async () => {
  const app = await start("one")
  await app.waitFor("text:First session")
  await app.press("id:peer-open")
  await app.waitFor("text:two|||false")
  await app.press("id:peer-type")
  await app.waitFor("text:two|private split|private side|true")
  await app.press("id:disconnect")
  await app.waitFor("text:|||false")
  await bind(app, 1)
  await app.press("id:peer-open")
  await app.waitFor("text:two|||false")
  expect(chatWrites(app)).toEqual([])
})

test("disconnect without owner access leaves the managed owner's saved drafts intact", async () => {
  const owner = await start("")
  await owner.waitUntil(() => owner.enabled("id:message-input"))
  await owner.type("id:message-input", text)
  await owner.waitUntil(() => owner.enabled("id:save-draft"))
  await owner.press("id:save-draft")
  await owner.waitUntil(() => !!owner.storage()[retentionKey])
  const rooms = "lotus.discussion.drafts.v1." + profile
  const room = { origin: owner.storage()["lotus.backend"], resource: "room", actor: "owner",
    at: Date.now(), value: { text: "private reply", ids: [] } }
  const saved = { ...owner.storage(), [rooms]: JSON.stringify([room]) }
  const guest = await start("one", { [api + "bootstrap"]: { status: 403 } }, saved)
  await guest.waitFor("text:First session")
  expect(guest.shows("id:restore-draft")).toBe(false)
  await guest.press("id:disconnect")
  await guest.waitUntil(() => !guest.storage()["lotus.backend"])
  await guest.wait(80)
  expect(guest.storage()[retentionKey]).toBe(saved[retentionKey])
  expect(guest.storage()[rooms]).toBe(saved[rooms])
  expect(chatWrites(guest)).toEqual([])
})

for (const existing of [true, false])
  test("split memory cannot follow a credential change, earlier draft=" + existing, async () => {
    let credential = false
    const app = await start("one", {
      [api + "bootstrap"]: req => !credential ? bootstrap : { body: { ...bootstrap.body, auth: {
        policy: "credential_required", password_enabled: false, device_auth_enabled: true,
        request_state: new Headers(req.headers).get("authorization") ? "authenticated" : "required",
      } } },
    })
    await app.waitFor("text:First session")
    if (existing) {
      await app.press("id:peer-open")
      await app.waitFor("text:two|||false")
      await app.press("id:peer-type")
      await app.waitFor("text:two|private split|private side|true")
    }
    await app.press("id:host-exit")
    credential = true
    await app.press("id:host-auth")
    await app.waitFor("text:handshakes-1")
    await app.waitUntil(() => app.enabled("id:message-input"))
    await app.press("id:peer-open")
    await app.waitUntil(() => app.enabled("id:peer-open"))
    expect(app.shows("text:two|||false")).toBe(true)
    await app.press("id:peer-type")
    await app.waitFor("text:two|private split|private side|true")
    await app.press("id:host-exit")
    credential = false
    await bind(app, 2)
    await app.waitUntil(() => app.enabled("id:peer-open"))
    expect(app.shows("text:|||false")).toBe(true)
    await app.press("id:peer-open")
    await app.waitFor("text:two|||false")
    expect(chatWrites(app)).toEqual([])
  })

test("an ordinary close flushes only eligible text, never an in-memory attachment", async () => {
  const app = await start("one")
  await app.waitFor("text:First session")
  await app.type("id:message-input", "keep before closing")
  await app.press("id:host-close")
  await app.waitUntil(() => !app.enabled("id:message-input"))
  const saved = JSON.parse(app.storage()["lotus.composer.recovery.v1"] || "[]")
  expect(saved[0]?.actor).toBe(profile + ":" + root.root_mode_birth_token)
  expect(saved[0]?.value).toBe("keep before closing")
  const restart = await start("one", {}, app.storage())
  await restart.waitUntil(() => restart.value("id:message-input") === "keep before closing")
  await restart.clear("id:message-input")
  await attach(restart)
  await restart.press("id:host-close")
  await restart.waitUntil(() => !restart.enabled("id:message-input"))
  expect(JSON.stringify(restart.storage()).includes(text)).toBe(false)
  expect(restart.storage()[retentionKey]).toBe(undefined)
})

test("storage failure or a stalled write cannot hang quit", async () => {
  let attempts = 0
  await flushBeforeQuit(() => { attempts++; throw Error("offline") }, 8)
  await flushBeforeQuit(() => { attempts++; return new Promise<void>(() => {}) }, 8)
  expect(attempts).toBe(2)
})

test("a bundled host exit does not detach an independent connection", async () => {
  const app = await composerApp("one", {}, {}, undefined, undefined, true)
  await app.waitFor("text:First session")
  await attach(app)
  await app.press("id:host-exit")
  expect(app.value("id:message-input")).toBe(text)
  expect(app.enabled("id:message-input")).toBe(true)
  await app.press("id:session-two")
  await app.waitFor("text:Second session")
  await app.press("id:session-one")
  await app.waitFor("text:First session")
  expect(app.value("id:message-input")).toBe(text)
  expect(app.shows("id:file-0")).toBe(true)
  expect(app.shows("id:photo-0")).toBe(true)
})
