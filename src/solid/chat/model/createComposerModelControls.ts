import { createEffect, createMemo, createSignal, onSettled, untrack, type Accessor } from "solid-js"
import { appStore } from "@shared/store/appStore/state"
import { imageRoute } from "@/lib/chatImageAdmission"
import { providerStore } from "@shared/store/appStore/slices/providerState"
import { getRuntimeModelIds, resolveAdmittedModelRef, resolveNewChatModelRef } from "@shared/types/providerConfig"
import type { ProviderModelRef } from "@shared/types/providerModelRef"
import { getErrorMessage } from "@services/api/errors"
import { getSessionCompatibilitySnapshot, isSessionExecutionBlocked, subscribeSessionCompatibility } from "@services/chat/sessionExecutionCompatibility"
import { getRootModeFenceState } from "@/lib/rootModeTransitionState"
import { createStoreSelector } from "../../state/createStoreSelector"
import type { createChat } from "../createChat"
import type { createRootModeAuthority } from "./createRootModeAuthority"
import { createThinkingMode } from "./createThinkingMode"

export function createComposerModelControls(input: {
  chat: ReturnType<typeof createChat>
  draftKey: Accessor<string>
  disabled: Accessor<boolean>
  running?: Accessor<boolean>
  independentTeam?: Accessor<boolean>
  root: ReturnType<typeof createRootModeAuthority>
}) {
  const sessionId = () => input.chat.currentSessionId
  const root = input.root
  const runState = createMemo(() => [
    sessionId(), Boolean(input.running?.() || input.chat.currentChat?.isRunning), input.chat.currentChat?.kind,
  ] as const, { equals: (previous, next) => previous[0] === next[0] && previous[1] === next[1] && previous[2] === next[2] })
  createEffect(
    runState,
    ([id, running, kind], previous) => {
      if (id && running && kind === "child") { void root.refresh(id, { shareObservation: true }); return }
      if (!id || running || previous?.[0] !== id || !previous[1]) return
      if (untrack(() => !root.child && !root.unsafe)) void root.refresh(id)
    },
  )
  const providerSnapshot = createStoreSelector(providerStore, (state) => state.providerSnapshot)
  const providerStatus = createStoreSelector(providerStore, (state) => state.providerStatus)
  const selectedModel = createStoreSelector(appStore, (state) => state.selectedModel)
  const draftEffort = createStoreSelector(appStore, (state) => state.inputStates[input.draftKey()]?.reasoningEffort)
  const [compatibilityRevision, setCompatibilityRevision] = createSignal(0)
  onSettled(() => subscribeSessionCompatibility(() => setCompatibilityRevision((value) => value + 1)))
  const ordinarySelection = createMemo(() => {
    const id = sessionId()
    if (!id) return draftEffort() ?? providerSnapshot()?.defaults?.chat?.reasoning_effort ?? "auto"
    compatibilityRevision()
    const current = input.chat.currentChat
    const work = getSessionCompatibilitySnapshot(id).workReasoning
    if (work && work.createdAt === current?.createdAtExact) return work.effort ?? "auto"
    return current?.config?.reasoningEffort ?? current?.config?.model_ref?.reasoning_effort ?? "auto"
  })

  let modelSaveActive = false
  const [modelSavingSession, setModelSavingSession] = createSignal<string | null>(null)
  const modelSaving = () => modelSavingSession() !== null
  const sessionScope = createMemo(() => ({ id: sessionId(), createdAt: input.chat.currentChat?.createdAtExact }), {
    equals: (previous, next) => previous.id === next.id && previous.createdAt === next.createdAt,
  })
  const [modelError, setModelError] = createSignal<{ scope: ReturnType<typeof sessionScope>; details: string } | null>(null)
  createEffect(sessionScope, () => { setModelError(null) })
  const running = () => Boolean(input.running?.() || input.chat.currentChat?.isRunning || root.authority?.isRunning)
  const disabled = () => input.disabled() || modelSaving()
    || running() && !root.liveModelSelection
    || input.chat.executionCompatibility.blocked
  const thinking = createThinkingMode({
    sessionId, draftKey: input.draftKey, ordinarySelection, root, disabled, running,
    defaultChatUltra: () => providerSnapshot()?.features?.chat_ultra_by_default === true,
    independentTeam: input.independentTeam,
    defaultTeam: () => providerSnapshot()?.features?.chat_team_by_default,
    defaultUltraEffort: () => {
      const snapshot = providerSnapshot()
      const ref = resolveNewChatModelRef(snapshot, selectedModel())
      return ref && ref.provider === snapshot?.defaults?.chat?.provider && ref.model === snapshot.defaults.chat.model
        ? snapshot.features?.chat_ultra_effort : undefined
    },
  })
  const busy = () => modelSaving() || modelSaveActive || thinking.busy
  const modelDisabled = () => root.localText || disabled() || thinking.busy || root.unsafe
  const readOnlyPicker = () => root.localText || modelSaving() || (root.isRoot && root.unsafe && !disabled())
  const rootAdmissionBlocked = () => {
    const id = sessionId()
    return thinking.blocked || Boolean(id && getRootModeFenceState(id) !== "clear")
  }
  const legacyModel = () => {
    const model = sessionId() ? input.chat.currentChat?.config?.model?.trim() : undefined
    return model && model !== "unknown" ? model : undefined
  }
  const activeModel = createMemo(() => sessionId()
    ? input.chat.currentChat?.config?.model_ref
    : resolveNewChatModelRef(providerSnapshot(), selectedModel()))
  const modelGroups = createMemo(() => {
    const snapshot = providerSnapshot()
    if (providerStatus() !== "ready" || !snapshot) return []
    const groups = snapshot.instances.filter((instance) => instance.enabled)
      .map((instance) => ({
        provider: instance.id,
        label: instance.label || instance.id,
        models: getRuntimeModelIds(instance, snapshot.defaults),
      }))
      .filter((group) => group.models.length > 0)
    return groups.map((group) =>
      groups.some((other) => other.provider !== group.provider && other.label === group.label)
        ? { ...group, label: `${group.label} (${group.provider})` }
        : group,
    )
  })

  const chooseModel = async (model: ProviderModelRef) => {
    const scope = sessionScope()
    const id = scope.id
    if (modelDisabled() || modelSaveActive || isSessionExecutionBlocked(id)) return
    const reference = activeModel()
    if (reference?.provider === model.provider && reference.model === model.model) return
    const { providerSnapshot, providerStatus } = providerStore.getState()
    const admitted = providerStatus === "ready" && resolveAdmittedModelRef(providerSnapshot, model)
    if (!admitted) return
    if (!id) {
      appStore.getState().setSelectedModel(admitted)
      return
    }
    if (getRootModeFenceState(id) !== "clear") return
    modelSaveActive = true
    setModelSavingSession(id)
    setModelError(null)
    try {
      await appStore.getState().changeSessionModel(id, admitted, root.liveModelSelection)
      if (sessionScope() === scope && root.authority?.teamProof && root.authority.enabled) await root.refresh(id)
    } catch (error) {
      if (sessionScope() === scope) setModelError({ scope, details: getErrorMessage(error) })
    } finally {
      modelSaveActive = false
      setModelSavingSession(null)
    }
  }

  return {
    root,
    thinking,
    get imageRoute() { return imageRoute(providerStatus() === "ready" ? providerSnapshot() : null, activeModel()) },
    get modelGroups() { return modelGroups() },
    get model() { return activeModel()?.model || legacyModel() || "" },
    get modelProvider() { return activeModel()?.provider },
    get modelDisabled() { return modelDisabled() },
    get readOnlyPicker() { return readOnlyPicker() },
    get busy() { return busy() },
    get pendingSessionId() { return thinking.busy ? sessionId() : modelSavingSession() },
    get rootAdmissionBlocked() { return rootAdmissionBlocked() },
    get requestValue() { return thinking.requestValue },
    get thinkingMode() { return thinking.thinkingMode },
    get modelError() {
      const error = modelError()
      return error?.scope === sessionScope() ? error.details : null
    },
    dismissModelError: () => setModelError(null),
    chooseModel,
  }
}
