import { expect, open, test } from "nsh/test"

const origin = "http://127.0.0.1:49562"
const chat = "lotus.composer.recovery.v1", rooms = "lotus.discussion.drafts.v1"
const profile = "a".repeat(32)
const at = Date.now() - 100
const row = { origin, actor: profile + ":" + "c".repeat(64), resource: "previous", at, value: "草稿甲" }
const room = { origin, actor: "member", resource: "room1", at, value: { text: "草稿乙", ids: [] } }
function launch(storage?: Record<string, string>) {
  return open("./ReturnDraftFixture.tsx", { platform: "macos", width: 790, height: 980, storage })
}

test("running side chat stays online after switching away and permits a fresh review when done", async () => {
  const app = await launch()
  await app.waitUntil(() => app.enabled("id:transfer-return"))
  await app.press("id:toggle-running")
  await app.press("id:transfer-return")
  await app.press("id:transfer-stop")
  await app.waitFor("id:transfer-error")
  expect(app.texts().join("").includes("侧聊")).toBe(true)
  expect(app.shows("text:stops-0")).toBe(true)
  await app.press("id:transfer-retry")
  await app.waitUntil(() => app.enabled("id:transfer-return"))
  await app.press("id:toggle-running")
  await app.press("id:transfer-return")
  await app.press("id:transfer-stop")
  await app.waitFor("id:transfer-saved")
  expect(app.shows("text:stops-1")).toBe(true)
})

test("return lists an unselected chat plus a discussion awaiting delivery in this run and after restarting", async () => {
  const app = await launch()
  await app.waitUntil(() => app.enabled("id:transfer-return"))
  await app.press("id:write-draft")
  await app.waitUntil(() => !app.shows("id:transfer-return"))
  await app.press("id:show")
  await app.waitFor("id:return-draft-pending-1")
  expect(app.enabled("id:transfer-return")).toBe(false)
  const next = await launch(app.storage())
  await next.waitFor("id:return-draft-pending-1")
  expect(next.enabled("id:transfer-return")).toBe(false)
  expect(next.texts().join("").includes("草稿甲")).toBe(false)
  await next.press("id:return-draft-view-0")
  await next.waitFor("text:草稿甲")
  await next.press("id:return-draft-open-0")
  await next.waitFor("text:opened-previous")
  await next.press("id:return-draft-accept-0")
  expect(next.enabled("id:transfer-return")).toBe(false)
  await next.press("id:return-draft-view-1")
  await next.waitFor("text:待核对")
  await next.press("id:return-draft-open-1")
  await next.waitFor("text:opened-discussions")
  await next.press("id:return-draft-accept-1")
  await next.press("id:transfer-return")
  await next.press("id:transfer-stop")
  await next.waitFor("id:transfer-saved")
  expect(next.shows("text:stops-1")).toBe(true)
  expect(next.requests().length).toBe(0)
  expect(next.storage()[chat]).toBe(app.storage()[chat])
})

test("a changed recovery set between review and shutdown requires a new review without stopping", async () => {
  const app = await launch()
  await app.waitUntil(() => app.enabled("id:transfer-return"))
  await app.press("id:transfer-return")
  await app.press("id:write-draft")
  await app.waitUntil(() => !!app.storage()[chat])
  await app.press("id:transfer-stop")
  await app.waitFor("id:transfer-retry")
  expect(app.shows("text:stops-0")).toBe(true)
})

test("an older text backup and its dated replacement need separate review before return", async () => {
  const raw = JSON.stringify([row, { ...row, created: "2026-04-19T12:00:00Z", value: "另一个会话的草稿" }])
  const app = await launch({ [chat]: raw })
  await app.waitFor("id:return-draft-view-1")
  expect(app.enabled("id:transfer-return")).toBe(false)
  await app.press("id:return-draft-view-0")
  await app.waitFor("text:草稿甲")
  await app.press("id:return-draft-accept-0")
  expect(app.enabled("id:transfer-return")).toBe(false)
  await app.press("id:return-draft-view-1")
  await app.waitFor("text:另一个会话的草稿")
  await app.press("id:return-draft-accept-1")
  await app.waitUntil(() => app.enabled("id:transfer-return"))
  expect(app.storage()[chat]).toBe(raw)
})

test("legacy, expired and unrelated drafts stay private, intact and do not block this return", async () => {
  const storage = {
    [chat]: JSON.stringify([
      { ...row, actor: "c".repeat(64) }, { ...row, actor: "d".repeat(32) + ":" + "c".repeat(64) },
      { ...row, at: at - 9 * 3600_000 }, { ...row, origin: "http://127.0.0.1:19370" },
    ]),
    [rooms]: JSON.stringify([room]), [rooms + "." + "d".repeat(32)]: JSON.stringify([room]),
  }
  const app = await launch(storage)
  await app.waitUntil(() => app.enabled("id:transfer-return"))
  expect(app.texts().join("").includes("previous")).toBe(false)
  expect(app.texts().join("").includes("room1")).toBe(false)
  await app.press("id:transfer-return")
  await app.press("id:transfer-stop")
  await app.waitFor("id:transfer-saved")
  for (const [key, value] of Object.entries(storage)) expect(app.storage()[key]).toBe(value)
})

test("return requires separate checks for the submitted post and a later unsent edit", async () => {
  const key = rooms + "." + profile
  const pending = { text: room.value.text, mention: "first", operation_id: "3430bb9e-1dd3-11b2-b498-002100010010" }
  const value = { ...room.value, ids: ["first"], pending, edit: { text: "补充内容", ids: ["next"] } }
  const raw = JSON.stringify([{ ...room, value }])
  const app = await launch({ [key]: raw })
  await app.waitFor("id:return-draft-pending-0")
  expect(app.shows("id:return-draft-pending-1")).toBe(false)
  await app.press("id:return-draft-view-0")
  await app.waitFor("text:草稿乙")
  expect(app.shows("text:@first")).toBe(true)
  await app.press("id:return-draft-accept-0")
  expect(app.enabled("id:transfer-return")).toBe(false)
  await app.press("id:return-draft-view-1")
  await app.waitFor("text:补充内容")
  expect(app.shows("text:@next")).toBe(true)
  await app.press("id:return-draft-accept-1")
  expect(app.enabled("id:transfer-return")).toBe(true)
  expect(app.storage()[key]).toBe(raw)
  expect(app.requests().length).toBe(0)
})

test("an unsent discussion is distinct from pending delivery and a profile change hides the review", async () => {
  const app = await launch({ [rooms + "." + profile]: JSON.stringify([room]) })
  await app.waitFor("id:return-draft-view-0")
  expect(app.shows("id:return-draft-pending-0")).toBe(false)
  await app.press("id:return-draft-view-0")
  await app.waitFor("text:草稿乙")
  await app.press("id:other-profile")
  await app.waitUntil(() => !app.shows("text:草稿乙"))
  expect(app.enabled("id:transfer-return")).toBe(false)
})

for (const [key, raw] of [[chat, "{broken"], [rooms + "." + profile, JSON.stringify([{ ...room, value: null }])]]) {
  test("unreadable drafts stay untouched and block return until checked again " + key, async () => {
    const app = await launch({ [key]: raw })
    await app.waitFor("id:return-drafts-retry")
    expect(app.enabled("id:transfer-return")).toBe(false)
    await app.press("id:return-drafts-retry")
    await app.waitFor("id:return-drafts-retry")
    expect(app.storage()[key]).toBe(raw)
    expect(app.shows("text:stops-0")).toBe(true)
  })
}

for (const replacement of [false, true])
  test("leaving the editor before its save timer, replaced=" + replacement, async () => {
    const app = await launch()
    await app.waitUntil(() => app.enabled("id:transfer-return"))
    await app.press(replacement ? "id:recycle-editor" : "id:switch-editor")
    await app.waitFor("text:opened-newly typed")
    if (!replacement) await app.waitUntil(() => !!app.storage()[chat])
    await app.wait(350)
    if (replacement) expect(app.storage()[chat]).toBe(undefined)
    else expect(JSON.parse(app.storage()[chat])[0].value).toBe("newly typed")
  })
