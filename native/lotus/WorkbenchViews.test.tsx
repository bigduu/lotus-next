import { expect, open, test, type OpenOptions } from "nsh/test"
import { actorSnapshotFixture, actorSnapshotV2Fixture } from "../../src/test/fixtures/actorSnapshot"
import { diffRows } from "../lotus-kit"

const base = "http://127.0.0.1:19383",
  api = base + "/api/v1/"
const created_at = "2026-12-04T00:00:00Z"
const session = {
  id: "root",
  title: "Studio",
  kind: "root",
  created_at,
  model: "main",
  provider: "local",
  is_running: false,
  activity: "idle",
  permission_mode: "default",
  thinking_mode: "standard",
  root_orchestration_only: false,
  root_mode_transition_epoch: 0,
  root_mode_birth_token: "a".repeat(64),
  workspace_path: "/studio",
  has_pending_question: false,
  execution_compatibility: { execution_allowed: true },
}
const task = (id: string, description: string, depends_on: string[], status = "pending") => ({
  id,
  description,
  depends_on,
  status,
})
const tasks = [
  task("prepare", "Prepare", [], "completed"),
  task("code", "Code", ["prepare"], "completed"),
  task("design", "Design", ["prepare"], "in_progress"),
  { ...task("test", "Run tests", ["code"], "in_progress"), notes: "Check widths" },
  task("merge", "Merge", ["test", "design"]),
]
const long = "const value = " + "word ".repeat(70)
const diff = ["--- a/layout.ts", "+++ b/layout.ts", "@@ -8,3 +11,4 @@", "-old", "+new", "+" + long, " ", " done"]
const change = "id:review-file-0"
function start(
  read = () => tasks,
  truncated = false,
  extra: Exclude<NonNullable<OpenOptions["network"]>, string> = {},
  fixture = "./App.tsx",
) {
  const messages = [
    { id: "question", role: "user", content: "Update layout", created_at },
    {
      id: "run",
      role: "assistant",
      content: "",
      created_at,
      tool_calls: [
        {
          id: "call",
          type: "function",
          function: { name: "Edit", arguments: JSON.stringify({ file_path: "layout.ts" }) },
        },
      ],
    },
    {
      id: "result",
      role: "tool",
      created_at,
      tool_call_id: "call",
      tool_success: true,
      content: JSON.stringify({
        operation: "Edit",
        file_path: "layout.ts",
        diff: { unified: diff.join("\n"), truncated },
      }),
    },
    { id: "answer", role: "assistant", content: "Updated", created_at },
  ]
  return open(fixture, {
    platform: "macos",
    width: 1380,
    height: 1030,
    storage: { "lotus.backend": base, ["lotus.session." + base]: "root" },
    network: {
      [api + "sessions?kind=root&limit=60&offset=0"]: { body: { sessions: [session], total: 1 } },
      [api + "execute/defaults"]: { body: { provider: "local", model: "main" } },
      [base + "/v1/bamboo/provider-catalog"]: { body: { providers: [], models: [] } },
      [api + "sessions/root"]: { headers: { etag: '"1"' }, body: { session } },
      [api + "sessions?limit=200&offset=0&kind=child&root_session_id=root"]: {
        body: { sessions: [], total: 0, offset: 0 },
      },
      [api + "task/root"]: () => ({ body: { session_id: "root", items: read() } }),
      [api + "history/root"]: {
        body: { session_id: "root", messages, is_delta: false, total_message_count: messages.length },
      },
      [api + "respond/root/pending"]: { body: { has_pending_question: false } },
      ...extra,
    },
  })
}

for (const recovery of ["same", "denied", "missing", "changed workspace"]) {
  test("a review note waits for confirmed session details after a background refresh · " + recovery, async () => {
    let status = 200, current = session
    const app = await start(undefined, false, {
      [api + "sessions/root"]: () => status === 200
        ? { headers: { etag: '"1"' }, body: { session: current } }
        : { status },
    }, "./ProjectGoalRefreshFixture.tsx")
    await app.waitFor("text:Updated")
    await app.press("id:inspector")
    await app.waitFor("id:workbench-tab")
    await app.press("id:workbench-tab")
    await app.press("text:审查更改")
    await app.waitFor(change)
    await app.press(change)
    await app.press("id:mark-reviewed")
    await app.press("id:review-discuss")
    await app.type("id:review-note", "Verify spacing")
    for (const failure of [503, recovery === "denied" ? 403 : recovery === "missing" ? 404 : 429]) {
      status = failure
      await app.keyboard.press("mod+u")
      await app.waitUntil(() => app.texts().some(label => label.includes("HTTP " + failure)))
      await app.waitFor("id:review-unavailable")
      expect(app.count("id:review-note") + app.count(change) + app.count("id:review-comment")).toBe(0)
    }
    if (recovery === "changed workspace") current = { ...session, workspace_path: "/elsewhere" }
    status = 200
    await app.keyboard.press("mod+u")
    await app.waitFor(change)
    const same = recovery === "same"
    expect(app.texts().join("").includes(same ? "已看 1 / 1" : "已看 0 / 1")).toBe(true)
    if (same) {
      await app.waitFor("id:review-note")
      expect(app.value("id:review-note")).toBe("Verify spacing")
    } else {
      expect(app.count("id:review-note")).toBe(0)
      await app.press(change)
      await app.press("id:review-discuss")
      expect(app.value("id:review-note")).toBe("")
    }
    expect(app.requests().every(r => r.method === "GET")).toBe(true)
  })
}

test("workbench layout keeps the focused review editor while floating, docking and maximizing", async () => {
  const app = await start()
  const note = "id:review-note", panel = "id:right-panel"
  await app.waitFor("text:Updated")
  await app.press("id:inspector")
  await app.waitFor("id:workbench-tab")
  await app.press("id:workbench-tab")
  await app.press("text:审查更改")
  await app.waitFor(change)
  await app.press(change)
  await app.press("id:review-discuss")
  await app.type(note, "Verify layout!?")
  await app.setViewport(730, 1030)
  await app.waitFor("id:panel-backdrop")
  expect(app.value(note)).toBe("Verify layout!?")
  await app.keyboard.press("backspace")
  expect(app.value(note)).toBe("Verify layout!")
  await app.setViewport(1180, 1030)
  await app.waitFor("id:tools-resize")
  await app.keyboard.press("backspace")
  expect(app.value(note)).toBe("Verify layout")
  const width = app.layout(panel)!.width
  await app.press("id:maximize-panel")
  await app.waitUntil(() => app.layout(panel)?.width === 1180)
  expect(app.value(note)).toBe("Verify layout")
  await app.press("id:maximize-panel")
  await app.waitUntil(() => app.layout(panel)?.width === width)
  expect(app.value(note)).toBe("Verify layout")
  expect(app.requests().every(r => r.method === "GET")).toBe(true)
})

test("workbench layout preserves the divider width and accessible backdrop across resize", async () => {
  const app = await start()
  const panel = "id:right-panel", divider = "id:tools-resize", backdrop = "id:panel-backdrop"
  await app.waitFor("text:Updated")
  await app.press("id:inspector")
  await app.waitFor(divider)
  const initial = app.layout(panel)!.width
  expect(initial).toBe(402)
  expect(app.accessibility(divider)?.label).toBe("调整工作台宽度")
  await app.drag(divider, { x: -40 })
  const width = app.layout(panel)!.width
  expect(width).toBe(initial + 40)
  await app.setViewport(730, 790)
  await app.waitFor(backdrop)
  expect(app.count(divider)).toBe(0)
  expect(app.accessibility(backdrop)?.role).toBe("button")
  expect(app.accessibility(backdrop)?.label).toBe("关闭侧栏")
  expect(app.layout("id:main")!.width).toBe(730)
  expect(app.layout(panel)!.x).toBe(730 - width)
  expect(app.layout(panel)!.height).toBe(790)
  await app.setViewport(1180, 790)
  await app.waitFor(divider)
  expect(app.count(backdrop)).toBe(0)
  expect(app.count(panel)).toBe(1)
  expect(app.layout(panel)!.width).toBe(width)
  expect(app.layout(panel)!.x).toBe(1180 - width)
  const main = app.layout("id:main")!
  expect(main.x + main.width + app.layout(divider)!.width).toBe(app.layout(panel)!.x)
  await app.setViewport(730, 790)
  await app.press(backdrop, { position: { x: 24, y: 350 } })
  await app.waitUntil(() => !app.shows(panel))
  expect(app.count(backdrop)).toBe(0)
})

test("maximized graph stays centered through zoom, focus, search and task replacement", async () => {
  let items = tasks
  const app = await start(() => items)
  await app.waitFor("text:Updated")
  await app.press("id:inspector")
  await app.waitFor("id:show-task-graph")
  await app.press("id:show-task-graph")
  await app.waitFor("id:task-graph-node-test")
  await app.press("id:maximize-panel")
  await app.press("id:task-graph-fit")
  const centered = () => {
    const frame = app.layout("id:task-graph-viewport")!,
      canvas = app.layout("id:task-graph")!
    return frame.width > 1000 && Math.abs(canvas.x + canvas.width / 2 - frame.x - frame.width / 2) < 2
  }
  await app.waitUntil(centered)
  expect(app.texts().join().includes("已完成 2 / 5")).toBe(true)
  const initial = app.layout("id:task-graph-node-prepare")!.width
  await app.press("id:task-graph-in")
  await app.waitUntil(() => app.layout("id:task-graph-node-prepare")!.width > initial)
  expect(centered()).toBe(true)
  await app.press("id:task-graph-node-test")
  await app.waitFor("text:Check widths")
  await app.press("id:task-focus")
  expect(app.count("id:task-graph-node-prepare")).toBe(0)
  expect(app.count("id:task-graph-node-merge")).toBe(1)
  await app.press("id:close-task")
  await app.waitFor("id:task-graph-node-prepare")
  await app.press("id:find-task")
  await app.waitFor("id:find-task-search")
  await app.type("id:find-task-search", "Design")
  await app.press("role:option[Design]")
  expect(app.count("id:task-graph-node-test")).toBe(0)
  items = [task("a", "First", ["b"]), task("b", "Second", ["a"])]
  await app.press("id:reload-pane")
  await app.waitFor("id:task-row-a")
  expect(app.count("id:task-graph")).toBe(0)
  expect(app.count("id:task-title")).toBe(0)
})

test("paired rows track hunk starts, unpaired lines, empty lines and literal header-like text", () => {
  const rows = diffRows([...diff, "@@ -32 +42 @@", "--- title", "+++ title"])
  expect(rows.map(({ left, right }) => [left?.line ?? null, right?.line ?? null])).toEqual([
    [null, null],
    [8, 11],
    [null, 12],
    [9, 13],
    [10, 14],
    [null, null],
    [32, 42],
  ])
  expect(rows[3].left?.value).toBe("")
  expect(rows[6].right?.value).toBe("++ title")
  expect(
    diffRows(diff, "before")
      .slice(1)
      .map((row) => row.left?.value),
  ).toEqual(["old", "", "done"])
  expect(
    diffRows(diff, "after")
      .slice(1)
      .map((row) => row.left?.value),
  ).toEqual(["new", long, "", "done"])
})

for (const partial of [false, true]) {
  test(
    "file comparison wraps both columns, preserves blank rows and guards incomplete review, partial=" + partial,
    async () => {
      const app = await start(undefined, partial)
      await app.waitFor("text:Updated")
      await app.press("id:inspector")
      await app.waitFor("id:workbench-tab")
      await app.press("id:maximize-panel")
      await app.press("id:workbench-tab")
      await app.press("text:审查更改")
      await app.waitFor(change)
      await app.press(change)
      await app.press("id:review-diff-split")
      const body = () => app.layout("id:review-diff-body")!
      await app.waitUntil(() => body().width > 1380)
      expect(app.texts().join().includes("+++ b/layout.ts")).toBe(false)
      const height = body().height
      expect(height).toBeGreaterThanOrEqual(100)
      await app.press("id:review-diff-wrap")
      await app.waitUntil(() => body().width < 1380 && body().height > height)
      expect(app.count("id:mark-reviewed")).toBe(partial ? 0 : 1)
      if (!partial) {
        await app.press("id:mark-reviewed")
        await app.waitUntil(() => app.texts().join().includes("已看 1 / 1"))
        await app.press("id:mark-reviewed")
        await app.waitUntil(() => app.texts().join().includes("已看 0 / 1"))
      }
      await app.press("id:review-discuss")
      await app.type("id:review-note", "Verify spacing")
      await app.press("id:review-comment")
      await app.press("id:close-panel")
      await app.waitFor("id:message-input")
      expect(app.value("id:message-input")?.includes("layout.ts\nVerify spacing")).toBe(true)
      expect(app.requests().every((r) => r.method === "GET")).toBe(true)
    },
  )
}

test("real inspector opens a read-only agent hierarchy without changing the main draft", async () => {
  const app = await start(undefined, false, {
    [api + "bootstrap"]: { body: {
      schema_version: 1, server: { product: "bamboo" }, api: { canonical_base_path: "/api/v1" },
      auth: { policy: "open", password_enabled: false, device_auth_enabled: false, request_state: "local_bypass" },
    } },
    [api + "actors/root/snapshot?subtree_id=root"]: {
      headers: { "content-type": "application/vnd.bamboo.actor-snapshot.v2+json" },
      body: actorSnapshotV2Fixture("stop_unconfirmed"),
    },
    [api + "sessions/root/orchestration"]: { body: { session_id: "root" } },
  })
  await app.waitFor("text:Updated")
  await app.type("id:message-input", "unfinished text")
  await app.press("id:inspector")
  await app.waitFor("id:workbench-tab")
  await app.press("id:workbench-tab")
  await app.press("text:子代理")
  await app.waitFor("id:actor-status-actor-0")
  expect(app.texts().some(label => label.includes("停止待确认"))).toBe(true)
  await app.press("id:process-plan")
  await app.waitFor("text:暂无流程计划")
  await app.press("id:close-panel")
  await app.waitFor("id:message-input")
  expect(app.value("id:message-input")).toBe("unfinished text")
  expect(app.requests().every(r => r.method === "GET")).toBe(true)
})

test("the workbench counts already verified pending children once and does not start its own approval reads", async () => {
  const request = {
    parent_session_id: "root", child_session_id: "actor-0", request_id: "approval", child_attempt: 1,
    version: 11, tool_name: "Write", permission: "edit", resource: "local.txt", state: "pending",
  }
  const app = await start(undefined, false, {
    [api + "bootstrap"]: { body: {
      schema_version: 1, server: { product: "bamboo" }, api: { canonical_base_path: "/api/v1" },
      auth: { policy: "open", password_enabled: false, device_auth_enabled: false, request_state: "local_bypass" },
    } },
    [api + "subagents/snapshot"]: { body: { schema_version: 1, approvals: [
      request,
      { ...request, request_id: "retry", child_attempt: 2 },
      { ...request, request_id: "new", child_session_id: "actor-2" },
      { ...request, request_id: "other", child_session_id: "actor-1", parent_session_id: "other" },
      { ...request, request_id: "done", child_session_id: "actor-3", state: "delivered" },
    ] } },
    [api + "actors/root/snapshot?subtree_id=root"]: {
      headers: { "content-type": "application/json" }, body: actorSnapshotFixture("root", 8),
    },
  })
  const reads = () => app.requests().filter(r => r.url === api + "subagents/snapshot").length
  await app.waitFor('id:approve-["root","actor-0",1,"approval"]')
  const before = reads()
  await app.press("id:inspector")
  await app.waitFor("id:workbench-tab")
  await app.press("id:workbench-tab")
  await app.press("text:子代理")
  await app.waitFor("id:actor-fold-root")
  await app.press("id:actor-fold-root")
  await app.waitFor("text:已折叠 8 名 · 待授权 2")
  await app.press("id:actor-filter-attention")
  expect(app.shows("id:child-messages-actor-0")).toBe(true)
  expect(app.shows("id:child-messages-actor-2")).toBe(true)
  expect(app.count("id:child-messages-actor-3")).toBe(0)
  expect(app.count("id:child-messages-actor-1")).toBe(0)
  expect(reads()).toBe(before)
  expect(app.requests().every(r => r.method === "GET")).toBe(true)
})
