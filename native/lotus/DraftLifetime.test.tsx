import { expect, test, type App } from "nsh/test"
import { api, bootstrap, composerApp, origin, root, type Routes } from "./composerHarness"
import { retentionKey } from "./DraftStorage"

const session = api + "sessions/one"
const history = api + "history/one"
const later = "2026-12-02T12:00:00Z"
const id = "6eccf52f-4d61-4c65-a6ba-cd0ac58342d1"
const text = "private attachment from the earlier session"
const rows = (app: App) => JSON.parse(app.storage()[retentionKey] ?? "[]")
const writes = (app: App) => app.requests().filter(request => request.method !== "GET")
async function enabled(app: App, target: string) {
  await app.waitUntil(() => app.shows(target) && app.enabled(target))
}
const detail = (created_at?: string, title = root.title) => ({
  headers: { etag: '"1"' }, body: { session: { ...root, created_at, title } },
})
const stored = (created?: string, pending = false) => ({
  [retentionKey]: JSON.stringify([{
    origin, resource: root.id, actor: root.root_mode_birth_token, created, at: Date.now() - 1000,
    value: {
      revision: "old",
      content: { text, images: [], files: [{ name: "a.txt", parts: [{ path: "", text: "memo" }] }] },
      delivery: pending ? { id } : undefined,
    },
  }]),
})
async function keepPhoto(app: App, label: string) {
  await app.paste("id:message-input", { files: ["./fixtures/icon.png"] })
  await app.waitFor("id:photo-0")
  await app.type("id:message-input", label)
  await enabled(app, "id:save-draft")
  await app.press("id:save-draft")
  await enabled(app, "id:forget-draft")
}

const automaticKey = "lotus.composer.recovery.v1"
const earlierText = "separate unsent text"
function competing() {
  const automatic = { origin, resource: root.id, actor: root.root_mode_birth_token, created: root.created_at,
    at: Date.now() - 500, value: earlierText }
  return { ...stored(root.created_at), [automaticKey]: JSON.stringify([automatic]) }
}

test("a manual copy and an automatic draft stay separate across review, cancel and navigation", async () => {
  const storage = competing()
  const app = await composerApp("one", {}, storage)
  await enabled(app, "id:review-recovery")
  expect(app.value("id:message-input")).toBe("")
  expect(app.enabled("id:message-input")).toBe(false)
  expect(app.enabled("id:restore-draft")).toBe(false)
  expect(app.shows("text:" + earlierText)).toBe(false)
  await app.press("id:review-recovery")
  await app.waitFor("text:" + earlierText)
  await app.press("id:close-dialog")
  await app.press("id:session-two")
  await app.waitFor("text:Second session")
  await enabled(app, "id:draft-exchange")
  expect(app.shows("id:review-recovery")).toBe(false)
  expect([app.storage()[automaticKey], app.storage()[retentionKey]]).toEqual([storage[automaticKey], storage[retentionKey]])
  await app.press("id:session-one")
  await enabled(app, "id:review-recovery")
  await app.press("id:review-recovery")
  await app.waitFor("text:" + earlierText)
  await app.press("id:confirm")
  await enabled(app, "id:restore-draft")
  expect(app.storage()[automaticKey]).toBe(undefined)
  expect(app.storage()[retentionKey]).toBe(storage[retentionKey])
  expect(app.value("id:message-input")).toBe("")
  await app.press("id:restore-draft")
  await app.waitUntil(() => app.value("id:message-input") === text)
  expect(app.shows("id:file-0")).toBe(true)
  expect(writes(app)).toEqual([])
})

test("the first automated text read cannot preempt a delayed retained copy", async () => {
  const storage = competing()
  const app = await composerApp("one", {}, storage, "./DeferredCopiesFixture.tsx")
  await app.waitFor("text:Waiting for copies")
  expect(app.value("id:message-input")).toBe("")
  expect(app.enabled("id:message-input")).toBe(false)
  await app.press("id:release-copies")
  await enabled(app, "id:review-recovery")
  expect(app.shows("text:" + earlierText)).toBe(false)
  expect(app.value("id:message-input")).toBe("")
  expect([app.storage()[automaticKey], app.storage()[retentionKey]]).toEqual([storage[automaticKey], storage[retentionKey]])
  expect(writes(app)).toEqual([])
})

test("reviewing an older backup never authorizes removal of newer text", async () => {
  const app = await composerApp("one", {}, competing(), "./DeferredCopiesFixture.tsx")
  await app.waitFor("text:Waiting for copies")
  await app.press("id:release-copies")
  await enabled(app, "id:review-recovery")
  await app.press("id:replace-backup")
  await app.waitFor("text:Updated backup")
  await app.press("id:review-recovery")
  await app.waitFor("text:" + earlierText)
  await app.press("id:confirm")
  await app.waitFor("id:reload-drafts")
  expect(JSON.parse(app.storage()[automaticKey])[0].value).toBe("newer backup")
  await app.press("id:reload-drafts")
  await enabled(app, "id:review-recovery")
  await app.press("id:review-recovery")
  await app.waitFor("text:newer backup")
  expect(writes(app)).toEqual([])
})

test("an explicit copy survives a reused session ID and birth without replacing either lifetime", async () => {
  const first = await composerApp("one")
  await first.waitFor("text:First session")
  await keepPhoto(first, text)
  const old = rows(first)[0]
  const next = await composerApp("one", { [session]: detail(later) }, first.storage())
  await next.waitFor("text:First session")
  await next.waitFor("text:blocked")
  expect(next.shows("id:restore-draft")).toBe(false)
  expect(next.shows("id:forget-draft")).toBe(false)
  expect(next.value("id:message-input")).toBe("")
  expect(next.shows("id:photo-0")).toBe(false)
  await keepPhoto(next, "a different conversation")
  expect(rows(next).map((row: { created?: string }) => row.created)).toEqual([later, root.created_at])
  expect(rows(next)[1]).toEqual(old)
  const original = await composerApp("one", {}, next.storage())
  await original.waitFor("id:restore-draft")
  await original.press("id:restore-draft")
  await original.waitFor("id:photo-0")
  expect(original.value("id:message-input")).toBe(text)
  await original.press("id:forget-draft")
  await original.press("id:confirm")
  await original.waitUntil(() => rows(original).length === 1)
  expect(rows(original)).toEqual([rows(next)[0]])
  expect(writes(original)).toEqual([])
})

for (const [old, now] of [[root.created_at, later], [root.created_at, undefined], [undefined, root.created_at]]) {
  test("a receipt remains separate from a different or unverified lifetime " + old + " → " + now, async () => {
    const storage = stored(old, true)
    const app = await composerApp("one", { [session]: detail(now) }, storage)
    await app.waitFor("text:First session")
    await app.waitFor("text:blocked")
    expect(app.shows("id:check-delivery")).toBe(false)
    expect(app.shows("id:restart-draft")).toBe(false)
    expect(app.shows("id:restore-draft")).toBe(false)
    await app.press("id:manage-drafts")
    await app.waitFor("id:export-copy-0")
    expect(app.enabled("id:export-copy-0")).toBe(true)
    expect(app.shows("id:discard-copy-0")).toBe(true)
    expect(app.texts().join("").includes(text)).toBe(false)
    await app.press("id:close-drafts")
    expect(app.value("id:message-input")).toBe("")
    expect(app.storage()[retentionKey]).toBe(storage[retentionKey])
    expect(writes(app)).toEqual([])
  })
}

test("two undated observations still allow a local copy to be reviewed and explicitly restored", async () => {
  const app = await composerApp("one", { [session]: detail() }, stored())
  await app.waitFor("id:restore-draft")
  await app.press("id:restore-draft")
  await app.waitFor("id:file-0")
  expect(app.value("id:message-input")).toBe(text)
  expect(app.enabled("id:send")).toBe(false)
  expect(writes(app)).toEqual([])
})

for (const denied of [0, 1, 2]) {
  test("an older copy can be saved separately without send authority, owner refusal at check " + denied, async () => {
    let exporting = false, checks = 0
    const storage = stored(undefined, true)
    const app = await composerApp("", {
      [api + "bootstrap"]: () => exporting && ++checks === denied ? { status: 403 } : bootstrap,
    }, storage, "./DraftBackupFixture.tsx")
    await app.waitFor("id:manage-drafts")
    await app.press("id:manage-drafts")
    await app.waitFor("id:export-copy-0")
    exporting = true
    await app.press("id:export-copy-0")
    await app.waitUntil(() => !app.shows("id:close-drafts"))
    expect(checks).toBe(denied === 1 ? 1 : 2)
    expect(app.shows("text:Lotus-draft-backup.json")).toBe(denied !== 1)
    const written = app.texts("id:saved-copy").join("")
    if (denied) {
      expect(written).toBe("")
      expect(app.shows("text:无法导出草稿，请重试。")).toBe(true)
    } else {
      expect(JSON.parse(written)).toEqual({ version: 1, content: rows(app)[0].value.content, uncertain: true })
    }
    expect(app.storage()[retentionKey]).toBe(storage[retentionKey])
    expect(writes(app)).toEqual([])
  })
}

for (const absent of [true, false]) {
  test("deleting one chat only removes copies of the verified lifetime, confirmed=" + absent, async () => {
    const automatic = "lotus.composer.recovery.v1"
    const [copy] = JSON.parse(stored(later, true)[retentionKey])
    const copies = [copy, { ...copy, created: root.created_at }, { ...copy, actor: "53".repeat(32) },
      { ...copy, created: undefined }].map((item, i) => ({ ...item, value: { ...item.value, revision: String(i) } }))
    const drafts = copies.map(item => ({ ...item, value: item.value.revision }))
    const storage = { [retentionKey]: JSON.stringify(copies), [automatic]: JSON.stringify(drafts) }
    const current = { ...root, created_at: later, parent_session_id: null, running_child_count: 0,
      project_id: null, pinned: false }
    let deleted = false
    const app = await composerApp("", {
      [api + "sessions?kind=root&limit=60&offset=0"]: () => ({
        body: deleted && absent ? { sessions: [], total: 0 }
          : { sessions: [{ ...current, root_mode_birth_token: undefined }], total: 1 },
      }),
      [session]: () => deleted && absent ? { status: 404 } : { headers: { etag: '"4"' }, body: { session: current } },
      ["DELETE " + session]: () => { deleted = true; return { status: 200 } },
    }, storage, "./DraftBackupFixture.tsx")
    await app.waitFor("id:more-one")
    await app.press("id:more-one")
    await app.press("id:actions-one-delete")
    await app.waitFor("id:confirm")
    await app.press("id:confirm")
    const autoRows = () => JSON.parse(app.storage()[automatic] ?? "[]")
    if (absent) {
      await app.waitUntil(() => !app.shows("id:session-one") && rows(app).length < 4 && autoRows().length < 4)
    } else await app.waitFor("text:操作未确认，请刷新会话")
    expect(writes(app).map(request => request.method)).toEqual(["DELETE"])
    expect(rows(app)).toEqual(JSON.parse(storage[retentionKey]).slice(absent ? 1 : 0))
    expect(autoRows()).toEqual(JSON.parse(storage[automatic]).slice(absent ? 1 : 0))
  })
}

for (const outcome of ["one", "both", "partial"]) {
  test("deleting selected rows only forgets each confirmed lifetime: " + outcome, async () => {
    const automatic = "lotus.composer.recovery.v1"
    const first = { ...root, created_at: later, parent_session_id: null, running_child_count: 0,
      project_id: null, pinned: false }
    const second = { ...first, id: "two", title: "Second session", created_at: root.created_at,
      root_mode_birth_token: "52".repeat(32) }
    const sessions = [first, second]
    const [copy] = JSON.parse(stored(later, true)[retentionKey])
    const copies = sessions.flatMap(item => [item.created_at, undefined].map(created =>
      ({ ...copy, resource: item.id, actor: item.root_mode_birth_token, created })))
      .map((item, i) => ({ ...item, value: { ...item.value, revision: String(i) } }))
    const drafts = copies.map(item => ({ ...item, value: item.value.revision }))
    const storage = { [retentionKey]: JSON.stringify(copies), [automatic]: JSON.stringify(drafts) }
    const removed = new Set<string>()
    const routes: Routes = {
      [api + "sessions?kind=root&limit=60&offset=0"]: () => {
        const remaining = sessions.filter(item => !removed.has(item.id))
          .map(item => ({ ...item, root_mode_birth_token: undefined }))
        return { body: { sessions: remaining, total: remaining.length } }
      },
    }
    for (const item of sessions) {
      const url = api + "sessions/" + item.id
      routes[url] = () => removed.has(item.id) ? { status: 404 }
        : { headers: { etag: '"4"' }, body: { session: item } }
      routes["DELETE " + url] = () => {
        if (outcome !== "partial" || item.id === "one") removed.add(item.id)
        return { status: 200 }
      }
    }
    const app = await composerApp("", routes, storage, "./DraftBackupFixture.tsx")
    await app.waitFor("id:session-one")
    await app.press("id:select-sessions")
    await app.press("id:select-session-one")
    if (outcome !== "one") await app.press("id:select-session-two")
    await app.press("id:batch-actions")
    await app.press("id:batch-delete")
    await app.waitFor("id:confirm")
    await app.press("id:confirm")
    const saved = outcome === "both" ? 2 : 1
    await app.waitFor("text:已确认 " + saved + " 项" + (outcome === "partial" ? "，跳过 0 项，未确认 1 项" : ""))
    expect(writes(app).map(request => request.url)).toEqual(outcome === "one" ? [session] : [session, api + "sessions/two"])
    const keep = outcome === "both" ? [1, 3] : [1, 2, 3]
    const expected = (key: keyof typeof storage) => {
      const before = JSON.parse(storage[key])
      return keep.map(i => before[i])
    }
    expect([rows(app), JSON.parse(app.storage()[automatic] ?? "[]")]).toEqual([expected(retentionKey), expected(automatic)])
  })
}

test("deleting selected rows respects the open chat identity when the index omits its birth", async () => {
  const storage = stored(root.created_at, true)
  const current = { ...root, parent_session_id: null, running_child_count: 0, project_id: null, pinned: false }
  let replaced = false
  const app = await composerApp("one", {
    [api + "sessions?kind=root&limit=60&offset=0"]: {
      body: { sessions: [{ ...current, root_mode_birth_token: undefined }], total: 1 },
    },
    [session]: () => ({ headers: { etag: '"4"' },
      body: { session: replaced ? { ...current, root_mode_birth_token: "52".repeat(32) } : current } }),
    ["DELETE " + session]: { status: 200 },
  }, storage, "./DraftBackupFixture.tsx")
  await enabled(app, "id:check-delivery")
  await app.press("id:select-sessions")
  await app.press("id:select-session-one")
  await app.press("id:batch-actions")
  await app.press("id:batch-delete")
  await app.waitFor("id:confirm")
  replaced = true
  await app.press("id:confirm")
  await app.waitUntil(() => !app.shows("id:confirm"))
  expect(writes(app)).toEqual([])
  expect(app.shows("text:已确认 0 项，跳过 1 项，未确认 0 项")).toBe(true)
  expect(app.storage()[retentionKey]).toBe(storage[retentionKey])
})

for (const split of [false, true]) {
  test("a delete cannot discard the previous lifetime in a " + (split ? "split" : "parked") + " composer", async () => {
    const current = { ...root, parent_session_id: null, running_child_count: 0, project_id: null, pinned: false }
    const index = { ...current, root_mode_birth_token: undefined }
    const other = { ...index, id: "two", title: "Second session" }
    let replaced = false, removed = false
    const app = await composerApp(split ? "two" : "one", {
      [api + "sessions?kind=root&limit=60&offset=0"]: {
        body: { sessions: [index, other], total: 2 },
      },
      [session]: () => removed ? { status: 404 } : { headers: { etag: '"4"' },
        body: { session: replaced ? { ...current, root_mode_birth_token: "52".repeat(32) } : current } },
      ["DELETE " + session]: () => { removed = true; return { status: 200 } },
    }, {}, "./DraftBackupFixture.tsx")
    const editor = split ? "id:split-text" : "id:main-text"
    await app.waitFor("id:session-one")
    if (split) {
      await enabled(app, "id:open-split")
      await app.press("id:open-split")
      await app.waitFor("text:Split First session")
    } else await app.waitUntil(() => app.count("text:First session") === 2)
    await app.type(editor, text)
    if (!split) {
      await app.press("id:session-two")
      await app.waitUntil(() => app.count("text:Second session") === 2)
      await app.press("id:select-sessions")
      await app.press("id:select-session-one")
      await app.press("id:batch-actions")
      await app.press("id:batch-delete")
    } else {
      await app.press("id:more-one")
      await app.press("id:actions-one-delete")
    }
    await app.waitFor("id:confirm")
    replaced = true
    await app.press("id:confirm")
    await app.waitUntil(() => !app.shows("id:confirm"))
    expect(writes(app)).toEqual([])
    if (!split) {
      replaced = false
      await enabled(app, "id:session-one")
      await app.press("id:session-one")
    }
    expect(app.value(editor)).toBe(text)
  })
}

for (const parked of [false, true]) {
  test("a replacement cannot be deleted before reviewing the detached " + (parked ? "receipt" : "side question"), async () => {
    const current = { ...root, parent_session_id: null, running_child_count: 0, project_id: null, pinned: false }
    const index = { ...current, root_mode_birth_token: undefined }
    const other = { ...index, id: "two", title: "Second session" }
    let replaced = false, removed = false
    const app = await composerApp("one", {
      [api + "sessions?kind=root&limit=60&offset=0"]: () => ({
        body: { sessions: removed ? [other] : [index, other], total: removed ? 1 : 2 },
      }),
      [session]: () => removed ? { status: 404 } : { headers: { etag: '"4"' },
        body: { session: replaced ? { ...current, root_mode_birth_token: "52".repeat(32) } : current } },
      ["DELETE " + session]: () => { removed = true; return { status: 200 } },
    }, {}, "./DraftBackupFixture.tsx")
    await app.waitUntil(() => app.count("text:First session") === 2)
    await app.press(parked ? "id:stage-retry" : "id:stage-side")
    replaced = true
    await app.press("id:reload-chat")
    await app.waitFor("id:drop-detached")
    await app.waitUntil(() => app.count("text:First session") === 2)
    if (parked) {
      await app.press("id:session-two")
      await app.waitUntil(() => app.count("text:Second session") === 2)
      await app.press("id:select-sessions")
      await app.press("id:select-session-one")
      await app.press("id:batch-actions")
      await app.press("id:batch-delete")
      await app.waitFor("id:confirm")
      await app.press("id:confirm")
      await app.waitUntil(() => !app.shows("id:confirm"))
      expect(writes(app)).toEqual([])
      await app.press("id:session-one")
      await app.waitFor("id:detached-delivery-unknown")
    } else {
      await app.press("id:more-one")
      expect(app.enabled("id:actions-one-delete")).toBe(false)
      await app.press("id:more-one")
      expect(app.shows("id:copy-detached")).toBe(true)
    }
    await app.press("id:drop-detached")
    await app.press("id:confirm")
    await app.waitUntil(() => !app.shows("id:drop-detached"))
    expect(writes(app)).toEqual([])
    await app.press("id:more-one")
    await app.press("id:actions-one-delete")
    await app.press("id:confirm")
    await app.waitUntil(() => !app.shows("id:session-one"))
    expect(writes(app).map(request => request.method)).toEqual(["DELETE"])
  })
}

for (const when of ["before history", "after history", "missing creation time", "owner denied"]) {
  test("delivery check keeps the original receipt on a lifetime change " + when, async () => {
    let checking = false, historyReads = 0
    const storage = stored(root.created_at, true)
    const app = await composerApp("one", {
      [api + "bootstrap"]: () => checking && when === "owner denied" ? { status: 403 } : bootstrap,
      [session]: () => {
        if (checking && when === "missing creation time") return detail()
        return detail(checking && (when === "before history" || historyReads) ? later : root.created_at)
      },
      [history]: () => {
        if (checking) historyReads++
        return { body: { session_id: "one", messages: [{ id, role: "user", content: text, created_at: later }] } }
      },
    }, storage)
    await enabled(app, "id:check-delivery")
    checking = true
    await app.press("id:check-delivery")
    await app.waitUntil(() => app.shows("id:draft-error") || !app.storage()[retentionKey])
    expect(app.storage()[retentionKey]).toBe(storage[retentionKey])
    expect(historyReads).toBe(when === "after history" ? 1 : 0)
    expect(writes(app)).toEqual([])
    checking = false
    await enabled(app, "id:check-delivery")
    await app.press("id:check-delivery")
    await app.waitUntil(() => !app.storage()[retentionKey])
    expect(app.shows("id:restart-draft")).toBe(false)
    expect(writes(app)).toEqual([])
  })
}

test("a late history response cannot settle a receipt after leaving and reopening the same chat", async () => {
  let delay = false, release: (() => void) | undefined
  const storage = stored(root.created_at, true)
  const app = await composerApp("one", {
    [history]: async () => {
      if (delay) {
        delay = false
        await new Promise<void>((resolve) => { release = resolve })
      }
      return { body: { session_id: "one", messages: [{ id, role: "user", content: text, created_at: later }] } }
    },
  }, storage)
  await enabled(app, "id:check-delivery")
  delay = true
  await app.press("id:check-delivery")
  await app.waitUntil(() => !!release)
  try {
    await app.press("id:session-two")
    await app.waitFor("text:Second session")
    await app.press("id:session-one")
    await app.waitFor("id:check-delivery")
  } finally {
    release!()
  }
  await app.waitUntil(() => !app.storage()[retentionKey] ||
    (app.shows("id:check-delivery") && app.enabled("id:check-delivery")))
  expect(app.storage()[retentionKey]).toBe(storage[retentionKey])
  expect(writes(app)).toEqual([])
})

test("an unsuccessful send in memory does not give a replacement session the check or retry action", async () => {
  let created = root.created_at
  const app = await composerApp("one", {
    [session]: () => detail(created),
    ["POST " + api + "chat"]: { error: "offline" },
  })
  await app.waitFor("text:First session")
  await app.type("id:message-input", text)
  await enabled(app, "id:send")
  await app.press("id:send")
  await app.waitFor("id:check-delivery")
  await app.press("id:session-two")
  await app.waitFor("text:Second session")
  created = later
  await app.press("id:session-one")
  await app.waitFor("text:First session")
  expect(app.shows("id:check-delivery")).toBe(false)
  expect(app.shows("id:restart-draft")).toBe(false)
  expect(app.value("id:message-input")).toBe("")
  expect(app.shows("text:blocked")).toBe(true)
  expect(rows(app)).toEqual([])
  expect(writes(app).length).toBe(1)
})

test("a saved copy cannot be delivered if its session changes while rechecking the owner", async () => {
  let replace = false, created = root.created_at
  const app = await composerApp("one", {
    [session]: () => detail(created),
    [api + "bootstrap"]: () => {
      if (replace) created = later
      return bootstrap
    },
  })
  await app.waitFor("text:First session")
  await keepPhoto(app, text)
  const storage = app.storage()[retentionKey]
  await enabled(app, "id:send")
  replace = true
  await app.press("id:send")
  await app.waitUntil(() => writes(app).length > 0 || (created === later && app.enabled("id:send")))
  expect(writes(app)).toEqual([])
  expect(app.storage()[retentionKey]).toBe(storage)
  expect(app.shows("id:photo-0")).toBe(true)
  expect(app.value("id:message-input")).toBe(text)
})

test("an in-memory retry checks the actual session before resending a photo", async () => {
  let replace = false, created = root.created_at
  const app = await composerApp("one", {
    [session]: () => detail(created),
    [api + "bootstrap"]: () => {
      if (replace) created = later
      return bootstrap
    },
    ["POST " + api + "chat"]: { error: "offline" },
  })
  await app.waitFor("text:First session")
  await app.paste("id:message-input", { files: ["./fixtures/icon.png"] })
  await app.waitFor("id:photo-0")
  await enabled(app, "id:send")
  await app.press("id:send")
  await enabled(app, "id:check-delivery")
  await enabled(app, "id:send")
  replace = true
  await app.press("id:send")
  await app.waitUntil(() => app.enabled("id:check-delivery") || writes(app).length > 1)
  expect(writes(app).length).toBe(1)
  expect(app.shows("id:photo-0")).toBe(true)
  expect(rows(app)).toEqual([])
  replace = false
  created = root.created_at
  await app.press("id:send")
  await app.waitUntil(() => writes(app).length === 2)
  expect(writes(app)[1].body).toBe(writes(app)[0].body)
})

for (const when of ["before", "during"]) {
  test("a queued message is not withdrawn after replacement " + when + " the queue read", async () => {
    let created = root.created_at, checking = false
    const app = await composerApp("one", {
      [session]: () => detail(created, created === later ? "New session" : root.title),
      [session + "/guidance"]: () => {
        if (checking) created = later
        return { body: { messages: [{ id, text, mode: "after_run" }] } }
      },
      ["DELETE " + session + "/guidance/" + id]: { status: 204 },
    })
    await enabled(app, "id:withdraw-" + id)
    checking = true
    if (when === "before") created = later
    await app.press("id:withdraw-" + id)
    await app.waitFor("text:New session")
    expect(writes(app)).toEqual([])
    expect(app.shows("id:restore-withdrawn")).toBe(false)
  })
}

for (const when of ["before reading", "after reading"]) {
  test("a withdrawn image is not recovered into a recycled session " + when, async () => {
    let pending = true, recovering = false, downloads = 0
    const item = { id: "photo", text, mode: "after_run", images: ["image.gif"] }
    const gif = "GIF89a\x01\x00\x01\x00\x00\x00\x00,\x00\x00\x00\x00\x01\x00\x01\x00\x00\x02\x02D\x01\x00;"
    const routes: Routes = {
      [session]: () => detail(recovering && (when === "before reading" || downloads) ? later : root.created_at,
        pending ? root.title : "Withdrawal complete"),
      [session + "/guidance"]: () => ({ body: { messages: pending ? [item] : [] } }),
      ["DELETE " + session + "/guidance/photo"]: () => {
        pending = false
        return { status: 204 }
      },
      [session + "/attachments/image.gif"]: () => {
        if (recovering) downloads++
        return { headers: { "Content-Type": "image/gif", "Content-Length": String(gif.length) }, body: gif }
      },
    }
    const app = await composerApp("one", routes)
    await app.waitFor("id:withdraw-photo")
    await app.press("id:withdraw-photo")
    await app.waitFor("text:Withdrawal complete")
    await enabled(app, "id:restore-withdrawn")
    recovering = true
    await app.press("id:restore-withdrawn")
    await app.waitUntil(() => app.enabled("id:restore-withdrawn") || app.shows("id:photo-0"))
    expect(app.value("id:message-input")).toBe("")
    expect(app.shows("id:photo-0")).toBe(false)
    expect(downloads).toBe(when === "before reading" ? 0 : 1)
    recovering = false
    await app.press("id:restore-withdrawn")
    await app.waitFor("id:photo-0")
    expect(app.value("id:message-input")).toBe(text)
    expect(writes(app).length).toBe(1)
  })
}
