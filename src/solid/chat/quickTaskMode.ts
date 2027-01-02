import { agentClient } from "@services/chat/AgentService"
import { requireBackend, type QuickTaskAttempt } from "@services/chat/quickTaskCreation"
import { beginRootModeOperation, finishRootModeOperation, readRootModeFence } from "@/lib/rootModeTransitionState"
import { uiText } from "@shared/i18n/text"
import { teamProof, verifiedOutcome } from "./model/createRootModeAuthority"

/** The create receipt omits mode authority. Existing Roots reject initial mode fields on /chat. */
export async function confirmQuickMode(attempt: QuickTaskAttempt, ultra: boolean) {
  const id = attempt.session!.id
  const failure = () => new Error(uiText("quick_mode_failed"))
  requireBackend(attempt.backend)
  const { session: root } = await agentClient.getSession(id)
  requireBackend(attempt.backend)
  const birth = root.root_mode_birth_token
  const epoch = root.root_mode_transition_epoch
  if (root.id !== id || root.kind !== "root" || root.project_id !== attempt.payload.project_id ||
    root.category !== attempt.payload.category || !birth || !/^[0-9a-f]{64}$/i.test(birth) ||
    (attempt.birth && birth !== attempt.birth) || !Number.isSafeInteger(epoch) || epoch == null || epoch < 0 ||
    typeof root.root_orchestration_only !== "boolean" ||
    root.thinking_mode !== (root.root_orchestration_only ? "ultra" : "standard")) throw failure()
  const fence = readRootModeFence(id)
  if (fence.kind === "clear" && root.root_orchestration_only === ultra) {
    attempt.birth = birth
    return teamProof(root)
  }
  const recovering = fence.kind === "pending" && fence.operations.length === 1 &&
    attempt.birth === birth && fence.operations[0].operationId === attempt.modeOperation
  const operation = recovering ? fence.operations[0] :
    epoch === 0 && !root.is_running && fence.kind === "clear" ? beginRootModeOperation(id, epoch, birth, ultra) : null
  if (!operation || operation.enabled !== ultra || operation.birthToken !== birth || operation.expectedEpoch !== 0) throw failure()
  attempt.birth = birth
  attempt.modeOperation = operation.operationId
  const recover = () => {
    requireBackend(attempt.backend)
    return agentClient.recoverRootMode(id, operation)
  }
  const response = await (recovering ? recover() : agentClient.selectRootMode(id, operation).catch(recover))
  requireBackend(attempt.backend)
  if (!verifiedOutcome(response, operation) || !finishRootModeOperation(id, operation)
    || response.status !== "committed" || readRootModeFence(id).kind !== "clear") throw failure()
  // A terminal operation receipt alone reports historical mode, not current authority.
  const { session: current } = await agentClient.getSession(id)
  requireBackend(attempt.backend)
  if (current.id !== id || current.kind !== "root" || current.project_id !== attempt.payload.project_id ||
    current.category !== attempt.payload.category || current.root_mode_birth_token !== birth ||
    current.root_mode_transition_epoch !== response.resulting_epoch || current.root_orchestration_only !== ultra ||
    current.thinking_mode !== (ultra ? "ultra" : "standard") || readRootModeFence(id).kind !== "clear") throw failure()
  return teamProof(current)
}
