import { expect, open, test, type OpenOptions } from "nsh/test"
import { unconfirmed } from "./ProviderAPI"

const api = "http://127.0.0.1:19351/api/v1/"
const inventory = api + "schedules"
const workflows = api + "bamboo/workflow-catalog?orchestration_only=true"
const history = inventory + "/sync/runs"
const selectedSession = api + "sessions/child-1"
const interval = { type: "interval", every_seconds: 3600, anchor_at: "2025-01-01T01:00:00.123456789Z" }
const once = { type: "once", at: "2098-06-06T09:00:00.000Z" }
const normal = {
  id: "sync",
  name: "测试任务",
  enabled: false,
  trigger: interval,
  updated_at: "2025-01-01T02:00:00Z",
  misfire_policy: { type: "run_once" },
  overlap_policy: "queue_one",
  run_config: {
    auto_execute: true,
    task_message: "总结本周进展",
    project_id: "project-1",
    reasoning_effort: "high",
    terminal_marker: "DONE",
  },
  state: { total_run_count: 3, total_success_count: 2, total_failure_count: 1, total_missed_count: 1 },
}
const workflow = {
  id: "read-once",
  name: "汇总进展",
  description: "读取任务列表",
  source: "user",
  status: "valid",
  winner: true,
  kind: "orchestration",
  invocation_policy: { automatic: true, explicit: false },
  revision: 7,
  argument_schema: {
    type: "object",
    required: ["file"],
    properties: { file: { type: "string" } },
    additionalProperties: false,
  },
}
const running = {
  run_id: "run-1",
  schedule_id: "sync",
  scheduled_for: "2025-01-01T01:00:00Z",
  started_at: "2025-01-01T01:00:02Z",
  session_id: "chat-1",
  status: "running",
  was_catch_up: true,
}
const target = { workflow_id: "read-once", revision: 7, args: { file: "report" } }
const scheduledWorkflow = {
  ...normal,
  trigger: once,
  run_config: { auto_execute: true, project_id: "project-1", workflow_target: target },
}
type Network = Exclude<NonNullable<OpenOptions["network"]>, string>
async function fixture(routes: Network = {}, width = 920) {
  const app = await open("./CatalogFixture.tsx", {
    network: {
      [api + "mcp/servers"]: { body: { servers: [] } },
      [inventory]: { body: { schedules: [normal] } },
      [selectedSession]: { body: { session: { id: "child-1", kind: "child" } } },
      ...routes,
    },
    width,
    height: 1050,
    platform: "macos",
  })
  await app.press("id:tab-schedules")
  await app.waitFor("id:catalog-create")
  return app
}

test("schedule edits convert interval units and retain project membership, anchor, marker and effort", async () => {
  let task: unknown = normal
  const app = await fixture({
    [inventory]: () => ({ body: { schedules: [task] } }),
    ["PATCH " + inventory + "/sync"]: (r) => {
      task = { ...normal, ...JSON.parse(r.body!) }
      return { body: task }
    },
  })
  await app.press("id:catalog-card-0")
  await app.press("id:catalog-action-edit")
  expect(app.value("id:catalog-field-seconds")).toBe("1")
  await app.press("id:catalog-field-unit")
  await app.press("text:分钟")
  await app.clear("id:catalog-field-seconds")
  await app.type("id:catalog-field-seconds", "1.5")
  await app.press("id:confirm")
  expect(app.requests().some((r) => r.method === "PATCH")).toBe(false)
  await app.press("id:confirm")
  await app.waitFor("text:已保存并核对设置")
  const body = JSON.parse(app.requests().find((r) => r.method === "PATCH")!.body!)
  expect(body.run_config).toEqual(normal.run_config)
  expect(body.trigger).toEqual({ ...interval, every_seconds: 90 })
})

for (const stale of [true, false])
  test(
    "only automatic workflow winners can schedule; received revision rechecked at confirmation stale=" + stale,
    async () => {
      let reads = 0,
        task: unknown
      const app = await fixture(
        {
          [inventory]: () => ({ body: { schedules: task ? [task] : [] } }),
          [workflows]: () => ({
            body: {
              revision: 12,
              entries: [
                {
                  ...workflow,
                  id: "manual",
                  name: "手工任务",
                  invocation_policy: { automatic: false, explicit: true },
                },
                { ...workflow, id: "shadow", name: "已覆盖", winner: false },
                { ...workflow, revision: stale && reads++ > 0 ? 8 : 7 },
              ],
            },
          }),
          ["POST " + inventory + "/preview"]: { body: { timezone: "UTC", next_fire_at: once.at } },
          ["POST " + inventory]: (r) => {
            task = { ...normal, ...JSON.parse(r.body!) }
            return { body: task }
          },
        },
        660,
      )
      await app.press("id:schedule-workflow")
      await app.waitFor("id:catalog-field-once")
      await app.type("id:catalog-field-name", "单次工作流")
      await app.type("id:catalog-field-once", once.at)
      await app.press("id:catalog-field-enabled")
      await app.press("text:开启")
      await app.press("id:catalog-field-workflow")
      expect(app.texts().join("").includes("手工任务")).toBe(false)
      expect(app.texts().join("").includes("已覆盖")).toBe(false)
      await app.press("text:汇总进展 · v7 · 全局")
      await app.press("id:confirm")
      await app.waitFor("id:catalog-action-error")
      expect(app.requests().some((r) => r.method === "POST")).toBe(false)
      await app.clear("id:catalog-field-args-global:read-once")
      await app.type("id:catalog-field-args-global:read-once", JSON.stringify(target.args))
      await app.press("id:confirm")
      await app.waitUntil(() => app.texts().join("").includes("预计首次触发"))
      expect(app.requests().some((r) => r.method === "POST" && r.url === inventory)).toBe(false)
      await app.press("id:confirm")
      await app.waitFor(stale ? "text:工作流或版本已变更，请重新打开编辑器。" : "text:已保存并核对设置")
      const writes = app.requests().filter((r) => r.method === "POST" && r.url === inventory)
      expect(writes.length).toBe(stale ? 0 : 1)
      if (!stale) {
        const body = JSON.parse(writes[0].body!)
        expect(body.trigger).toEqual(once)
        expect(body.enabled).toBe(true)
        expect(body.run_config).toEqual({ workflow_target: target, auto_execute: true })
      }
    },
  )

test("time-only edits preserve a project workflow without crossing scopes or exposing saved inputs", async () => {
  let saved: unknown = scheduledWorkflow
  const app = await fixture({
    [inventory]: () => ({ body: { schedules: [saved] } }),
    ["PATCH " + inventory + "/sync"]: (r) => {
      saved = { ...scheduledWorkflow, ...JSON.parse(r.body!) }
      return { body: saved }
    },
  })
  await app.press("id:catalog-card-0")
  await app.press("id:catalog-action-edit")
  expect(app.texts().join("").includes("report")).toBe(false)
  await app.clear("id:catalog-field-once")
  await app.type("id:catalog-field-once", "2099-01-01T09:00:00Z")
  await app.press("id:confirm")
  await app.press("id:confirm")
  await app.waitFor("text:已保存并核对设置")
  const body = JSON.parse(app.requests().find((r) => r.method === "PATCH")!.body!)
  expect(Object.hasOwn(body, "run_config")).toBe(false)
})

test("confirmation detects a different saved trigger even with matching type and stamp", async () => {
  const app = await fixture({
    ["PATCH " + inventory + "/sync"]: { body: normal },
  })
  await app.press("id:catalog-card-0")
  await app.press("id:catalog-action-edit")
  await app.clear("id:catalog-field-seconds")
  await app.type("id:catalog-field-seconds", "4")
  await app.press("id:confirm")
  await app.press("id:confirm")
  await app.waitFor("text:" + unconfirmed)
  expect(app.requests().filter((r) => r.method === "PATCH").length).toBe(1)
})

for (const stale of [true, false])
  test("run now verifies the returned run identity stale=" + stale, async () => {
    const app = await fixture({
      ["POST " + inventory + "/sync/run"]: { body: { success: true, schedule_id: "sync", run_id: "run-1" } },
      [history]: { body: { schedule_id: "sync", runs: [{ ...running, run_id: stale ? "other" : "run-1" }] } },
    })
    await app.press("id:catalog-card-0")
    await app.press("id:catalog-action-run")
    expect(app.requests().some((r) => r.method === "POST")).toBe(false)
    await app.press("id:confirm")
    await app.waitFor("text:" + (stale ? unconfirmed : "运行记录已核对 · 执行中"))
    expect(app.requests().filter((r) => r.method === "POST").length).toBe(1)
  })
for (const changed of [false, true])
  test("cancellation rechecks the actual run and session, excludes workflow runs changed=" + changed, async () => {
    let count = 0,
      stopping = false
    const app = await fixture({
      [history]: () => ({
        body: {
          schedule_id: "sync",
          runs: [
            {
              ...running,
              session_id: changed && count++ ? "other" : "chat-1",
              status: stopping ? "cancelled" : "running",
            },
            { ...running, run_id: "workflow", workflow_run_id: "wf", outcome_reason: "private failure" },
          ],
        },
      }),
      ["POST " + history + "/run-1/cancel"]: () => {
        stopping = true
        return { status: 202, body: { schedule_id: "sync", run_id: "run-1", status: "cancel_requested" } }
      },
    })
    await app.press("id:catalog-card-0")
    await app.press("id:catalog-inspect")
    await app.waitFor("id:schedule-stop-run-1")
    expect(app.shows("id:schedule-stop-workflow")).toBe(false)
    expect(app.texts().join("").includes("private failure")).toBe(false)
    await app.press("id:schedule-stop-run-1")
    expect(app.requests().some((r) => r.method === "POST")).toBe(false)
    await app.press("id:confirm")
    await app.waitFor(changed ? "id:catalog-action-error" : "text:运行记录已核对 · 已取消")
    expect(app.requests().filter((r) => r.method === "POST").length).toBe(changed ? 0 : 1)
  })
for (const stale of [true, false])
  test("scheduled workflow binds selected root scope; reassigned=" + stale, async () => {
    let reads = 0,
      task: unknown
    const app = await fixture({
      [inventory]: () => ({ body: { schedules: task ? [task] : [] } }),
      [selectedSession]: () => ({
        body: {
          session: {
            id: "child-1",
            kind: "root",
            root_mode_birth_token: "a".repeat(64),
            project_id: stale && reads++ > 0 ? "changed" : "proj",
            workspace_path: "/tmp/work",
            execution_compatibility: { execution_allowed: true },
          },
        },
      }),
      [workflows]: { body: { revision: 1, entries: [] } },
      [workflows + "&session_id=child-1"]: { body: { revision: 2, entries: [{ ...workflow, source: "project" }] } },
      ["POST " + inventory]: (r) => {
        task = { ...normal, ...JSON.parse(r.body!) }
        return { body: task }
      },
    })
    await app.press("id:schedule-workflow")
    await app.waitFor("id:catalog-field-once")
    await app.type("id:catalog-field-name", "项目任务")
    await app.type("id:catalog-field-once", once.at)
    await app.press("id:catalog-field-workflow")
    await app.press("text:汇总进展 · v7 · 当前项目")
    await app.clear("id:catalog-field-args-session:read-once")
    await app.type("id:catalog-field-args-session:read-once", JSON.stringify(target.args))
    await app.press("id:confirm")
    expect(app.texts().join("").includes("/tmp/work")).toBe(true)
    await app.press("id:confirm")
    await app.waitFor(stale ? "id:catalog-action-error" : "text:已保存并核对设置")
    const posts = app.requests().filter((r) => r.method === "POST" && r.url === inventory)
    expect(posts.length).toBe(stale ? 0 : 1)
    if (!stale)
      expect(JSON.parse(posts[0].body!).run_config).toEqual({
        auto_execute: true,
        workflow_target: target,
        project_id: "proj",
        workspace_path: "/tmp/work",
      })
  })

for (const matching of [true, false])
  test("replacing scoped workflow keeps project and requires the same root scope, matching=" + matching, async () => {
    let saved: unknown = scheduledWorkflow
    const app = await fixture({
      [inventory]: () => ({ body: { schedules: [saved] } }),
      [selectedSession]: {
        body: {
          session: {
            id: "child-1",
            kind: "root",
            root_mode_birth_token: "a".repeat(64),
            project_id: matching ? "project-1" : "other",
            execution_compatibility: { execution_allowed: true },
          },
        },
      },
      [workflows + "&session_id=child-1"]: {
        body: { revision: 2, entries: [{ ...workflow, revision: 8, source: "project" }] },
      },
      ["PATCH " + inventory + "/sync"]: (r) => {
        saved = { ...scheduledWorkflow, ...JSON.parse(r.body!) }
        return { body: saved }
      },
    })
    await app.press("id:catalog-card-0")
    await app.press("id:schedule-change-workflow")
    if (!matching) {
      await app.waitUntil(() => app.texts().join("").includes("请先打开相同项目和工作目录"))
      expect(app.requests().some((r) => r.method === "PATCH")).toBe(false)
      return
    }
    await app.waitFor("id:catalog-field-once")
    await app.press("id:catalog-field-workflow")
    await app.press("text:汇总进展 · v8 · 当前项目")
    expect(app.texts().join("").includes("report")).toBe(false)
    await app.clear("id:catalog-field-args-session:read-once")
    await app.type("id:catalog-field-args-session:read-once", JSON.stringify({ file: "new" }))
    await app.press("id:confirm")
    await app.press("id:confirm")
    await app.waitFor("text:已保存并核对设置")
    const patch = app.requests().find((r) => r.method === "PATCH")
    expect(JSON.parse(patch!.body!).run_config).toEqual({
      auto_execute: true,
      workflow_target: { ...target, revision: 8, args: { file: "new" } },
      project_id: "project-1",
    })
  })
test("a pending workflow admission cannot be mistaken for a cancellable chat run", async () => {
  const app = await fixture({
    [inventory]: { body: { schedules: [scheduledWorkflow] } },
    [history]: { body: { schedule_id: "sync", runs: [running] } },
  })
  await app.press("id:catalog-card-0")
  await app.press("id:catalog-inspect")
  await app.waitUntil(() => app.texts().join("").includes("chat-1"))
  expect(app.shows("id:schedule-stop-run-1")).toBe(false)
})
test("a new stop marker cannot arm a repeating task on an older host", async () => {
  const app = await fixture({
    ["POST " + inventory + "/preview"]: { body: { timezone: "UTC", next_fire_at: once.at } },
  })
  await app.press("id:catalog-card-0")
  await app.press("id:catalog-action-edit")
  await app.clear("id:catalog-field-marker")
  await app.type("id:catalog-field-marker", "FINISHED")
  await app.press("id:catalog-field-enabled")
  await app.press("text:开启 >> nth=1")
  await app.press("id:confirm")
  await app.waitFor("text:请先关闭按计划触发并保存，确认服务端已保留结束标记后再开启。")
  expect(app.requests().some((r) => r.method === "PATCH")).toBe(false)
})
test("enabled schedule edits require a preview with a future occurrence before any write", async () => {
  const app = await fixture({
    ["POST " + inventory + "/preview"]: { body: { timezone: "UTC", next_fire_at: null } },
  })
  await app.press("id:catalog-card-0")
  await app.press("id:catalog-action-edit")
  await app.press("id:catalog-field-enabled")
  await app.press("text:开启 >> nth=1")
  await app.press("id:confirm")
  await app.waitFor("id:catalog-action-error")
  expect(app.requests().some((r) => r.method === "PATCH")).toBe(false)
  expect(app.shows("id:catalog-field-enabled")).toBe(true)
})
