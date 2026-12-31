import { expect, test, type App } from "nsh/test"
import { api, composerApp, origin, root } from "./composerHarness"
import { historyTarget, member } from "./SessionBatch"

const url = api + "sessions/one"
const index = api + "sessions?kind=root&limit=60&offset=0"
const first = { ...root, parent_session_id: null, running_child_count: 0, project_id: null, pinned: false }
const listed = { ...first, root_mode_birth_token: undefined, root_mode_transition_epoch: undefined }
const other = { ...listed, id: "two", title: "Second session" }
const changed = "52".repeat(32)
const editorText = "Unsaved original"
const writes = (app: App) => app.requests().filter(r => r.method !== "GET").map(r => r.method)
type Pane = "active" | "parked" | "split" | "unseen" | "unavailable"
type Missing = "birth" | "creation" | "both" | "none"

async function arrange(pane: Pane, missing: Missing) {
  const observed = {
    ...first,
    ...(missing === "birth" || missing === "both"
      ? { root_mode_birth_token: undefined, root_mode_transition_epoch: undefined } : {}),
    ...(missing === "creation" || missing === "both" ? { created_at: undefined } : {}),
  }
  const state = { ready: false, removed: false, pinned: false, birth: first.root_mode_birth_token, after: first.root_mode_birth_token }
  const app = await composerApp(pane === "split" || pane === "unseen" ? "two" : "one", {
    [index]: () => ({ body: { sessions: state.removed ? [other] : [listed, other], total: state.removed ? 1 : 2 } }),
    [url]: () => {
      if (!state.ready && pane === "unavailable") return { status: 503 }
      if (state.removed) return { status: 404 }
      return {
        headers: { etag: state.pinned ? '"9"' : '"8"' },
        body: { session: state.ready
          ? { ...first, pinned: state.pinned, root_mode_birth_token: state.pinned ? state.after : state.birth }
          : observed },
      }
    },
    ["DELETE " + url]: () => { state.removed = true; return { status: 200 } },
    ["PATCH " + url]: () => {
      state.pinned = true
      return { headers: { etag: '"9"' }, body: {} }
    },
  }, {}, "./DraftBackupFixture.tsx")
  await app.waitFor("id:session-one")
  if (pane === "split") {
    await app.press("id:open-split")
    await app.waitFor("text:Split First session")
  } else if (pane === "unavailable") await app.waitFor("text:Bamboo 返回 HTTP 503")
  else if (pane !== "unseen") await app.waitUntil(() => app.count("text:First session") === 2)
  const editor = pane === "split" ? "id:split-text" : "id:main-text"
  if (pane !== "unseen" && pane !== "unavailable") await app.type(editor, editorText)
  if (pane === "parked" || pane === "unavailable") {
    await app.press("id:session-two")
    await app.waitUntil(() => app.count("text:Second session") === 2)
  }
  state.ready = true
  return { app, state, editor }
}

// Protected actions must stay disabled, so wait only for their controls to mount.
async function openRowMenu(app: App) {
  await app.press("id:more-one")
  await app.waitFor("id:actions-one-delete")
}

async function openAction(app: App, action: "row" | "delete" | "pin") {
  if (action === "row") {
    await openRowMenu(app)
    if (!app.enabled("id:actions-one-delete")) {
      await app.press("id:more-one")
      return false
    }
    await app.press("id:actions-one-delete")
  } else {
    await app.press("id:select-sessions")
    await app.waitFor("id:select-session-one")
    if (!app.enabled("id:select-session-one")) {
      await app.waitFor("id:batch-cancel")
      await app.press("id:batch-cancel")
      await app.waitFor("id:session-one")
      return false
    }
    await app.press("id:select-session-one")
    await app.waitUntil(() => app.shows("id:batch-actions") && app.enabled("id:batch-actions"))
    await app.press("id:batch-actions")
    const option = "id:batch-" + action
    await app.waitFor(option)
    const row = app.layout(option)!
    expect(row.hidden || row.clipped).toBe(false)
    expect(row.width > 0 && row.height >= 32).toBe(true)
    if (action === "pin") {
      // On a locked Mac, NSH 0.11.1 can deliver a center press above the first row.
      await app.press(option, { position: { x: row.width / 2, y: row.height * 0.75 } })
    } else await app.press(option)
  }
  await app.waitFor("id:confirm")
  if (action !== "row") {
    const labels = app.texts()
    expect(app.texts("id:confirm")).toEqual([action === "pin" ? "确认置顶" : "确认删除"])
    expect(labels.includes(action === "pin" ? "置顶 1 个会话" : "删除 1 个会话")).toBe(true)
    expect(labels.some(text => text.endsWith("First session · one"))).toBe(true)
    expect(writes(app)).toEqual([])
  }
  return true
}

for (const pane of ["active", "parked", "split"] as const)
  for (const missing of ["birth", "creation", "both"] as const)
    test("an incomplete Root detail cannot be upgraded at deletion in " + pane + " with missing " + missing, async () => {
      const { app, state, editor } = await arrange(pane, missing)
      const reached = await openAction(app, pane === "parked" ? "delete" : "row")
      if (reached) {
        await app.press("id:confirm")
        await app.waitUntil(() => !app.shows("id:confirm"))
      }
      expect(writes(app)).toEqual([])
      expect(reached).toBe(false)
      if (pane === "parked") {
        state.ready = false
        await app.press("id:session-one")
        await app.waitUntil(() => app.count("text:First session") === 2)
      }
      expect(app.value(editor)).toBe(editorText)
    })

for (const pane of ["active", "parked", "split"] as const)
  test("a batch pin cannot target a replacement after confirmation in " + pane, async () => {
    const { app, state } = await arrange(pane, "none")
    expect(await openAction(app, "pin")).toBe(true)
    state.birth = changed
    await app.press("id:confirm")
    await app.waitUntil(() => !app.shows("id:confirm"))
    expect(writes(app)).toEqual([])
    expect(app.shows("text:已确认 0 项，跳过 1 项，未确认 0 项")).toBe(true)
  })

for (const pane of ["unseen", "parked"] as const)
  test("a batch pin cannot count a replacement in the readback for " + pane, async () => {
    const { app, state } = await arrange(pane, "none")
    expect(await openAction(app, "pin")).toBe(true)
    state.after = changed
    await app.press("id:confirm")
    await app.waitUntil(() => !app.shows("id:confirm"))
    expect(writes(app)).toEqual(["PATCH"])
    const patch = app.requests().find(r => r.method === "PATCH")!
    expect(patch.url).toBe(url)
    expect(JSON.parse(patch.body!)).toEqual({ pinned: true })
    expect(app.shows("text:已确认 0 项，跳过 0 项，未确认 1 项")).toBe(true)
  })

for (const pane of ["unseen", "unavailable", "active", "parked", "split"] as const)
  test("a fresh Root detail may authorize one deletion from " + pane, async () => {
    const { app } = await arrange(pane, "none")
    expect(await openAction(app, pane === "split" || pane === "active" ? "row" : "delete")).toBe(true)
    await app.press("id:confirm")
    await app.waitUntil(() => !app.shows("id:confirm") && !app.shows("id:session-one"))
    expect(writes(app)).toEqual(["DELETE"])
  })

test("an empty lifetime survives parking and separates the main and side drafts on return", async () => {
  const { app } = await arrange("active", "both")
  await app.press("id:stage-side")
  await app.press("id:session-two")
  await app.waitUntil(() => app.count("text:Second session") === 2)
  await app.press("id:session-one")
  await app.waitFor("id:drop-detached")
  await app.waitUntil(() => app.count("text:First session") === 2)
  expect(app.value("id:main-text")).toBe("")
  expect(app.shows("id:copy-detached")).toBe(true)
  await openRowMenu(app)
  expect(app.enabled("id:actions-one-delete")).toBe(false)
  await app.press("id:more-one")
  await app.press("id:drop-detached")
  await app.waitFor("id:confirm")
  await app.press("id:cancel")
  expect(app.shows("id:drop-detached")).toBe(true)
  expect(writes(app)).toEqual([])
})

test("an editor with no successful detail can still bind on its first successful read", async () => {
  const { app } = await arrange("unavailable", "none")
  await app.press("id:session-one")
  await app.waitUntil(() => app.count("text:First session") === 2)
  expect(app.shows("id:drop-detached")).toBe(false)
  await openRowMenu(app)
  expect(app.enabled("id:actions-one-delete")).toBe(true)
  expect(writes(app)).toEqual([])
})

test("only an unwitnessed Root may learn its birth on a later read, and local JSONL has no birth", () => {
  const seen = { created: first.created_at }
  const known = { ...seen, birth: first.root_mode_birth_token }
  expect(!!member(origin, listed)).toBe(true)
  expect(member(origin, listed, [known])?.birth).toBe(known.birth)
  expect(member(origin, first, [seen])).toBe(null)
  expect(member(origin, listed, [known, seen])).toBe(null)
  expect(member(origin, listed, [seen, known])).toBe(null)
  const local = { ...listed, id: "local-chat-456a4efa-dc7c-42e2-b5ef-b9c1383a824a", chat_transport: "local-jsonl" }
  expect(!!historyTarget(origin, local, undefined, [seen])).toBe(true)
  expect(historyTarget(origin, local, undefined, [known])).toBe(null)
  expect(member(origin, local)).toBe(null)
})
