import { apiClient, getBackendStorageScope } from "../api"
import { isApiError } from "../api/errors"
import { uiText } from "@shared/i18n/text"
import { agentClient, type ChatRequest, type CreateSessionRequest, type SessionSummary } from "./AgentService"
import { newChatRequestId } from "./requestId"
import { normalizeCategory } from "./sessionCategory"

export type Classification = { kind: "automatic" } | { kind: "fixed"; category: string | null }
export type QuickTaskAttempt = {
  backend: string
  signature: string
  createdAt: number
  key: string
  messageKey: string
  payload: CreateSessionRequest
  session?: SessionSummary
  birth?: string
  modeOperation?: string
  submitted: boolean
  automatic: boolean
}
type Suggestion = { project_id: string; category: string | null; outcome: string }
type Receipt = { status: "pending" | "expired" | "unknown" | "failed" | "succeeded"; session?: SessionSummary }

export async function suggestCategory(projectId: string, message: string): Promise<string | null> {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => { resolve(null); controller.abort() }, 1_900)
  })
  try {
    const suggestion = await Promise.race([timeout, apiClient.postOnce<Suggestion>(
      `projects/${encodeURIComponent(projectId)}/session-category-suggestion`,
      { task_text: Array.from(message.trim()).slice(0, 2000).join("") },
      { signal: controller.signal, cache: "no-store" },
    )])
    if (suggestion === null && controller.signal.aborted) return null
    if (suggestion?.project_id === projectId) {
      if (suggestion.outcome === "selected" && typeof suggestion.category === "string"
        && normalizeCategory(suggestion.category) === suggestion.category) return suggestion.category
      if (["timeout", "unavailable", "uncertain"].includes(suggestion.outcome) && suggestion.category === null) return null
    }
    throw new Error(uiText("quick_category_invalid"))
  } finally {
    clearTimeout(timer)
  }
}

export class CreationRejected extends Error {}
export const uncertainCreation = () => new Error(uiText("quick_check_creation"))

export function requireBackend(backend: string) {
  if (backend !== getBackendStorageScope()) throw uncertainCreation()
}

export async function freezeQuickTask(request: ChatRequest, intent: Classification, signature: string): Promise<QuickTaskAttempt> {
  const backend = getBackendStorageScope()
  const project = request.project_id
  if (!project || request.session_id || !request.message.trim()) throw new CreationRejected(uiText("quick_choose_project"))
  const category = intent.kind === "fixed" ? intent.category : await suggestCategory(project, request.message)
  if (category !== null && normalizeCategory(category) !== category) throw new CreationRejected(uiText("quick_category_invalid"))
  requireBackend(backend)
  return {
    backend, signature, createdAt: Date.now(), key: newChatRequestId(), messageKey: newChatRequestId(),
    submitted: false, automatic: intent.kind === "automatic",
    payload: {
      title_generated: false, category, project_id: project, workspace_path: request.workspace_path,
      model: request.model, model_ref: request.model_ref, reasoning_effort: request.reasoning_effort,
      system_prompt: request.system_prompt, permission_mode: request.permission_mode,
    },
  }
}

/** A status read can report a Root that was moved after creation. Never send to a different owner. */
function confirm(attempt: QuickTaskAttempt, session: SessionSummary | undefined) {
  if (!session || session.kind !== "root" || !session.id?.trim() || session.root_session_id !== session.id ||
    session.parent_session_id || (attempt.session && attempt.session.id !== session.id)) throw uncertainCreation()
  // The operation succeeded even if a second client already changed the destination.
  // Keep that identity available to open explicitly, without delivering the task there.
  attempt.session = session
  if (session.project_id !== attempt.payload.project_id || session.category !== attempt.payload.category) {
    throw new Error(uiText("quick_moved"))
  }
  return session
}

export async function readCreation(attempt: QuickTaskAttempt): Promise<SessionSummary | null> {
  requireBackend(attempt.backend)
  const receipt = await apiClient.getOnce<Receipt>(`session-create-operations/${encodeURIComponent(attempt.key)}`, { cache: "no-store" })
  requireBackend(attempt.backend)
  if (receipt?.status === "failed") throw new CreationRejected(uiText("quick_creation_failed"))
  if (receipt?.status === "succeeded") return confirm(attempt, receipt.session)
  if (receipt?.status === "pending" || receipt?.status === "unknown") return null
  throw uncertainCreation()
}

export async function resolveQuickTask(attempt: QuickTaskAttempt): Promise<SessionSummary> {
  requireBackend(attempt.backend)
  if (attempt.submitted) {
    const session = await readCreation(attempt)
    if (session) return session
    // Never reuse a key after the server's terminal receipt retention window.
    if (attempt.session || Date.now() - attempt.createdAt >= 24 * 60 * 60 * 1000) throw uncertainCreation()
  }
  requireBackend(attempt.backend)
  const first = !attempt.submitted
  attempt.submitted = true
  let response
  try {
    response = await agentClient.createSession(attempt.payload, attempt.key)
  } catch (error) {
    if (first && isApiError(error) && [400, 401, 403, 404, 422].includes(error.status)) {
      throw new CreationRejected(error.message)
    }
    // A lost ACK must never trigger a fresh key or a sessionless chat.
    const session = await readCreation(attempt)
    if (session) return session
    throw uncertainCreation()
  }
  requireBackend(attempt.backend)
  if (!response?.session?.id) {
    const recovered = await readCreation(attempt)
    if (recovered) return recovered
    throw uncertainCreation()
  }
  return confirm(attempt, response.session)
}
