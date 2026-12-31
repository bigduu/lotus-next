import { open, test, expect, type OpenOptions } from "nsh/test"
import { actorSnapshotFixture, actorSnapshotV2Fixture } from "../../src/test/fixtures/actorSnapshot"
import { ACTOR_SNAPSHOT_ACCEPT, ACTOR_SNAPSHOT_V2_MEDIA_TYPE, actorExpiry, parsePublicActorSnapshot } from "../../src/services/chat/publicActorSnapshot"
import { manager, managed, start as openDock } from "./ProjectParityNetwork"
import { actorRows } from "./ActorList"
import { watchActorChanges, type ActorChange } from "./ActorEvents"
import type { StreamSocket } from "./Transport"

const api = "http://127.0.0.1:19321/api/v1/"
const path = (root = "root") => api + "actors/" + root + "/snapshot?subtree_id=" + root
const history = api + "sessions/actor-0/history?projection=messages"
const cursor = (revision: number) => "at1-" + "a".repeat(64) + "-" + revision
const snapshot = (seq: number, title = "child") => {
  const source = actorSnapshotFixture("root", 1, cursor(seq))
  source.nodes[1].title = title
  return source
}
const json = { "content-type": "application/json" }
const v2 = { "content-type": ACTOR_SNAPSHOT_V2_MEDIA_TYPE + ";profile=inspector" }
type Routes = Exclude<NonNullable<OpenOptions["network"]>, string>
const start = (routes: Routes) => open("./ActorInspectorFixture.tsx", {
  platform: "macos", width: 430, height: 820,
  network: {
    [path()]: { headers: json, body: snapshot(1) },
    [history]: { body: {
      session_id: "actor-0", projection: "messages", total_message_count: 1, is_delta: false,
      truncated: false, messages: [{ id: "m", role: "assistant", content: "verified text", created_at: "2026-01-02T00:00:00Z" }],
    } },
    ...routes,
  },
})

test("actor tree projects shuffled descendants under their real parent and folds entire branches", () => {
  const data = actorSnapshotFixture("root", 65)
  data.nodes.reverse()
  const parsed = parsePublicActorSnapshot(data, "root")
  const rows = actorRows(parsed, new Set())
  expect(rows[0].node.actor_id).toBe("root")
  expect(rows.findIndex(r => r.node.actor_id === "actor-8") < rows.findIndex(r => r.node.actor_id === "actor-64")).toBe(true)
  expect(actorRows(parsed, new Set(["actor-0"])).length).toBe(9)
  expect(actorRows(parsed, new Set(["root"])).length).toBe(1)
})

test("an open inspector retires its snapshot on same-server login replacement, including rollback and re-entry", async () => {
  const url = path("manager")
  const app = await openDock({ [url]: { headers: json, body: actorSnapshotFixture("manager", 1) } },
    "zh-CN", 1000, "./ProjectVisitDockFixture.tsx")
  const openActors = async () => {
    await app.waitFor("id:show-actors")
    await app.press("id:show-actors")
    await app.waitFor("id:workbench-tab")
  }
  await openActors()
  await app.waitFor("id:actor-manual")
  await app.press("id:replace-login")
  await app.waitFor("text:Replaced")
  expect(app.count("id:child-messages-actor-0")).toBe(0)
  await app.press("id:rollback")
  await app.waitFor("text:Replaced", { state: "gone" })
  expect(app.count("id:actor-manual")).toBe(0)
  await app.press("id:details")
  await app.waitFor("id:actor-manual", { state: "gone" })
  await openActors()
  expect(app.requests().filter(r => r.url === url).length).toBe(1)
  expect(app.count("id:actor-manual")).toBe(0)
})

for (const dialog of [false, true]) {
  test("an established child approval cannot be read again on a replacement login · dialog " + dialog, async () => {
    const url = api + "subagents/snapshot"
    const approval = {
      parent_session_id: "manager", child_session_id: "actor-0", request_id: "review", child_attempt: 1,
      version: 37, tool_name: "Write", permission: "edit", resource: "example.txt", state: "pending",
    }
    const app = await openDock({
      [url]: { body: { schema_version: 1, approvals: [approval] } },
      [manager]: { body: { session: { ...managed, root_mode_birth_token: "original" } } },
      [manager + "/loop"]: { body: { session_id: "manager", loop: null } },
      [manager + "/guidance"]: { body: { messages: [] } },
    }, "zh-CN", 1000, "./ProjectVisitDockFixture.tsx")
    const id = "id:approve-" + JSON.stringify(["manager", "actor-0", 1, "review"])
    await app.waitFor("id:show-approvals")
    await app.press("id:show-approvals")
    await app.waitFor(id)
    if (dialog) {
      await app.press(id)
      await app.waitFor("id:confirm")
    }
    await app.keyboard.press("mod+j")
    await app.waitFor("text:Replaced")
    expect(app.count("id:confirm") + app.count(id)).toBe(0)
    await app.press("id:rollback")
    await app.waitFor("text:Replaced", { state: "gone" })
    expect(app.count(id)).toBe(0)
    expect(app.requests().filter(r => r.url === url).length).toBe(1)
    expect(app.requests().every(r => r.method === "GET")).toBe(true)
  })
}

test("older hosts retain manual refresh without an event cursor", async () => {
  const app = await start({ [path()]: { headers: json, body: actorSnapshotFixture("root", 1) } })
  await app.waitFor("id:actor-manual")
  expect(app.shows("id:child-messages-actor-0")).toBe(true)
  expect(app.shows("id:child-messages-root")).toBe(false)
  await app.press("id:reload-pane")
  await app.waitUntil(() => app.requests().length === 2)
  expect(app.requests().every(r => r.method === "GET")).toBe(true)
  expect(Object.values(app.requests()[0].headers).includes(ACTOR_SNAPSHOT_ACCEPT)).toBe(true)
})

test("one tree read coalesces out of order notifications and preserves a required cursor after failure", async () => {
  let seq = 1
  const app = await start({ [path()]: () => ({ headers: json, body: snapshot(seq, "version " + seq) }) })
  await app.waitFor("text:watch tree.root")
  seq = 3
  await app.press("id:burst")
  await app.waitFor("id:panel-error")
  expect(app.shows("text:version 3")).toBe(false)
  expect(app.count("id:child-messages-actor-0")).toBe(0)
  expect(app.requests().length).toBe(2)
  await app.press("id:reload-pane")
  await app.waitUntil(() => app.requests().length === 3 && app.shows("id:panel-error"))
  seq = 4
  await app.press("id:reload-pane")
  await app.waitFor("text:version 4")
  await app.waitFor("text:watch tree.root")
  await app.press("id:burst")
  seq = 5
  await app.press("id:gap")
  await app.waitFor("text:version 5")
  await app.waitFor("id:actor-gap")
  expect(app.requests().length).toBe(5)
})

test("a gap closes the selected child and authorization loss tears down the stream", async () => {
  const app = await start({})
  await app.waitFor("text:watch tree.root")
  await app.press("id:child-messages-actor-0")
  await app.waitFor("text:watch actor.actor-0")
  await app.waitFor("text:verified text")
  await app.press("id:gap")
  await app.waitFor("id:panel-error")
  expect(app.shows("text:verified text")).toBe(false)
  await app.waitFor("text:closed 1")
  await app.press("id:revoke")
  expect(app.count("id:reload-pane")).toBe(0)
  await app.press("id:later")
  expect(app.requests().length).toBe(3)
})

test("revoked child access hides the entire prior observation", async () => {
  const app = await start({ [history]: { status: 403 } })
  await app.waitFor("text:watch tree.root")
  await app.press("id:child-messages-actor-0")
  await app.waitFor("text:closed 1")
  expect(app.shows("text:child")).toBe(false)
  expect(app.count("id:child-messages-actor-0")).toBe(0)
})

test("a delayed response cannot repopulate another session", async () => {
  const app = await start({
    [path()]: { headers: json, body: snapshot(1), delay: 750 },
    [path("next")]: { headers: json, body: actorSnapshotFixture("next", 0), delay: 800 },
  })
  await app.waitUntil(() => app.requests().length === 1)
  await app.press("id:switch")
  await app.waitFor("id:actor-status-next")
  expect(app.count("id:actor-status-root")).toBe(0)
  expect(app.count("id:child-messages-actor-0")).toBe(0)
  expect(app.requests().length).toBe(2)
})

test("the full v2 tree remains paged with foldable branches", async () => {
  const source = actorSnapshotFixture("root", 1023)
  const body = {
    ...source, schema_version: 2, refresh_after_ms: null, snapshot_id: "as2-" + "b".repeat(64),
    nodes: source.nodes.map(node => ({ ...node, local_task: null })),
  }
  const app = await start({ [path()]: { headers: v2, body } })
  await app.waitFor("id:actors-next")
  expect(app.shows("text:1 / 43")).toBe(true)
  expect(app.count("id:child-messages-actor-1022")).toBe(0)
  await app.press("id:actors-next")
  await app.waitFor("text:2 / 43")
  expect(app.count("id:actor-status-root")).toBe(0)
  await app.press("id:actors-previous")
  await app.waitFor("id:actor-fold-root")
  await app.press("id:actor-fold-root")
  expect(app.count("id:child-messages-actor-0")).toBe(0)
  expect(app.count("id:actors-next")).toBe(0)
  await app.press("id:actor-fold-root")
  await app.waitFor("id:actors-next")
  expect(app.requests().length).toBe(1)
})

test("the observation lease triggers a canonical reread without turning an uncertain stop into running", async () => {
  let reads = 0
  const app = await start({ [path()]: () => ({
    headers: v2, body: actorSnapshotV2Fixture(++reads === 1 ? "running" : "stop_unconfirmed"),
  }) })
  await app.waitFor("id:actor-status-actor-0")
  await app.waitUntil(() => app.texts().some(label => label.includes("停止待确认")))
  expect(app.texts().filter(label => label.includes("运行中"))).toEqual(["2 名成员 · 0 名运行中"])
  expect(app.requests().length).toBe(2)
})

test("a historical directory revision without runtime evidence is unconfirmed", async () => {
  const body = actorSnapshotFixture("root", 2)
  body.nodes[2].revision.actor_directory_revision = 2
  const app = await start({ [path()]: { headers: json, body } })
  await app.waitFor("id:actor-status-actor-1")
  expect(app.texts().some(label => label.includes("未确认"))).toBe(true)
  expect(app.texts().some(label => label.includes("状态未知"))).toBe(true)
})

test("a disconnected host rereads once and keeps a manual reconnect path", async () => {
  const app = await start({})
  await app.waitFor("text:watch tree.root")
  await app.press("id:lost")
  await app.waitFor("text:closed 1")
  await app.waitUntil(() => app.requests().length === 2 && app.shows("id:actor-gap"))
  expect(app.shows("id:actor-manual")).toBe(true)
  await app.press("id:reload-pane")
  await app.waitFor("text:watch tree.root")
  expect(app.count("id:actor-manual")).toBe(0)
})

test("a replaced Root lifetime drops the original observation and opens a new feed", async () => {
  let reads = 0
  const app = await start({ [path()]: () => ({ headers: json,
    body: ++reads === 1 ? snapshot(9, "old child") : snapshot(1, "different child"),
  }) })
  await app.waitFor("text:watch tree.root")
  await app.press("id:birth")
  await app.waitFor("text:closed 1")
  await app.waitFor("text:different child")
  expect(app.count("text:old child")).toBe(0)
  expect(app.requests().length).toBe(2)
})

for (const issue of ["parent", "media", "limit", "stale", "denied"]) {
  test("actor refresh hides the earlier observation on invalid " + issue, async () => {
    let reads = 0
    const invalid = snapshot(issue === "stale" ? 1 : 3, "invalid")
    if (issue === "parent") invalid.nodes[1].parent_actor_id = "other"
    const app = await start({ [path()]: () => {
      if (++reads === 1) return { headers: json, body: snapshot(2) }
      if (issue === "denied") return { status: 403 }
      if (issue === "media") return { headers: { "content-type": "text/plain" }, body: invalid }
      if (issue === "limit") return { headers: json, body: JSON.stringify(invalid) + " ".repeat(256 * 1024) }
      return { headers: json, body: invalid }
    } })
    await app.waitFor("text:watch tree.root")
    await app.press("id:reload-pane")
    await app.waitFor("id:panel-error")
    expect(app.count("id:child-messages-actor-0")).toBe(0)
    expect(app.shows("text:invalid")).toBe(false)
    await app.waitFor("text:closed 1")
  })
}

test("selected Actor events are scoped to the active parent, attempt and contiguous cursor", () => {
  const sent: object[] = [], changes: ActorChange[] = []
  const ws: StreamSocket = {
    send: value => sent.push(JSON.parse(value)), close() {},
    onopen: null, onclose: null, onerror: null, onmessage: null,
  }
  const feed = watchActorChanges("http://127.0.0.1:19321", "root", cursor(1), change => changes.push(change), () => ws)
  const send = (frame: unknown) => ws.onmessage!({ data: JSON.stringify(frame) })
  const ch = "actor.actor-0"
  const child = snapshot(1).nodes[1]
  child.activation!.attempt = 2
  ws.onopen!()
  send({ type: "welcome" })
  feed.select(child)
  expect(sent).toEqual([{ type: "hello" }, { type: "subscribe_tree", ch: "tree.root", cursor: cursor(1) },
    { type: "subscribe", ch, actor_resume: { epoch: null } }])
  const event = { type: "actor_changed", root_actor_id: "root", parent_actor_id: "root", actor_id: child.actor_id,
    event_id: "ae1-" + "c".repeat(64), class: "lifecycle", attempt: 2, activation_id: child.activation!.activation_id }
  send({ ch, seq: 1, control: { type: "actor_snapshot_required", reason: "initial", cursor: 1 } })
  send({ ch, seq: 2, event: { ...event, attempt: 1 } })
  send({ ch, seq: 3, event })
  send({ ch, seq: 3, event })
  send({ ch, seq: 4, event: { ...event, parent_actor_id: "other" } })
  send({ ch, seq: 6, event })
  send({ ch, seq: 7, event: { ...event, text: "private" } })
  send({ ch: "tree.other", seq: 8, control: { type: "actor_snapshot_required", reason: "changed", cursor: cursor(8) } })
  expect(changes).toEqual([{ gap: false }, { gap: false }, { gap: true }, { gap: true }, { gap: true }])
  feed.select()
  send({ ch, seq: 9, event })
  feed.close()
  send({ ch: "tree.root", seq: 8, control: { type: "actor_snapshot_required", reason: "changed", cursor: cursor(8) } })
  expect(changes.length).toBe(5)
})

for (const running of [true, false]) {
  test("one lease observation schedules at most one reread, running=" + running, async () => {
    const body = actorSnapshotV2Fixture(running ? "running" : "stopped", "root", 1000)
    const app = await start({ [path()]: { headers: v2, body } })
    await app.waitFor("id:actor-status-actor-0")
    if (running) await app.waitUntil(() => app.requests().length >= 2)
    await app.wait(1500)
    expect(app.requests().length).toBe(running ? 2 : 1)
  })
}

test("an Actor event without a preceding subscription anchor is a gap", () => {
  const changes: ActorChange[] = []
  const ws: StreamSocket = {
    send() {}, close() {}, onopen: null, onclose: null, onerror: null, onmessage: null,
  }
  const feed = watchActorChanges("http://127.0.0.1:19321", "root", cursor(1), change => changes.push(change), () => ws)
  ws.onopen!()
  ws.onmessage!({ data: JSON.stringify({ type: "welcome" }) })
  const child = snapshot(1).nodes[1]
  feed.select(child)
  ws.onmessage!({ data: JSON.stringify({
    ch: "actor.actor-0", seq: 12, event: {
      type: "actor_changed", root_actor_id: "root", parent_actor_id: "root", actor_id: child.actor_id,
      event_id: "ae1-" + "c".repeat(64), class: "lifecycle", attempt: 1, activation_id: child.activation!.activation_id,
    },
  }) })
  feed.close()
  expect(changes).toEqual([{ gap: true }])
})

test("manual reads do not postpone a lease and a changed activation earns its own deadline", () => {
  const initial = actorSnapshotV2Fixture("running", "root", 5000)
  const first = actorExpiry(initial, null, 10)
  expect(first.delay).toBe(5000)
  const repeated = actorExpiry(initial, first.observation, 4010)
  expect(repeated.delay).toBe(1000)
  repeated.observation.consumed = true
  expect(actorExpiry(initial, repeated.observation, 5011).delay).toBe(null)
  initial.nodes[1].activation!.attempt++
  expect(actorExpiry(initial, repeated.observation, 5011).delay).toBe(5000)
})

test("search reveals the correct branch without changing folds and never fetches a filtered ancestor", async () => {
  const source = actorSnapshotFixture("root", 65)
  source.nodes[65].title = "Review TARGET"
  const app = await start({ [path()]: { headers: json, body: source } })
  await app.waitFor("id:actor-fold-actor-0")
  await app.press("id:actor-fold-actor-0")
  expect(app.shows("text:已折叠 57 名")).toBe(true)
  await app.type("id:actor-search", "  target  ")
  await app.waitFor("id:actor-status-actor-64")
  expect(app.shows("id:actor-status-actor-8")).toBe(true)
  expect(app.count("id:child-messages-actor-0")).toBe(0)
  expect(app.shows("id:child-messages-actor-64")).toBe(true)
  await app.press("id:actor-filter-running")
  expect(app.shows("id:actors-empty")).toBe(true)
  await app.press("id:actor-filter-running")
  await app.press("id:actor-clear")
  expect(app.count("id:actor-status-actor-8")).toBe(0)
  await app.type("id:actor-search", "ACTOR-63")
  await app.waitFor("id:actor-status-actor-63")
  expect(app.count("id:actor-status-actor-64")).toBe(0)
  expect(app.requests().length).toBe(1)
})

test("fold choices follow a session but not a new lifetime and narrowed folds are temporary", async () => {
  const app = await start({
    [path()]: { headers: json, body: actorSnapshotFixture("root", 9) },
    [path("next")]: { headers: json, body: actorSnapshotFixture("next", 9) },
  })
  await app.waitFor("id:actor-fold-all")
  await app.press("id:actor-fold-all")
  expect(app.count("id:actor-status-actor-8")).toBe(0)
  expect(app.shows("id:actor-status-actor-0")).toBe(true)
  await app.type("id:actor-search", "actor-8")
  await app.press("id:actor-fold-root")
  expect(app.count("id:actor-status-actor-8")).toBe(0)
  await app.press("id:switch")
  await app.waitFor("id:actor-status-next")
  expect(app.shows("id:actor-status-actor-8")).toBe(true)
  expect(app.value("id:actor-search")).toBe("")
  await app.press("id:switch")
  await app.waitFor("id:actor-status-root")
  expect(app.count("id:actor-status-actor-8")).toBe(0)
  expect(app.shows("id:actor-status-actor-0")).toBe(true)
  await app.press("id:birth")
  await app.waitFor("id:actor-status-actor-8")
  expect(app.requests().length).toBe(4)
})

test("filtering closes hidden child subscriptions and a new snapshot removes stale matches", async () => {
  let source = actorSnapshotFixture("root", 8, cursor(1))
  const app = await start({ [path()]: () => ({ headers: json, body: source }) })
  await app.waitFor("text:watch tree.root")
  await app.press("id:child-messages-actor-0")
  await app.waitFor("text:verified text")
  await app.press("id:actor-filter-completed")
  await app.waitFor("text:watch tree.root")
  expect(app.shows("text:verified text")).toBe(false)
  await app.press("id:actor-filter-running")
  expect(app.shows("id:child-messages-actor-0")).toBe(true)
  await app.press("id:child-messages-actor-0")
  await app.waitFor("text:watch actor.actor-0")
  source = actorSnapshotFixture("root", 8, cursor(4))
  source.nodes[1].logical_state = "cold"
  source.nodes[1].activation!.status = "succeeded"
  source.nodes[1].revision.actor_directory_revision = 3
  await app.press("id:burst")
  await app.waitFor("id:actors-empty")
  await app.waitFor("text:watch tree.root")
  await app.press("id:actor-filter-completed")
  expect(app.shows("id:child-messages-actor-0")).toBe(true)
  expect(app.shows("text:verified text")).toBe(false)
})

test("folded branches distinguish running, failed and unknown work from the parent", async () => {
  const source = actorSnapshotFixture("root", 9)
  source.nodes[9].logical_state = "failed"
  source.nodes[9].revision.actor_directory_revision = 2
  const app = await start({ [path()]: { headers: json, body: source } })
  await app.waitFor("id:actor-fold-root")
  await app.press("id:actor-fold-root")
  expect(app.shows("text:已折叠 9 名 · 需处理 1 · 运行中 1")).toBe(true)
  await app.press("id:actor-filter-attention")
  expect(app.shows("id:child-messages-actor-8")).toBe(true)
  expect(app.count("id:child-messages-actor-0")).toBe(0)
  await app.press("id:actor-fold-actor-0")
  expect(app.shows("text:已折叠 1 名 · 需处理 1")).toBe(true)
  await app.press("id:actor-filter-all")
  expect(app.count("id:actor-status-actor-0")).toBe(0)
  await app.press("id:actor-fold-all")
  expect(app.shows("id:actor-status-actor-8")).toBe(true)
  expect(app.requests().length).toBe(1)
})

test("search Enter opens a single child and Escape clears it without refetching", async () => {
  const source = actorSnapshotFixture("root", 8, cursor(1))
  source.nodes[1].title = "Find ME"
  const app = await start({ [path()]: { headers: json, body: source } })
  await app.waitFor("id:actor-search")
  await app.type("id:actor-search", "wrong")
  await app.keyboard.press("escape")
  expect(app.value("id:actor-search")).toBe("")
  expect(app.shows("id:actor-status-actor-7")).toBe(true)
  await app.type("id:actor-search", "find")
  await app.keyboard.press("enter")
  await app.waitFor("text:verified text")
  await app.press("id:actor-clear")
  expect(app.shows("text:verified text")).toBe(false)
  expect(app.requests().length).toBe(2)
})

test("a deeply nested snapshot can be folded without recursive native rendering", () => {
  const data = actorSnapshotFixture("root", 1023)
  for (let i = 1; i < data.nodes.length; i++) {
    data.nodes[i].parent_actor_id = data.nodes[i - 1].actor_id
    data.nodes[i].depth = i
  }
  const parsed = parsePublicActorSnapshot({
    ...data, schema_version: 2, refresh_after_ms: null, snapshot_id: "as2-" + "b".repeat(64),
    nodes: data.nodes.map(n => ({ ...n, local_task: null })),
  }, "root")
  expect(actorRows(parsed, new Set()).length).toBe(1024)
  expect(actorRows(parsed, new Set(["actor-399"])).length).toBe(401)
})

test("attention keeps a pending child selected across plan reads and unchanged snapshots", async () => {
  let seq = 1
  const app = await start({
    [path()]: () => ({ headers: json, body: actorSnapshotFixture("root", 8, cursor(seq)) }),
    [api + "sessions/root/orchestration"]: { body: { session_id: "root" }, delay: 300 },
  })
  await app.waitFor("text:watch tree.root")
  await app.press("id:offer")
  await app.press("id:actor-filter-attention")
  await app.press("id:child-messages-actor-0")
  await app.waitFor("text:verified text")
  await app.press("id:process-plan")
  await app.waitFor("text:暂无流程计划")
  expect(app.shows("text:watch actor.actor-0")).toBe(true)
  seq = 4
  await app.press("id:burst")
  await app.waitUntil(() => app.requests().filter(r => r.url === path()).length === 2)
  await app.waitUntil(() => app.enabled("id:process-plan"))
  expect(app.shows("text:watch actor.actor-0")).toBe(true)
  expect(app.shows("text:verified text")).toBe(true)
  expect(app.requests().filter(r => r.url === history).length).toBe(1)
  await app.press("id:resolved")
  await app.waitFor("text:watch tree.root")
  expect(app.shows("text:verified text")).toBe(false)
})
