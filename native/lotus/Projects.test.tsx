import { open, test, expect, type App, type OpenOptions } from "nsh/test"
import {
  envelope as globalEnvelope, row as globalRow, inspection as globalInspection, scope as globalScope,
} from "./ProjectParityNetwork"

const base = "http://127.0.0.1:19321/api/v1/",
  projects = base + "projects",
  item = projects + "/p1",
  work = base + "tickets/"
const initial = {
  id: "p1",
  name: "莲花",
  status: "active",
  revision: 3,
  project_path_status: "configured",
  project_path: "/repo",
  resource_revision: 1,
}
const sample = {
  id: "root-1",
  title: "原生交互",
  kind: "root",
  created_at: "2026-01-01T00:00:00.000Z",
  project_id: "p1",
  is_running: false,
  workspace_path: "/repo",
}
const sessions = base + "sessions?kind=root&project_id=p1&limit=60&offset=0"
const bootstrap = {
  schema_version: 1,
  server: { product: "bamboo" },
  api: { canonical_base_path: "/api/v1" },
  auth: { password_enabled: false, device_auth_enabled: false, policy: "open", request_state: "local_bypass" },
}
const start = (extra: Exclude<OpenOptions["network"], string | null | undefined> = {}, width = 1180) =>
  open("./ProjectsFixture.tsx", {
    platform: "macos",
    width,
    height: 812,
    network: {
      [base + "bootstrap"]: { body: bootstrap },
      [projects]: { body: { projects: [initial] } },
      [item]: { body: initial },
      [item + "/session-categories"]: { body: { categories: [] } },
      [sessions]: { body: { sessions: [sample], total: 1 } },
      [base + "sessions/root-1"]: { body: { session: sample } },
      ...extra,
    },
  })
test("project draft uses the active primary root even with omitted workspace bindings", async () => {
  const app = await start()
  await app.waitFor("text:原生交互")
  await app.press("id:project-chat")
  await app.waitFor("text:chat p1 /repo")
  expect(app.requests().some((r) => r.method !== "GET")).toBe(false)
})

async function replaceLogin(app: App, modal = false) {
  if (modal) await app.keyboard.press("meta+i")
  else await app.press("id:replace-login")
  await app.waitFor("text:replaced")
}

test("project visit drops the old workspace and only reopens on a fresh admission", async () => {
  let next = false
  const app = await start({ [item]: () => ({ body: next ? { ...initial, project_path: "/fresh" } : initial }) })
  await app.waitFor("text:原生交互")
  next = true
  await replaceLogin(app)
  if (app.count("id:project-chat")) await app.press("id:project-chat")
  expect(app.count("text:chat p1 /repo")).toBe(0)
  expect(app.count("id:project-chat") + app.count("text:原生交互") + app.count("text:/repo")).toBe(0)
  expect(app.requests().filter(r => r.url === projects || r.url === item).length).toBe(2)
  await app.press("id:project-reconnect")
  await app.waitFor("text:原生交互")
  await app.press("id:project-chat")
  await app.waitFor("text:chat p1 /fresh")
  expect(app.requests().filter(r => r.url === item).length).toBe(2)
})

test("project visit stays closed on login rollback and allows leaving without reconnecting", async () => {
  const app = await start({}, 380)
  await app.waitFor("text:原生交互")
  await replaceLogin(app)
  await app.press("id:undo-login")
  await app.waitFor("text:restored")
  expect(app.count("id:project-chat") + app.count("id:project-picker")).toBe(0)
  expect(app.count("id:project-reconnect")).toBe(1)
  await app.press("id:projects-back")
  await app.waitFor("text:chat root-1")
  expect(app.requests().filter(r => r.url === projects).length).toBe(1)
})

test("project visit ignores a login at another origin", async () => {
  const app = await start({ ["http://127.0.0.1:19322/api/v1/bootstrap"]: { body: bootstrap } })
  await app.waitFor("text:原生交互")
  await app.press("id:other-login")
  await app.waitFor("text:other")
  expect(app.count("id:project-reconnect")).toBe(0)
  await app.press("id:project-chat")
  await app.waitFor("text:chat p1 /repo")
  expect(app.requests().filter(r => r.url === projects).length).toBe(1)
})

test("project visit closes a pending folder edit and clears its draft before a new admission", async () => {
  const app = await start()
  await app.waitFor("text:原生交互")
  await app.press("id:project-tab-folders")
  await app.press("id:project-bind")
  await app.waitFor("id:project-path")
  await app.type("id:project-path", "/private-draft")
  await replaceLogin(app, true)
  expect(app.count("id:project-path") + app.count("id:confirm")).toBe(0)
  await app.press("id:project-reconnect")
  await app.waitFor("text:原生交互")
  await app.press("id:project-tab-folders")
  await app.press("id:project-bind")
  await app.waitFor("id:project-path")
  expect(app.value("id:project-path")).toBe("")
  expect(app.requests().every(r => r.method === "GET")).toBe(true)
})

test("project visit discards the old manager receipt even after reconnecting", async () => {
  const url = item + "/manager"
  const app = await start({ ["POST " + url]: { body: { session_id: "manager", project_id: "p1" }, delay: 1500 } })
  await app.waitFor("text:原生交互")
  await app.press("id:project-manager")
  await app.waitUntil(() => app.requests().some(r => r.url === url))
  await replaceLogin(app)
  if (app.count("id:project-reconnect")) await app.press("id:project-reconnect")
  await app.wait(1700)
  expect(app.count("text:chat manager")).toBe(0)
  expect(app.requests().filter(r => r.url === url).length).toBe(1)
  await app.waitFor("text:原生交互")
  expect(app.requests().filter(r => r.url === projects).length).toBe(2)
})

test("host identity must be admitted before project reads", async () => {
  const app = await start({
    [base + "bootstrap"]: { body: { ...bootstrap, auth: { ...bootstrap.auth, request_state: "unauthenticated" } } },
  })
  await app.waitFor("id:project-error")
  expect(app.requests().length).toBe(1)
  expect(app.count("id:project-add")).toBe(0)
})
test("session navigation checks the original project and exact creation time", async () => {
  const app = await start({ [base + "sessions/root-1"]: { body: { session: { ...sample, created_at: "new" } } } }, 510)
  await app.waitFor("text:原生交互")
  await app.press("id:project-session-root-1")
  await app.waitFor("id:project-error")
  expect(app.count("text:chat root-1")).toBe(0)
})
test("project manager rejects mismatched receipts and never retries", async () => {
  const app = await start({ ["POST " + item + "/manager"]: { body: { session_id: "foreign", project_id: "p2" } } })
  await app.waitFor("text:原生交互")
  await app.press("id:project-manager")
  await app.waitFor("id:project-error")
  expect(app.requests().filter((r) => r.method === "POST").length).toBe(1)
  expect(app.count("text:chat foreign")).toBe(0)
})
test("manager receipt opens its project conversation", async () => {
  const app = await start({ ["POST " + item + "/manager"]: { body: { session_id: "manager", project_id: "p1" } } })
  await app.waitFor("text:原生交互")
  await app.press("id:project-manager")
  await app.waitFor("text:chat manager")
})
test("guarded dismissal returns from the host directory browser without binding the selected path", async () => {
  const app = await start({
    ["POST " + base + "workspace/browse-folder"]: { body: { current_path: "/other", folders: [] } },
  })
  await app.waitFor("text:原生交互")
  await app.press("id:project-tab-folders")
  await app.press("id:project-bind")
  await app.waitFor("id:project-path")
  await app.type("id:project-path", "/draft")
  for (const way of ["escape", "backdrop"]) {
    await app.press("id:browse-folder")
    await app.waitFor("text:使用此目录")
    if (way === "escape") await app.keyboard.press("escape")
    else await app.press("id:dismiss", { position: { x: 5, y: 6 } })
    await app.waitFor("id:project-path")
    expect(app.value("id:project-path")).toBe("/draft")
  }
  await app.keyboard.press("escape")
  await app.waitUntil(() => !app.count("id:modal"))
  await app.press("id:project-bind")
  await app.waitFor("id:project-path")
  expect(app.value("id:project-path")).toBe("")
  expect(app.requests().some((r) => r.url === item + "/workspaces")).toBe(false)
})

test("bind validates the selected host folder and uses a single CAS", async () => {
  const app = await start({
    ["POST " + base + "workspace/browse-folder"]: { body: { current_path: "/repo2", folders: [] } },
    ["POST " + base + "workspace/validate"]: { body: { path: "/repo2", is_valid: true } },
    ["POST " + item + "/workspaces"]: { status: 412 },
  })
  await app.waitFor("text:原生交互")
  await app.press("id:project-tab-folders")
  await app.press("id:project-bind")
  await app.press("id:browse-folder")
  await app.waitFor("text:使用此目录")
  await app.press("id:confirm")
  await app.press("id:confirm")
  await app.waitFor("id:project-dialog-error")
  const writes = app.requests().filter((r) => r.url === item + "/workspaces")
  expect(writes.length).toBe(1)
  expect(JSON.parse(writes[0].body!)).toEqual({ path: "/repo2" })
  expect(Object.entries(writes[0].headers).some(([k, v]) => k.toLowerCase() === "if-match" && v === '"3"')).toBe(true)
})
const stamp = { commit: "A", seq: 4, authority_epoch: 2 },
  envelope = {
    snapshot: stamp,
    index_seq: 4,
    coverage: "complete",
    omitted_count: 0,
    truncated: false,
    next_cursor: null,
  }
const ticket = {
  id: "ticket",
  kind: "work",
  scope_id: "scope",
  state: "ready",
  generation: 0,
  record_revision: 2,
  contract_revision: 1,
  archived: false,
  active_assignment: null,
  contract: { title: "统一弹窗", objective: "核对样式和焦点", constraints: [], acceptance: ["通过键盘操作"] },
}
const page = {
  ...envelope,
  ticket_owner_actions_v1: true,
  bind_execution_session_available: true,
  scoped_actions_v2: {
    ticket: [
      {
        target_kind: "ticket",
        target_id: "ticket",
        allowed: true,
        display: "暂停",
        responsible: "user",
        reason: null,
        revision: 2,
        action: "pause",
      },
    ],
  },
  data: {
    project_id: "p1",
    counts: { doing: 0, done: 0, todo: 1, total: 1, testing: 0, cancelled: 0, blocked: 0 },
    rows: [{ ticket, stage: "todo" }],
  },
}
const inspection = { ...envelope, data: [{ ticket, assignments: [], submissions: [], requests: [] }] }
const scope = {
  binding: { scope_id: "scope", supervisor_session_id: "bamboo-default-supervisor", binding_revision: 1 },
  available: true,
  readable: true,
  mutation_enabled: true,
  health: "writable",
  capabilities: { ticket_scope_v1: true },
  overview: envelope,
}
const boardRoutes = {
  ["POST " + work + "project-board"]: { body: page },
  ["POST " + work + "inspect"]: { body: inspection },
  [work + "scope"]: { body: scope },
}
test("project language changes preserve the open board, local filter, host title and granted actions", async () => {
  const app = await start(
    {
      ...boardRoutes,
      ["POST " + work + "project-board"]: { body: { ...page, project_board_planning_v1: true } },
    },
    1440,
  )
  await app.waitFor("text:原生交互")
  await app.press("id:project-tab-work")
  await app.waitFor("id:ticket-ticket")
  await app.type("id:work-search", "统一")
  const languages = [
    ["Resources", "All statuses", "Edit plan"],
    ["資源", "所有狀態", "修改計畫"],
    ["リソース", "すべての状態", "計画を編集"],
    ["Ressources", "Tous les statuts", "Modifier le plan"],
    ["संसाधन", "सभी स्थितियाँ", "योजना बदलें"],
    ["资源", "全部状态", "修改计划"],
  ]
  for (const [resources, states] of languages) {
    await app.press("id:locale")
    await app.waitFor("text:" + resources)
    await app.waitFor("text:" + states)
    await app.waitFor("text:统一弹窗")
    expect(app.value("id:work-search")).toBe("统一")
  }
  await app.press("id:ticket-ticket")
  await app.waitUntil(() => app.enabled("id:work-pause"))
  for (const [, , edit] of languages) {
    await app.press("id:locale")
    await app.waitFor("text:" + edit)
    expect(app.enabled("id:work-pause")).toBe(true)
    expect(app.count("id:work-resume")).toBe(0)
  }
  expect(app.requests().filter((r) => r.url === work + "project-board").length).toBe(1)
  expect(app.requests().some((r) => r.url === work + "update")).toBe(false)
})
test("scoped work actions preserve exact authority and guard against a newer scope", async () => {
  const app = await start({
    ...boardRoutes,
    [work + "scope"]: { body: { ...scope, overview: { ...envelope, snapshot: { ...stamp, seq: 5 } } } },
  })
  await app.waitFor("text:原生交互")
  await app.press("id:project-tab-work")
  await app.waitFor("id:ticket-ticket")
  await app.press("id:ticket-ticket")
  await app.waitFor("id:work-pause")
  await app.waitUntil(() => app.enabled("id:work-pause"))
  await app.press("id:work-pause")
  await app.type("id:work-reason", "等待测试")
  await app.press("id:confirm")
  await app.waitFor("id:work-error")
  expect(app.requests().some((r) => r.url === work + "update")).toBe(false)
})
test("a project work dispatch carries the exact session lifetime and receipt", async () => {
  const app = await start({
    ...boardRoutes,
    ["POST " + work + "bind-work-session"]: (r) => {
      const body = JSON.parse(r.body!)
      return {
        body: {
          status: "accepted_for_dispatch",
          receipt: { operation_id: "bind-work-session/" + body.operation_id, ids: { assignment: "assigned" } },
          errors: [],
          runtime: [{ observation: { status: "started", session_id: sample.id } }],
        },
      }
    },
  })
  await app.waitFor("text:原生交互")
  await app.press("id:project-tab-work")
  await app.waitFor("id:ticket-ticket")
  await app.press("id:ticket-ticket")
  await app.waitFor("id:work-bind")
  await app.press("id:work-bind")
  await app.press("id:confirm")
  await app.waitFor("text:已绑定会话并提交执行请求")
  const writes = app.requests().filter((r) => r.url === work + "bind-work-session")
  expect(writes.length).toBe(1)
  const body = JSON.parse(writes[0].body!)
  expect(body).toEqual({
    operation_id: body.operation_id,
    session_id: sample.id,
    session_created_at: sample.created_at,
    project_id: "p1",
    work_id: "ticket",
    expected_record_revision: 2,
  })
})
test("project creation uses the validated folder, then selects the new project", async () => {
  const created = { ...initial, id: "p2", name: "Design", project_path: "/design" }
  let saved = false
  const app = await start(
    {
      [projects]: () => ({ body: { projects: saved ? [initial, created] : [initial] } }),
      ["POST " + base + "workspace/validate"]: { body: { is_valid: true, path: "/design" } },
      ["POST " + projects]: (r) => {
        expect(JSON.parse(r.body!)).toEqual({ name: "Design", project_path: "/design" })
        saved = true
        return { body: created }
      },
      [projects + "/p2"]: { body: created },
      [projects + "/p2/session-categories"]: { body: { categories: [] } },
      [sessions.replace("p1", "p2")]: { body: { sessions: [], total: 0 } },
    },
    480,
  )
  await app.waitFor("text:原生交互")
  await app.press("id:project-add")
  await app.type("id:project-name", "Design")
  await app.type("id:project-path", "/design")
  await app.press("id:confirm")
  await app.waitFor("text:暂无项目会话")
  await app.press("id:project-chat")
  await app.waitFor("text:chat p2 /design")
})
for (const denied of [true, false]) {
  test("project Supervisor keeps an uncertain operation after a refresh, denied=" + denied, async () => {
    let probe = false, checked = false
    const respond = work + "requests/respond"
    const app = await start({
      [base + "supervisor/default/approvals"]: { body: { approvals: [] } },
      [base + "bootstrap"]: () => {
        if (probe) { checked = true; return { status: denied ? 401 : 503 } }
        return { body: bootstrap }
      },
      [work + "scope"]: { body: globalScope },
      ["POST " + work + "search"]: { body: { ...globalEnvelope, data: [globalRow] } },
      ["POST " + work + "inspect"]: { body: globalInspection },
      ["POST " + respond]: { status: 503 },
    })
    await app.waitFor("text:原生交互")
    await app.press("id:project-supervisor")
    await app.waitFor("id:supervisor-work")
    await app.press("id:supervisor-work")
    await app.waitFor("id:work-answer-r")
    await app.press("id:work-answer-r")
    await app.type("id:work-answer", "private reply")
    await app.press("id:confirm")
    await app.waitFor("id:supervisor-work-error")
    probe = true
    await app.press("id:supervisor-work")
    await app.waitUntil(() => checked && app.enabled("id:supervisor-work"))
    probe = false
    await app.press("id:supervisor-work")
    await app.waitFor("id:work-uncertain-r")
    expect(app.count("id:work-answer-r")).toBe(0)
    expect(app.count("id:work-retry-r")).toBe(denied ? 0 : 1)
    if (!denied) {
      await app.press("id:work-retry-r")
      await app.waitFor("id:work-retry-answer")
      expect(app.texts()).toContain("private reply")
    }
    expect(app.requests().filter(r => r.url === respond).length).toBe(1)
  })
}

test("Supervisor summary and opening a pending conversation verify the exact session lifetime", async () => {
  const app = await start({
    [work + "scope"]: {
      body: {
        ...scope,
        overview: { ...envelope, data: { work_count: 3, needs_acceptance: 2, open_questions: 1, open_approvals: 1 } },
      },
    },
    [base + "supervisor/default/approvals"]: {
      body: {
        approvals: [
          {
            session_id: sample.id,
            created_at: sample.created_at,
            title: sample.title,
            pending: { has_pending_question: true, interaction_kind: "permission" },
          },
        ],
      },
    },
  })
  await app.waitFor("text:原生交互")
  await app.press("id:project-supervisor")
  await app.waitFor("text:工单 3 · 待验收 2")
  await app.press("id:pending-root-1")
  await app.waitFor("text:chat root-1")
  expect(app.requests().some((r) => r.method !== "GET")).toBe(false)
})
test("worktree draft uses an existing owned path; display-only labels are not executable", async () => {
  const tree = { path: "/repo/chat", branch: "chat", project_owned: true, openable: true, occupied: false }
  const app = await start({
    [item]: { body: { ...initial, new_chat_worktree: true } },
    [item + "/worktrees"]: {
      body: {
        project_id: "p1",
        repositories: [{ path: "/repo", worktrees: [tree, { ...tree, path: "/display", path_encoding: "escaped" }] }],
      },
    },
  })
  await app.waitFor("text:原生交互")
  await app.press("id:project-chat")
  await app.waitFor("id:tree-chat-/repo/chat")
  expect(app.count("id:tree-chat-/display")).toBe(0)
  await app.press("id:tree-chat-/repo/chat")
  await app.waitFor("text:chat p1 /repo/chat")
})
test("work planning uses user authority and reads a new board snapshot", async () => {
  let saved = false
  const app = await start({
    ...boardRoutes,
    ["POST " + work + "project-board"]: () => ({
      body: {
        ...page,
        project_board_planning_v1: true,
        ...(saved
          ? {
              snapshot: { ...stamp, seq: 5, commit: "B" },
              index_seq: 5,
              data: { ...page.data, rows: [{ ticket: { ...ticket, priority: "high" }, stage: "todo" }] },
            }
          : {}),
      },
    }),
    ["POST " + work + "update"]: (r) => {
      const body = JSON.parse(r.body!)
      expect(body).toEqual({
        operation_id: body.operation_id,
        binding: scope.binding,
        expected_seq: 4,
        expected_epoch: 2,
        operations: [
          {
            op: "set_planning_metadata",
            ticket_id: "ticket",
            expected_record_revision: 2,
            priority: "high",
            expected_completion_at: null,
          },
        ],
      })
      saved = true
      return { body: { operation_id: body.operation_id, principal: "user:owner", committed_seq: 5 } }
    },
  })
  await app.waitFor("text:原生交互")
  await app.press("id:project-tab-work")
  await app.waitFor("id:ticket-ticket")
  await app.press("id:ticket-ticket")
  await app.waitFor("id:work-planning")
  await app.waitUntil(() => app.enabled("id:work-planning"))
  await app.press("id:work-planning")
  await app.press("id:work-priority")
  await app.press("role:option[高]")
  await app.press("id:confirm")
  await app.waitFor("text:优先级 高")
  expect(app.requests().filter((r) => r.url === work + "update").length).toBe(1)
})

test("disabled work scope shows the host state, never querying the unavailable board, and refresh can recover", async () => {
  let enabled = false
  const app = await start({
    ...boardRoutes,
    [work + "scope"]: () => ({
      body: enabled
        ? scope
        : {
            availability: { kind: "disabled", reason_code: "ticket_mutation_disabled" },
            available: false,
            readable: false,
            can_initialize: false,
            mutation_enabled: false,
            dispatch_enabled: false,
            initialization: null,
            capabilities: { ticket_scope_v1: true, scope_initialize_v1: true },
          },
    }),
  })
  await app.waitFor("text:原生交互")
  await app.press("id:project-tab-work")
  await app.waitFor("text:Bamboo 未启用工单功能。请在服务端启用后刷新。")
  expect(app.count("id:work-error")).toBe(0)
  expect(app.requests().some((r) => r.method !== "GET")).toBe(false)
  enabled = true
  await app.press("id:work-refresh")
  await app.waitFor("id:ticket-ticket")
  expect(app.count("id:work-status")).toBe(0)
})
test("read-only work scope suppresses all actions despite board grants", async () => {
  const app = await start({ ...boardRoutes, [work + "scope"]: { body: { ...scope, health: "read_only" } } })
  await app.waitFor("text:原生交互")
  await app.press("id:project-tab-work")
  await app.waitFor("id:ticket-ticket")
  await app.press("id:ticket-ticket")
  await app.waitFor("text:执行记录")
  await app.waitFor("text:当前工单范围为只读。")
  await app.press("id:locale")
  await app.waitFor("text:This ticket scope is read-only.")
  expect(app.count("id:work-pause")).toBe(0)
  expect(app.count("id:work-bind")).toBe(0)
})
const approvalRequest = {
  id: "req",
  work_id: "ticket",
  assignment_id: null,
  generation: 0,
  contract_revision: 1,
  prompt_revision: 1,
  updated_seq: 4,
  kind: {
    kind: "approval",
    fingerprint: "fingerprint",
    action: {
      kind: "write",
      target: "/repo/sample",
      risk: "high",
      amount: null,
      permissions: ["workspace"],
      data_hash: "hash",
    },
  },
  prompt: "允许写入测试文件？",
  status: "open",
  answer: null,
}
const approvalScope = {
  ...scope,
  capabilities: { ...scope.capabilities, multi_pending_v1: true, precise_request_response_v1: true },
}
const reviewInspection = (req: object) => ({ ...inspection, data: [{ ...inspection.data[0], requests: [req] }] })
test("approval confirmation binds the exact action and fingerprint", async () => {
  const app = await start({
    ...boardRoutes,
    [work + "scope"]: { body: approvalScope },
    ["POST " + work + "inspect"]: { body: reviewInspection(approvalRequest) },
    ["POST " + work + "requests/respond"]: (r) => {
      const body = JSON.parse(r.body!)
      return { body: { operation_id: body.operation_id, principal: "user:owner", committed_seq: 5 } }
    },
  })
  await app.waitFor("text:原生交互")
  await app.press("id:project-tab-work")
  await app.waitFor("id:ticket-ticket")
  await app.press("id:ticket-ticket")
  await app.waitFor("id:work-approve-req")
  await app.waitUntil(() => app.enabled("id:work-approve-req"))
  await app.press("id:work-approve-req")
  await app.waitFor("text:write → /repo/sample · 风险 high")
  await app.press("id:confirm")
  await app.waitFor("text:已提交，请刷新查看结果。")
  expect(app.count("id:ticket-ticket")).toBe(0)
  const replies = app.requests().filter((r) => r.url === work + "requests/respond")
  expect(replies.length).toBe(1)
  const body = JSON.parse(replies[0].body!)
  expect(body.decision).toEqual({ kind: "approval", fingerprint: "fingerprint", approve: true })
  expect(body.target).toEqual({
    request_id: "req",
    work_id: "ticket",
    assignment_id: null,
    generation: 0,
    contract_revision: 1,
    prompt_revision: 1,
  })
  expect(body.expected_seq).toBe(stamp.seq)
})
test("changed action cannot inherit the previous approval", async () => {
  let reads = 0
  const app = await start({
    ...boardRoutes,
    [work + "scope"]: { body: approvalScope },
    ["POST " + work + "inspect"]: () => ({
      body: reviewInspection(
        reads++ === 0 ? approvalRequest : { ...approvalRequest, kind: { ...approvalRequest.kind, fingerprint: "new" } },
      ),
    }),
  })
  await app.waitFor("text:原生交互")
  await app.press("id:project-tab-work")
  await app.waitFor("id:ticket-ticket")
  await app.press("id:ticket-ticket")
  await app.waitFor("id:work-approve-req")
  await app.waitUntil(() => app.enabled("id:work-approve-req"))
  await app.press("id:work-approve-req")
  await app.press("id:confirm")
  await app.waitFor("id:work-error")
  expect(app.requests().some((r) => r.url === work + "requests/respond")).toBe(false)
})
function submittedRoutes(stopped: boolean, effect: string) {
  const submitted = { ...ticket, state: "submitted", current_submission: "delivery" }
  return {
    ...boardRoutes,
    ["POST " + work + "project-board"]: {
      body: {
        ...page,
        scoped_actions_v2: {
          ticket: ["accept", "reject"].map((action) => ({ ...page.scoped_actions_v2.ticket[0], action })),
        },
        data: { ...page.data, rows: [{ ticket: submitted, stage: "testing" }] },
      },
    },
    ["POST " + work + "inspect"]: {
      body: {
        ...inspection,
        data: [
          {
            ticket: submitted,
            assignments: [],
            requests: [],
            sections: ["controls", "submissions"],
            controls: {
              accept_requires_stopped_assignment: true,
              submission_id: "delivery",
              assignment_id: "assignment",
              process_stopped: stopped,
            },
            submissions: [
              {
                id: "delivery",
                work_id: "ticket",
                assignment_id: "assignment",
                generation: 0,
                contract_revision: 1,
                stale: false,
                artifacts: [],
                evidence: ["样式测试通过"],
                effects: { build: { state: effect } },
              },
            ],
          },
        ],
      },
    },
  }
}
test("submission decision checks the stopped assignment and pinned submission before accepting", async () => {
  const app = await start({
    ...submittedRoutes(true, "succeeded"),
    ["POST " + work + "update"]: (r) => ({
      body: { operation_id: JSON.parse(r.body!).operation_id, committed_seq: 5, principal: "user:owner" },
    }),
  })
  await app.waitFor("text:原生交互")
  await app.press("id:project-tab-work")
  await app.waitFor("id:ticket-ticket")
  await app.press("id:ticket-ticket")
  await app.waitFor("id:work-accept")
  await app.waitUntil(() => app.enabled("id:work-accept"))
  await app.press("id:work-accept")
  await app.press("id:confirm")
  await app.waitFor("id:ticket-ticket")
  const writes = app.requests().filter((r) => r.url === work + "update")
  expect(writes.length).toBe(1)
  expect(JSON.parse(writes[0].body!).operations[0].submission_id).toBe("delivery")
})
test("unsettled submission effects cannot be accepted or rejected", async () => {
  const app = await start(submittedRoutes(true, "outcome_unknown"))
  await app.waitFor("text:原生交互")
  await app.press("id:project-tab-work")
  await app.waitFor("id:ticket-ticket")
  await app.press("id:ticket-ticket")
  await app.waitFor("text:样式测试通过")
  expect(app.count("id:work-accept")).toBe(0)
  expect(app.count("id:work-reject")).toBe(0)
})
const activeSprint = {
  id: "s1",
  project_id: "p1",
  revision: 2,
  definition: { name: "交互", goal: "原生弹窗", starts_at: null, ends_at: null },
  status: "active",
  created_seq: 1,
  updated_seq: 3,
  member_count: 1,
  closure_counts: null,
}
const sprintRoutes = {
  ...boardRoutes,
  ["POST " + work + "sprints/list"]: { body: { ...envelope, data: [activeSprint] } },
  ["POST " + work + "sprints/inspect"]: {
    body: {
      ...envelope,
      data: {
        sprint: { ...activeSprint, history: [], closure: null, members: ["ticket"] },
        current_members: { ticket: { ...ticket, paused: false, accepted: false } },
        current_counts: { total: 1, unfinished: 1, cancelled: 0, accepted: 0, pending_acceptance: 0, blocked: 0 },
      },
    },
  },
}
for (const linked of [false, true])
  test("a refused Sprint write requires an explicit, authorized refresh, unlinked=" + !linked, async () => {
    const app = await start({
      ...sprintRoutes,
      ["POST " + work + "sprints/command"]: {
        status: 403,
        body: {
          error: {
            message: linked
              ? "scope_denied: private-owner-details"
              : "scope_denied: Project has no verified link in this scope",
          },
        },
      },
    })
    await app.waitFor("text:原生交互")
    await app.press("id:project-tab-work")
    await app.waitFor("id:work-sprints")
    await app.press("id:work-sprints")
    await app.waitFor("id:sprint-create")
    await app.press("id:sprint-create")
    await app.type("id:sprint-name", "第二轮")
    await app.type("id:sprint-goal", "验收")
    await app.press("id:confirm")
    await app.waitFor("id:work-error")
    expect(app.texts().some((t) => t.includes(linked ? "仅 Bamboo 所有者" : "尚未关联此项目"))).toBe(true)
    expect(app.texts().join("").includes("private-owner-details")).toBe(false)
    expect(app.count("id:sprint-create")).toBe(0)
    const requests = app.requests().length
    await app.press("id:work-refresh")
    await app.waitFor("id:sprint-create")
    expect(
      app
        .requests()
        .slice(requests)
        .some((r) => r.url.endsWith("/bootstrap")),
    ).toBe(true)
    expect(app.requests().filter((r) => r.url.endsWith("/sprints/command")).length).toBe(1)
  })
test("Sprint creation validates UTC dates and confirms a canonical single-shot receipt", async () => {
  const app = await start({
    ...sprintRoutes,
    ["POST " + work + "sprints/command"]: (r) => {
      const body = JSON.parse(r.body!)
      return {
        body: {
          operation: {
            operation_id: body.operation_id,
            committed_seq: 5,
            principal: "user:owner",
            request_hash: "hash",
            ids: { sprint: body.sprint_id },
            canonical_request: JSON.stringify(["sprint", body]),
          },
          closure: null,
        },
      }
    },
  })
  await app.waitFor("text:原生交互")
  await app.press("id:project-tab-work")
  await app.waitFor("id:work-sprints")
  await app.press("id:work-sprints")
  await app.waitFor("id:sprint-create")
  await app.press("id:sprint-create")
  await app.type("id:sprint-name", "第二轮")
  await app.type("id:sprint-goal", "验收")
  await app.type("id:sprint-date-start", "2026-05-01T09:0")
  expect(app.enabled("id:confirm")).toBe(false)
  await app.type("id:sprint-date-start", "0")
  await app.press("id:confirm")
  await app.waitFor("text:Sprint 已提交，请刷新查看结果。")
  const writes = app.requests().filter((r) => r.url === work + "sprints/command")
  expect(writes.length).toBe(1)
  const body = JSON.parse(writes[0].body!)
  expect(body.action).toEqual({
    op: "create",
    definition: { name: "第二轮", goal: "验收", starts_at: Date.UTC(2026, 4, 1, 9) / 1000, ends_at: null },
  })
  expect(body.expected_seq).toBe(4)
  expect(body.expected_epoch).toBe(2)
  expect(body.binding).toEqual(scope.binding)
})
test("Sprint closure requires a destination per unfinished ticket and rejects a changed scope", async () => {
  let reads = 0
  const app = await start({
    ...sprintRoutes,
    [work + "scope"]: () => ({
      body: reads++ === 0 ? scope : { ...scope, binding: { ...scope.binding, binding_revision: 2 } },
    }),
  })
  await app.waitFor("text:原生交互")
  await app.press("id:project-tab-work")
  await app.waitFor("id:work-sprints")
  await app.press("id:work-sprints")
  await app.waitFor("id:sprint-open-s1")
  await app.press("id:sprint-open-s1")
  await app.waitFor("id:sprint-close")
  await app.press("id:sprint-close")
  expect(app.enabled("id:confirm")).toBe(false)
  await app.press("id:sprint-move-ticket")
  await app.press("role:option[待办池]")
  await app.press("id:confirm")
  await app.waitFor("id:work-error")
  expect(app.requests().some((r) => r.url === work + "sprints/command")).toBe(false)
  const read = app.requests().find((r) => r.url === work + "sprints/inspect")
  expect(JSON.parse(read!.body!).fixed_commit).toBe(stamp.commit)
})
test("Sprint list rejects another commit even from the same project", async () => {
  const app = await start({
    ...sprintRoutes,
    ["POST " + work + "sprints/list"]: {
      body: { ...envelope, snapshot: { ...stamp, commit: "unrelated" }, data: [activeSprint] },
    },
  })
  await app.waitFor("text:原生交互")
  await app.press("id:project-tab-work")
  await app.waitFor("id:work-sprints")
  await app.press("id:work-sprints")
  await app.waitFor("id:sprint-error")
  expect(app.count("id:sprint-create")).toBe(0)
})
const gitRoutes = {
  [item + "/worktrees"]: {
    body: { project_id: "p1", default_root: null, repositories: [{ path: "/repo", worktrees: [] }] },
  },
  ["POST " + base + "worktrees/validate-root"]: { body: { path: "/private/tmp/trees" } },
}
test("worktree creation uses the reviewed host path and disables replay if Git may have succeeded", async () => {
  const app = await start({ ...gitRoutes, ["POST " + item + "/worktrees"]: { status: 500 } })
  await app.waitFor("text:原生交互")
  await app.press("id:project-tab-trees")
  await app.waitFor("id:tree-create")
  await app.press("id:tree-create")
  await app.type("id:project-name", "native")
  await app.type("id:tree-branch", "feature/native")
  await app.type("id:project-path", "/tmp/trees")
  await app.press("id:confirm")
  await app.waitFor("text:根目录 · /private/tmp/trees")
  expect(app.requests().filter((r) => r.url === item + "/worktrees" && r.method === "POST").length).toBe(0)
  await app.press("id:confirm")
  await app.waitFor("text:未确认工作树创建结果，请关闭窗口并刷新工作树列表，检查目录和分支。")
  expect(app.enabled("id:confirm")).toBe(false)
  const writes = app.requests().filter((r) => r.url === item + "/worktrees" && r.method === "POST")
  expect(writes.length).toBe(1)
  expect(JSON.parse(writes[0].body!)).toEqual({
    repository: "/repo",
    root: "/private/tmp/trees",
    name: "native",
    branch: "feature/native",
  })
})
test("project worktree preferences confirm the normalized host path and do not overwrite the global default", async () => {
  const path = base + "worktrees/preferences"
  const app = await start({
    ...gitRoutes,
    [path]: { body: { default_root: "/global" } },
    ["PUT " + path]: { body: { default_root: "/global", project_roots: { p1: "/private/tmp/trees" } } },
  })
  await app.waitFor("text:原生交互")
  await app.press("id:project-tab-trees")
  await app.waitFor("id:tree-settings")
  await app.press("id:tree-settings")
  await app.waitFor("id:tree-root")
  await app.type("id:tree-root", "/tmp/trees")
  await app.press("id:confirm")
  await app.waitFor("text:新目录 · /private/tmp/trees")
  await app.press("id:confirm")
  await app.waitFor("text:工作树设置已保存")
  const writes = app.requests().filter((r) => r.method === "PUT")
  expect(writes.length).toBe(1)
  expect(JSON.parse(writes[0].body!)).toEqual({ project_id: "p1", root: "/private/tmp/trees" })
})
test("stale project root preferences do not overwrite another editor", async () => {
  let reads = 0
  const app = await start({
    ...gitRoutes,
    [base + "worktrees/preferences"]: () => ({ body: reads++ === 0 ? {} : { project_roots: { p1: "/other" } } }),
  })
  await app.waitFor("text:原生交互")
  await app.press("id:project-tab-trees")
  await app.waitFor("id:tree-settings")
  await app.press("id:tree-settings")
  await app.waitFor("id:tree-root")
  await app.type("id:tree-root", "/tmp/trees")
  await app.press("id:confirm")
  await app.waitFor("text:新目录 · /private/tmp/trees")
  await app.press("id:confirm")
  await app.waitFor("id:tree-settings-error")
  expect(app.requests().some((r) => r.method === "PUT")).toBe(false)
})
test("new chat worktree preference saves only the project flag", async () => {
  const app = await start({
    [item]: { body: { ...initial, new_chat_worktree: false } },
    ["PATCH " + item]: { body: { ...initial, new_chat_worktree: true, revision: 4 } },
  })
  await app.waitFor("text:原生交互")
  await app.press("id:project-edit")
  await app.press("id:project-chat-default")
  await app.press("role:option[独立 Git 工作树]")
  await app.press("id:confirm")
  await app.waitFor("text:项目已更新")
  const writes = app.requests().filter((r) => r.method === "PATCH")
  expect(writes.length).toBe(1)
  expect(JSON.parse(writes[0].body!)).toEqual({ new_chat_worktree: true })
})
const uninitialized = {
  availability: { kind: "uninitialized", reason_code: "scope_uninitialized" },
  available: false,
  readable: false,
  mutation_enabled: true,
  dispatch_enabled: false,
  capabilities: { ticket_scope_v1: true, scope_initialize_v1: true },
  can_initialize: true,
  initialization: {
    supervisor_session_id: "bamboo-default-supervisor",
    binding_revision: 3,
    incarnation_id: "12345678-aaaa-bbbb-cccc-112233445566",
  },
}
test("Supervisor initializes a confirmed scope exactly once and checks the resulting binding", async () => {
  const ready = {
    ...scope,
    availability: { kind: "ready", reason_code: "scope_ready" },
    binding: {
      ...scope.binding,
      binding_revision: 3,
      scope_id: "supervisor/" + uninitialized.initialization.incarnation_id,
    },
    overview: { ...envelope, data: { work_count: 0, needs_acceptance: 0, open_questions: 0, open_approvals: 0 } },
  }
  let saved = false
  const app = await start({
    [base + "supervisor/default/approvals"]: { body: { approvals: [] } },
    [work + "scope"]: () => ({ body: saved ? ready : uninitialized }),
    ["POST " + work + "initialize"]: (r) => {
      expect(JSON.parse(r.body!)).toEqual(uninitialized.initialization)
      saved = true
      return { body: { created: true, scope: ready } }
    },
  })
  await app.waitFor("text:原生交互")
  await app.press("id:project-supervisor")
  await app.waitFor("id:scope-initialize")
  await app.press("id:scope-initialize")
  expect(app.requests().some((r) => r.method !== "GET")).toBe(false)
  await app.press("id:confirm")
  await app.waitFor("text:工单 0 · 待验收 0")
  expect(app.requests().filter((r) => r.url === work + "initialize").length).toBe(1)
  expect(app.requests().filter((r) => r.url === work + "scope").length).toBe(3)
})
test("Supervisor initialization refuses a changed incarnation", async () => {
  let reads = 0
  const app = await start({
    [base + "supervisor/default/approvals"]: { body: { approvals: [] } },
    [work + "scope"]: () => ({
      body:
        reads++ === 0
          ? uninitialized
          : {
              ...uninitialized,
              initialization: {
                ...uninitialized.initialization,
                incarnation_id: "99999999-aaaa-bbbb-cccc-112233445566",
              },
            },
    }),
  })
  await app.waitFor("text:原生交互")
  await app.press("id:project-supervisor")
  await app.waitFor("id:scope-initialize")
  await app.press("id:scope-initialize")
  await app.press("id:confirm")
  await app.waitFor("text:数据已变更或路径冲突，请刷新后核对。")
  const previous = app.requests().length
  await app.press("id:locale")
  await app.waitFor("text:Data changed or paths conflict. Refresh to review.")
  expect(app.requests().length).toBe(previous)
  expect(app.requests().some((r) => r.method !== "GET")).toBe(false)
})
test("default Git chat opens only after explicit creation and verified CAS binding", async () => {
  let created = "",
    branch = ""
  const project = { ...initial, new_chat_worktree: true }
  const app = await start({
    ...gitRoutes,
    [item]: { body: project },
    [item + "/worktrees"]: () => ({
      body: {
        project_id: "p1",
        default_root: "/tmp/trees",
        repositories: [
          {
            path: "/repo",
            worktrees: created
              ? [{ path: created, branch, openable: true, occupied: false, project_owned: false }]
              : [],
          },
        ],
      },
    }),
    ["POST " + item + "/worktrees"]: (r) => {
      const body = JSON.parse(r.body!)
      created = body.root + "/" + body.name
      branch = body.branch
      return { body: { path: created } }
    },
    ["POST " + base + "workspace/validate"]: () => ({ body: { path: created, is_valid: true } }),
    ["POST " + item + "/workspaces"]: () => ({
      body: { ...project, workspace_bindings: [{ path: created }], revision: 4 },
    }),
  })
  await app.waitFor("text:原生交互")
  await app.press("id:project-chat")
  await app.waitFor("id:tree-branch")
  await app.press("id:confirm")
  await app.waitFor("text:创建工作树并新建会话")
  expect(created).toBe("")
  await app.press("id:confirm")
  await app.waitUntil(() => !!created)
  await app.waitFor("text:chat p1 " + created)
  expect(branch.startsWith("chat/chat-")).toBe(true)
  expect(app.requests().filter((r) => r.url === item + "/workspaces").length).toBe(1)
  expect(app.requests().filter((r) => r.method === "POST" && r.url === item + "/worktrees").length).toBe(1)
})
const managerUrl = base + "supervisor/default/"
const supervisor = { session_id: "bamboo-default-supervisor", incarnation_id: "f0315250-349e-4240-ad0f-d58b94268a11" }
function access(revision = 2, allowed = ["p1"], live = true) {
  const scope = { supervisor, state_revision: revision, allowed_projects: allowed }
  const owner_authorization = {
    available: true,
    required: true,
    kind: "existing_access",
    http_registration: false,
    code: null,
  }
  const projectScope = {
    scope,
    owner_authorization,
    code: allowed.length ? "project_scope_configured" : "project_scope_uninitialized",
    capabilities: { project_scope_v1: true, supervised_root_create_v1: true, project_scope_http_write_v1: true },
  }
  const directory = {
    scope,
    owner_authorization,
    capabilities: { managed_sessions_http_v1: true },
    sessions: live
      ? [
          {
            session_id: sample.id,
            link_revision: revision,
            enabled: true,
            authorized: true,
            target_created_at: sample.created_at,
            target_metadata_version: 1,
            target_project_id: "p1",
          },
        ]
      : [],
  }
  return { directory, projectScope }
}
for (const stage of ["confirmation", "session proof"]) {
  test("project visit cancels the Supervisor directory change during " + stage, async () => {
    const data = access(2, ["p1"], false)
    const proof = base + "sessions/root-1"
    const app = await start({
      [managerUrl + "scope"]: { body: data.projectScope },
      [managerUrl + "sessions"]: { body: data.directory },
      [proof]: { body: { session: sample }, delay: stage === "session proof" ? 1500 : 0 },
      ["PUT " + managerUrl + "sessions/root-1"]: { status: 409 },
    })
    await app.waitFor("text:原生交互")
    await app.press("id:project-supervisor")
    await app.waitUntil(() => app.enabled("id:scope-load"))
    await app.press("id:scope-load")
    await app.waitFor("id:scope-attach-root-1")
    await app.press("id:scope-attach-root-1")
    await app.waitFor("id:confirm")
    if (stage === "session proof") {
      await app.press("id:confirm")
      await app.waitUntil(() => app.requests().some(r => r.url === proof))
    }
    await replaceLogin(app, stage === "confirmation")
    if (app.count("id:confirm")) {
      await app.press("id:confirm")
      await app.waitUntil(() => app.requests().some(r => r.method === "PUT") || !app.count("id:scope-load"))
    }
    if (stage === "session proof") await app.wait(1700)
    expect(app.requests().filter(r => r.method === "PUT").length).toBe(0)
    expect(app.count("id:scope-load") + app.count("id:confirm") + app.count("id:scope-attach-root-1")).toBe(0)
    await app.press("id:project-reconnect")
    await app.waitFor("text:原生交互")
    expect(app.count("id:scope-load") + app.count("id:confirm")).toBe(0)
  })
}

test("Supervisor link changes need review, a scoped receipt and an authorized readback", async () => {
  let enabled = false,
    revision = 2
  const data = () => access(revision, ["p1"], enabled)
  const app = await start({
    [managerUrl + "scope"]: () => ({ body: data().projectScope }),
    [managerUrl + "sessions"]: () => ({ body: data().directory }),
    ["PUT " + managerUrl + "sessions/root-1"]: (r) => {
      const request = JSON.parse(r.body!)
      expect(request).toEqual({
        incarnation_id: supervisor.incarnation_id,
        expected_state_revision: revision,
        enabled: !enabled,
      })
      enabled = request.enabled
      revision++
      return {
        body: {
          receipt: { supervisor, state_revision: revision, link_revision: enabled ? revision : null, changed: true },
        },
      }
    },
  })
  await app.waitFor("text:原生交互")
  await app.press("id:project-supervisor")
  await app.waitUntil(() => app.enabled("id:scope-load"))
  await app.press("id:scope-load")
  await app.waitFor("id:scope-attach-root-1")
  await app.press("id:scope-attach-root-1")
  expect(app.requests().filter((r) => r.method === "PUT").length).toBe(0)
  await app.press("id:confirm")
  await app.waitFor("id:scope-detach-root-1")
  await app.press("id:scope-detach-root-1")
  await app.press("id:confirm")
  await app.waitFor("id:scope-attach-root-1")
  expect(revision).toBe(4)
  expect(app.requests().filter((r) => r.method === "PUT").length).toBe(2)
})
test("Supervisor project edits reject changed scope before writing", async () => {
  let revision = 2
  const app = await start({
    [managerUrl + "scope"]: () => ({ body: access(revision).projectScope }),
    [managerUrl + "sessions"]: () => ({ body: access(revision).directory }),
  })
  await app.waitFor("text:原生交互")
  await app.press("id:project-supervisor")
  await app.waitUntil(() => app.enabled("id:scope-load"))
  await app.press("id:scope-load")
  await app.waitFor("id:scope-project-p1")
  await app.press("id:scope-project-p1")
  revision = 3
  await app.press("id:confirm")
  await app.waitFor("text:尚未核实更改，请刷新并核对管理范围。")
  expect(app.requests().filter((r) => r.method === "PUT").length).toBe(0)
})
test("current-user Supervisor access has no attach controls and only reads identity-bound history", async () => {
  const { projectScope, directory } = access()
  const target = {
    session_id: sample.id,
    created_at: "2026-11-15T00:00:00.000Z",
    kind: "root",
    root_session_id: sample.id,
    parent_session_id: null,
    authority_sha256: "a".repeat(64),
    ancestry_sha256: "b".repeat(64),
    metadata_version: 1,
    project_id: "p1",
  }
  const managed = { kind: "current_user", requires_session_attachment: false }
  const app = await start({
    [managerUrl + "scope"]: {
      body: {
        ...projectScope,
        code: "current_user_scope_ready",
        capabilities: { ...projectScope.capabilities, supervisor_current_user_scope_v1: true },
        management_access: {
          ...managed,
          default_all_projects: true,
          default_all_sessions: true,
          requires_project_authorization: false,
          orchestration_revision: 2,
        },
      },
    },
    [managerUrl + "sessions"]: {
      body: {
        ...directory,
        legacy_links: {},
        next_after: "root-2",
        management_access: managed,
        capabilities: {
          ...directory.capabilities,
          supervisor_current_user_scope_v1: true,
          current_user_bound_history_v1: true,
        },
        sessions: [
          {
            ...directory.sessions[0],
            target_created_at: target.created_at,
            kind: "root",
            root_session_id: sample.id,
            parent_session_id: null,
            link_revision: 0,
            authorization_error: null,
            current_user_target: target,
          },
        ],
      },
    },
    ["POST " + managerUrl + "sessions/root-1/history"]: (r) => {
      expect(JSON.parse(r.body!)).toEqual({ supervisor, target })
      return {
        body: {
          session_id: sample.id,
          history_snapshot_source: "durable",
          supervisor,
          current_user_target: target,
          messages: [{ role: "user", content: "绑定记录" }],
        },
      }
    },
  })
  await app.waitFor("text:原生交互")
  await app.press("id:project-supervisor")
  await app.waitUntil(() => app.enabled("id:scope-load"))
  await app.press("id:scope-load")
  await app.waitFor("id:scope-view-root-1")
  expect(app.shows("text:已知会话")).toBe(false)
  expect(app.shows("text:root-1")).toBe(true)
  expect(app.enabled("id:scope-more")).toBe(true)
  await app.type("id:scope-query", "新查询")
  expect(app.enabled("id:scope-more")).toBe(false)
  expect(app.shows("id:scope-detach-root-1")).toBe(false)
  expect(app.shows("id:scope-project-p1")).toBe(false)
  await app.press("id:scope-view-root-1")
  await app.waitFor("text:你 · 绑定记录")
  expect(app.requests().filter((r) => r.method === "PUT").length).toBe(0)
})

const boardEndpoint = work + "project-board"
const planningBoard = {
  ...page,
  project_board_planning_v1: true,
  data: {
    ...page.data,
    rows: [
      {
        ticket: { ...ticket, priority: "high", expected_completion_at: "2025-01-01T00:00:00Z" },
        stage: "todo",
      },
    ],
  },
}

async function openBoard(width = 1180, failNext = false) {
  let reads = 0
  const app = await start(
    {
      ...sprintRoutes,
      ["POST " + boardEndpoint]: () => (failNext && reads++ > 0 ? { status: 503 } : { body: planningBoard }),
    },
    width,
  )
  await app.waitFor("text:原生交互")
  await app.press("id:project-tab-work")
  await app.waitFor("id:ticket-ticket")
  const queries = () =>
    app
      .requests()
      .filter((r) => r.url === boardEndpoint)
      .map((r) => JSON.parse(r.body!))
  async function change(id: string, option?: string) {
    const before = queries().length
    await app.waitUntil(() => app.shows("id:" + id) && app.enabled("id:" + id))
    await app.press("id:" + id)
    if (option) {
      await app.waitFor("role:option[" + option + "]")
      await app.press("role:option[" + option + "]")
    }
    await app.waitUntil(() => queries().length > before && app.enabled("id:work-refresh"))
    expect(queries().length).toBe(before + 1)
    return queries().at(-1)
  }
  return { app, queries, change }
}

test("project board and list share one snapshot and keep local search", async () => {
  const { app, queries } = await openBoard()
  for (const lane of ["todo", "doing", "testing", "done"]) expect(app.count("id:work-lane-" + lane)).toBe(1)
  expect(app.count("id:overdue-ticket")).toBe(1)
  await app.type("id:work-search", "弹窗")
  await app.press("id:work-list")
  await app.waitUntil(() => !app.count("id:work-lane-todo"))
  expect(app.count("id:ticket-ticket")).toBe(1)
  expect(app.value("id:work-search")).toBe("弹窗")
  expect(app.count("id:overdue-ticket")).toBe(1)
  await app.press("id:work-board")
  await app.waitFor("id:work-lane-todo")
  await app.type("id:work-search", "未匹配")
  await app.waitUntil(() => !app.count("id:ticket-ticket"))
  expect(queries().length).toBe(1)
})

test("project board controls and first ticket fit a compact window", async () => {
  const { app } = await openBoard(510)
  for (const id of ["work-list", "work-search", "work-state", "ticket-ticket"]) {
    const frame = app.layout("id:" + id)!
    expect(frame.width > 0 && frame.x >= 0 && frame.x + frame.width <= 510).toBe(true)
  }
  await app.press("id:work-list")
  await app.press("id:ticket-ticket")
  await app.waitFor("id:work-back")
})

test("project board planning requests compose server filters and reset to the first page", async () => {
  const { queries, change } = await openBoard()
  const initialQuery = queries()[0]
  expect(initialQuery.include_cancelled).toBe(false)
  expect(initialQuery.cursor).toBe(null)
  expect(initialQuery.fixed_commit).toBe(null)
  expect(await change("work-order", "优先级从高到低")).toEqual({ ...initialQuery, order: "priority" })
  const combined = { ...initialQuery, order: "priority", priority: "high" }
  expect(await change("work-priority", "高")).toEqual(combined)
  const overdue = await change("work-deadline", "已逾期")
  expect(overdue).toEqual({ ...combined, overdue_as_of: new Date(overdue.overdue_as_of).toISOString() })
  expect(await change("work-cancelled")).toEqual({ ...overdue, include_cancelled: true })
  const refreshed = await change("work-refresh")
  expect(Date.parse(refreshed.overdue_as_of) > Date.parse(overdue.overdue_as_of)).toBe(true)
  expect(refreshed).toEqual({ ...combined, include_cancelled: true, overdue_as_of: refreshed.overdue_as_of })
  expect(await change("work-reset")).toEqual(initialQuery)
})

test("project board sends the selected Sprint ID and replaces it when choosing backlog", async () => {
  const { app, change } = await openBoard()
  const sprint = await change("work-scope", "交互 · 进行中")
  expect(sprint.sprint_filter).toEqual({ kind: "sprint", sprint_id: activeSprint.id })
  const backlog = await change("work-scope", "待规划工单")
  expect(backlog.sprint_filter).toEqual({ kind: "backlog" })
  expect(app.requests().some((r) => r.url === work + "sprints/command")).toBe(false)
})

test("project board hides the previous snapshot when a new query fails", async () => {
  const { app } = await openBoard(1180, true)
  await app.press("id:work-cancelled")
  await app.waitFor("id:work-error")
  expect(app.count("id:ticket-ticket")).toBe(0)
  expect(app.count("id:work-more")).toBe(0)
})
for (const status of [401, 403, 404])
  test("board handles optional Sprint inventory status " + status + " before showing private tickets", async () => {
    const app = await start({
      ...boardRoutes,
      ["POST " + work + "sprints/list"]: { status, body: { error: "sample server failure" } },
    })
    await app.waitFor("text:原生交互")
    await app.press("id:project-tab-work")
    if (status === 404) {
      await app.waitFor("id:ticket-ticket")
      expect(app.enabled("id:work-scope")).toBe(false)
    } else {
      await app.waitFor("id:work-error")
      expect(app.count("id:ticket-ticket")).toBe(0)
      expect(app.count("id:work-sprints")).toBe(0)
    }
    expect(app.texts().join("").includes("sample server failure")).toBe(false)
  })
test("Sprint detail access loss clears the previously loaded board and actions", async () => {
  const app = await start({ ...sprintRoutes, ["POST " + work + "sprints/inspect"]: { status: 403, delay: 1300 } })
  await app.waitFor("text:原生交互")
  await app.press("id:project-tab-work")
  await app.waitFor("id:work-sprints")
  await app.press("id:work-sprints")
  await app.waitFor("id:sprint-open-s1")
  await app.press("id:sprint-open-s1")
  expect(app.enabled("id:work-sprints")).toBe(false)
  expect(app.enabled("id:work-refresh")).toBe(false)
  await app.waitFor("id:work-error")
  expect(app.count("id:sprint-create")).toBe(0)
  expect(app.count("id:ticket-ticket")).toBe(0)
  expect(app.count("id:work-sprints")).toBe(0)
})

for (const status of [403, 404])
  test("optional session probe distinguishes lost access from a missing binding " + status, async () => {
    const app = await start({ ...boardRoutes, [base + "sessions/root-1"]: { status } })
    await app.waitFor("text:原生交互")
    await app.press("id:project-tab-work")
    await app.waitFor("id:ticket-ticket")
    await app.press("id:ticket-ticket")
    if (status === 403) {
      await app.waitFor("id:work-error")
      expect(app.count("text:执行记录")).toBe(0)
      expect(app.count("id:work-pause")).toBe(0)
      expect(app.count("id:work-sprints")).toBe(0)
    } else {
      await app.waitFor("id:work-pause")
      expect(app.count("id:work-error")).toBe(0)
    }
    expect(app.requests().some((r) => r.url === base + "sessions/root-1")).toBe(true)
    expect(app.count("id:work-bind")).toBe(0)
  })

for (const clear of [true, false])
  test("planning writes an exact deadline or clears only the date, clear=" + clear, async () => {
    const due = "2028-02-29T12:00:00+08:00"
    const current = { ...ticket, expected_completion_at: clear ? due : null, priority: "high" }
    const app = await start({
      ...boardRoutes,
      ["POST " + work + "project-board"]: {
        body: {
          ...page,
          project_board_planning_v1: true,
          data: { ...page.data, rows: [{ ticket: current, stage: "todo" }] },
        },
      },
      ["POST " + work + "inspect"]: { body: { ...envelope, data: [{ ...inspection.data[0], ticket: current }] } },
      ["POST " + work + "update"]: (r) => {
        const command = JSON.parse(r.body!)
        expect(command.operations).toEqual([
          {
            op: "set_planning_metadata",
            ticket_id: "ticket",
            expected_record_revision: 2,
            priority: "high",
            expected_completion_at: clear ? null : due,
          },
        ])
        return { body: { operation_id: command.operation_id, committed_seq: 5, principal: "user:owner" } }
      },
    })
    await app.waitFor("text:原生交互")
    await app.press("id:project-tab-work")
    await app.waitFor("id:ticket-ticket")
    await app.press("id:ticket-ticket")
    await app.waitFor("id:work-planning")
    await app.press("id:work-planning")
    expect(app.enabled("id:confirm")).toBe(false)
    if (clear) await app.press("id:work-deadline-clear")
    else await app.type("id:work-deadline", due)
    await app.press("id:confirm")
    await app.waitFor("text:工单已提交，请刷新查看新版本。")
    expect(app.requests().filter((r) => r.url === work + "update").length).toBe(1)
  })
test("project output verification updates the contract only after explicit user consent", async () => {
  const current = { ...ticket, contract: { ...ticket.contract, allowed_tools: ["Read"] } }
  const app = await start({
    ...boardRoutes,
    ["POST " + work + "project-board"]: {
      body: {
        ...page,
        scoped_actions_v2: { ticket: [{ ...page.scoped_actions_v2.ticket[0], action: "set_artifact_verification" }] },
        data: { ...page.data, rows: [{ ticket: current, stage: "todo" }] },
      },
    },
    ["POST " + work + "inspect"]: { body: { ...envelope, data: [{ ...inspection.data[0], ticket: current }] } },
    ["POST " + work + "update"]: (r) => {
      const command = JSON.parse(r.body!)
      expect(command.operations).toEqual([
        {
          op: "set_artifact_verification",
          work_id: "ticket",
          expected_sha256: null,
          required_new_files: ["reports/check.md"],
        },
        {
          op: "update_contract",
          work_id: "ticket",
          contract: {
            ...current.contract,
            allowed_tools: ["Task", "Read", "Write"],
            user_acceptance_required: true,
          },
        },
      ])
      return { body: { operation_id: command.operation_id, committed_seq: 5, principal: "user:owner" } }
    },
  })
  await app.waitFor("text:原生交互")
  await app.press("id:project-tab-work")
  await app.waitFor("id:ticket-ticket")
  await app.press("id:ticket-ticket")
  await app.waitFor("id:work-outputs")
  await app.press("id:work-outputs")
  await app.type("id:work-output-paths", "reports/check.md")
  expect(app.enabled("id:confirm")).toBe(false)
  await app.press("id:work-outputs-consent")
  await app.press("id:confirm")
  await app.waitFor("text:工单已提交，请刷新查看新版本。")
  expect(app.requests().filter((r) => r.url === work + "update").length).toBe(1)
})
test("local Codex handoff asks once and leaves the one-time claim to the copied command", async () => {
  const app = await start({
    ...boardRoutes,
    ["POST " + work + "project-board"]: {
      body: {
        ...page,
        codex_handoff_available: true,
        scoped_actions_v2: { ticket: [{ ...page.scoped_actions_v2.ticket[0], action: "start" }] },
      },
    },
    ["POST " + work + "codex-handoff"]: (r) => {
      expect(JSON.parse(r.body!)).toEqual({
        project_id: "p1",
        work_id: "ticket",
        generation: 0,
        record_revision: 2,
        authority_epoch: 2,
      })
      return { body: { cwd: "/repo/owner's folder", offer_id: "01234567-89ab-cdef-0123-456789abcdef" } }
    },
  })
  await app.waitFor("text:原生交互")
  await app.press("id:project-tab-work")
  await app.waitFor("id:ticket-ticket")
  await app.press("id:ticket-ticket")
  await app.waitFor("id:work-codex")
  await app.press("id:work-codex")
  expect(app.requests().some((r) => r.url.includes("codex-handoff"))).toBe(false)
  await app.press("id:confirm")
  await app.waitFor("id:work-codex-copy")
  expect(
    app
      .requests()
      .filter((r) => r.url.includes("codex-handoff"))
      .map((r) => r.url),
  ).toEqual([work + "codex-handoff"])
})
test("a group can exist before a chat, and removing a different group preserves its chats", async () => {
  const first = { id: "section:old", name: "旧组" }
  const sidebar = { sections: [first], session_sections: { "root-1": first.id as string | null }, hidden_legacy: false }
  let saved = { ...initial, sidebar }
  const app = await start({
    [item]: () => ({ body: saved }),
    ["PATCH " + item]: (r) => {
      const body = JSON.parse(r.body!)
      expect(Object.keys(body)).toEqual(["sidebar"])
      saved = { ...saved, ...body, revision: saved.revision + 1 }
      return { body: saved }
    },
  })
  await app.waitFor("text:原生交互")
  await app.press("id:project-tab-sections")
  await app.type("id:section-name", "新组")
  await app.press("id:section-create")
  await app.waitFor("text:新组")
  expect(saved.sidebar.session_sections["root-1"]).toBe(first.id)
  await app.press("id:section-remove-section:old")
  await app.press("id:confirm")
  await app.waitUntil(() => app.count("id:section-remove-section:old") === 0)
  expect(saved.sidebar.session_sections["root-1"]).toBe(null)
  expect(saved.sidebar.sections.map((s) => s.name)).toEqual(["新组"])
  expect(app.requests().filter((r) => r.method === "PATCH").length).toBe(2)
})

const legacyBootstrap = { ...bootstrap, server: { product: "bamboo", version: "2026.12.4" } }
const unbound = { ...ticket, contract: { ...ticket.contract, allowed_tools: ["Task"] } }
const legacyPage = {
  ...envelope,
  codex_handoff_available: true,
  data: { ...page.data, rows: [{ ticket: unbound, stage: "todo", context: null }] },
}
const legacyInspection = { ...inspection, data: [{ ...inspection.data[0], ticket: unbound }] }
test("2026.12.4 enables known owner edits, local priority and an explicit checkout binding before the offer", async () => {
  let context: unknown
  const app = await start({
    ...boardRoutes,
    [base + "bootstrap"]: { body: legacyBootstrap },
    ["POST " + work + "project-board"]: () => ({
      body: context
        ? {
            ...legacyPage,
            snapshot: { ...stamp, seq: 5 },
            index_seq: 5,
            data: { ...page.data, rows: [{ ticket: unbound, stage: "todo", context }] },
          }
        : legacyPage,
    }),
    ["POST " + work + "inspect"]: () => ({
      body: context ? { ...legacyInspection, snapshot: { ...stamp, seq: 5 }, index_seq: 5 } : legacyInspection,
    }),
    ["POST " + work + "update"]: (r) => {
      const command = JSON.parse(r.body!)
      expect(command.operations).toEqual([
        {
          op: "set_project_context",
          work_id: "ticket",
          context: {
            project_id: "p1",
            project_revision: 3,
            resource_revision: 1,
            contract_revision: 1,
            sources: {},
            workspace_binding: { path: "/repo" },
            contract: unbound.contract,
          },
        },
      ])
      context = command.operations[0].context
      return { body: { operation_id: command.operation_id, committed_seq: 5, principal: "user:owner" } }
    },
  })
  await app.waitFor("text:原生交互")
  await app.press("id:project-tab-work")
  await app.waitFor("id:work-version")
  await app.press("id:work-priority")
  await app.press("role:option[高]")
  expect(app.count("id:ticket-ticket")).toBe(0)
  await app.press("id:work-priority")
  await app.press("role:option[全部优先级]")
  expect(app.requests().filter((r) => r.url.endsWith("project-board")).length).toBe(1)
  await app.press("id:ticket-ticket")
  await app.waitFor("id:work-associate")
  expect(app.count("id:work-outputs")).toBe(1)
  expect(app.count("id:work-planning")).toBe(1)
  expect(app.count("id:work-start")).toBe(0)
  expect(app.count("id:work-codex")).toBe(0)
  await app.press("id:work-associate")
  await app.press("id:confirm")
  await app.waitFor("id:work-codex")
  expect(app.requests().some((r) => r.url.includes("codex-handoff"))).toBe(false)
})
for (const denied of [true, false])
  test("legacy support never overrides newer policy or unknown versions, denied=" + denied, async () => {
    const app = await start({
      ...boardRoutes,
      [base + "bootstrap"]: { body: denied ? legacyBootstrap : bootstrap },
      ["POST " + work + "project-board"]: {
        body: denied
          ? { ...legacyPage, ticket_owner_actions_v1: false, scoped_actions_v2: {} }
          : { ...legacyPage, codex_handoff_available: false },
      },
      ["POST " + work + "inspect"]: { body: legacyInspection },
    })
    await app.waitFor("text:原生交互")
    await app.press("id:project-tab-work")
    await app.waitFor("id:ticket-ticket")
    await app.press("id:ticket-ticket")
    await app.waitFor("text:执行记录")
    for (const cmd of ["outputs", "planning", "associate", "codex", "pause", "start"])
      expect(app.count("id:work-" + cmd)).toBe(0)
  })
test("a changed server version cannot inherit an outstanding legacy confirmation", async () => {
  let upgraded = false
  const app = await start({
    ...boardRoutes,
    [base + "bootstrap"]: () => ({
      body: upgraded ? { ...bootstrap, server: { product: "bamboo", version: "2026.12.5" } } : legacyBootstrap,
    }),
    ["POST " + work + "project-board"]: { body: legacyPage },
    ["POST " + work + "inspect"]: { body: legacyInspection },
  })
  await app.waitFor("text:原生交互")
  await app.press("id:project-tab-work")
  await app.waitFor("id:ticket-ticket")
  await app.press("id:ticket-ticket")
  await app.waitFor("id:work-planning")
  await app.press("id:work-planning")
  await app.type("id:work-deadline", "2027-01-01T00:00:00Z")
  upgraded = true
  await app.press("id:confirm")
  await app.waitFor("id:work-error")
  expect(app.requests().some((r) => r.url === work + "update")).toBe(false)
})
