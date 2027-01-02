import { open, type OpenOptions } from "nsh/test"

export const api = "http://127.0.0.1:19321/api/v1/"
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
export const execution = api + "sessions/one"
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
  status: "active",
  revision: 1,
  project_path: "/repo",
}
export const managed = { ...session, id: "manager", project_id: "p1" }
export const runner = { ...managed, id: "one", title: "执行会话" }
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
      [execution]: { body: { session: runner } },
      [api + "projects/p1"]: { body: project },
      [api + "sessions?kind=root&project_id=p1&limit=60&offset=0"]: { body: { sessions: [runner], total: 1 } },
      [approvals]: { body: { approvals: [] } },
      ...extra,
    },
  })
