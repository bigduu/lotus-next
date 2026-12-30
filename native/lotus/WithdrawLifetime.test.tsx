import { expect, test } from "nsh/test"
import { api, composerApp, root, origin } from "./composerHarness"
import { retentionKey } from "./DraftStorage"

const path = api + "sessions/one", queue = path + "/guidance"
const action = "id:withdraw-first"
const row = { id: "first", text: "queued message", mode: "after_run", images: [] }
const actor = root.root_mode_birth_token

for (const [label, seen, latest] of [
  ["unknown", undefined, undefined],
  ["unresolved at first read", undefined, actor],
  ["initially malformed", "invalid", actor],
  ["missing at recheck", actor, undefined],
  ["replaced", actor, "ab".repeat(32)],
  ["matching", actor, actor],
] as const) {
  test("a split withdrawal requires the same verified session actor · " + label, async () => {
    let recheck = false, reads = 0, deleted = false
    const app = await composerApp("two", {
      [path]: () => {
        if (recheck) reads++
        return { headers: { etag: '"1"' }, body: {
          session: { ...root, root_mode_birth_token: recheck ? latest : seen },
        } }
      },
      [queue]: () => ({ body: { messages: deleted ? [] : [row] } }),
      ["DELETE " + queue + "/first"]: () => {
        deleted = true
        return { status: 204 }
      },
    }, {}, "./WithdrawVisitFixture.tsx", "ab".repeat(16))
    await app.waitUntil(() => app.enabled("id:open-peer"))
    await app.press("id:open-peer")
    await app.waitFor(action)
    await app.waitFor("text:settled")
    recheck = true
    if (app.enabled(action)) {
      await app.press(action)
      await app.waitUntil(() => reads > 0 && app.shows("text:settled"))
    }
    const allowed = seen === actor && latest === actor
    expect(app.requests().filter(row => row.method === "DELETE").length).toBe(allowed ? 1 : 0)
    expect(app.shows(allowed ? "text:1 copies" : "text:0 copies")).toBe(true)
    if (seen !== actor) expect(reads).toBe(0)
  })
}

for (const conflict of ["text", "different image", "timing", "none"]) {
  test("withdrawing a queue entry also retires only a matching local receipt · " + conflict, async () => {
    const id = "7c265d9a-79a4-42ba-a349-525979ba9db9"
    const row = { id, text: "from queue", mode: "after_run", images: conflict === "different image" ? ["x.png"] : [] }
    const images = conflict === "different image" ? [{
      id: "img", name: "original.gif", type: "image/gif", size: 34, base64: "R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==",
    }] : []
    const shelf = [{
      origin, resource: "one", actor: root.root_mode_birth_token, created: root.created_at, at: Date.now() - 1000,
      value: {
        revision: "original", content: { text: conflict === "text" ? "original" : row.text, images, files: [] },
        delivery: { id, guidance: conflict === "timing" ? "after_round" : "after_run" },
      },
    }]
    let removed = false
    const a = await composerApp("one", {
      [queue]: () => ({ body: { messages: removed ? [] : [row] } }),
      ["DELETE " + queue + "/" + id]: () => {
        removed = true
        return { status: 204 }
      },
    }, { [retentionKey]: JSON.stringify(shelf) })
    await a.waitFor("id:check-delivery")
    await a.waitFor("id:withdraw-" + id)
    await a.waitUntil(() => a.enabled("id:withdraw-" + id))
    await a.press("id:withdraw-" + id)
    await a.waitFor("id:restore-withdrawn")
    await a.waitUntil(() => !a.shows("id:check-delivery") || a.enabled("id:check-delivery"))
    expect(a.requests().filter(row => row.method === "DELETE").length).toBe(1)
    if (conflict === "none") expect(a.shows("id:check-delivery")).toBe(false)
    else expect(a.storage()[retentionKey]).toBe(JSON.stringify(shelf))
  })
}

for (const outcome of ["reconnected", "replaced", "revoked", "denied", "not found"]) {
  test("a hidden withdrawal during detail refresh waits for its original actor · " + outcome, async () => {
    let interrupted = false, resumed = false, removed = false
    const app = await composerApp("two", {
      [path]: () => interrupted ? {
        status: outcome === "revoked" ? 403 : outcome === "not found" ? 404 : 503,
      } : { headers: { etag: '"1"' }, body: { session: {
        ...root,
        created_at: resumed && outcome === "replaced" ? "2026-12-01T13:00:00Z" : root.created_at,
        execution_compatibility: { execution_allowed: !resumed || outcome !== "denied" },
      } } },
      [queue]: () => ({ body: { messages: removed ? [] : [row] } }),
      ["DELETE " + queue + "/first"]: () => {
        removed = true
        return { status: 204, delay: 1550 }
      },
    }, {}, "./WithdrawVisitFixture.tsx", "ab".repeat(16))
    await app.waitUntil(() => app.enabled("id:open-peer"))
    await app.press("id:open-peer")
    await app.waitFor(action)
    await app.waitUntil(() => app.enabled(action))
    await app.press(action)
    await app.waitUntil(() => removed)
    await app.press("id:toggle-peer")
    interrupted = true
    await app.press("id:refresh-peer")
    await app.waitFor("text:not read")
    expect(app.shows("text:saving")).toBe(true)
    await app.waitFor("text:settled")
    await app.press("id:toggle-peer")
    await app.waitFor("id:message-input")
    expect(app.shows("id:restore-withdrawn")).toBe(false)
    interrupted = false
    resumed = true
    await app.press("id:refresh-peer")
    await app.waitFor("text:read")
    const restore = "id:restore-withdrawn"
    expect(app.shows(restore)).toBe(outcome === "reconnected")
    if (outcome === "denied") {
      const discard = "id:forget-disabled-withdrawals"
      expect(app.shows("text:" + row.text)).toBe(false)
      expect(app.shows(discard)).toBe(true)
      await app.press(discard)
      await app.waitFor("id:cancel")
      await app.press("id:cancel")
      expect(app.shows("text:1 copies")).toBe(true)
      await app.press(discard)
      await app.waitFor("id:confirm")
      await app.press("id:confirm")
      await app.waitFor("text:0 copies")
      expect(app.shows(discard)).toBe(false)
    }
    if (outcome === "reconnected") {
      await app.press(restore)
      await app.waitUntil(() => app.value("id:message-input") === row.text)
    }
    expect(app.requests().filter(row => row.method === "DELETE").length).toBe(1)
    expect(app.requests().filter(row => row.method === "POST")).toEqual([])
  })
}
