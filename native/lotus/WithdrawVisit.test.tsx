import { expect, test, type App } from "nsh/test"
import { api, composerApp } from "./composerHarness"

const endpoint = api + "sessions/one/guidance"
const action = "id:withdraw-pending", restore = "id:restore-withdrawn"
const message = { id: "pending", text: "original queued text", mode: "after_run", images: [] }
const deletions = (app: App) => app.requests().filter(row => row.method === "DELETE")

async function split(status = 204, preflight = false) {
  let pending = true, reads = 0
  const app = await composerApp("two", {
    [endpoint]: () => ({
      body: { messages: pending ? [message] : [] },
      delay: ++reads > 1 && preflight ? 900 : 0,
    }),
    ["DELETE " + endpoint + "/pending"]: () => {
      if (status === 204) pending = false
      return { status, delay: 900 }
    },
  }, {}, "./WithdrawVisitFixture.tsx", "ab".repeat(16))
  await app.waitUntil(() => app.enabled("id:open-peer"))
  await app.press("id:open-peer")
  await app.waitFor(action)
  await app.waitUntil(() => app.enabled(action))
  const before = reads
  await app.press(action)
  await app.waitUntil(() => preflight ? reads > before : deletions(app).length === 1)
  await app.press("id:toggle-peer")
  expect(app.shows("text:saving")).toBe(true)
  return app
}

for (const reopen of [false, true]) {
  test("confirmed split withdrawal survives hiding its transcript, reopen before receipt " + reopen, async () => {
    const app = await split()
    if (reopen) await app.press("id:toggle-peer")
    await app.waitFor("text:settled")
    expect(app.shows("text:1 copies")).toBe(true)
    if (!reopen) await app.press("id:toggle-peer")
    await app.waitFor(restore)
    await app.press(restore)
    await app.waitUntil(() => app.value("id:message-input") === message.text)
    expect(app.shows(action)).toBe(false)
    expect(deletions(app).length).toBe(1)
    expect(app.requests().filter(row => row.method === "POST")).toEqual([])
  })
}

test("closing the split during preflight cancels the write", async () => {
  const app = await split(204, true)
  await app.waitFor("text:settled")
  expect(deletions(app)).toEqual([])
  expect(app.shows("text:0 copies")).toBe(true)
})

for (const revoke of [false, true]) {
  test("hidden split cannot retain an unconfirmed or unowned response, revoked " + revoke, async () => {
    const app = await split(revoke ? 204 : 503)
    if (revoke) {
      await app.press("id:exit-host")
      await app.waitFor("text:disconnected")
    }
    await app.waitFor("text:settled")
    expect(app.shows("text:0 copies")).toBe(true)
    expect(app.shows("text:撤回结果待核对，未自动重试。")).toBe(!revoke)
    expect(deletions(app).length).toBe(1)
  })
}
