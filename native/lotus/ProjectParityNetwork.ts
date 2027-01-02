import { open, type OpenOptions } from "nsh/test"

export const api = "http://127.0.0.1:19321/api/v1/"
export const work = api + "tickets/"
const supervisor = "bamboo-default-supervisor"
export const owner = api + "sessions/" + supervisor
export const approvals = api + "supervisor/default/approvals"
export const permission = {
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
export const manager = api + "sessions/manager"
export const worker = api + "sessions/one"
export const created_at = "2026-01-01T00:00:00.000Z"
export const session = {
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
export const managed = { ...session, id: "manager", project_id: "p1" }
export const runner = { ...managed, id: "one", worker_origin: "project_manager", title: "执行会话" }
export const snapshot = { commit: "A", seq: 4, authority_epoch: 2 }
export const envelope = { snapshot, coverage: "complete", index_seq: 4, truncated: false, omitted_count: 0, next_cursor: null }
export const binding = { scope_id: "scope", supervisor_session_id: supervisor, binding_revision: 1 }
export const overview = { work_count: 1, open_questions: 1, open_approvals: 0, needs_acceptance: 0 }
export const scope = {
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
export const row = { id: "w", kind: "work", state: "ready" }
export const ticket = {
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
export const request = {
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
export const view = { ticket, assignments: [], requests: [request], submissions: [] }
export const inspection = { ...envelope, data: [view] }
const board = {
  ...envelope,
  data: {
    project_id: "p1",
    rows: [{ ticket, stage: "todo" }],
    counts: { todo: 1, doing: 0, testing: 0, done: 0, blocked: 0, cancelled: 0, total: 1 },
  },
}
export const openAccess = {
  schema_version: 1,
  server: { product: "bamboo" },
  api: { canonical_base_path: "/api/v1" },
  auth: { password_enabled: false, device_auth_enabled: false, policy: "open", request_state: "local_bypass" },
}
export const start = (
  extra: Exclude<OpenOptions["network"], string | null | undefined> = {},
  locale = "zh-CN", width = 580, fixture = "./ProjectParityFixture.tsx",
) =>
  open(fixture, {
    platform: "macos",
    width,
    storage: { "lotus.preferences.v1": JSON.stringify({ locale }) },
    height: 1080,
    network: {
      [api + "bootstrap"]: { body: openAccess },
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
