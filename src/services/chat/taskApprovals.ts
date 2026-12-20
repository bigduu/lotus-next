import { apiClient, isApiError } from "@services/api"

type Operation = "replan" | "retry"
export type TaskDecision = "allow_once" | "deny_once"
export type TaskPreview = {
  session_id: string
  session_birth: string
  request_id: string
  request_generation: string
  policy_revision: number
  expected_version: number
  operation: Operation
  task_id: string
  operation_summary: string
  expires_at: string
  allowed_decisions: TaskDecision[]
}

const path = (id: string) => "sessions/" + encodeURIComponent(id) + "/task-requests"
const present = (value: unknown) => typeof value === "string" && !!value.trim()

export async function previewTask(target: { id: string; birth: string; version: number; item: { id: string } },
  operation: Operation, payload: object) {
  const result = await apiClient.postOnce<TaskPreview>(path(target.id), { session_birth: target.birth, ...payload })
  const choices = result?.allowed_decisions
  if (result?.session_id !== target.id || result.session_birth !== target.birth ||
      result.expected_version !== target.version || result.operation !== operation || result.task_id !== target.item.id ||
      !present(result.request_id) || !present(result.request_generation) || !present(result.operation_summary) ||
      !Number.isSafeInteger(result.policy_revision) || result.policy_revision < 0 ||
      typeof result.expires_at !== "string" || !(Date.parse(result.expires_at) > Date.now()) ||
      !Array.isArray(choices) || choices.length !== 2 || !choices.includes("allow_once") || !choices.includes("deny_once"))
    return null
  return result
}

export async function decideTask(request: TaskPreview, decision: TaskDecision) {
  const expected = decision === "deny_once" ? "denied" : request.operation === "retry" ? "started" : "applied"
  try {
    const result = await apiClient.postOnce<{
      session_id: string; request_id: string; operation: Operation; decision: TaskDecision; status: string
    }>(path(request.session_id) + "/decision", {
      request_id: request.request_id, request_generation: request.request_generation,
      expected_policy_revision: request.policy_revision, decision,
    })
    return result?.request_id === request.request_id && result.session_id === request.session_id &&
      result.operation === request.operation && result.decision === decision && result.status === expected
      ? expected : "unconfirmed"
  } catch (error) {
    return isApiError(error) && error.status === 409 ? "stale" : "unconfirmed"
  }
}
