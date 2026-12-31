import { expect, open, test, type App } from "nsh/test"
import { chooseSplit } from "./chatMenuHarness"

const base = "http://127.0.0.1:19346", api = base + "/api/v1/"
const list = api + "sessions?kind=root&limit=60&offset="
const root = {
  id: "one", title: "第一条", created_at: "2026-04-19T12:00:00Z", kind: "root", pinned: false,
  title_version: 7, title_generated: true, parent_session_id: null, project_id: null,
  root_mode_birth_token: "ac".repeat(32), root_mode_transition_epoch: 2, permission_mode: "default",
  activity: "idle", is_running: false, has_pending_question: false, thinking_mode: "standard",
  root_orchestration_only: false, execution_compatibility: { execution_allowed: true }, model: "alpha", provider: "local",
}
const second = { ...root, id: "two", title: "第二条", root_mode_birth_token: "bd".repeat(32) }
const etag = '"9007199254740997"', next = '"9007199254740998"'
const renamed = "Renamed"
const detail = (session: unknown, version = etag) => ({ headers: { etag: version }, body: { session } })
function history(id: string) {
  const body = {
    session_id: id, projection: "messages", is_delta: false, truncated: false, total_message_count: 1,
    messages: [{ id: "reply", role: "assistant", content: id + " 正文", created_at: root.created_at }],
  }
  return {
    [api + "respond/" + id + "/pending"]: { body: { has_pending_question: false } },
    [api + "history/" + id]: { body },
    [api + "sessions/" + id + "/history?projection=messages"]: { body },
  }
}

type Operation = "pin" | "unpin" | "rename"
type Pane = "active" | "inactive" | "split" | "paged" | "drawer"

async function chooseRowAction(app: App, id: string, key: "rename" | "pin" | "delete") {
  const action = "id:actions-" + id + "-" + key
  const trigger = "id:more-" + id
  await app.waitUntil(() => app.shows(trigger) && app.enabled(trigger))
  await app.press(trigger)
  // AppKit mounts the popover content separately from the trigger press.
  await app.waitUntil(() => app.shows(action) && app.enabled(action))
  await app.press(action)
}

async function submit(app: App, id: string, op: Operation) {
  await chooseRowAction(app, id, op === "rename" ? "rename" : "pin")
  if (op === "rename") {
    await app.clear("id:rename")
    await app.type("id:rename", renamed)
    await app.submit("id:rename")
  }
}

async function start(op: Operation, pane: Pane, patch: "lost" | "ok" | "denied" | "timeout" = "lost", locale = "zh-CN", indexBirth?: null) {
  const before = { ...(pane === "active" ? root : second), pinned: op === "unpin" }
  const id = before.id, url = api + "sessions/" + id
  const saved = op === "rename" ? { ...before, title: renamed, title_version: 8 } : { ...before, pinned: !before.pinned }
  const rows = [root, second].map(row => ({
    ...(row.id === id ? before : row), root_mode_birth_token: indexBirth, root_mode_transition_epoch: undefined,
  }))
  const state = {
    status: patch === "ok" ? 503 : 403, writes: 0, reads: 0, delay: 0, actual: {} as object, version: next,
    page: {} as object, total: 2,
  }
  const app = await open("./App.tsx", {
    width: pane === "drawer" ? 620 : 1420, height: pane === "drawer" ? 680 : 850, platform: "macos",
    storage: {
      "lotus.backend": base, ["lotus.session." + base]: "one", "lotus.preferences.v1": JSON.stringify({ locale }),
      "lotus.layout.v1": JSON.stringify({ left: 208 }),
    },
    network: {
      [list + "0"]: () => ({ body: { sessions: pane === "paged" ? rows.slice(0, 1) : rows, total: state.total } }),
      [list + "1"]: () => ({ body: { sessions: [{ ...rows[1], ...state.page }], total: state.total } }),
      [api + "execute/defaults"]: { body: { provider: "local", model: "alpha" } },
      [base + "/v1/bamboo/provider-catalog"]: { body: { providers: [], models: [] } },
      ...history("one"), ...history("two"),
      [api + "sessions/one"]: detail(root),
      [api + "sessions/two"]: detail(second),
      ["PATCH " + api + "sessions/one"]: { error: "offline" },
      [url]: () => {
        if (!state.writes) return detail(before)
        state.reads++
        return state.status ? { status: state.status } :
          { ...detail({ ...saved, ...state.actual }, state.version), delay: state.delay }
      },
      ["PATCH " + url]: () => {
        state.writes++
        if (patch === "denied") return { status: 403 }
        if (patch === "timeout") return { status: 408 }
        return patch === "lost" ? { error: "offline" } : detail(saved, next)
      },
    },
  })
  await app.waitFor("text:one 正文")
  await app.waitUntil(() => app.enabled("id:permission"))
  if (pane === "split") {
    await chooseSplit(app)
    await app.waitFor("text:two 正文")
  } else {
    await app.type("id:message-input", "保留未发稿")
    if (pane === "paged") await app.press("id:sessions-more")
    if (pane === "drawer") await app.press("id:toggle-nav")
  }
  await app.waitFor("id:session-" + id)
  const start = app.requests().length
  await submit(app, id, op)
  await app.waitUntil(() => state.writes > 0 && app.enabled(id === "one" ? "id:session-two" : "id:session-one"))
  const writes = () => app.requests().slice(start).filter(r => r.method !== "GET")
  expect(writes().length).toBe(1)
  expect(new Headers(writes()[0].headers).get("if-match")).toBe(etag)
  expect(state.reads).toBe(patch === "ok" ? 2 : patch === "denied" ? 0 : 1)
  const check = "id:sidebar-check-" + id, dismiss = "id:sidebar-dismiss-" + id
  expect(app.shows(check)).toBe(patch !== "denied")
  return { app, check, dismiss, state, writes, url, id }
}

for (const [op, pane] of [
  ["pin", "inactive"], ["unpin", "paged"], ["rename", "split"], ["rename", "active"],
] as const)
  test("manual " + op + " check after lost PATCH and forbidden GET in " + pane, async () => {
    const { app, check, state, writes, url, id } = await start(op, pane)
    expect(app.shows("text:再次核对")).toBe(true)
    if (op !== "rename")
      expect(app.texts().some(label => label.includes("暂时无法确认会话置顶状态"))).toBe(true)
    const offset = app.requests().length
    for (const code of [403, 503, 0]) {
      state.status = code
      const reads = state.reads
      await app.press(check)
      await app.waitUntil(() => state.reads > reads && (code ? app.enabled(check) : !app.shows(check)))
      expect(state.reads).toBe(reads + 1)
    }
    const requests = app.requests().slice(offset)
    // A selected pane also refreshes its guidance after learning a new ETag.
    const details = requests.filter(r => r.url === url)
    expect(details.length).toBe(3)
    for (const req of details) expect(new Headers(req.headers).get("cache-control")).toBe("no-cache")
    const selected = pane === "active" || pane === "split"
    expect(requests.every(r => r.method === "GET" &&
      (r.url === url || (selected && r.url === url + "/guidance")))).toBe(true)
    expect(writes().length).toBe(1)
    expect(app.shows("text:one 正文")).toBe(true)
    expect(app.shows("text:two 正文")).toBe(pane === "split")
    if (pane !== "split") expect(app.value("id:message-input")).toBe("保留未发稿")
    expect(app.shows("id:session-" + id)).toBe(true)
    expect(app.shows("text:Bamboo 返回 HTTP 403")).toBe(false)
    if (op === "rename") expect(app.count("text:" + renamed) >= 2).toBe(true)
    else {
      await app.press("id:more-" + id)
      expect(app.shows("text:取消置顶")).toBe(op === "pin")
    }
  })

test("manual check is available after a successful PATCH and both detail failures", async () => {
  const { app, state, writes, check } = await start("pin", "inactive", "ok")
  state.status = 0
  await app.press(check)
  await app.waitUntil(() => !app.shows(check))
  expect(state.reads).toBe(3)
  expect(writes().length).toBe(1)
})

async function refreshFirstPage(app: App) {
  await app.press("id:new-options-button")
  await app.press("id:new-options-refresh")
  await app.waitUntil(() => !app.shows("id:session-two"))
}

for (const change of ["unchanged", "created", "birth", "complete"] as const)
  test("a pending unpin after the index returns to page one with " + change, async () => {
    const { app, state, check, writes } = await start("unpin", "paged")
    if (change === "complete") state.total = 1
    if (change === "created") state.page = { created_at: "2026-05-13T12:14:01Z" }
    if (change === "birth") state.page = { root_mode_birth_token: "e1".repeat(32) }
    await refreshFirstPage(app)
    expect(app.shows(check)).toBe(change !== "complete")
    if (change !== "complete") {
      expect(app.enabled(check)).toBe(false)
      await app.press("id:sessions-more")
      await app.waitFor("id:session-two")
      expect(app.shows(check)).toBe(change === "unchanged")
    }
    expect(state.reads).toBe(1)
    if (change === "unchanged") {
      expect(app.enabled(check)).toBe(true)
      state.status = 0
      await app.press(check)
      await app.waitUntil(() => !app.shows(check))
      await app.press("id:more-two")
      expect(app.shows("text:取消置顶")).toBe(false)
      expect(state.reads).toBe(2)
    }
    expect(app.shows("text:one 正文")).toBe(true)
    expect(app.shows("text:two 正文")).toBe(false)
    expect(app.value("id:message-input")).toBe("保留未发稿")
    expect(writes().length).toBe(1)
  })

test("a partial refresh retires an inflight check even when the same row returns before its response", async () => {
  const { app, state, check, writes } = await start("unpin", "paged")
  state.status = 0
  state.delay = 1400
  await app.press(check)
  await app.waitUntil(() => state.reads === 2)
  await refreshFirstPage(app)
  await app.press("id:sessions-more")
  await app.waitFor("id:session-two")
  await app.wait(1500)
  expect(app.shows(check)).toBe(true)
  expect(app.enabled(check)).toBe(true)
  await app.press("id:more-two")
  expect(app.shows("text:取消置顶")).toBe(true)
  expect(state.reads).toBe(2)
  expect(writes().length).toBe(1)
})

test("a denied PATCH never offers to check an accepted edit", async () => {
  const { app, dismiss, writes } = await start("rename", "inactive", "denied")
  expect(app.shows(dismiss)).toBe(false)
  expect(writes().length).toBe(1)
})

test("an unconfirmed rename leaves the editor and protects just that row in batch selection", async () => {
  const { app, state, writes, check } = await start("rename", "inactive")
  expect(app.shows("id:rename")).toBe(false)
  expect(app.shows("id:session-two")).toBe(true)
  await app.press("id:select-sessions")
  expect(app.enabled("id:select-session-one")).toBe(true)
  expect(app.enabled("id:select-session-two")).toBe(false)
  state.status = 0
  await app.press(check)
  await app.waitUntil(() => !app.shows(check))
  expect(app.enabled("id:select-session-two")).toBe(true)
  expect(app.shows("text:" + renamed)).toBe(true)
  expect(writes().length).toBe(1)
})

for (const op of ["pin", "rename"] as const)
  test("manual " + op + " check never accepts an old, conflicting or unrelated detail", async () => {
    const { app, state, writes, check, dismiss } = await start(op, "inactive")
    state.status = 0
    for (const [version, actual] of [
      [etag, {}], ['"9007199254740999"', {}], ['W/' + next, {}],
      [next, { id: "other" }], [next, { project_id: "moved" }],
      [next, { created_at: "2026-12-30T11:22:33Z" }], [next, { root_mode_birth_token: "e1".repeat(32) }],
      [next, { root_mode_transition_epoch: 3 }], [next, { title_version: 9 }], [next, { title_generated: false }],
      [next, { pinned: op !== "pin" }], [next, { title: "Unrelated" }],
    ] as const) {
      state.version = version
      state.actual = actual
      const reads = state.reads
      await app.press(check)
      await app.waitUntil(() => state.reads > reads && (!app.shows(check) || app.enabled(check)))
      expect(app.shows(check)).toBe(true)
      expect(app.shows("text:" + renamed)).toBe(false)
      expect(app.shows("text:Unrelated")).toBe(false)
      expect(state.reads).toBe(reads + 1)
    }
    await app.press(dismiss)
    expect(app.shows(check)).toBe(false)
    await app.press("id:more-two")
    expect(app.shows("text:取消置顶")).toBe(false)
    expect(app.enabled("id:actions-two-pin")).toBe(true)
    expect(writes().length).toBe(1)
  }, 60000)

test("closing a delayed check ignores the old response without locking navigation", async () => {
  const { app, state, writes, check, dismiss } = await start("pin", "inactive")
  await app.press("id:more-two")
  expect(app.enabled("id:actions-two-pin")).toBe(false)
  expect(app.enabled("id:actions-two-rename")).toBe(false)
  await app.press("id:more-two")
  state.status = 0
  state.delay = 800
  await app.press(check)
  await app.waitUntil(() => state.reads === 2)
  expect(app.enabled(check)).toBe(false)
  expect(app.enabled("id:session-two")).toBe(true)
  await app.press(dismiss)
  await app.wait(950)
  expect(app.shows(check)).toBe(false)
  await app.press("id:more-two")
  expect(app.shows("text:取消置顶")).toBe(false)
  expect(writes().length).toBe(1)
})

test("a check survives navigation and a settings round trip without selecting its row", async () => {
  const { app, state, writes, check } = await start("rename", "inactive")
  await app.press("id:settings")
  await app.waitFor("id:settings-back")
  await app.press("id:settings-back")
  await app.waitFor(check)
  expect(state.reads).toBe(1)
  expect(app.shows("text:one 正文")).toBe(true)
  state.status = 0
  await app.press(check)
  await app.waitUntil(() => !app.shows(check))
  expect(app.shows("text:one 正文")).toBe(true)
  expect(app.shows("text:two 正文")).toBe(false)
  expect(app.value("id:message-input")).toBe("保留未发稿")
  expect(app.count("text:" + renamed)).toBe(1)
  expect(writes().length).toBe(1)
})

test("reopening the floating sidebar on a narrow screen neither activates nor checks a pending row", async () => {
  const { app, state, check, writes } = await start("unpin", "drawer")
  await app.press("id:collapse")
  await app.waitUntil(() => !app.shows("id:navigation"))
  expect(app.shows(check)).toBe(false)
  expect(app.value("id:message-input")).toBe("保留未发稿")
  await app.press("id:toggle-nav")
  await app.waitFor(check)
  expect(state.reads).toBe(1)
  expect(app.layout(check)?.clipped).toBe(false)
  state.status = 0
  await app.press(check)
  await app.waitUntil(() => !app.shows(check))
  await app.press("id:collapse")
  expect(app.shows("text:one 正文")).toBe(true)
  expect(app.shows("text:two 正文")).toBe(false)
  expect(state.reads).toBe(2)
  expect(writes().length).toBe(1)
})

test("after changing sessions a late read cannot update the new editor and the original remains checkable", async () => {
  const { app, state, check, writes } = await start("rename", "active", "timeout")
  state.status = 0
  state.delay = 800
  await app.press(check)
  await app.waitUntil(() => state.reads === 2)
  await app.press("id:session-two")
  await app.waitFor("text:two 正文")
  await app.waitUntil(() => !app.shows(check) || app.enabled(check))
  expect(app.shows(check)).toBe(true)
  expect(app.shows("text:" + renamed)).toBe(false)
  expect(app.value("id:message-input")).toBe("")
  state.delay = 0
  await app.press(check)
  await app.waitUntil(() => !app.shows(check))
  expect(app.shows("text:two 正文")).toBe(true)
  expect(app.count("text:" + renamed)).toBe(1)
  expect(writes().length).toBe(1)
})

// The ordinary list omits the birth token. A detail seen in either pane is
// stronger evidence, including a field missing from that earlier detail.
for (const pane of ["inactive", "split"] as const)
  for (const field of ["created", "birth", "unchanged"] as const)
    test(pane + " detail witness must match before a sidebar write: " + field, async () => {
      // The index and history can both render before either pane has read session two.
      const loaded = { ...second, model: "beta" }
      const observed = {
        ...loaded,
        ...(field === "created" ? { created_at: undefined } : {}),
        ...(field === "birth" ? { root_mode_birth_token: undefined, root_mode_transition_epoch: undefined } : {}),
      }
      const rows = [root, second].map(row => ({ ...row, root_mode_birth_token: undefined, root_mode_transition_epoch: undefined }))
      let submitted = false, loadingDetail = false
      let release!: () => void
      const gate = new Promise<void>((resolve) => { release = resolve })
      const app = await open("./App.tsx", {
        platform: "macos", width: 1420, height: 850,
        storage: { "lotus.backend": base, ["lotus.session." + base]: "one" },
        network: {
          [list + "0"]: { body: { sessions: rows, total: 2 } },
          [api + "execute/defaults"]: { body: { provider: "local", model: "alpha" } },
          [base + "/v1/bamboo/provider-catalog"]: { body: { providers: [], models: [] } },
          ...history("one"), ...history("two"),
          [api + "sessions/one"]: detail(root),
          [api + "sessions/two"]: async () => {
            if (submitted) return detail(loaded, next)
            loadingDetail = true
            await gate
            return detail(observed)
          },
          ["PATCH " + api + "sessions/two"]: { status: 403 },
        },
      })
      await app.waitFor("text:one 正文")
      await app.waitUntil(() => app.enabled("id:permission"))
      if (pane === "split") await chooseSplit(app)
      else await app.press("id:session-two")
      // Only the second detail supplies this model, even when both panes are visible.
      const model = "text:" + loaded.model
      try {
        await app.waitFor("text:two 正文")
        await app.waitUntil(() => loadingDetail && app.count("text:第二条") >= 2)
        expect(app.shows(model)).toBe(false)
        expect(app.requests().some(r => r.method === "PATCH")).toBe(false)
      } finally {
        release()
      }
      await app.waitFor(model)
      if (pane === "inactive") {
        await app.type("id:message-input", "原会话的待发稿")
        await app.press("id:session-one")
        await app.waitFor("text:one 正文")
        await app.waitUntil(() => app.enabled("id:permission"))
      }
      submitted = true
      await submit(app, "two", "pin")
      await app.waitUntil(() => app.enabled("id:session-one"))
      const writes = app.requests().filter(r => r.method === "PATCH")
      expect(writes.length).toBe(field === "unchanged" ? 1 : 0)
      if (field === "unchanged") {
        expect(writes[0].url).toBe(api + "sessions/two")
        expect(new Headers(writes[0].headers).get("if-match")).toBe(next)
        expect(JSON.parse(writes[0].body!)).toEqual({ pinned: true })
      }
      expect(app.shows("id:sidebar-check-two")).toBe(false)
      expect(app.shows("text:one 正文")).toBe(true)
      expect(app.shows("text:two 正文")).toBe(pane === "split")
    })

test("a manual check cannot replace a contradictory active detail at the same revision", async () => {
  const { app, state, writes, check } = await start("rename", "inactive")
  state.status = 0
  state.actual = { title: "Concurrent" }
  await app.press("id:session-two")
  await app.waitFor("text:Concurrent")
  await app.waitUntil(() => app.enabled("id:permission"))
  state.actual = {}
  const reads = state.reads
  await app.press(check)
  await app.waitUntil(() => state.reads > reads && (!app.shows(check) || app.enabled(check)))
  expect(app.shows(check)).toBe(true)
  expect(app.shows("text:Concurrent")).toBe(true)
  expect(app.shows("text:" + renamed)).toBe(false)
  expect(writes().length).toBe(1)
})

test("each pending row keeps a separate check even when another row is dismissed", async () => {
  const { app, state, check, writes } = await start("pin", "inactive")
  await submit(app, "one", "pin")
  await app.waitFor("id:sidebar-check-one")
  await app.press("id:sidebar-check-next")
  await app.waitFor(check)
  await app.press("id:sidebar-check-next")
  await app.press("id:sidebar-dismiss-one")
  await app.waitFor(check)
  expect(app.shows("id:sidebar-check-next")).toBe(false)
  state.status = 0
  await app.press(check)
  await app.waitUntil(() => !app.shows(check))
  expect(writes().map(r => r.url)).toEqual([api + "sessions/two", api + "sessions/one"])
})

for (const [locale, label, hint] of [
  ["zh-CN", "再次核对", "暂时无法确认会话标题"],
  ["en-US", "Check again", "Couldn’t confirm the session title"],
  ["zh-TW", "再次檢查", "暫時無法確認對話標題"],
  ["ja-JP", "再確認", "セッションのタイトルを確認できませんでした"],
  ["fr-FR", "Revérifier", "Titre de la session non confirmé"],
  ["hi-IN", "फिर जाँचें", "सत्र के शीर्षक की पुष्टि नहीं हो सकी"],
])
  test("the read-only action and dismissal fit the narrow sidebar in " + locale, async () => {
    const { app, check, dismiss } = await start("rename", "inactive", "lost", locale)
    expect(app.shows("role:button[" + label + "]")).toBe(true)
    expect(app.texts().some(s => s.includes(hint))).toBe(true)
    await app.waitUntil(() => app.layout("id:navigation")?.width === 208)
    for (const id of [check, dismiss, "id:session-one", "id:session-two"]) {
      const rect = app.layout(id)!
      expect(!rect.clipped && rect.width > 0 && rect.x >= 0 && rect.x + rect.width <= 208).toBe(true)
    }
  })

const managed = "http://127.0.0.1:49562", target = managed + "/api/v1/sessions/one"
const button = "id:sidebar-check-one"
async function staged(editing = false) {
  const state = { writes: 0, reads: 0, lists: 0, delay: 0, listDelay: 0, row: {} as object, partial: false }
  const app = await open("./SidebarReceiptFixture.tsx", {
    platform: "macos", width: 540, height: 730,
    network: {
      [managed + "/api/v1/bootstrap"]: { body: {
        schema_version: 1, api: { canonical_base_path: "/api/v1" }, server: { product: "bamboo" },
        auth: { policy: "open", request_state: "local_bypass" },
      } },
      [managed + "/v1/bamboo/provider-catalog"]: { body: { providers: [], models: [] } },
      [list.replace(base, managed) + "0"]: () => {
        state.lists++
        if (state.partial) return { body: { sessions: [second], total: 2 } }
        return { delay: state.listDelay, body: { sessions: [{ ...root, ...state.row }], total: 1 } }
      },
      [target]: () => {
        state.reads++
        if (state.reads === 1) return detail(root)
        if (state.reads === 2) return { status: 403 }
        if (editing && state.reads === 3) return detail(root)
        if (editing && state.reads > 4) return {
          delay: state.reads === 5 ? 950 : 0,
          ...detail({ ...root, root_mode_birth_token: "ae".repeat(32), title: "New actor" }, next),
        }
        return { delay: state.delay, ...detail({ ...root, pinned: true }, next) }
      },
      ["PATCH " + target]: () => { state.writes++; return { error: "offline" } },
    },
  })
  await app.waitFor("text:第一条")
  await app.press("id:toggle")
  await app.waitFor("text:rejected")
  expect(app.shows(button)).toBe(true)
  expect(state.reads).toBe(2)
  return { app, state }
}

for (const leave of ["forget", "cleanup", "profile"] as const)
  test("retire an unloaded pending check on " + leave, async () => {
    const { app, state } = await staged()
    state.partial = true
    await app.press("id:replace")
    await app.waitFor("text:第二条")
    expect(app.shows(button)).toBe(true)
    expect(app.enabled(button)).toBe(false)
    await app.press("id:double-check")
    await app.waitFor("text:checked")
    await app.press("id:" + leave)
    expect(app.shows(button)).toBe(false)
    expect(state.writes).toBe(1)
    expect(state.reads).toBe(2)
  })

for (const change of ["profile", "profile-rebind", "owner", "account", "engine", "replace", "reconnect"] as const)
  test("retire a pending check and ignore late reads across " + change, async () => {
    const { app, state } = await staged()
    state.delay = 700
    state.row = change === "replace" ? { created_at: "2026-12-10T05:00:00Z", title: "Replacement" } : {}
    await app.press("id:double-check")
    await app.waitUntil(() => state.reads >= 3)
    await app.press("id:" + change)
    if (change === "account") await app.waitFor("text:second")
    if (change === "replace") await app.waitFor("text:Replacement")
    if (change === "reconnect") await app.waitFor("text:reconnected")
    await app.waitFor("text:checked")
    expect(app.shows(button)).toBe(false)
    expect(app.shows("text:not pinned")).toBe(true)
    expect(state.writes).toBe(1)
    expect(state.reads).toBe(3)
  })

test("a newer index revision already present before checking remains authoritative", async () => {
  const { app, state } = await staged()
  state.row = { title: "Concurrent", title_version: 8 }
  await app.press("id:replace")
  await app.waitFor("text:Concurrent")
  await app.press("id:double-check")
  await app.waitFor("text:checked")
  expect(app.shows(button)).toBe(true)
  expect(app.shows("text:Concurrent")).toBe(true)
  expect(app.shows("text:not pinned")).toBe(true)
  expect(state.reads).toBe(3)
  expect(state.writes).toBe(1)
})

test("a newer index revision wins over a slow manual check", async () => {
  const { app, state } = await staged()
  state.delay = 700
  state.row = { title: "Concurrent", title_version: 8 }
  await app.press("id:double-check")
  await app.waitUntil(() => state.reads === 3)
  await app.press("id:replace")
  await app.waitFor("text:Concurrent")
  await app.waitFor("text:checked")
  expect(app.shows("text:Concurrent")).toBe(true)
  expect(app.shows("text:not pinned")).toBe(true)
  expect(app.shows(button)).toBe(true)
  expect(state.writes).toBe(1)
})

test("repeated edits and concurrent checks never write or let a late stale index undo the receipt", async () => {
  const { app, state } = await staged()
  await app.press("id:toggle")
  await app.press("id:toggle")
  state.listDelay = 900
  await app.press("id:replace")
  await app.waitUntil(() => state.lists === 2)
  await app.press("id:double-check")
  await app.waitFor("text:checked")
  await app.wait(1000)
  expect(app.shows("text:pinned")).toBe(true)
  expect(app.shows(button)).toBe(false)
  expect(state.writes).toBe(1)
  expect(state.reads).toBe(3)
})

for (const op of ["pin", "rename"] as const)
  test("an unresolved " + op + " protects the same row from history and title changes", async () => {
    const { app, state, writes, dismiss } = await start(op, "inactive")
    state.status = 0
    state.actual = { ...second, running_child_count: 0, root_mode_birth_token: "e1".repeat(32) }
    await app.press("id:more-two")
    for (const action of ["clear", "delete", "generate", "pin", "rename"]) {
      expect(app.enabled("id:actions-two-" + action)).toBe(false)
    }
    expect(app.enabled("id:actions-two-copy")).toBe(true)
    await app.press("id:more-two")
    await app.press(dismiss)
    await app.press("id:more-two")
    expect(app.enabled("id:actions-two-delete")).toBe(true)
    expect(writes().length).toBe(1)
  })

for (const end of ["dismiss", "confirmed", "null-index"] as const)
  for (const bulk of [false, true])
    test("a changed actor after " + end + " cannot be deleted via " + (bulk ? "selection" : "row"), async () => {
      const { app, state, check, dismiss, writes } = await start("pin", "inactive", "lost", "zh-CN",
        end === "null-index" ? null : undefined)
      state.status = 0
      await app.press(end === "confirmed" ? check : dismiss)
      await app.waitUntil(() => !app.shows(check))
      state.actual = {
        ...second, pinned: end === "confirmed", running_child_count: 0, root_mode_birth_token: "e1".repeat(32),
      }
      if (bulk) {
        await app.press("id:select-sessions")
        await app.press("id:select-session-two")
        await app.press("id:batch-actions")
        await app.press("id:batch-delete")
      } else await chooseRowAction(app, "two", "delete")
      await app.waitFor("id:confirm")
      const reads = state.reads
      await app.press("id:confirm")
      await app.waitUntil(() => state.reads > reads && !app.shows("id:confirm"))
      expect(writes().map(r => r.method)).toEqual(["PATCH"])
    })

test("a later refresh can finish after the manual check and still replace its row", async () => {
  const { app, state } = await staged()
  state.delay = 360
  state.listDelay = 940
  state.row = { created_at: "2026-12-10T05:00:00Z", title: "Replacement", title_version: 8 }
  await app.press("id:double-check")
  await app.waitUntil(() => state.reads === 3)
  await app.press("id:replace")
  await app.waitUntil(() => state.lists === 2)
  await app.waitFor("text:checked")
  await app.waitFor("text:Replacement")
  expect(app.shows("text:not pinned")).toBe(true)
  expect(app.shows(button)).toBe(false)
  expect(state.writes).toBe(1)
})

test("manual confirmation cannot silence a newer detail that isolates the previous editor", async () => {
  const { app, state } = await staged(true)
  await app.press("id:focus-one")
  await app.waitFor("text:Detail 第一条")
  await app.press("id:leave-draft")
  await app.waitFor("text:Private edit")
  state.delay = 380
  await app.press("id:double-check")
  await app.waitUntil(() => state.reads === 4)
  await app.press("id:refresh-both")
  await app.waitUntil(() => state.reads >= 5)
  await app.waitFor("text:checked")
  await app.waitFor("text:Detail New actor")
  expect(app.shows("text:Isolated")).toBe(true)
  expect(app.shows("text:Private edit")).toBe(false)
  expect(app.shows(button)).toBe(false)
  expect(state.writes).toBe(1)
})
