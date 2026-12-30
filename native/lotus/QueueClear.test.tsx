import { test, expect, type App } from "nsh/test"
import { api, bootstrap, composerApp, origin, root, type Routes } from "./composerHarness"
import { retentionKey } from "./DraftStorage"

const session = api + "sessions/one", queue = session + "/guidance"
const created = "2026-12-02T04:01:00.001Z"
const message = (id: string, mode = "after_run") => ({
  id, text: "message " + id, mode, created_at: created, images: [] as string[],
})
type Row = ReturnType<typeof message> & { revision?: number }
const del = (id: string) => "DELETE " + queue + "/" + id
const deleted = (a: App) => a.requests().filter(r => r.method === "DELETE").map(r => r.url.split("/").at(-1)!)
const clear = "id:clear-queue"
const restore = "id:restore-withdrawn"
const next = "id:next-withdrawn"
function service(initial: Row[]) {
  let rows = initial
  const routes: Routes = { [queue]: () => ({ body: { messages: rows } }) }
  for (const row of initial) routes[del(row.id)] = () => {
    rows = rows.filter(m => m.id !== row.id)
    return { status: 204 }
  }
  return { routes, rows: () => rows, replace: (items: Row[]) => { rows = items } }
}
async function start(routes: Routes, storage: Record<string, string> = {}) {
  const a = await composerApp("one", routes, storage)
  await a.waitFor("text:First session")
  await a.waitFor(clear)
  await a.waitUntil(() => a.enabled(clear) || a.shows("id:withdraw-a"))
  return a
}

// A 202 has an ID and activation status only. Even the very first enabled
// withdrawal must use the row returned by the queue, not a local echo.
for (const scenario of ["round", "run", "retry", "legacy", "leave"]) {
  test("withdraw the first available server row after posting · " + scenario, async () => {
    let submitted: Row | undefined, reading = false, offline = scenario === "retry"
    let withdrawing = false, removed = false
    const a = await composerApp("one", {
      [api + "runs/active"]: { body: { sessions: [{ session_id: "one", run_id: "r" }] } },
      [session]: { headers: { etag: '"one"' }, body: { session: { ...root, is_running: true, activity: "running" } } },
      ["POST " + queue]: req => {
        const item = JSON.parse(req.body!)
        submitted = { ...item, created_at: scenario === "legacy" ? undefined : created }
        return { status: 202, body: { id: item.id, activation_pending: false } }
      },
      [queue]: () => {
        if (!submitted || removed) return { body: { messages: [] } }
        reading = true
        if (offline) return { status: 503 }
        return { delay: withdrawing ? 0 : 1200, body: { messages: [submitted] } }
      },
      [del("*")]: req => {
        if (req.url !== queue + "/" + submitted?.id) return { status: 409 }
        removed = true
        return { status: 204 }
      },
      [api + "sessions/two/guidance"]: { delay: 1500, body: { messages: [message("other")] } },
    })
    await a.waitFor("id:guide-send")
    if (scenario === "run") {
      await a.press("id:guide-mode")
      await a.waitFor("text:运行结束后发送")
      await a.press("text:运行结束后发送")
    }
    await a.type("id:message-input", "just queued")
    await a.waitUntil(() => a.enabled("id:guide-send"))
    await a.press("id:guide-send")
    await a.waitUntil(() => reading && a.shows("text:just queued") && !a.value("id:message-input"))
    expect(submitted?.mode).toBe(scenario === "run" ? "after_run" : "after_round")
    const withdraw = "id:withdraw-" + submitted!.id
    if (scenario === "leave") {
      await a.press("id:session-two")
      await a.waitFor("id:withdraw-other")
      expect(a.shows(withdraw)).toBe(false)
      expect(a.shows("text:just queued")).toBe(false)
      expect(deleted(a)).toEqual([])
      return
    }
    if (offline) {
      await a.waitFor("id:queue-refresh")
      expect(a.shows(withdraw)).toBe(false)
      expect(deleted(a)).toEqual([])
      offline = false
      await a.press("id:queue-refresh")
    }
    await a.waitUntil(() => a.shows(withdraw) && a.enabled(withdraw))
    withdrawing = true
    await a.press(withdraw)
    await a.waitUntil(() => removed || a.shows("text:操作未确认，请核对最新状态后再试。"))
    expect(deleted(a)).toEqual([submitted!.id])
    await a.waitUntil(() => a.shows(restore) && a.enabled(restore))
    await a.press(restore)
    await a.waitUntil(() => a.value("id:message-input") === "just queued")
    expect(a.requests().filter(r => r.method === "POST").length).toBe(1)
  })
}

for (const change of ["timestamp", "text", "legacy timestamp"]) {
  test("single withdrawal keeps the original server witness · " + change, async () => {
    const item = message("a")
    if (change === "legacy timestamp") item.created_at = ""
    const server = service([item])
    const a = await start(server.routes)
    await a.waitUntil(() => a.enabled("id:withdraw-a"))
    server.replace([{ ...item, ...(change === "text" ? { text: "replacement" } : { created_at: "2026-12-02T04:01:00.001000001Z" }) }])
    await a.press("id:withdraw-a")
    await a.waitUntil(() => !!deleted(a).length || a.shows("text:操作未确认，请核对最新状态后再试。"))
    expect(deleted(a)).toEqual([])
    expect(a.shows(restore)).toBe(false)
  })
}

test("clear takes only verified after-run rows from the clicked snapshot and preserves every recovered draft", async () => {
  const rows = ["a", "b", "c", "d", "e", "f"].map(id => message(id))
  const stable = [message("round", "after_round"), { ...message("unverified"), created_at: "" }]
  const server = service([...rows, ...stable])
  const shelf = Array.from({ length: 4 }, (_, n) => ({
    origin, resource: "retained-" + n, actor: root.root_mode_birth_token, at: Date.now() - 1000,
    value: { revision: "copy-" + n, content: { text: "copy " + n, images: [], files: [] } },
  }))
  const a = await start(server.routes, { [retentionKey]: JSON.stringify(shelf) })
  await a.type("id:message-input", "active draft")
  await a.waitUntil(() => a.enabled(clear))
  server.replace([...server.rows(), message("late")])
  await a.press(clear)
  await a.waitFor("id:withdraw-late")
  expect(deleted(a).sort()).toEqual(rows.map(m => m.id))
  expect(server.rows().map(m => m.id)).toEqual(["round", "unverified", "late"])
  expect(a.value("id:message-input")).toBe("active draft")
  expect(a.enabled(restore)).toBe(false)
  expect(a.shows(next)).toBe(true)
  await a.press("id:session-two")
  await a.waitFor("text:Second session")
  expect(a.shows(restore)).toBe(false)
  await a.press("id:session-one")
  await a.waitFor(restore)
  await a.clear("id:message-input")
  await a.waitUntil(() => a.enabled(restore))
  await a.press(next)
  const recovered: string[] = []
  for (let i = 0; i < rows.length; i++) {
    await a.waitUntil(() => a.enabled(restore))
    await a.press(restore)
    await a.waitUntil(() => !!a.value("id:message-input"))
    recovered.push(a.value("id:message-input")!)
    await a.clear("id:message-input")
  }
  expect(recovered.sort()).toEqual(rows.map(m => m.text))
  expect(a.shows(restore)).toBe(false)
  expect(a.requests().some(r => r.method === "POST")).toBe(false)
  expect(JSON.parse(a.storage()[retentionKey])).toEqual(shelf)
}, 30000)

test("a new timestamp, references, mode or revision cannot authorize deletion of an older row", async () => {
  const rows = [message("a"), message("changed"), message("new"), message("round"), message("gone"), message("images"),
    { ...message("version"), revision: 2 }]
  const server = service(rows)
  const a = await start(server.routes)
  await a.waitUntil(() => a.enabled(clear))
  server.replace([
    message("a"), { ...message("changed"), text: "other" },
    { ...message("new"), created_at: "2026-12-02T04:01:00.001000001Z" },
    message("round", "after_round"), { ...message("images"), images: ["added.png"] },
    { ...message("version"), revision: 3 }, message("arrived"),
  ])
  await a.press(clear)
  await a.waitFor("id:withdraw-arrived")
  expect(deleted(a)).toEqual(["a"])
  expect(a.shows("id:queue-incomplete")).toBe(true)
  await a.press(restore)
  await a.waitUntil(() => a.value("id:message-input") === "message a")
  expect(a.shows(restore)).toBe(false)
})

test("responses other than 204 cannot create recovery offers or trigger an automatic retry", async () => {
  const server = service(["a", "claimed", "lost", "partial"].map(id => message(id)))
  const a = await start({
    ...server.routes,
    [del("claimed")]: { status: 409 },
    [del("lost")]: () => {
      server.replace(server.rows().filter(m => m.id !== "lost"))
      return { error: "offline" }
    },
    [del("partial")]: { status: 200, body: {} },
  })
  await a.waitUntil(() => a.enabled(clear))
  await a.press(clear)
  await a.waitFor("id:queue-incomplete")
  await a.waitUntil(() => !a.shows("id:withdraw-lost") && a.enabled(clear))
  expect(deleted(a).sort()).toEqual(["a", "claimed", "lost", "partial"])
  expect(a.shows("id:withdraw-claimed")).toBe(true)
  expect(a.shows("id:queue-unconfirmed")).toBe(true)
  expect(a.shows(next)).toBe(false)
  await a.press(restore)
  await a.waitUntil(() => a.value("id:message-input") === "message a")
  expect(a.shows(restore)).toBe(false)
  expect(deleted(a).length).toBe(4)
})

for (const change of ["owner", "birth", "created", "revision", "permission", "read"]) {
  test("a changed " + change + " stops queue withdrawal before the first DELETE", async () => {
    let changed = false
    const fresh = {
      ...root,
      ...(change === "birth" ? { root_mode_birth_token: "81".repeat(32) } : {}),
      ...(change === "created" ? { created_at: created } : {}),
      ...(change === "revision" ? { root_tool_authority_revision: 18 } : {}),
      ...(change === "permission" ? { execution_compatibility: { execution_allowed: false } } : {}),
    }
    const a = await start({
      [api + "bootstrap"]: () => changed && change === "owner" ? { status: 403 } : bootstrap,
      [session]: () => ({ headers: { etag: '"1"' }, body: { session: changed ? fresh : root } }),
      [queue]: () => changed && change === "read" ? { error: "offline" } : { body: { messages: [message("a")] } },
      [del("a")]: { status: 204 },
    })
    await a.waitUntil(() => a.enabled(clear))
    changed = true
    await a.press(clear)
    await a.waitUntil(() => a.shows("id:queue-incomplete") || a.shows("text:所选会话或连接已变化。") || a.shows("id:queue-refresh"))
    expect(deleted(a)).toEqual([])
    expect(a.shows(restore)).toBe(false)
  })
}

test("a failed second read keeps the first four receipts and sends no request for the rest", async () => {
  const server = service(["a", "b", "c", "d", "e", "f"].map(id => message(id)))
  const a = await start({
    ...server.routes,
    [queue]: () => server.rows().length <= 2 ? { error: "offline" } : { body: { messages: server.rows() } },
  })
  await a.waitUntil(() => a.enabled(clear))
  await a.press(clear)
  await a.waitFor("id:queue-refresh")
  expect(deleted(a).sort()).toEqual(["a", "b", "c", "d"])
  expect(a.enabled(clear)).toBe(false)
  expect(a.shows(restore)).toBe(true)
  expect(a.shows(next)).toBe(true)
  expect(a.shows("id:queue-incomplete")).toBe(true)
})

test("unverified identity keeps clear disabled while ordinary single-message withdrawal remains available", async () => {
  const a = await start(service([{ ...message("a"), created_at: "" }]).routes)
  expect(a.enabled(clear)).toBe(false)
  expect(a.enabled("id:withdraw-a")).toBe(true)
  expect(deleted(a)).toEqual([])
})

test("a denied DELETE stops later waves and busy controls cannot target another session", async () => {
  const server = service(["a", "b", "c", "d", "e", "f"].map(id => message(id)))
  const a = await start({ ...server.routes, [del("a")]: { delay: 1500, status: 403 } })
  await a.waitUntil(() => a.enabled(clear))
  await a.press(clear)
  await a.waitUntil(() => deleted(a).length >= 4)
  expect(a.enabled(clear)).toBe(false)
  expect(a.enabled("id:withdraw-e")).toBe(false)
  await a.press("id:session-two")
  expect(a.shows("text:First session")).toBe(true)
  await a.waitFor("id:queue-incomplete")
  expect(deleted(a).sort()).toEqual(["a", "b", "c", "d"])
  expect(a.shows(restore)).toBe(true)
  expect(a.shows("id:withdraw-e")).toBe(true)
  await a.press("id:session-two")
  await a.waitFor("text:Second session")
  expect(a.shows(restore)).toBe(false)
  expect(a.shows("id:queue-incomplete")).toBe(false)
})

test("a disabled owner cannot start a bulk withdrawal", async () => {
  const a = await start({ ...service([message("a")]).routes, [api + "bootstrap"]: { status: 403 } })
  expect(a.enabled(clear)).toBe(false)
  expect(deleted(a)).toEqual([])
})

for (const missing of ["permission", "revision"]) {
  test("a missing " + missing + " proof keeps bulk withdrawal disabled", async () => {
    const a = await start({
      ...service([message("a")]).routes,
      [session]: {
        headers: { etag: missing === "revision" ? 'W/"1"' : '"1"' },
        body: { session: { ...root, permission_mode: missing === "permission" ? null : "default" } },
      },
    })
    await a.waitFor("id:withdraw-a")
    expect(a.enabled(clear)).toBe(false)
    expect(deleted(a)).toEqual([])
  })
}

for (const changed of ["revision", "permission"]) {
  test("a " + changed + " change in flight stops further deletes and scopes every 204 receipt", async () => {
    let refreshed = false
    const server = service(["a", "b", "c", "d", "e", "f"].map(id => message(id)))
    const routes: Routes = {
      [session]: () => ({
        headers: { etag: refreshed ? '"2"' : '"1"' },
        body: { session: {
          ...root, title: refreshed ? "New revision" : root.title,
          permission_mode: refreshed && changed === "permission" ? "auto" : "default",
        } },
      }),
    }
    for (const id of ["a", "b", "c", "d"]) routes[del(id)] = () => {
      server.replace(server.rows().filter(row => row.id !== id))
      return { status: 204, delay: 1700 }
    }
    const a = await start({ ...server.routes, ...routes })
    await a.waitUntil(() => a.enabled(clear))
    await a.press(clear)
    await a.waitUntil(() => deleted(a).length === 4)
    refreshed = true
    await a.press("id:refresh-current")
    await a.waitFor("text:New revision")
    await a.waitFor("id:queue-incomplete")
    await a.waitUntil(() => a.enabled(clear))
    expect(deleted(a).sort()).toEqual(["a", "b", "c", "d"])
    expect(a.shows(restore)).toBe(changed === "revision")
    expect(a.shows(next)).toBe(changed === "revision")
  })
}

for (const earlier of [undefined, "2026-11-30T12:00:00Z"]) {
  test("clearing this queue leaves an unrelated retained receipt intact, created " + earlier, async () => {
    const id = "7c265d9a-79a4-42ba-a349-525979ba9db9"
    const row = message(id)
    const server = service([row])
    const shelf = [{
      origin, resource: root.id, actor: root.root_mode_birth_token, created: earlier, at: Date.now() - 1000,
      value: {
        revision: "older", content: { text: row.text, images: [], files: [] },
        delivery: { id, guidance: "after_run" },
      },
    }]
    const a = await start(server.routes, { [retentionKey]: JSON.stringify(shelf) })
    await a.waitUntil(() => a.enabled(clear))
    expect(a.shows("id:check-delivery")).toBe(false)
    await a.press(clear)
    await a.waitFor(restore)
    expect(deleted(a)).toEqual([id])
    expect(JSON.parse(a.storage()[retentionKey])).toEqual(JSON.parse(JSON.stringify(shelf)))
    expect(a.shows("id:check-delivery")).toBe(false)
  })
}

for (const conflict of ["timing", "text", "images", "different image", "none"]) {
  test("a retained queue attempt requires verified identity, conflict " + conflict, async () => {
    const id = "7c265d9a-79a4-42ba-a349-525979ba9db9"
    const row = message(id)
    const withImage = conflict === "images" || conflict === "different image"
    const server = service([message("a"), withImage ? { ...row, images: ["x.png"] } : row])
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
    const a = await start(server.routes, { [retentionKey]: JSON.stringify(shelf) })
    await a.waitFor("id:check-delivery")
    await a.waitUntil(() => a.enabled(clear))
    await a.press(clear)
    await a.waitFor(restore)
    if (conflict === "none") {
      await a.waitUntil(() => !a.shows("id:check-delivery"))
      expect(deleted(a).sort()).toEqual([id, "a"])
      expect(a.shows(next)).toBe(true)
    } else {
      await a.waitUntil(() => a.enabled("id:check-delivery"))
      expect(deleted(a)).toEqual(["a"])
      expect(JSON.parse(a.storage()[retentionKey])).toEqual(shelf)
      expect(a.shows("id:queue-draft-conflict")).toBe(true)
      expect(a.shows(next)).toBe(false)
      if (conflict === "different image") {
        await a.press("id:withdraw-" + id)
        await a.waitFor(next)
        await a.waitUntil(() => a.enabled("id:check-delivery"))
        expect(JSON.parse(a.storage()[retentionKey])).toEqual(shelf)
      }
    }
  })
}

test("an ordinary image can be withdrawn in bulk and restored from its original session", async () => {
  const row = { ...message("a"), images: ["original.gif"] }
  const gif = "GIF89a\x01\x00\x01\x00\x00\x00\x00,\x00\x00\x00\x00\x01\x00\x01\x00\x00\x02\x02D\x01\x00;"
  const a = await start({
    ...service([row]).routes,
    [session + "/attachments/original.gif"]: {
      headers: { "Content-Type": "image/gif", "Content-Length": String(gif.length) }, body: gif,
    },
  })
  await a.waitUntil(() => a.enabled(clear))
  await a.press(clear)
  await a.waitUntil(() => a.enabled(restore))
  expect(deleted(a)).toEqual(["a"])
  await a.press(restore)
  await a.waitFor("id:photo-0")
  expect(a.value("id:message-input")).toBe(row.text)
  expect(a.shows(restore)).toBe(false)
})

for (const outcome of ["complete", "partial", "revoked", "outage"]) {
  test("a hidden split accepts only confirmed rows of the original wave · " + outcome, async () => {
    const rows = ["a", "b", "c", "d", "e"].map(id => message(id))
    const server = service(rows)
    let interrupted = false
    server.routes[session] = () => interrupted ? { status: 503 } :
      { headers: { etag: '"1"' }, body: { session: root } }
    for (const item of rows) server.routes[del(item.id)] = () => {
      if (outcome === "partial" && item.id === "b") return { status: 503, delay: 950 }
      server.replace(server.rows().filter(row => row.id !== item.id))
      return { status: 204, delay: outcome === "outage" ? 1700 : 950 }
    }
    const a = await composerApp("two", server.routes, {}, "./WithdrawVisitFixture.tsx", "ab".repeat(16))
    await a.waitUntil(() => a.enabled("id:open-peer"))
    await a.press("id:open-peer")
    await a.waitFor(clear)
    await a.waitUntil(() => a.enabled(clear))
    await a.press(clear)
    await a.waitUntil(() => deleted(a).length === 4)
    await a.press("id:toggle-peer")
    expect(a.shows("text:saving")).toBe(true)
    if (outcome === "outage") {
      interrupted = true
      await a.press("id:refresh-peer")
      await a.waitFor("text:not read")
      expect(a.shows("text:saving")).toBe(true)
    }
    if (outcome === "revoked") {
      await a.press("id:exit-host")
      await a.waitFor("text:disconnected")
    }
    await a.waitFor("text:settled")
    expect(deleted(a).sort()).toEqual(["a", "b", "c", "d"])
    if (outcome === "revoked") {
      expect(a.shows("text:0 copies")).toBe(true)
      return
    }
    expect(a.shows("text:撤回结果待核对，未自动重试。")).toBe(outcome === "partial")
    if (outcome === "outage") {
      interrupted = false
      await a.press("id:refresh-peer")
      await a.waitFor("text:read")
    }
    const expected = rows.slice(0, 4).filter(row => outcome !== "partial" || row.id !== "b")
    expect(a.shows("text:" + expected.length + " copies")).toBe(true)
    await a.press("id:toggle-peer")
    await a.waitFor("id:withdraw-e")
    const texts: string[] = []
    for (const _ of expected) {
      await a.waitUntil(() => a.enabled(restore))
      await a.press(restore)
      await a.waitUntil(() => !!a.value("id:message-input"))
      texts.push(a.value("id:message-input")!)
      await a.clear("id:message-input")
    }
    expect(texts.sort()).toEqual(expected.map(row => row.text))
    expect(a.shows(restore)).toBe(false)
    expect(deleted(a).length).toBe(4)
    expect(a.requests().some(r => r.method === "POST")).toBe(false)
  })
}

const discardCopies = "id:forget-disabled-withdrawals"
async function confirmedCopy() {
  const item = { ...message("private"), images: ["photo.png"] }
  const server = service([item])
  let detail: number | "run" = 200
  const a = await composerApp("one", {
    ...server.routes,
    [session]: () => typeof detail === "number" && detail !== 200 ? { status: detail } :
      { headers: { etag: '"1"' }, body: { session: { ...root, is_running: detail === "run" } } },
    [api + "runs/active"]: { status: 403 },
  }, {}, undefined, "ab".repeat(16), true)
  await a.waitFor(clear)
  await a.waitUntil(() => a.enabled(clear))
  await a.press(clear)
  await a.waitFor(restore)
  await a.waitFor("text:blocked")
  const images = () => a.requests().filter(r => r.url.endsWith("/attachments/photo.png")).length
  const previews = images()
  const hidden = () => {
    expect(a.shows(restore)).toBe(false)
    expect(a.shows("id:restore-withdrawn-text")).toBe(false)
    expect(a.shows("id:drop-withdrawn")).toBe(false)
    expect(a.texts().some(t => t.includes(item.text))).toBe(false)
    expect(a.value("id:message-input")).toBe("")
    expect(images()).toBe(previews)
    expect(a.requests().filter(r => r.method === "POST")).toEqual([])
    expect(deleted(a)).toEqual([item.id])
  }
  async function refresh(status: typeof detail) {
    detail = status
    await a.press("id:refresh-current")
    if (status === 200) return a.waitFor(restore)
    await a.waitFor("text:Bamboo 返回 HTTP " + (status === "run" ? 403 : status))
    expect(a.shows("text:blocked")).toBe(true)
    hidden()
  }
  return { a, refresh, hidden }
}

for (const status of [403, 404]) {
  test("confirmed withdrawal · inaccessible session allows only confirmed local discard · " + status, async () => {
    const { a, refresh, hidden } = await confirmedCopy()
    await refresh(status)
    expect(a.shows(discardCopies)).toBe(true)
    await a.press(discardCopies)
    await a.waitFor("id:cancel")
    await a.press("id:cancel")
    expect(a.shows("text:blocked")).toBe(true)
    await a.press(discardCopies)
    await a.waitFor("id:confirm")
    await a.press("id:confirm")
    await a.waitFor("text:ready")
    expect(a.shows(discardCopies)).toBe(false)
    hidden()
  })
}

for (const status of [401, 503, "run"] as const) {
  test("confirmed withdrawal · authentication, outage or run status cannot release a copy · " + status, async () => {
    const { a, refresh } = await confirmedCopy()
    await refresh(status)
    expect(a.shows(discardCopies)).toBe(false)
    await refresh(200)
    expect(a.shows("text:blocked")).toBe(true)
  })
}

test("confirmed withdrawal · a new authorization cannot discard an unverified old copy", async () => {
  const { a, refresh, hidden } = await confirmedCopy()
  await refresh(403)
  expect(a.shows(discardCopies)).toBe(true)
  await a.press("id:host-exit")
  await a.press("id:host-return")
  await a.waitFor("text:handshakes-1")
  await a.waitFor("text:Bamboo 返回 HTTP 403")
  hidden()
  expect(a.shows("text:blocked")).toBe(true)
  expect(a.shows(discardCopies)).toBe(false)
  await refresh(200)
})

test("confirmed withdrawal · reentering on the original login needs a fresh denial", async () => {
  const { a, refresh, hidden } = await confirmedCopy()
  await refresh(404)
  await a.press("id:session-two")
  await a.waitFor("text:Second session")
  expect(a.shows(discardCopies)).toBe(false)
  await a.press("id:session-one")
  await a.waitFor("text:Bamboo 返回 HTTP 404")
  hidden()
  expect(a.shows(discardCopies)).toBe(true)
  await refresh(503)
  expect(a.shows(discardCopies)).toBe(false)
  await refresh(200)
})
