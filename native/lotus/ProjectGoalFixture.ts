import { open, type OpenOptions } from "nsh/test"
import type { ProjectGoal, ProjectGoals } from "../../src/services/project/goalProtocol"

export const origin = "http://127.0.0.1:19367", api = origin + "/api/v1/"
export const now = "2026-12-19T12:00:00Z"
export const feature = "projects.manager_goals.v1"
export const manager = "manager"
export const project = {
  id: "alpha", name: "桌面发布", status: "active", revision: 2, created_at: now,
  project_path: "/alpha", project_manager_session_id: manager,
}
export const bootstrap = {
  schema_version: 1, api: { canonical_base_path: "/api/v1" }, server: { product: "bamboo" },
  auth: { password_enabled: false, device_auth_enabled: false, policy: "open", request_state: "local_bypass" },
  capabilities: [feature],
}
export const evidence = {
  observed_at: now, ticket_count: 2, accepted_count: 1, worker_count: 1, pending: true, needs_attention: true,
}
export const goal = (status: ProjectGoal["status"] = "active"): ProjectGoal => ({
  id: "objective", objective: "准备发布", acceptance: "安装与升级", ticket_ids: ["desktop"], mode: "observe",
  language: "zh-CN", status, created_at: now, expires_at: null, last_check_at: now, next_check_at: now,
  blocker: "等待构建", progress: "经理判断安装已完成", next_reason: "等待签名", reason: null, evidence,
  steps: [{ text: "验证升级", status: "doing" }],
})
export const snapshot = (g: ProjectGoal | null = null): ProjectGoals => ({
  revision: "rev-A", project_id: "alpha", dispatch_enabled: true, activity: {
    paused: false, needs_resume: false, scan_enabled: false,
  }, goal: g, reports: [],
})
export const endpoint = api + "projects/alpha/goals"
export const write = "POST " + endpoint + "/actions"
export type Network = Exclude<NonNullable<OpenOptions["network"]>, string>
export function goalSession(id: string) {
  return {
    id, title: "合成会话", kind: "root", created_at: now, activity: "idle", is_running: false,
    project_id: id === manager ? "alpha" : null, root_mode_birth_token: "ab".repeat(32),
    root_mode_transition_epoch: 0, thinking_mode: "standard", root_orchestration_only: false,
    execution_compatibility: { execution_allowed: true }, permission_mode: "default", has_pending_question: false,
    model: "offline", provider: "test",
  }
}
export function preview(extra: Network = {}, width = 1180, id = manager, language = "zh-CN", entry = "./App.tsx", seed: Record<string, string> = {}) {
  const session = goalSession(id)
  return open(entry, {
    platform: "macos", width, height: 750,
    storage: {
      "lotus.preferences.v1": JSON.stringify({ locale: language }),
      "lotus.backend": origin, ["lotus.session." + origin]: id,
      ...seed,
    },
    network: {
      [api + "bootstrap"]: { body: bootstrap },
      [api + "sessions?kind=root&limit=60&offset=0"]: { body: { sessions: [session], total: 1 } },
      [api + "sessions/" + id]: { headers: { etag: '"3"' }, body: { session } },
      [api + "execute/defaults"]: { body: { provider: "test", model: "offline" } },
      [origin + "/v1/bamboo/provider-catalog"]: { body: { providers: [], models: [] } },
      [api + "history/" + id]: { body: {
        session_id: id, is_delta: false, total_message_count: 1, history_start_index: 0,
        next_before_message_id: null, messages: [{ role: "assistant", id: "last", content: "项目会话", created_at: now }],
      } },
      [api + "respond/" + id + "/pending"]: { body: { has_pending_question: false } },
      [api + "projects"]: { body: { projects: [project] } },
      [api + "projects/alpha"]: { body: project },
      [endpoint]: { body: snapshot() },
      ...extra,
    },
  })
}
