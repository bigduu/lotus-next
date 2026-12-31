import { expect, open, test } from "nsh/test"

const base = "http://127.0.0.1:19327"
const one = {
  id: "one",
  title: "会话一",
  title_version: 7,
  title_generated: true,
  kind: "root",
  parent_session_id: null,
  running_child_count: 0,
  root_mode_birth_token: "1b".repeat(32),
  root_mode_transition_epoch: 0,
  project_id: null,
  pinned: false,
  created_at: "2026-04-19T12:00:00Z",
  activity: "idle",
  is_running: false,
  thinking_mode: "standard",
  root_orchestration_only: false,
  permission_mode: "default",
  has_pending_question: false,
  execution_compatibility: { execution_allowed: true },
  model: "alpha",
  provider: "local",
  reasoning_effort: "high",
}
const sessions = [
  one,
  { ...one, id: "two", title: "会话二" },
  { ...one, id: "bamboo-default-supervisor", title: "Supervisor" },
]
const endpoint = base + "/api/v1/sessions/one"

const listing = base + "/api/v1/sessions?kind=root&limit=60&offset=0"

const storage = { "lotus.backend": base, ["lotus.session." + base]: "one" }
function history(id: string) {
  const body = {
    session_id: id, projection: "messages", is_delta: false, truncated: false, total_message_count: 1,
    messages: [{ id: "reply", role: "assistant", content: id + " 正文", created_at: one.created_at }],
  }
  return {
    [base + "/api/v1/respond/" + id + "/pending"]: { body: { has_pending_question: false } },
    [base + "/api/v1/history/" + id]: { body },
    [base + "/api/v1/sessions/" + id + "/history?projection=messages"]: { body },
  }
}

type Outcome = "lost" | "ok" | "read" | "conflict" | "denied" | "absent" | "replaced" | "wrong"
  | "skipped" | "already" | "pending" | "stale" | "unavailable" | "invalid" | "old" | "olderDetail" | "unfinished" | "olderTitle" | "missingState" | "unknownState"
  | "staleTitle" | "differentTitle" | "differentFlag" | "differentPin"

async function editRow(pane: "active" | "inactive" | "split", action: "pin" | "rename", outcome: Outcome) {
  const sid = pane === "active" ? "one" : "two"
  const target = base + "/api/v1/sessions/" + sid
  const row = sid === "one" ? sessions[0] : sessions[1]
  const same = outcome === "pending" || outcome === "unfinished" || outcome === "missingState" || outcome === "unknownState" || outcome === "already"
  const name = same ? row.title : "New title"
  const edit = action === "pin" ? { pinned: true } : { title: name }
  const before = {
    ...row, message_count: 1,
    title_generated: outcome === "missingState" || outcome === "unknownState" ? undefined : outcome !== "pending" && outcome !== "unfinished",
    title_version: outcome === "olderTitle" ? row.title_version - 1 : row.title_version,
    ...(outcome === "already" ? edit : {}),
    ...(outcome === "stale" ? { title: "Changed elsewhere" } : {}),
    ...(outcome === "staleTitle" ? { title: "More recent title", title_version: 8 } : {}),
  }
  const after = {
    ...before, ...edit,
    ...(action === "rename" ? { title_generated: outcome !== "unfinished", title_version: 8 } : {}),
    ...(outcome === "replaced" ? { root_mode_birth_token: "af".repeat(32) } : {}),
    ...(outcome === "wrong" ? { id: "unrelated" } : {}),
    ...(outcome === "staleTitle" ? { title: row.title, title_version: row.title_version } : {}),
    ...(outcome === "differentTitle" ? { title: "Unrelated title" } : {}),
    ...(outcome === "differentFlag" ? { title_generated: false } : {}),
    ...(outcome === "differentPin" ? { pinned: true } : {}),
  }
  if (outcome === "invalid") Reflect.deleteProperty(after, "pinned")
  let submitted = false, readbacks = 0, started = false
  const app = await open("./App.tsx", {
    platform: "macos", width: 1410, height: 830, storage,
    network: {
      // This index is older than the session detail even after a successful edit.
      [listing]: { body: { sessions: sessions.map(s => ({
        ...s, root_mode_birth_token: undefined, root_mode_transition_epoch: undefined,
        title_generated: outcome === "unknownState" ? undefined : s.id !== sid || !["pending", "unfinished", "missingState"].includes(outcome),
      })), total: sessions.length } },
      [base + "/api/v1/execute/defaults"]: { body: { provider: "local", model: "alpha" } },
      [base + "/v1/bamboo/provider-catalog"]: { body: {
        providers: [{ id: "local", enabled: true, display_name: "本地模型" }],
        models: [{ reference: { provider: "local", model: "alpha" } }],
      } },
      ...history("one"),
      ...history("two"),
      [endpoint]: { headers: { etag: '"2"' }, body: { session: one } },
      [target]: () => {
        if (!submitted) return {
          headers: { etag: outcome === "olderDetail" && !started ? '"6"' : '"2"' }, body: { session: before },
        }
        ++readbacks
        if (outcome === "unavailable" || (outcome === "read" && readbacks === 1)) return { status: 503 }
        if (outcome === "absent") return { status: 403 }
        const etag = outcome === "skipped" ? '"4"' : outcome === "old" ? '"2"' : '"3"'
        return { headers: { etag }, body: { session: after } }
      },
      ["PATCH " + target]: () => {
        submitted = true
        if (outcome === "conflict") return { status: 412 }
        if (outcome === "denied") return { status: 403 }
        if (outcome === "lost" || outcome === "pending") return { error: "offline" }
        return { body: { session: after }, headers: { etag: '"3"' } }
      },
    },
  })
  await app.waitFor("text:one 正文")
  await app.waitUntil(() => app.enabled("id:permission"))
  if (pane === "split") {
    await app.press("id:more-chat")
    await app.press("id:chat-menu-split")
    await app.waitFor("text:two 正文")
    await app.waitUntil(() => app.enabled("id:session-two"))
  }
  started = true
  const start = app.requests().length
  await app.press("id:more-" + sid)
  await app.press("id:actions-" + sid + "-" + action)
  if (action === "rename") {
    await app.clear("id:rename")
    await app.type("id:rename", name)
    await app.submit("id:rename")
  }
  const reads = () => app.requests().slice(start).filter(r => r.url === target && r.method === "GET")
  await app.waitUntil(() => reads().length > 0)
  await app.waitUntil(() => app.enabled(sid === "one" ? "id:session-two" : "id:session-one"))
  const writes = app.requests().slice(start).filter(r => r.method === "PATCH")
  expect(writes.length).toBe(["already", "stale", "olderDetail", "olderTitle", "missingState", "unknownState"].includes(outcome) ? 0 : 1)
  if (writes.length) {
    expect(writes[0].url).toBe(target)
    expect(new Headers(writes[0].headers).get("if-match")).toBe('"2"')
    expect(JSON.parse(writes[0].body!)).toEqual(edit)
  }
  if (outcome === "denied" || outcome === "conflict") expect(readbacks).toBe(0)
  if (outcome === "read" || outcome === "unavailable") expect(readbacks).toBe(2)
  if (["absent", "lost", "pending", "wrong"].includes(outcome)) expect(readbacks).toBe(1)
  for (const req of reads()) expect(new Headers(req.headers).get("cache-control")).toBe("no-cache")
  const saved = ["lost", "read", "ok", "already", "pending"].includes(outcome)
  if ([
    "unavailable", "skipped", "old", "unfinished", "olderDetail", "olderTitle", "missingState", "unknownState",
    "staleTitle", "differentTitle", "differentFlag", "differentPin",
  ].includes(outcome))
    expect(app.shows("text:操作未确认，请刷新会话")).toBe(true)
  if (outcome === "denied" || outcome === "absent") expect(app.shows("text:Bamboo 返回 HTTP 403")).toBe(true)
  if (outcome === "conflict") expect(app.shows("text:会话已变更，请核对最新设置后重试")).toBe(true)
  if (saved) {
    expect(app.shows("text:操作未确认，请刷新会话")).toBe(false)
    expect(app.shows("text:会话已变更或不可编辑，请刷新后重试")).toBe(false)
  }
  if (outcome === "differentPin") expect(app.shows("text:New title")).toBe(false)
  if (action === "pin") {
    await app.press("id:more-" + sid)
    expect(app.shows("text:取消置顶")).toBe(saved)
  } else {
    if (saved) {
      expect(app.shows("id:rename")).toBe(false)
      expect(app.count("text:" + name) >= (pane === "inactive" ? 1 : 2)).toBe(true)
      if (!same) expect(app.shows("text:" + row.title)).toBe(false)
    } else if (outcome === "stale") {
      expect(app.shows("text:会话已变更或不可编辑，请刷新后重试")).toBe(true)
      expect(app.shows("text:New title")).toBe(false)
    }
  }
}

for (const pane of ["active", "inactive"] as const)
  for (const action of ["pin", "rename"] as const)
    for (const outcome of ["lost", "read"] as const)
      test(pane + " " + action + " recovers after " + outcome, async () => editRow(pane, action, outcome))
for (const outcome of ["lost", "ok"] as const)
  test("split rename survives stale index after " + outcome, async () => editRow("split", "rename", outcome))
for (const action of ["pin", "rename"] as const)
  test("already saved " + action + " needs no write", async () => editRow("inactive", action, "already"))
test("manual confirmation finalizes the same pending title", async () => editRow("inactive", "rename", "pending"))
test("equal text alone cannot confirm a pending title", async () => editRow("inactive", "rename", "unfinished"))
test("active rejects detail older than the visible session revision", async () => editRow("active", "pin", "olderDetail"))
test("split rejects detail older than the visible session revision", async () => editRow("split", "pin", "olderDetail"))
test("an older title version cannot overwrite list evidence", async () => editRow("inactive", "pin", "olderTitle"))
test("a missing completion flag cannot finalize a pending title", async () => editRow("inactive", "rename", "missingState"))
test("unknown automatic state cannot confirm an unchanged title", async () => editRow("inactive", "rename", "unknownState"))
test("a concurrent rename before preflight is never overwritten", async () => editRow("inactive", "rename", "stale"))
for (const outcome of ["conflict", "denied", "absent", "replaced", "wrong", "skipped", "unavailable", "invalid", "old"] as const)
  test("refuses pin confirmation on " + outcome, async () => editRow("inactive", "pin", outcome))

for (const outcome of ["staleTitle", "differentTitle", "differentFlag"] as const)
  test("pin cannot accept contradictory metadata " + outcome, async () => editRow("inactive", "pin", outcome))
test("rename cannot accept contradictory metadata differentPin", async () => editRow("split", "rename", "differentPin"))

const managed = "http://127.0.0.1:49562"
const list = listing.replace(base, managed)
const detail = endpoint.replace(base, managed)
const bootstrap = { schema_version: 1, api: { canonical_base_path: "/api/v1" }, server: { product: "bamboo" },
  auth: { policy: "open", request_state: "local_bypass" } }
for (const at of ["before", "after", "readback"] as const)
  for (const change of ["profile", "profile-rebind", "owner", "account", "replace"] as const)
    test("drop " + at + " write evidence across " + change, async () => {
      let writes = 0, reads = 0, lists = 0
      const app = await open("./SidebarReceiptFixture.tsx", {
        platform: "macos",
        network: {
          [managed + "/api/v1/bootstrap"]: { body: bootstrap },
          [list]: () => ({ body: {
            sessions: [++lists === 1 ? one : { ...one, created_at: "2026-12-20T00:00:00Z", title: "Different" }], total: 1,
          } }),
          [detail]: () => {
            ++reads
            return { delay: at === "before" || (at === "readback" && writes) ? 750 : 0, headers: { etag: writes ? '"3"' : '"2"' },
              body: { session: { ...one, pinned: writes > 0 } } }
          },
          ["PATCH " + detail]: () => {
            ++writes
            return { delay: at === "after" ? 750 : 0, headers: { etag: '"3"' }, body: { session: { ...one, pinned: true } } }
          },
        },
      })
      await app.waitFor("text:会话一")
      await app.press("id:toggle")
      await app.waitUntil(() => at === "before" ? reads > 0 : at === "readback" ? reads > 1 : writes > 0)
      await app.press("id:" + change)
      if (change === "account") await app.waitFor("text:second")
      if (change === "replace") await app.waitFor("text:Different")
      await app.waitUntil(() => app.shows("text:rejected") || app.shows("text:saved"))
      expect(writes).toBe(at === "before" ? 0 : 1)
      expect(reads).toBe(at === "readback" ? 2 : 1)
      expect(app.shows("text:rejected")).toBe(true)
      expect(app.shows("text:not pinned")).toBe(true)
      if (at === "after" && change === "profile-rebind") {
        // An explicit retry may read the committed change on the new visit.
        await app.press("id:toggle")
        await app.waitFor("text:saved")
        expect(app.shows("text:pinned")).toBe(true)
        expect(writes).toBe(1)
        expect(reads).toBe(2)
      }
    })

for (const outcome of ["lost", "invalid", "weak", "replaced", "same", "denied"] as const)
  test("unpin validates the returned field, actor and revision on " + outcome, async () => {
    const pinned = { ...one, pinned: true }
    let writes = 0
    const app = await open("./SidebarReceiptFixture.tsx", {
      platform: "macos",
      network: {
        [list]: { body: { sessions: [pinned], total: 1 } },
        [detail]: () => {
          if (outcome === "denied") return { status: 401 }
          const before = !writes || outcome === "same"
          const etag = outcome === "weak" ? 'W/"2"' : before ? '"9007199254740997"' : '"9007199254740998"'
          const session = {
            ...pinned, pinned: writes && outcome === "invalid" ? undefined : !writes,
            created_at: writes && outcome === "replaced" ? "2026-12-28T05:00:00Z" : pinned.created_at,
          }
          return { headers: { etag }, body: { session } }
        },
        ["PATCH " + detail]: () => { ++writes; return { error: "offline" } },
      },
    })
    await app.waitFor("text:会话一")
    await app.press("id:toggle")
    await app.waitFor(outcome === "lost" ? "text:saved" : "text:rejected")
    expect(app.shows("text:pinned")).toBe(outcome !== "lost")
    expect(writes).toBe(outcome === "weak" || outcome === "denied" ? 0 : 1)
    const patch = app.requests().find(r => r.method === "PATCH")
    if (patch) {
      expect(JSON.parse(patch.body!)).toEqual({ pinned: false })
      expect(new Headers(patch.headers).get("if-match")).toBe('"9007199254740997"')
    }
  })

test("a late list response cannot roll back a confirmed row", async () => {
  let writes = 0, lists = 0
  const app = await open("./SidebarReceiptFixture.tsx", {
    platform: "macos",
    network: {
      [list]: () => ({ delay: lists++ === 0 ? 0 : 900, body: { sessions: [one], total: 1 } }),
      [detail]: () => ({ headers: { etag: writes ? '"3"' : '"2"' }, body: { session: { ...one, pinned: !!writes } } }),
      ["PATCH " + detail]: () => { ++writes; return { error: "offline" } },
    },
  })
  await app.waitFor("text:会话一")
  await app.press("id:replace")
  await app.waitUntil(() => lists === 2)
  await app.press("id:toggle")
  await app.waitFor("text:saved")
  await app.wait(1000)
  expect(app.shows("text:pinned")).toBe(true)
  expect(writes).toBe(1)
})
