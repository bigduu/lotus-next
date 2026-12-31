import { open, test, expect, type OpenOptions } from "nsh/test"

const api = "http://127.0.0.1:19321/api/v1/", tickets = api + "tickets/"
const bootstrap = api + "bootstrap", manifest = api + "projects/p1", scope = tickets + "scope"
const board = "POST " + tickets + "project-board", inspect = "POST " + tickets + "inspect"
const live = tickets + "patrol/observation", saved = tickets + "patrol/status"
const owner = { schema_version: 1, server: { product: "bamboo" }, api: { canonical_base_path: "/api/v1" },
  auth: { password_enabled: false, device_auth_enabled: false, policy: "open", request_state: "local_bypass" } }
const project = { id: "p1", name: "Lotus", project_manager_session_id: "manager", status: "active",
  revision: 1, project_path: "/demo", created_at: "2026-01-01T00:00:00Z" }
const snapshot = { commit: "A", seq: 24, authority_epoch: 5 }
const envelope = { snapshot, coverage: "complete", index_seq: 24, truncated: false, omitted_count: 0, next_cursor: null }
const binding = { scope_id: "scope", binding_revision: 1, supervisor_session_id: "bamboo-default-supervisor" }
const status = { binding, available: true, readable: true, mutation_enabled: false, dispatch_enabled: false,
  capabilities: { ticket_scope_v1: true }, overview: { ...envelope, data: { work_count: 1 } } }
const ticket = {
  id: "w", kind: "work", scope_id: "scope", state: "active", generation: 2, record_revision: 2, contract_revision: 1,
  active_assignment: "a", current_submission: null, accepted_submission: null, archived: false, blocked: null,
  contract: { title: "Plan", objective: "Document the results", constraints: [], acceptance: [] },
}
const attempt = { id: "a", state: "running", work_id: "w", generation: 2, authority_epoch: 5, contract_revision: 1,
  process_stopped: false, runtime: { session_id: "worker", run_id: "run-57" }, step_id: "step-3", attempt_id: "attempt-5" }
const view = { ticket, assignments: [attempt], dispatch_authority_epochs: { a: 3 }, submissions: [], requests: [],
  sections: ["requests", "submissions", "assignments"] }
const page = { ...envelope, data: { project_id: "p1", rows: [{ ticket, stage: "doing" }],
  counts: { todo: 0, doing: 1, testing: 0, done: 0, blocked: 0, cancelled: 0, total: 1 } } }
const selector = { project_id: "p1", work_id: "w", assignment_id: "a" }
const fence = { ...selector, generation: 2, authority_epoch: 3 }
const observation = {
  scope: fence, ticket_commit: "A", state: "observed", execution_outcome_unknown: false,
  started_at_ms: 1000, heartbeat_at_ms: 1500, progress: { at_ms: 3100, sequence: 20 },
  expected_wait: { kind: "dependency", issued_at_ms: 3200, diagnostic_allowance_until_ms: 5200 },
  shadow_card: { assignment_state: "running", process: "running_reported" },
}
const id = { scope: fence, progress_sequence: 8 }
const escalation = { operation: { kind: "escalation", incident: id }, reason: "replan",
  deliveries: 1, delivery_limit: 3, queued: false, next_delivery_ms: 9500, cursor: 17, source_revision: 9 }
const incident = {
  id, reason: "no_progress", phase: "open", blocked_reason: null, opened: { at_ms: 1800, cursor: 9, source_revision: 6 },
  attempts: 2, diagnostic_attempt_limit: 4, last_diagnosis_at_ms: 2900, accounting_pending: true, escalation,
  pending_diagnostic_usage: "awaiting_provider",
  last_diagnosis: { through_cursor: 15, source_revision: 7, advice: { escalate: "replan" }, uncertain: true },
}
const checkpoint = { version: 1, cursor: 22, source_revision: 12, execution_facts_match: true,
  last_check_ms: 4000, next_check_ms: 8500, incident }
const record = { scope: fence, state: "available", ticket_commit: "A", ticket_cursor: 24,
  execution_facts_revision: 12, checkpoint }

type Routes = Exclude<NonNullable<OpenOptions["network"]>, string>
const details = (data: unknown) => ({ body: { ...envelope, data: [data] } })
async function start(extra: Routes = {}, locale = "zh-CN", width = 480, beforeDetail = false) {
  const app = await open("./ProjectPatrolFixture.tsx", {
    platform: "macos", height: 960, width, storage: { "lotus.preferences.v1": JSON.stringify({ locale }) },
    network: {
      [bootstrap]: { body: owner }, [manifest]: { body: project }, [scope]: { body: status },
      [api + "sessions/manager"]: { body: { session: { id: "manager", kind: "root", project_id: "p1", created_at: "2026-01-02T00:00:00Z" } } },
      [board]: { body: page }, [inspect]: details(view), ["POST " + live]: { body: observation },
      ["POST " + saved]: { body: record }, ...extra,
    },
  })
  await app.waitFor("id:work-back")
  if (!beforeDetail) await app.waitUntil(() => app.enabled("id:work-back"))
  return app
}

test("the manager reads execution and saved checks only on demand in a readable, non-writable scope", async () => {
  const app = await start()
  const reads = () => app.requests().filter(r => r.url === live || r.url === saved)
  expect(reads().length).toBe(0)
  await app.press("id:patrol-toggle")
  await app.waitFor("id:patrol-report")
  expect(reads().length).toBe(2)
  for (const read of reads()) {
    expect(read.method).toBe("POST")
    expect(JSON.parse(read.body!)).toEqual(selector)
    expect(Object.values(read.headers).includes("1")).toBe(read.url === live)
  }
  const words = app.texts().join("")
  for (const line of ["run-57", "已确认的认领", "报告为运行中", "等待依赖项", "仍在宽限期内", "已保存检查点",
    "已观察到有效进展", "诊断建议", "已标记为不确定", "等待服务提供方返回用量", "记录的下次投递", "1 · 当前上限 3"])
    if (!words.includes(line)) throw Error("Missing " + line)
  expect(app.requests().some(r => r.url.includes("tickets/update"))).toBe(false)
})

async function report(extra: Routes = {}, locale = "zh-CN", width = 480) {
  const app = await start(extra, locale, width)
  await app.press("id:patrol-toggle")
  await app.waitFor("id:patrol-report")
  return app
}
const checkpointWith = (fields: object) => ({ body: { ...record, checkpoint: { ...checkpoint, ...fields } } })
const incidentWith = (fields: object) => checkpointWith({ incident: { ...incident, ...fields } })

test("the saved diagnostic input, delivery source, and stale revision remain historical", async () => {
  const app = await report({ ["POST " + saved]: { body: {
    ...record, execution_facts_revision: 14, state: "stale", checkpoint: { ...checkpoint, execution_facts_match: false },
  } } })
  const words = app.texts().join("")
  for (const term of ["检查点已过期", "巡检时的执行记录为第 12 版，当前为第 14 版", "事件 15 · 执行记录第 7 版",
    "事件 17 · 执行记录第 9 版", "事件 9 · 执行记录第 6 版", "事件位置 22", "报告为运行中"]) {
    if (!words.includes(term)) throw Error("Missing " + term)
  }
  expect(words.includes("仍在宽限期内")).toBe(false)
  expect(words.includes("已保存检查点")).toBe(false)
})

for (const [label, extra, expected] of [
  ["queued", { queued: true }, "已排入 Supervisor 收件箱"],
  ["exhausted", { deliveries: 3 }, "投递次数已达上限"],
  ["resolved", {}, "已解决"],
] as const) {
  test(label + " delivery has no pending time or invented recovery", async () => {
    const app = await report({ ["POST " + saved]: incidentWith({
      escalation: { ...escalation, ...extra }, ...(label === "resolved" && {
        phase: "resolved", resolution: { at_ms: 3800, cursor: 21 },
      }),
    }) })
    expect(app.texts().join("").includes(expected)).toBe(true)
    expect(app.count("id:fact-patrol_status_escalation_next")).toBe(0)
    if (label === "resolved") expect(app.count("id:fact-assignment_health_incident_progress")).toBe(0)
  })
}

test("the current host check uses its own wait allowance and the recorded diagnostic baseline", async () => {
  const app = await report({
    ["POST " + saved]: checkpointWith({ last_check_ms: 5200 }),
    ["POST " + live]: { body: { ...observation, progress: { at_ms: 2400, sequence: 13 } } },
  })
  expect(app.shows("text:宽限期已结束")).toBe(true)
  expect(app.shows("text:已观察到有效进展")).toBe(true)
  expect(app.shows("text:尚未确认新进展")).toBe(true)
})

test("one unsupported reader cannot manufacture progress or erase an independent saved check", async () => {
  const app = await report({
    ["POST " + live]: { status: 404, body: "NeverShow" },
    ["POST " + saved]: checkpointWith({ incident: null }),
  })
  expect(app.shows("text:当前选择的运行时观测不可用。")).toBe(true)
  expect(app.shows("text:已保存检查点")).toBe(true)
  expect(app.shows("text:此快照未记录异常事件。")).toBe(true)
  expect(app.count("id:fact-assignment_health_process_report")).toBe(0)
  expect(app.texts().join("").includes("NeverShow")).toBe(false)
})

test("older observation without a shadow card still reports its independent wait", async () => {
  const app = await report({
    ["POST " + live]: { body: { ...observation, shadow_card: undefined } },
    ["POST " + saved]: { status: 501 },
  })
  expect(app.shows("text:等待依赖项")).toBe(true)
  expect(app.shows("text:巡检状态不可用")).toBe(true)
  expect(app.count("id:fact-assignment_health_process_report")).toBe(0)
  expect(app.count("id:fact-patrol_status_last_check")).toBe(0)
})

for (const mismatch of ["generation", "project", "assignment", "writer", "commit", "snapshot"] as const) {
  test("mismatched " + mismatch + " cannot become a reliable sample or incident", async () => {
    const other = { ...fence, ...(mismatch === "assignment" && { assignment_id: "other" }),
      ...(mismatch === "generation" && { generation: 1 }), ...(mismatch === "writer" && { authority_epoch: 5 }),
      ...(mismatch === "project" && { project_id: "elsewhere" }) }
    const commit = mismatch === "commit" ? "B" : "A"
    const app = await report({
      ["POST " + live]: { body: { ...observation, scope: other, ticket_commit: commit,
        ...(mismatch === "snapshot" && { progress: { sequence: 25, at_ms: 3100 } }) } },
      ["POST " + saved]: { body: { ...record, scope: other, ticket_commit: commit,
        ...(mismatch === "snapshot" && { ticket_cursor: 21 }) } },
    })
    expect(app.count("id:fact-patrol_status_last_check")).toBe(0)
    expect(app.count("id:fact-assignment_health_process_report")).toBe(0)
    expect(app.shows("text:未知")).toBe(true)
    expect(app.shows("text:已观察到有效进展")).toBe(false)
  })
}

for (const [endpoint, code] of [[live, 401], [saved, 403]] as const) {
  test("revoked access removes all ticket details before the late sibling response " + code, async () => {
    let denied = false
    const app = await report({ ["POST " + live]: () => denied && endpoint === live ? { status: code, body: "NeverShow" }
      : { body: observation, delay: denied ? 380 : 0 },
    ["POST " + saved]: () => denied && endpoint === saved ? { status: code, body: "NeverShow" }
      : { body: record, delay: denied ? 380 : 0 } })
    denied = true
    await app.press("id:patrol-refresh")
    await app.waitUntil(() => app.count("id:work-back") === 0)
    await app.wait(420)
    expect(app.count("id:patrol-report")).toBe(0)
    expect(app.shows("text:Plan")).toBe(false)
    expect(app.texts().join("").includes("NeverShow")).toBe(false)
  })
}

for (const action of ["revoke", "connection", "leave", "work-back", "patrol-toggle"]) {
  test("a late report cannot survive " + action, async () => {
    const app = await start({ ["POST " + saved]: { body: record, delay: 500 } })
    await app.press("id:patrol-toggle")
    await app.waitUntil(() => app.requests().some(r => r.url === saved))
    await app.press("id:" + action)
    await app.wait(560)
    expect(app.count("id:patrol-report")).toBe(0)
    expect(app.texts().join("").includes("run-57")).toBe(false)
    if (action === "connection") {
      expect(app.shows("id:patrol-offline")).toBe(true)
      expect(app.enabled("id:patrol-toggle")).toBe(false)
      await app.press("id:connection")
      expect(app.requests().filter(r => r.url === saved).length).toBe(1)
      await app.press("id:patrol-toggle")
      await app.waitFor("id:patrol-report")
    }
  })
}

test("the post-read snapshot recheck discards both results across a changed commit", async () => {
  let changed = false
  const app = await start({
    ["POST " + saved]: () => { changed = true; return { body: record } },
    [scope]: () => ({ body: !changed ? status : { ...status, overview: {
      ...status.overview, snapshot: { ...snapshot, commit: "B" } } } }),
  })
  await app.press("id:patrol-toggle")
  await app.waitFor("id:patrol-error")
  expect(app.count("id:patrol-report")).toBe(0)
  expect(app.shows("text:证据已过期或未确认，请刷新权威快照。")).toBe(true)
})

test("a foreign assignment from inspection is never disclosed as local history", async () => {
  const app = await start({ [inspect]: details({ ...view, assignments: [{ ...attempt, work_id: "other",
    runtime: { session_id: "other-private", run_id: "other-run" } }] }) })
  expect(app.texts().join("").includes("other-private")).toBe(false)
  expect(app.count("id:patrol-toggle")).toBe(0)
})

test("a superseded contract revision cannot identify the current worker", async () => {
  const app = await report({ [inspect]: details({ ...view, assignments: [{ ...attempt, contract_revision: 2 }] }) })
  expect(app.shows("text:当前认领未确认")).toBe(true)
  expect(app.count("text:已确认的认领")).toBe(0)
  expect(app.requests().some(r => r.url === live || r.url === saved)).toBe(false)
})

test("an empty, legacy inspection cannot trigger patrol RPCs", async () => {
  const app = await start({ [inspect]: details({ ...view, sections: undefined, assignments: [] }) })
  await app.press("id:patrol-toggle")
  await app.waitFor("id:patrol-error")
  expect(app.shows("text:暂不支持")).toBe(true)
  expect(app.requests().some(r => r.url === live || r.url === saved)).toBe(false)
})

test("a renewed owner admission and scope binding are mandatory before any observation", async () => {
  let changed = false
  const app = await start({ [scope]: () => ({ body: !changed ? status : {
    ...status, binding: { ...binding, binding_revision: 2 },
  } }) })
  changed = true
  await app.press("id:patrol-toggle")
  await app.waitFor("id:patrol-error")
  expect(app.requests().some(r => r.url === live || r.url === saved)).toBe(false)
})

test("a changed manifest invalidates the old work snapshot before either request", async () => {
  let changed = false
  const app = await start({ [manifest]: () => ({ body: { ...project, revision: changed ? 2 : 1 } }) })
  changed = true
  await app.press("id:patrol-toggle")
  await app.waitFor("id:patrol-error")
  expect(app.requests().some(r => r.url === live || r.url === saved)).toBe(false)
})

test("the owner check after both reads can still revoke the report and the ticket", async () => {
  let changed = false
  const app = await start({
    ["POST " + saved]: () => { changed = true; return { body: record } },
    [bootstrap]: () => ({ body: !changed ? owner : { ...owner, auth: { ...owner.auth, request_state: "unauthenticated" } } }),
  })
  await app.press("id:patrol-toggle")
  await app.waitUntil(() => app.count("id:work-back") === 0)
  expect(app.count("id:patrol-report")).toBe(0)
  expect(app.shows("text:Plan")).toBe(false)
})

test("localized handoff history is paged and cannot become a current claim", async () => {
  const prior = { ...attempt, generation: 1, role: "reviewer", process_stopped: true, end_reason: "Transferred" }
  const app = await report({ [inspect]: details({ ...view, assignments: [attempt,
    { ...prior, id: "old-1", runtime: { session_id: "previous", run_id: "old-run" } },
    { ...prior, id: "old-2", role: "future-role", runtime: null }] }) })
  expect(app.count("text:old-run")).toBe(0)
  await app.press("id:patrol-history")
  await app.waitFor("text:old-run")
  expect(app.shows("text:审阅者")).toBe(true)
  expect(app.shows("text:已确认进程停止")).toBe(true)
  await app.press("id:patrol-next")
  await app.waitFor("text:old-2")
  expect(app.texts().filter(t => t === "Worker").length).toBe(1)
  expect(app.count("text:old-run")).toBe(0)
  expect(app.shows("text:run-57")).toBe(true)
  expect(app.requests().filter(r => r.url === live || r.url === saved).length).toBe(2)
})

const pinned = (work: object, detail: object) => ({
  [board]: { body: { ...page, data: { ...page.data, rows: [{ ticket: work, stage: null }] } } },
  [inspect]: details({ ...view, ...detail, ticket: work }),
})

for (const proof of [true, false]) {
  test("stopped process alone cannot establish acceptance, host proof " + proof, async () => {
    const accepted = { ...ticket, state: "accepted", active_assignment: null, current_submission: "s", accepted_submission: "s" }
    const app = await report({
      ...pinned(accepted, { assignments: [{ ...attempt, state: "submitted", process_stopped: true }], submissions: [
        { id: "s", stale: false, assignment_id: "a", work_id: "w", generation: 2, contract_revision: 1, artifacts: [], evidence: [] },
      ] }),
      ["POST " + live]: { body: { ...observation, started_at_ms: null, heartbeat_at_ms: null, progress: null, expected_wait: null,
        shadow_card: { assignment_state: "submitted", process: "stopped" }, terminal_outcome: proof ? "accepted" : undefined } },
    })
    expect(app.shows("text:报告为已停止")).toBe(proof)
    expect(app.count("id:fact-assignment_health_terminal_outcome")).toBe(1)
    expect(app.shows("text:已确认的认领")).toBe(false)
    expect(app.requests().filter(r => r.url === live).length).toBe(1)
  })
}

test("a yielded question uses the pinned stop and request evidence for its user wait", async () => {
  const blocked = { ...ticket, state: "blocked", active_assignment: null, blocked: { reason: "reply" } }
  const app = await report({
    ...pinned(blocked, { assignments: [{ ...attempt, state: "blocked", process_stopped: true, awaiting_request: "q" }],
      requests: [{ id: "q", status: "open", work_id: "w", assignment_id: "a", generation: 2, contract_revision: 1,
        prompt_revision: 1, worker_packet_hash: "b".repeat(64), kind: { kind: "question" }, prompt: "Continue?" }] }),
    ["POST " + live]: { body: { ...observation, started_at_ms: null, heartbeat_at_ms: null, progress: null,
      expected_wait: { ...observation.expected_wait, kind: "user" }, shadow_card: { assignment_state: "blocked", process: "stopped" } } },
  })
  expect(app.shows("text:等待用户输入")).toBe(true)
  expect(app.shows("text:报告为已停止")).toBe(true)
  expect(app.shows("text:已确认的认领")).toBe(false)
})

for (const [locale, savedTitle, confirmed] of [
  ["zh-CN", "已保存检查点", "已确认的认领"],
  ["zh-TW", "已儲存檢查點", "已確認的認領"],
  ["en-US", "Saved checkpoint", "Confirmed assignment"],
  ["ja-JP", "保存済みのチェックポイント", "担当を確認済み"],
  ["fr-FR", "Point de contrôle enregistré", "Prise en charge confirmée"],
  ["hi-IN", "सहेजा गया चेकपॉइंट", "कार्यभार की पुष्टि हुई"],
]) {
  test("narrow assignment panel " + locale, async () => {
    const app = await report({}, locale, 320)
    expect(app.shows("text:" + savedTitle)).toBe(true)
    expect(app.shows("text:" + confirmed)).toBe(true)
    expect(app.texts().join("").includes("{{")).toBe(false)
    await app.press("id:patrol-toggle")
    expect(app.count("id:patrol-report")).toBe(0)
  })
}

test("the Projects page can verify its own owner without a selected chat or stream", async () => {
  const app = await open("./ProjectsFixture.tsx", {
    platform: "macos", width: 900, height: 840, network: {
      [bootstrap]: { body: owner }, [manifest]: { body: project }, [scope]: { body: status },
      [api + "projects"]: { body: { projects: [project] } },
      [manifest + "/session-categories"]: { body: { categories: [] } },
      [api + "sessions?kind=root&project_id=p1&limit=60&offset=0"]: { body: { sessions: [], total: 0 } },
      [board]: { body: page }, [inspect]: details(view),
      ["POST " + live]: { body: observation }, ["POST " + saved]: { body: record },
    },
  })
  await app.press("id:new-chat")
  await app.waitUntil(() => app.enabled("id:project-tab-work"))
  await app.press("id:project-tab-work")
  await app.waitFor("id:ticket-w")
  await app.press("id:ticket-w")
  await app.waitFor("id:patrol-toggle")
  expect(app.enabled("id:patrol-toggle")).toBe(true)
  await app.press("id:patrol-toggle")
  await app.waitFor("id:patrol-report")
  await app.press("id:locale")
  await app.waitFor("text:Saved checkpoint")
  expect(app.shows("text:Confirmed assignment")).toBe(true)
  expect(app.requests().filter(r => r.url === saved).length).toBe(1)
})

test("a ticket inspected during a stream gap becomes readable after the same session reconnects", async () => {
  const app = await start({ [inspect]: { ...details(view), delay: 750 } }, "zh-CN", 450, true)
  await app.press("id:connection")
  await app.waitFor("id:patrol-offline")
  expect(app.enabled("id:patrol-toggle")).toBe(false)
  await app.press("id:connection")
  expect(app.enabled("id:patrol-toggle")).toBe(true)
  await app.press("id:patrol-toggle")
  await app.waitFor("id:patrol-report")
})
