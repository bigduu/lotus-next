import { open, test, expect, type OpenOptions } from "nsh/test"
import { localClaim, validDeadline, validOutputs } from "./ProjectDelivery"

const api = "http://127.0.0.1:19321/api/v1/"
const work = api + "tickets/"
const supervisor = "bamboo-default-supervisor"
const owner = api + "sessions/" + supervisor
const approvals = api + "supervisor/default/approvals"
const manager = api + "sessions/manager"
const worker = api + "sessions/one"
const created_at = "2026-01-01T00:00:00.000Z"
const session = {
  id: supervisor,
  kind: "root",
  created_at,
  is_running: false,
  activity: "idle",
  thinking_mode: "standard",
  root_orchestration_only: false,
  permission_mode: "default",
  has_pending_question: false,
  supervisor_dispatch_inherits_permission_mode: true,
  execution_compatibility: { execution_allowed: true },
}
const project = {
  id: "p1",
  name: "Lotus",
  project_manager_session_id: "manager",
  status: "active",
  revision: 1,
  project_path: "/repo",
}
const managed = { ...session, id: "manager", project_id: "p1" }
const runner = { ...managed, id: "one", worker_origin: "project_manager", title: "执行会话" }
const snapshot = { commit: "A", seq: 4, authority_epoch: 2 }
const envelope = { snapshot, coverage: "complete", index_seq: 4, truncated: false, omitted_count: 0, next_cursor: null }
const binding = { scope_id: "scope", supervisor_session_id: supervisor, binding_revision: 1 }
const overview = { work_count: 1, open_questions: 1, open_approvals: 0, needs_acceptance: 0 }
const scope = {
  binding,
  available: true,
  readable: true,
  health: "writable",
  mutation_enabled: true,
  dispatch_enabled: true,
  overview: { ...envelope, data: overview },
  capabilities: {
    ticket_scope_v1: true,
    precise_request_response_v1: true,
    multi_pending_v1: true,
    message_references_v1: true,
    semantic_messages_v1: true,
  },
}
const row = { id: "w", kind: "work", state: "ready" }
const ticket = {
  ...row,
  scope_id: "scope",
  record_revision: 2,
  contract_revision: 1,
  generation: 0,
  active_assignment: null,
  archived: false,
  current_submission: null,
  contract: { title: "全局工单", objective: "整理流程", constraints: [], acceptance: ["达到目标"] },
}
const request = {
  id: "r",
  work_id: "w",
  assignment_id: null,
  generation: 0,
  contract_revision: 1,
  prompt_revision: 1,
  updated_seq: 4,
  kind: { kind: "question" },
  prompt: "选择主题",
  status: "open",
  answer: null,
}
const view = { ticket, assignments: [], requests: [request], submissions: [] }
const inspection = { ...envelope, data: [view] }
const board = {
  ...envelope,
  data: {
    project_id: "p1",
    rows: [{ ticket, stage: "todo" }],
    counts: { todo: 1, doing: 0, testing: 0, done: 0, blocked: 0, cancelled: 0, total: 1 },
  },
}
const start = (extra: Exclude<OpenOptions["network"], string | null | undefined> = {}) =>
  open("./ProjectParityFixture.tsx", {
    platform: "macos",
    width: 580,
    height: 1080,
    network: {
      [api + "bootstrap"]: {
        body: {
          schema_version: 1,
          server: { product: "bamboo" },
          api: { canonical_base_path: "/api/v1" },
          auth: { password_enabled: false, device_auth_enabled: false, policy: "open", request_state: "local_bypass" },
        },
      },
      [owner]: { headers: { etag: '"5"' }, body: { session } },
      [manager]: { body: { session: managed } },
      [worker]: { body: { session: runner } },
      [api + "projects/p1"]: { body: project },
      [api + "sessions?kind=root&project_id=p1&limit=60&offset=0"]: { body: { sessions: [runner], total: 1 } },
      [approvals]: { body: { approvals: [] } },
      [work + "scope"]: { body: scope },
      ["POST " + work + "search"]: { body: { ...envelope, data: [row] } },
      ["POST " + work + "inspect"]: { body: inspection },
      ["POST " + work + "project-board"]: { body: board },
      ...extra,
    },
  })

test("Supervisor opens a complete pinned scope and references a pending request", async () => {
  const app = await start()
  await app.press("id:global")
  await app.waitFor("id:global-ticket-w")
  const search = app.requests().find((r) => r.url === work + "search")
  expect(JSON.parse(search!.body!).fixed_commit).toBe("A")
  await app.press("id:work-reference-r")
  await app.waitFor("text:reply w/r")
})
for (const stale of [true, false])
  test("global request verifies the prompt before a single response, stale=" + stale, async () => {
    let reads = 0
    const app = await start({
      ["POST " + work + "inspect"]: () => ({
        body:
          stale && reads++ > 0
            ? { ...envelope, data: [{ ...view, requests: [{ ...request, prompt_revision: 2 }] }] }
            : inspection,
      }),
      ["POST " + work + "requests/respond"]: (r) => {
        const command = JSON.parse(r.body!)
        expect(command.decision).toEqual({ kind: "question", answer: "浅色" })
        expect(command.binding).toEqual(binding)
        expect(command.expected_epoch).toBe(2)
        expect(command.target.prompt_revision).toBe(1)
        return { body: { operation_id: command.operation_id, committed_seq: 5 } }
      },
    })
    await app.press("id:global")
    await app.waitFor("id:work-answer-r")
    await app.press("id:work-answer-r")
    await app.type("id:work-answer", "浅色")
    await app.press("id:confirm")
    await app.waitFor(stale ? "id:supervisor-work-error" : "id:supervisor-receipt")
    expect(app.requests().filter((r) => r.url === work + "requests/respond").length).toBe(stale ? 0 : 1)
  })

const next = { commit: snapshot.commit, query_hash: "all", offset: 100 }
const steps = Array.from({ length: 100 }, (_, i) => ({ id: "step-" + i, kind: "step" }))
const firstPage = {
  ...envelope,
  coverage: "authoritative_scope",
  truncated: true,
  omitted_count: 1,
  next_cursor: next,
  data: steps,
}
const lastPage = { ...envelope, coverage: "authoritative_scope", data: [row] }

test("Supervisor can reply once normal pagination accounts for every ticket in a fixed snapshot", async () => {
  const app = await start({
    [work + "scope"]: { body: { ...scope, overview: { ...scope.overview, data: { ...overview, ticket_count: 101 } } } },
    ["POST " + work + "search"]: (req) => {
      const query = JSON.parse(req.body!)
      expect(query.fixed_commit).toBe(snapshot.commit)
      expect(query.limit).toBe(100)
      if (query.cursor === null) return { body: firstPage }
      expect(query.cursor).toEqual(next)
      return { body: lastPage }
    },
    ["POST " + work + "requests/respond"]: (r) => {
      const command = JSON.parse(r.body!)
      expect(command.target.request_id).toBe(request.id)
      return { body: { operation_id: command.operation_id, committed_seq: 5 } }
    },
  })
  await app.press("id:global")
  await app.waitFor("id:global-ticket-w")
  expect(app.count("id:work-answer-r")).toBe(1)
  await app.press("id:work-answer-r")
  await app.type("id:work-answer", "浅色")
  await app.press("id:confirm")
  await app.waitFor("id:supervisor-receipt")
  expect(app.requests().filter((r) => r.url === work + "requests/respond").length).toBe(1)
})

for (const [reason, change] of [
  ["a missing row", { omitted_count: 2 }],
  ["a lagging index", { index_seq: 3 }],
  ["partial coverage", { coverage: "partial" }],
  ["an inconsistent cursor", { truncated: false }],
] as const)
  test("a complete final page cannot hide " + reason + " on a previous page", async () => {
    const app = await start({
      ["POST " + work + "search"]: (r) => ({
        body: JSON.parse(r.body!).cursor ? lastPage : { ...firstPage, ...change },
      }),
    })
    await app.press("id:global")
    await app.waitFor("id:global-ticket-w")
    expect(app.count("id:work-answer-r")).toBe(0)
    expect(app.requests().filter((r) => r.url === work + "search").length).toBe(2)
  })

test("a missing ticket in the pinned overview prevents answers even without truncation", async () => {
  const app = await start({
    [work + "scope"]: { body: { ...scope, overview: { ...scope.overview, data: { ...overview, ticket_count: 2 } } } },
  })
  await app.press("id:global")
  await app.waitFor("id:global-ticket-w")
  expect(app.count("id:work-answer-r")).toBe(0)
})

test("a search cursor that skips a row stops pagination before any inspection", async () => {
  const app = await start({
    ["POST " + work + "search"]: { body: { ...firstPage, next_cursor: { ...next, offset: 101 } } },
  })
  await app.press("id:global")
  await app.waitFor("id:supervisor-work-error")
  expect(app.requests().filter((r) => r.url === work + "search").length).toBe(1)
  expect(app.requests().filter((r) => r.url === work + "inspect").length).toBe(0)
})

test("incomplete search coverage is clearly shown and cannot authorize replies", async () => {
  const app = await start({
    ["POST " + work + "search"]: { body: { ...envelope, truncated: true, omitted_count: 1, data: [row] } },
  })
  await app.press("id:global")
  await app.waitFor("id:global-ticket-w")
  expect(app.count("id:work-answer-r")).toBe(0)
})
test("a different scope in an inspection never reaches the global board", async () => {
  const app = await start({
    ["POST " + work + "inspect"]: {
      body: {
        ...envelope,
        data: [{ ...view, ticket: { ...ticket, scope_id: "another" } }],
      },
    },
  })
  await app.press("id:global")
  await app.waitFor("id:supervisor-work-error")
  expect(app.count("id:global-ticket-w")).toBe(0)
})
for (const saved of [true, false])
  test("ingress cannot dismiss a saved proposal, saved=" + saved, async () => {
    const message = { message_id: "m1", proposal_saved: saved }
    const app = await start({
      [work + "scope"]: {
        body: {
          ...scope,
          overview: { ...envelope, data: { ...overview, pending_ingress: { count: 1, oldest: message } } },
        },
      },
      [work + "ingress/m1"]: { body: { ...message, text: "原始消息" } },
      ["POST " + work + "ingress/m1/dismiss"]: (r) => {
        expect(JSON.parse(r.body!)).toEqual({ binding })
        return { body: { message_id: "m1" } }
      },
    })
    await app.press("id:global")
    await app.waitFor("id:ingress-preview")
    await app.press("id:ingress-preview")
    await app.waitFor("text:原始消息")
    if (!saved) {
      await app.press("id:ingress-dismiss")
      await app.press("id:confirm")
      await app.waitFor("text:已忽略此消息")
    } else expect(app.count("id:ingress-dismiss")).toBe(0)
    expect(app.requests().filter((r) => r.url.endsWith("/dismiss")).length).toBe(saved ? 0 : 1)
  })
test("manager opens the exact project work item from the inspector", async () => {
  const app = await start()
  await app.press("id:manager")
  await app.waitFor("id:manager-ticket-w")
  await app.waitUntil(() => app.enabled("id:manager-ticket-w"))
  await app.press("id:manager-ticket-w")
  await app.waitFor("id:work-answer-r")
  expect(app.requests().some((r) => r.url === work + "search")).toBe(false)
})
for (const stale of [true, false])
  test("manager revalidates worker project before selecting it, stale=" + stale, async () => {
    const app = await start({ [worker]: { body: { session: stale ? { ...runner, project_id: "foreign" } : runner } } })
    await app.press("id:manager")
    await app.waitFor("id:manager-worker-one")
    await app.press("id:manager-worker-one")
    if (stale)
      await app.waitUntil(() => app.requests().some((r) => r.url === worker) && app.enabled("id:manager-worker-one"))
    await app.waitFor(stale ? "text:session manager" : "text:session one")
  })
const permission = {
  has_pending_question: true,
  interaction_kind: "permission",
  tool_call_id: "call",
  question: "Approve?",
  options: [],
  allow_custom: false,
  permission_request: {
    request_id: "call",
    session_id: "one",
    request_generation: "g",
    policy_revision: 7,
    tool_name: "read",
    permission_type: "read",
    operation_summary: "读取文本",
    resource: "a.txt",
    allowed_decisions: ["allow_once", "deny_once", "allow_session"],
    suggested_matchers: [{ kind: "exact_resource", id: "exact_resource" }],
  },
}

for (const stale of [false, true])
  test("central approval checks the target lifetime and exact receipt, stale=" + stale, async () => {
    const decision = {
      request_id: "call",
      request_generation: "g",
      expected_policy_revision: 7,
      decision: "allow_session",
      matcher_id: "exact_resource",
    }
    let reads = 0
    const card = { session_id: "one", title: "审批会话", created_at, pending: permission }
    const app = await start({
      [approvals]: { body: { approvals: [card, card] } },
      [worker]: () => ({
        body: { session: stale && reads++ > 0 ? { ...runner, created_at: "2026-02-02T01:00:00Z" } : runner },
      }),
      [api + "respond/one/pending"]: { body: permission },
      ["POST " + worker + "/permission-decisions"]: {
        body: {
          success: true,
          replayed: false,
          receipt: { session_id: "one", decision },
          resume: { success: true, auto_resume_status: "started" },
          auto_resume_status: "started",
        },
      },
    })
    await app.press("id:approvals")
    await app.waitFor("id:inbox-one-allow_session")
    expect(app.count("id:inbox-one-allow_session")).toBe(1)
    await app.press("id:inbox-one-allow_session")
    expect(app.requests().some((r) => r.method === "POST")).toBe(false)
    await app.press("id:confirm")
    await app.waitFor(stale ? "id:inbox-error" : "text:审批会话 · 本会话允许此资源 · 已确认")
    const attempts = app.requests().filter((r) => r.method === "POST")
    expect(attempts.length).toBe(stale ? 0 : 1)
    if (!stale) expect(JSON.parse(attempts[0].body!)).toEqual(decision)
  })

for (const stale of [false, true])
  test("Supervisor permission changes bind the confirmed inheritance scope, stale=" + stale, async () => {
    let hits = 0,
      changed = false
    const app = await start({
      [owner]: () => ({
        headers: { etag: changed ? '"6"' : '"5"' },
        body: {
          session: {
            ...session,
            permission_mode: changed ? "auto" : "default",
            supervisor_dispatch_inherits_permission_mode: !(stale && hits++ > 0),
          },
        },
      }),
      ["PATCH " + owner]: (r) => {
        expect(JSON.parse(r.body!)).toEqual({ permission_mode: "auto", expected_supervisor_dispatch_inheritance: true })
        changed = true
        return { headers: { etag: '"6"' }, body: { session: { ...session, permission_mode: "auto" } } }
      },
    })
    await app.press("id:permission")
    await app.waitFor(stale ? "text:reply blocked" : "text:reply changed")
    expect(app.requests().filter((r) => r.method === "PATCH").length).toBe(stale ? 0 : 1)
  })
for (const stale of [true, false])
  test("project Dream rejects a replaced session and coalesces clicks, stale=" + stale, async () => {
    const app = await start({
      [manager]: { body: { session: stale ? { ...managed, created_at: "2026-02-01T00:00:00Z" } : managed } },
      ["POST " + manager + "/project-dream/run"]: {
        body: { success: true, session_id: "manager", project_id: "p1", dream_generated: true },
      },
    })
    await app.press("id:dream")
    await app.waitFor("text:reply done")
    expect(app.requests().filter((r) => r.method === "POST").length).toBe(stale ? 0 : 1)
  })
test("delivery rejects unsafe checkout paths, duplicate outputs, unknown offsets, remote offers", () => {
  expect(validOutputs(["docs/summary.md", "result.json"])).toBe(true)
  for (const files of [["../report"], ["a", "A"], ["src/.git/config"], ["a//file"], ["a\\b"], ["a:b"], [""]])
    expect(validOutputs(files)).toBe(false)
  for (const date of ["2026-02-29T12:00:00Z", "2026-01-01T00:00:00-00:00", "2026-01-01"])
    expect(validDeadline(date)).toBe(false)
  expect(validDeadline("2028-02-29T12:00:00+08:00")).toBe(true)
  for (const url of ["https://host", "http://localhost@host", "http://127.0.0.1/path", "http://127.0.0.1.attacker"])
    expect(localClaim(url)).toBe(null)
})

for (const stale of [false, true])
  test("token limits protect the revision and verify the committed limits, stale=" + stale, async () => {
    const empty = {
      binding,
      observed: snapshot,
      configured: false,
      quotas_enforced: false,
      budget_revision: 0,
      current_configuration: null,
      accounting: null,
    }
    const limits = { work_tokens: { w: 1000 }, utc_day_tokens: 2500, total_tokens: 4500 }
    const config = { revision: 1, committed_seq: 5, limits }
    const saved = {
      ...empty,
      observed: { ...snapshot, seq: 5, commit: "B" },
      configured: true,
      quotas_enforced: true,
      budget_revision: 1,
      current_configuration: config,
      accounting: {
        total_charged: 1,
        daily_charged: 1,
        accounting_utc_day: null,
        accounting_halted: false,
        work_charged: { w: 1 },
        reservations: { total: 0, pending_usage: 0, unknown_usage: 0, known_usage: 0, over_cap_usage: 0 },
      },
    }
    let changed = false,
      reads = 0
    const app = await start({
      [work + "token-budget"]: () => ({ body: changed || (stale && reads++ > 0) ? saved : empty }),
      ["PUT " + work + "token-budget"]: (r) => {
        expect(JSON.parse(r.body!)).toEqual({ binding, authority_epoch: 2, expected_revision: 0, limits })
        changed = true
        return { body: config }
      },
    })
    await app.press("id:global")
    await app.waitFor("id:supervisor-budget")
    await app.press("id:supervisor-budget")
    await app.waitFor("id:budget-day")
    await app.type("id:budget-day", "2500")
    await app.type("id:budget-total", "4500")
    await app.type("id:budget-work-w", "1000")
    await app.press("id:budget-save")
    expect(app.requests().some((r) => r.method === "PUT")).toBe(false)
    await app.press("id:confirm")
    await app.waitFor(stale ? "id:supervisor-work-error" : "text:已核对令牌预算 · 版本 1")
    expect(app.requests().filter((r) => r.method === "PUT").length).toBe(stale ? 0 : 1)
    expect(app.requests().filter((r) => r.method === "GET" && r.url === work + "token-budget").length).toBe(
      stale ? 2 : 3,
    )
  })
for (const settled of [true, false])
  test("global submission checks owner grants, stopped assignment and effects, settled=" + settled, async () => {
    const current = { ...ticket, state: "submitted", current_submission: "sub" }
    const grant = {
      target_kind: "ticket",
      target_id: "w",
      allowed: true,
      display: "验收",
      responsible: "user",
      reason: null,
      revision: 2,
      action: "accept",
    }
    const delivery = {
      ...view,
      ticket: current,
      requests: [],
      sections: ["controls", "submissions"],
      controls: {
        accept_requires_stopped_assignment: true,
        submission_id: "sub",
        assignment_id: "a",
        process_stopped: true,
      },
      submissions: [
        {
          id: "sub",
          assignment_id: "a",
          work_id: "w",
          generation: 0,
          contract_revision: 1,
          stale: false,
          artifacts: [{ uri: "result.txt", sha256: "a".repeat(64) }],
          evidence: ["构建完成"],
          effects: {
            build: { state: settled ? "succeeded" : "started" },
          },
        },
      ],
    }
    const app = await start({
      ["POST " + work + "search"]: { body: { ...envelope, data: [{ ...row, state: "submitted" }] } },
      ["POST " + work + "inspect"]: { body: { ...envelope, data: [delivery], scoped_actions_v2: { w: [grant] } } },
      ["POST " + work + "update"]: (r) => {
        const body = JSON.parse(r.body!)
        expect(body.operations[0].submission_id).toBe("sub")
        expect(body.operations[0].op).toBe("accept")
        return { body: { operation_id: body.operation_id, committed_seq: 5, principal: "user:owner" } }
      },
      [work + "artifacts/" + "a".repeat(64)]: { body: "invalid" },
    })
    await app.press("id:global")
    await app.waitFor("id:global-ticket-w")
    if (settled) {
      await app.press("id:global-accept-w")
      await app.press("id:confirm")
      await app.waitFor("id:supervisor-receipt")
    } else {
      expect(app.count("id:global-accept-w")).toBe(0)
      await app.press("id:artifact-" + "a".repeat(64))
      await app.waitFor("text:未能保存交付物，请检查主机权限、文件摘要和保存位置。")
    }
    expect(app.requests().filter((r) => r.url === work + "update").length).toBe(settled ? 1 : 0)
  })

test("approval receipts are cleared if owner access is lost on refresh", async () => {
  let authorized = true
  const card = {
    session_id: "one",
    created_at,
    title: "待审批",
    pending: permission,
    supervisor_handoff_at: created_at,
  }
  const app = await start({
    [api + "bootstrap"]: () => ({
      body: {
        schema_version: 1,
        server: { product: "bamboo" },
        api: { canonical_base_path: "/api/v1" },
        auth: {
          password_enabled: false,
          device_auth_enabled: false,
          policy: "open",
          request_state: authorized ? "local_bypass" : "denied",
        },
      },
    }),
    [approvals]: { body: { approvals: [card] } },
    [api + "respond/one/pending"]: { body: permission },
    ["POST " + worker + "/permission-decisions"]: (r) => ({
      body: {
        success: true,
        replayed: false,
        receipt: { session_id: "one", decision: JSON.parse(r.body!) },
        resume: { success: true, auto_resume_status: "started" },
        auto_resume_status: "started",
      },
    }),
  })
  await app.press("id:approvals")
  await app.waitFor("id:inbox-one-deny_once")
  await app.press("id:inbox-one-deny_once")
  await app.press("id:confirm")
  await app.waitFor("id:inbox-receipt-one")
  await app.waitUntil(() => app.enabled("id:inbox-refresh"))
  authorized = false
  await app.press("id:inbox-refresh")
  await app.waitFor("id:inbox-error")
  expect(app.count("id:inbox-receipt-one")).toBe(0)
  expect(app.requests().filter((r) => r.method === "POST").length).toBe(1)
})
test("an approval receipt with a mismatched policy revision is not replayed", async () => {
  const card = { session_id: "one", created_at, title: "审批", pending: permission }
  const app = await start({
    [approvals]: { body: { approvals: [card] } },
    [api + "respond/one/pending"]: { body: permission },
    ["POST " + worker + "/permission-decisions"]: (r) => ({
      body: {
        success: true,
        replayed: false,
        receipt: { session_id: "one", decision: { ...JSON.parse(r.body!), expected_policy_revision: 77 } },
        resume: { success: true, auto_resume_status: "started" },
        auto_resume_status: "started",
      },
    }),
  })
  await app.press("id:approvals")
  await app.waitFor("id:inbox-one-allow_once")
  await app.press("id:inbox-one-allow_once")
  await app.press("id:confirm")
  await app.waitFor("id:inbox-error")
  expect(app.count("id:inbox-receipt-one")).toBe(0)
  expect(app.requests().filter((r) => r.method === "POST").length).toBe(1)
})
