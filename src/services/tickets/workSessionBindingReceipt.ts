import { getBackendStorageScope } from "@services/api"
import type { BindWorkSessionRequest, WorkExecutionSession } from "./projectBoard"

const pendingBindings = new Map<string, BindWorkSessionRequest>()

function receiptKey(session: WorkExecutionSession) {
  return `lotus-next.work-session-binding.${JSON.stringify([
    getBackendStorageScope(), session.projectId, session.id, session.createdAt,
  ])}`
}

export function readWorkSessionBinding(session: WorkExecutionSession): BindWorkSessionRequest | undefined {
  const key = receiptKey(session)
  const pending = pendingBindings.get(key)
  if (pending) return pending
  try {
    const request = JSON.parse(sessionStorage.getItem(key) ?? "null") as BindWorkSessionRequest | null
    if (request && request.project_id === session.projectId && request.session_id === session.id
      && request.session_created_at === session.createdAt && typeof request.operation_id === "string"
      && typeof request.work_id === "string" && Number.isSafeInteger(request.expected_record_revision)) return request
  } catch {
    // The in-memory receipt still covers pane navigation when storage is unavailable.
  }
  return undefined
}

export function rememberWorkSessionBinding(session: WorkExecutionSession, request: BindWorkSessionRequest) {
  const key = receiptKey(session)
  pendingBindings.set(key, request)
  try { sessionStorage.setItem(key, JSON.stringify(request)) } catch { /* keep the in-memory receipt */ }
}

export function clearWorkSessionBinding(session: WorkExecutionSession, request: BindWorkSessionRequest) {
  if (readWorkSessionBinding(session)?.operation_id !== request.operation_id) return
  const key = receiptKey(session)
  pendingBindings.delete(key)
  try { sessionStorage.removeItem(key) } catch { /* an exact replay still resolves the operation */ }
}
