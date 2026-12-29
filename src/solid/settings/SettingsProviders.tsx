import type { CredentialChange } from "@/lib/maskedSettingsValue"
import { createEffect, createMemo, createSignal, createUniqueId, For, lazy, Loading, onSettled, Show, useContext } from "solid-js"
import { Gauge, Layers, Pencil, Plus, RefreshCw, Trash2 } from "@lucide/solid"
import { observeSettings } from "@services/config/settingsChanges"
import { serviceFactory } from "@services/common/ServiceFactory"
import { getBackendStorageScope, getErrorMessage } from "@services/api"
import { appStore } from "@shared/store/appStore/state"
import {
  ProviderModelDiscoveryError, providerStore, UnconfirmedProviderCreate,
  type CreateProviderInstanceResult, type ProviderCreateAttempt,
} from "@shared/store/appStore/slices/providerState"
import {
  getRuntimeModelIds, PROVIDER_LABELS, type CreateProviderInstanceRequest, type ProviderInstance,
} from "@shared/types/providerConfig"
import { restoreCommandFocus } from "@/lib/commandFocusReturn"
import { cn } from "@/lib/utils"
import { createUiText } from "../shell/uiText"
import { createStoreSelector } from "../state/createStoreSelector"
import { Badge } from "../ui/badge"
import { Button } from "../ui/button"
import { ConfirmActionDialog } from "../ui/confirm-action-dialog"
import { ResponsiveDialog, ResponsiveDialogContent, ResponsiveDialogDescription, ResponsiveDialogTitle } from "../ui/responsive-dialog"
import { Switch } from "../ui/switch"
import { useBambooCapabilities } from "../bootstrap/Root"
import { MagpieSetup } from "./MagpieSetup"
import { DefaultsEditor } from "./DefaultsEditor"
import { ProviderMark } from "./ProviderArt"
import { ProviderChatChoice } from "./ProviderChatChoice"
import { ProviderLibrary, ProviderSteps, type ProviderStep } from "./ProviderLibrary"
import { useModelVerification } from "../shell/modelVerification"
import { SettingsLeaveContext } from "../shell/settingsLeave"
import { confirmsModel, draftFromDefaults, isActiveChat, probeProviderModel, saveDefaults, withChat, type DefaultsDraft } from "./providerDefaults"
import { InstanceEditor, type InstanceSaveIntent } from "./InstanceEditor"
import { openAiProtocol, openAiProtocolCapability, protocolLabel, type InstanceSavePayload } from "./instanceDraft"
import type { ModelDiscoveryNotice } from "./RuntimeModelsEditor"
import {
  deferProviderCreateAttempt, newProviderCreateOperationId, readProviderCreateRequest, rememberProviderCreateAttempt,
  restoreProviderCreateAttempt, resumeDeferredProviderCreateAttempt,
} from "./providerCreateAttempt"
import type { ModelTarget } from "./model-limits/ModelReference"
import "./providers.css"

const SettingsModelLimits = lazy(() => import("./model-limits/SettingsModelLimits"), { export: "SettingsModelLimits" })

type ProviderSwitchFeedback = {
  id: string
  status: "saving" | "saved" | "failed" | "blocked"
  message: string
  retainedRows?: readonly ProviderInstance[]
}

const providerName = (instance: ProviderInstance) => instance.label.trim().replace(/\s+/g, " ") || instance.type

const discoveryFailureKeys = {
  authentication: "provider_discovery_authentication",
  endpoint: "provider_discovery_endpoint",
  network: "provider_discovery_network",
  unknown: "provider_discovery_unknown",
} as const

export function SettingsProviders(props: { onModelReady?: () => void; onOpenLimits?: () => void }) {
  const text = createUiText()
  const capabilities = useBambooCapabilities()
  const state = createStoreSelector(providerStore, (value) => value)
  const snapshot = createMemo(() => state().providerSnapshot ?? state().providerRepairSnapshot)
  const canManage = () => state().providerStatus === "ready" || state().providerStatus === "degraded"
  const supportsCreateOperations = () => snapshot()?.provider_create_operation_v1 === true
  const scope = getBackendStorageScope()
  const pendingCreate = () => {
    const attempt = state().pendingProviderCreate
    return attempt?.scope === scope ? attempt : null
  }
  const [editing, setEditing] = createSignal<string | null>(null)
  const [supportsFirstRun, setSupportsFirstRun] = createSignal(false)
  const [adding, setAdding] = createSignal(false)
  const leave = useContext(SettingsLeaveContext)
  const [step, setStep] = createSignal<ProviderStep>("library")
  const [preset, setPreset] = createSignal("custom")
  const [source, setSource] = createSignal<"upstream" | "manual">("upstream")
  const [created, setCreated] = createSignal(false)
  const [chat, setChat] = createSignal("")
  const [details, setDetails] = createSignal<ModelTarget>()
  const [limitDirty, setLimitDirty] = createSignal(false)
  const [limitSaving, setLimitSaving] = createSignal(false)
  const [discardLimits, setDiscardLimits] = createSignal(false)
  const closeLimits = () => {
    setDiscardLimits(false)
    setDetails(undefined)
    setLimitDirty(false)
  }
  const [partial, setPartial] = createSignal<string>()
  const [updating, setUpdating] = createSignal(false)
  const [invalidFile, setInvalidFile] = createSignal(false)
  const [listError, setListError] = createSignal<string | null>(null)
  const [deleting, setDeleting] = createSignal<ProviderInstance | null>(null)
  const [deleteBusy, setDeleteBusy] = createSignal(false)
  const [deleteError, setDeleteError] = createSignal<string | null>(null)
  const [fetchingId, setFetchingId] = createSignal<string | null>(null)
  const [fetchNotice, setFetchNotice] = createSignal<(ModelDiscoveryNotice & { id: string }) | null>(null)
  const [createNotice, setCreateNotice] = createSignal<string | null>(null)
  const [pendingCreatedId, setPendingCreatedId] = createSignal<string | null>(null)
  const [savedDisabledId, setSavedDisabledId] = createSignal<string | null>(null)
  const [recoveryError, setRecoveryError] = createSignal(false)
  const [removedCreate, setRemovedCreate] = createSignal(false)
  const [resumingCreate, setResumingCreate] = createSignal(false)
  const [createRecoveryReady, setCreateRecoveryReady] = createSignal(false)
  const [switchFeedback, setSwitchFeedback] = createSignal<ProviderSwitchFeedback | null>(null)
  const retainedRows = () => switchFeedback()?.retainedRows
  const switchSaving = () => switchFeedback()?.status === "saving"
  const providerActionsLocked = () => !canManage() || switchSaving()
  const showProviderList = () => canManage() || retainedRows() !== undefined
  // The server can return the same instances in a different order on each read.
  const instances = createMemo(() =>
    [...(snapshot()?.instances ?? retainedRows() ?? [])].sort((a, b) => {
      const preferred = snapshot()?.defaults?.chat?.provider
      return Number(b.id === preferred) - Number(a.id === preferred) || a.id.localeCompare(b.id)
    }),
  )
  const idsByProviderName = createMemo(() => {
    const idsByName = new Map<string, string[]>()
    for (const instance of instances()) {
      const name = providerName(instance)
      const ids = idsByName.get(name)
      if (ids) ids.push(instance.id)
      else idsByName.set(name, [instance.id])
    }
    return idsByName
  })
  let requestedCatalog = false
  let addProviderButton: HTMLButtonElement | undefined
  let resumeCreateButton: HTMLButtonElement | undefined
  let providerList: HTMLUListElement | undefined

  let page!: HTMLDivElement
  const inFlow = () => adding() || editing() !== null
  const verification = useModelVerification()
  const firstSetup = () => verification.pending() || (supportsFirstRun() && !snapshot()?.defaults?.chat)
  const readDefaults = () => draftFromDefaults(snapshot()?.defaults, snapshot()?.features?.chat_ultra_by_default === true)
  let baseline: DefaultsDraft | undefined
  const resetFlow = () => {
    setChat("")
    setPartial(undefined)
    setSource("upstream")
    setFetchNotice(null)
    setCreated(false)
    setStep("library")
    baseline = undefined
  }
  const startAdd = () => {
    resetFlow()
    setAdding(true)
  }
  const loadInstances = () => providerStore.getState().loadProviderInstances()
  createEffect(() => inFlow() ? step() : null, (stage) => {
    if (!stage) return
    const scroll = page.closest(".settings-scroll")
    if (scroll) scroll.scrollTop = 0
    if (stage === "library") page.querySelector<HTMLElement>(".provider-steps h3")?.focus({ preventScroll: true })
  })
  const resumeDeferredCreate = () => {
    if (!supportsCreateOperations() || getBackendStorageScope() !== scope) return false
    const deferred = resumeDeferredProviderCreateAttempt()
    if (!deferred) return false
    void checkCreate(deferred)
    return true
  }
  onSettled(() => {
    const status = providerStore.getState().providerStatus
    const pending = restoreProviderCreateAttempt()
    if (pending?.operationId && pending.phase === "unconfirmed") void checkCreate(pending)
    else if (status !== "loading") void loadInstances().catch(() => undefined)
    setCreateRecoveryReady(true)
    let active = true
    void serviceFactory.getSetupStatus().then((setup) => {
      if (active) setSupportsFirstRun(setup.model_setup_in_app === true)
    }).catch(() => undefined)
    const stop = observeSettings(({ section, type }) => {
      if (section === "providers") setInvalidFile(type === "config.invalid")
    })
    return () => { active = false; stop() }
  })
  createEffect(
    () => createRecoveryReady() && supportsCreateOperations() && !pendingCreate() && !adding(),
    (ready) => { if (ready) resumeDeferredCreate() },
  )
  createEffect(
    () => canManage() && state().catalog === null,
    (needed) => {
      if (!needed || requestedCatalog) return
      requestedCatalog = true
      void providerStore.getState().loadCatalog()
    },
  )
  createEffect(
    () => snapshot() !== null && switchFeedback()?.status === "failed" && retainedRows() !== undefined,
    (recovered) => { if (recovered) setSwitchFeedback(null) },
  )

  const disabledGuidance = (id: string) => {
    const current = snapshot()
    if (id === current?.defaults?.chat.provider) {
      return text("switch_the_chat_model_preference_to_another_enabled_pro_9448959e")
    }
    if (id === current?.default_provider_instance_id) {
      return text("confirm_and_save_the_chat_provider_in_default_model_pre_0f535ee4")
    }
    return null
  }

  const discover = async ({ id, enabled }: ProviderInstance, created = false) => {
    if (!enabled || fetchingId()) return
    setFetchingId(id)
    setFetchNotice({
      id,
      text: text(created ? "provider_picker_creating" : "provider_picker_fetching"),
      tone: "loading",
    })
    try {
      await providerStore.getState().fetchCatalogModels(id)
      const count = providerStore.getState().discoveredModelsByProvider[id]?.length ?? 0
      setFetchNotice({
        id,
        text: count > 0
          ? text(created ? "provider_picker_created" : "provider_picker_discovered", { count })
          : text(created ? "provider_picker_empty_saved"
            : "provider_picker_empty_upstream"),
        tone: count > 0 ? "success" : "warning",
      })
    } catch (failure) {
      const reason = failure instanceof ProviderModelDiscoveryError ? failure.reason : "unknown"
      const guidance = text(discoveryFailureKeys[reason])
      setFetchNotice({
        id,
        text: created ? text("provider_discovery_instance_saved", { guidance }) : guidance,
        tone: created ? "warning" : "error",
      })
    } finally {
      setFetchingId(null)
    }
  }

  const editSavedInstance = (id: string | null, stage: "connection" | "models" = "connection") => {
    resetFlow()
    setStep(stage)
    baseline = id ? readDefaults() : undefined
    setEditing(id)
    setSavedDisabledId(null)
  }

  const restoreEditFocus = (id: string) => {
    // The provider refresh can remount the list before the editor closes.
    queueMicrotask(() => {
      const buttons = providerList?.querySelectorAll<HTMLButtonElement>("button[data-provider-edit]")
      const target = buttons && [...buttons].find((button) => button.dataset.providerEdit === id)
      restoreCommandFocus(target ?? null)
    })
  }

  const presentCreatedInstance = async (instance: ProviderInstance) => {
    setPendingCreatedId(null)
    setCreateNotice(null)
    setSavedDisabledId(instance.enabled ? null : instance.id)
    baseline = readDefaults()
    setCreated(true)
    setStep(instance.enabled ? "models" : "connection")
    setEditing(instance.id)
    if (instance.enabled && source() !== "manual") await discover(instance, true)
  }

  const finishCreate = async (result: CreateProviderInstanceResult) => {
    setAdding(false)
    if (!result.responseValid || !result.instance) {
      setPendingCreatedId(null)
      setCreateNotice(text(result.authorityRefreshed
        ? "the_instance_was_saved_and_the_list_reloaded_but_the_cr_6fe3f38e"
        : "the_instance_was_saved_but_neither_the_creation_respons_a47ff1ce"))
      return
    }

    const created = result.instance
    if (result.instanceConfirmed) {
      await presentCreatedInstance(created)
      return
    }
    setPendingCreatedId(created.id)
    setCreateNotice(text(result.authorityRefreshed
      ? "was_saved_but_the_reloaded_list_has_not_confirmed_it_mo_ff5cbaca"
      : "was_saved_but_the_instance_list_could_not_be_reloaded_m_673d8238", { v0: created.label }))
  }

  const checkCreate = async (attempt: ProviderCreateAttempt) => {
    if (attempt.scope !== getBackendStorageScope() || attempt.phase !== "unconfirmed"
      || providerStore.getState().pendingProviderCreate !== attempt) return
    const checking: ProviderCreateAttempt = { ...attempt, phase: "checking", verification: "unchecked" }
    const stillChecking = () => getBackendStorageScope() === checking.scope
      && providerStore.getState().pendingProviderCreate === checking
    rememberProviderCreateAttempt(checking)
    setRecoveryError(false)
    try {
      const refreshed = checking.operationId ? await loadInstances().catch(() => undefined) : await loadInstances()
      if (!stillChecking()) return
      if (!checking.operationId || (refreshed && refreshed.provider_create_operation_v1 !== true)) {
        rememberProviderCreateAttempt({ ...checking, phase: "unconfirmed", verification: "list-loaded" })
        return
      }

      const receipt = await providerStore.getState().getProviderCreateOperation(checking.operationId)
      if (!stillChecking()) return
      if (!receipt) {
        rememberProviderCreateAttempt({ ...checking, phase: "unconfirmed", verification: "no-receipt" })
        return
      }

      if (!receipt.present) {
        rememberProviderCreateAttempt(null)
        setAdding(false)
        setRemovedCreate(true)
        return
      }

      const saved = await loadInstances()
      if (!stillChecking()) return
      const instance = saved.instances.find((provider) => provider.id === receipt.instanceId)
      if (!instance) throw new Error("Saved provider is absent from the refreshed list")
      rememberProviderCreateAttempt(null)
      await finishCreate({ instance, responseValid: true, authorityRefreshed: true, instanceConfirmed: true })
    } catch {
      if (!stillChecking()) return
      setRecoveryError(true)
      rememberProviderCreateAttempt({ ...checking, phase: "unconfirmed" })
    }
  }

  const submitCreate = async (
    attempt: ProviderCreateAttempt,
    request: CreateProviderInstanceRequest,
    firstSubmission: boolean,
  ) => {
    const sending: ProviderCreateAttempt = { ...attempt, hasRequest: true, phase: "saving", verification: "unchecked" }
    rememberProviderCreateAttempt(sending, request)
    setRecoveryError(false)
    setResumingCreate(false)
    setRemovedCreate(false)

    let result: CreateProviderInstanceResult | undefined
    let canRetryOriginal = true
    try {
      result = await providerStore.getState().createProviderInstance(request)
    } catch (error) {
      if (!(error instanceof UnconfirmedProviderCreate)) {
        if (firstSubmission) {
          rememberProviderCreateAttempt(null)
          throw error
        }
        // A refused replay allows re-entering the request with the same ID.
        // Only Bamboo can decide whether a changed payload conflicts.
        canRetryOriginal = false
      }
    }

    if (result && (!attempt.operationId || result.instanceConfirmed)) {
      rememberProviderCreateAttempt(null)
      await finishCreate(result)
      return
    }

    const unconfirmed: ProviderCreateAttempt = { ...sending, hasRequest: canRetryOriginal, phase: "unconfirmed" }
    rememberProviderCreateAttempt(unconfirmed)
    if (unconfirmed.operationId) await checkCreate(unconfirmed)
  }

  // Only legacy servers accept inline keys. Never send both encodings.
  const writeConfig = (config: Record<string, unknown>) => {
    if (snapshot()?.provider_credential_actions_v1 || !("credential_change" in config)) return config
    const { credential_change, ...fields } = config
    const change = credential_change as CredentialChange
    if (change.action === "keep") return fields
    return { ...fields, api_key: change.action === "replace" ? change.value : null }
  }
  const createInstance = async (value: InstanceSavePayload, intent?: InstanceSaveIntent) => {
    setSource(intent === "manual" ? "manual" : "upstream")
    if (value.type === "bodhi" || getBackendStorageScope() !== scope) return
    const request: CreateProviderInstanceRequest = {
      type: value.type, label: value.label, enabled: value.enabled, config: writeConfig(value.config),
    }
    const current = restoreProviderCreateAttempt()
    if (current) {
      if (current.scope !== scope || !resumingCreate() || !current.operationId
        || current.phase !== "unconfirmed" || current.verification !== "no-receipt" || !supportsCreateOperations()) return
      await submitCreate(current, { ...request, operation_id: current.operationId }, false)
      return
    }
    if (resumeDeferredCreate()) {
      setAdding(false)
      setResumingCreate(false)
      return
    }
    const operationId = supportsCreateOperations() ? newProviderCreateOperationId() : null
    if (operationId) request.operation_id = operationId
    await submitCreate({ scope, operationId, hasRequest: true, phase: "saving", verification: "unchecked" }, request, true)
  }

  const retryCreate = (attempt: ProviderCreateAttempt) => {
    if (attempt !== providerStore.getState().pendingProviderCreate || !attempt.operationId || attempt.verification !== "no-receipt"
      || attempt.phase !== "unconfirmed" || !supportsCreateOperations()) return
    const request = readProviderCreateRequest(attempt)
    if (request) {
      void submitCreate(attempt, request, false)
      return
    }
    setResumingCreate(true)
    setStep("connection")
    setAdding(true)
  }

  const cancelCreate = () => {
    const resuming = resumingCreate()
    setResumingCreate(false)
    setAdding(false)
    queueMicrotask(() => restoreCommandFocus((resuming ? resumeCreateButton : addProviderButton) ?? null))
  }

  const canContinueAfterReview = (attempt: ProviderCreateAttempt) =>
    attempt.verification === "list-loaded" && canManage() && (!attempt.operationId || !supportsCreateOperations())

  const finishProviderListReview = (attempt: ProviderCreateAttempt) => {
    if (attempt !== providerStore.getState().pendingProviderCreate
      || attempt.phase !== "unconfirmed" || !canContinueAfterReview(attempt)) return
    if (attempt.operationId) {
      if (!deferProviderCreateAttempt(attempt)) return
      setAdding(false)
      setResumingCreate(false)
    } else {
      rememberProviderCreateAttempt(null)
    }
    setRecoveryError(false)
  }

  const pendingCreateStatus = (attempt: ProviderCreateAttempt) => {
    if (attempt.phase === "saving") return "saving_ff509c9b"
    if (attempt.phase === "checking") return "provider_create_checking"
    if (!attempt.operationId) return "provider_create_legacy"
    if (canContinueAfterReview(attempt)) return "provider_create_rollback"
    if (resumingCreate()) return "provider_create_resume_hint"
    return attempt.verification === "no-receipt" ? "provider_create_absent" : "provider_create_unconfirmed"
  }

  const retryLoad = async () => {
    setListError(null)
    try {
      const refreshed = await loadInstances()
      const id = pendingCreatedId()
      const confirmed = refreshed.instances.find((instance) => instance.id === id)
      if (confirmed) {
        await presentCreatedInstance(confirmed)
      } else if (id) {
        setCreateNotice(text("instance_saved_but_the_reloaded_list_has_not_confirmed__1d5018ee"))
      } else if (createNotice()) {
        setCreateNotice(text("the_list_was_reloaded_but_the_creation_response_has_no__08755e58"))
      }
    } catch {
      setListError(text(createNotice() ? "instance_saved_but_the_provider_list_still_cannot_be_re_6fdc1782"
        : "provider_settings_are_currently_unavailable_b04506b2"))
    }
  }
  const back = (home = false) => {
    const action = () => {
      if (adding()) {
        if (!home && step() === "connection" && !resumingCreate()) setStep("library")
        else cancelCreate()
      } else if (editing()) {
        const id = editing()!
        editSavedInstance(null)
        restoreEditFocus(id)
      }
    }
    if (!updating() && !leave?.defer(action)) action()
  }

  const updateInstance = async (id: string, value: InstanceSavePayload, intent?: InstanceSaveIntent, preferred?: string) => {
    const blocked = value.enabled ? null : disabledGuidance(id)
    if (blocked) throw new Error(blocked)
    if (!value.edit || getBackendStorageScope() !== scope) throw new Error(text("provider_save_rejected"))
    const selected = intent === "models" && preferred && value.enabled ? preferred : ""
    if (selected && !(value.config.runtime_models as string[]).includes(selected)) throw new Error(text("provider_pref_choose"))
    const next = selected ? { provider: id, model: selected, reasoningEffort: "" as const } : undefined
    const attempt = next && firstSetup() ? { ...verification.begin(), observed: snapshot() } : undefined
    let convergedChat = false
    const stale = () => getBackendStorageScope() !== scope || (attempt && !attempt.isCurrent())
    const before = baseline ?? readDefaults()
    setPartial(undefined)
    setUpdating(true)
    try {
      const { config, ...edits } = value.edit
      if (edits.label !== undefined || edits.enabled !== undefined || Object.keys(config ?? {}).length) {
        await providerStore.getState().updateProviderInstance(id, { ...edits, config: writeConfig(config ?? {}) })
      }
      if (stale() || editing() !== id) return
      setFetchNotice(null)
      if (intent === "discover" && value.enabled) {
        setSource("upstream")
        setStep("models")
        const target = snapshot()?.instances.find((item) => item.id === id)
        if (target) await discover(target)
        return
      }
      if (next) {
        try {
          if (attempt) await probeProviderModel(next, text)
          if (stale() || editing() !== id) return
          const result = await saveDefaults(withChat(before, next), before, text, false, attempt)
          if (!result || stale()) return
          convergedChat = result.convergedChat
          if (!confirmsModel(result.confirmed.roles.chat, next)) {
            throw new Error(text(attempt ? "model_probe_unconfirmed" : "settings_field_conflict"))
          }
        } catch (error) {
          // Model admission already committed. Never replay its old base during a probe retry.
          setPartial(text("provider_flow_partial"))
          throw error
        }
      }
      if (stale() || editing() !== id) return
      editSavedInstance(null)
      restoreEditFocus(id)
      await providerStore.getState().loadCatalog()
      if (stale()) return
      await appStore.getState().fetchModels()
      if (next && attempt) {
        if (!isActiveChat(next, convergedChat) || !attempt.confirm()) {
          setListError(text("model_probe_unconfirmed"))
          return
        }
        props.onModelReady?.()
      }
    } finally {
      setUpdating(false)
    }
  }
  const toggleEnabled = async (id: string, enabled: boolean) => {
    const current = snapshot()
    const instance = current?.instances.find((item) => item.id === id)
    if (!current || !instance || providerActionsLocked() || enabled === instance.enabled) return
    setListError(null)
    const blocked = enabled ? null : disabledGuidance(id)
    if (blocked) {
      setSwitchFeedback({ id, status: "blocked", message: blocked })
      return
    }
    // Keep the rows mounted while the store reloads its authoritative snapshot.
    setSwitchFeedback({ id, status: "saving", message: text("saving_ff509c9b"), retainedRows: current.instances })
    const refreshed = await providerStore.getState().updateProviderInstance(id, { enabled, base: { type: instance.type, enabled: instance.enabled } }).catch(() => null)
    const authoritative = snapshot()
    const confirmed = refreshed?.instances.find((item) => item.id === id)?.enabled === enabled
      && authoritative?.instances.find((item) => item.id === id)?.enabled === enabled
    setSwitchFeedback(confirmed
      ? { id, status: "saved", message: text("provider_switch_saved") }
      : {
        id, status: "failed", message: text("provider_switch_failed"),
        retainedRows: authoritative ? undefined : current.instances,
      })
  }
  const confirmDelete = async () => {
    const instance = deleting()
    if (!instance || deleteBusy()) return
    setDeleteBusy(true)
    setDeleteError(null)
    try {
      await providerStore.getState().deleteProviderInstance(instance.id)
      setDeleting(null)
    } catch (error) {
      setDeleteError(getErrorMessage(error))
    } finally {
      setDeleteBusy(false)
    }
  }

  const optionsForInstance = (id: string) => state().discoveredModelsByProvider[id] ??
    state().catalog?.models.filter((model) => model.reference.provider === id) ?? []
  const failure = () => state().providerStatus === "unavailable" || state().providerStatus === "incompatible"

  return (
    <div ref={(node) => { page = node }} class="provider-page" data-flow={inFlow() ? step() : undefined}>
      <Show when={inFlow()}>
        <ProviderSteps step={step()} editing={!!editing() && !created()} locked={updating() || pendingCreate()?.phase === "saving"}
          onBack={() => back(true)} />
      </Show>
      <div hidden={inFlow()} class="provider-primary">
        <DefaultsEditor verifyFirstModel={supportsFirstRun()} onModelReady={props.onModelReady} />
      </div>

      <Show when={!switchSaving() && (state().providerStatus === "idle" || state().providerStatus === "loading")}>
        <p role="status" class="text-xs text-muted-foreground">{text("loading_provider_settings_46da40c3")}</p>
      </Show>
      <Show when={failure()}>
        <div role="alert" class="flex items-center justify-between gap-2 rounded-lg border border-destructive/40 p-3 text-xs text-destructive">
          <span>{text(state().providerStatus === "incompatible"
            ? "this_bamboo_provider_configuration_format_is_incompatib_8eefe79f"
            : "provider_settings_are_currently_unavailable_b04506b2")}{state().providerError ? ` ${state().providerError}` : ""}</span>
          <Show when={!createNotice()}><Button size="sm" variant="secondary" onClick={() => void retryLoad()}>{text("reload_7bdd5ce1")}</Button></Show>
        </div>
      </Show>
      <Show when={state().providerStatus === "degraded"}>
        <div role="alert" class="rounded-lg border border-amber-500/50 bg-amber-500/5 p-3 text-xs text-amber-700 dark:text-amber-300">
          {text("provider_or_model_preferences_contain_broken_references_a5de7472")}{state().providerRepairIssues.length}
          {" "}{text("valid_instances_can_still_be_managed_but_chat_and_runti_301d8be4")}
        </div>
      </Show>
      <Show when={createNotice()}>
        <div role="status" class="flex items-start justify-between gap-3 rounded-lg border border-amber-500/50 bg-amber-500/5 p-3 text-xs text-amber-700 dark:text-amber-300">
          <span>{createNotice()}</span>
          <Button size="sm" variant="secondary" onClick={() => void retryLoad()}>{text("reload_7bdd5ce1")}</Button>
        </div>
      </Show>
      <Show when={invalidFile()}><p role="alert" class="text-xs text-destructive">providers.json · {text("settings_invalid_file")}</p></Show>
      <Show when={listError()}><p role="alert" class="text-xs text-destructive">{listError()}</p></Show>
      <Show when={removedCreate()}>
        <p role="status" class="text-xs text-muted-foreground">{text("provider_create_removed")}</p>
      </Show>
      <Show when={pendingCreate() && (pendingCreate()?.phase !== "saving" || !adding()) ? pendingCreate() : null}>{(attempt) => (
        <div class="space-y-2 py-3">
          <p role="status" class="text-xs text-muted-foreground">
            {text(pendingCreateStatus(attempt()))}
          </p>
          <Show when={recoveryError()}>
            <p role="alert" class="text-xs text-destructive">{text("provider_create_check_failed")}</p>
          </Show>
          <Show when={attempt().phase === "unconfirmed" && !resumingCreate()}>
            <div class="flex flex-wrap gap-2">
              <Button type="button" size="sm" variant="secondary" onClick={() => void checkCreate(attempt())}>
                {text(attempt().operationId && !canContinueAfterReview(attempt()) ? "provider_create_check" : "reload_7bdd5ce1")}
              </Button>
              <Show when={attempt().operationId && attempt().verification === "no-receipt" && supportsCreateOperations()}>
                <Button ref={(element) => { resumeCreateButton = element }} type="button" size="sm"
                  onClick={() => retryCreate(attempt())}>
                  {text(attempt().hasRequest ? "provider_create_retry_original" : "provider_create_resume")}
                </Button>
              </Show>
              <Show when={canContinueAfterReview(attempt())}>
                <Button type="button" size="sm" onClick={() => finishProviderListReview(attempt())}>
                  {text("provider_create_legacy_done")}
                </Button>
              </Show>
            </div>
          </Show>
        </div>
      )}</Show>
      <Show when={adding() && (showProviderList() || !!pendingCreate())}>
        <Show when={step() === "library"} fallback={
          <InstanceEditor instance={null} preset={preset()} step="connection"
            locked={providerActionsLocked() || (!!pendingCreate() && !resumingCreate())}
            submitLabel={resumingCreate() ? text("provider_create_retry_original") : undefined}
            onCancel={() => back()} onSave={createInstance} />
        }>
          <ProviderLibrary locked={providerActionsLocked()} onChoose={(key) => { setPreset(key); setStep("connection") }} />
        </Show>
      </Show>
      <Show when={!inFlow() && showProviderList()}>
        <div class="provider-tools">
          <h3 class="settings-subheading">{text("provider_flow_connections")}
            <span class="ms-2 text-sm font-normal text-muted-foreground">{text("provider_flow_enabled", { n: instances().filter(item => item.enabled).length })}</span>
          </h3>
          <Show when={props.onOpenLimits}>
            <Button size="sm" variant="outline" onClick={() => props.onOpenLimits?.()}><Gauge class="size-4" />{text("provider_flow_catalog")}</Button>
          </Show>
          <Show when={!createNotice() && !pendingCreate()}>
            <Button ref={(element) => { addProviderButton = element }} size="sm" class="provider-add"
              disabled={providerActionsLocked()} onClick={startAdd}>
              <Plus class="size-4" />{text("add_0006d696")}
            </Button>
          </Show>
        </div>
      </Show>

      <Show when={showProviderList() && (!adding() || !!pendingCreate())}>
        <ul ref={(element) => { providerList = element }} class="provider-cards">
          <For each={instances()} keyed={(instance) => instance.id}>{(instance) => {
            const id = () => instance().id
            const name = () => providerName(instance())
            const providerType = () => PROVIDER_LABELS[instance().type] ?? instance().type
            const duplicateContext = createMemo(() => {
              const ids = idsByProviderName().get(name())
              if (!ids || ids.length === 1) return null
              return text("provider_switch_duplicate_context", {
                providerType: providerType(), index: ids.indexOf(id()) + 1, count: ids.length,
              })
            })
            const protocol = () => {
              if (instance().type === "anthropic") return "Messages"
              if (instance().type === "gemini") return "GenerateContent"
              if (instance().type !== "openai") return
              const mode = openAiProtocol(instance().config.openai_wire_protocol)
              if (mode && capabilities.includes(openAiProtocolCapability)) return protocolLabel(mode, text)
              if (mode !== "legacy") return text("provider_protocol_unknown")
            }
            const switchName = () => {
              const context = duplicateContext()
              return text("enable_57077dfa", { v0: context ? `${name()} (${context})` : name() })
            }
            const feedback = () => {
              const current = switchFeedback()
              return current?.id === id() ? current : null
            }
            const status = () => feedback()?.status === "failed" ? null : feedback()
            const switchError = () => feedback()?.status === "failed" ? feedback()?.message : undefined
            const statusId = createUniqueId()
            const errorId = `${statusId}-error`
            return (
              <li class="provider-connection" hidden={!!editing() && editing() !== id()}>
                <Show when={editing() === id()} fallback={
                  <div class="connection-row">
                    <span class="provider-logo"><ProviderMark type={instance().type} url={instance().config.base_url} /></span>
                    <div class="min-w-0 flex-1">
                      <div class="flex items-center gap-1.5">
                        <span class="truncate text-[.9375rem] font-semibold" title={name()}>{name()}</span>
                        <Show when={snapshot()?.defaults?.chat?.provider === id()}>
                          <span class="provider-chat-tag">{text("provider_flow_active")}</span>
                        </Show>
                        <Show when={!instance().enabled}>
                          <Badge variant="secondary" class="shrink-0 px-1.5 text-[10px]">{text("disabled_a8c3698b")}</Badge>
                        </Show>
                      </div>
                      <div class="text-xs text-muted-foreground">
                        {duplicateContext() ?? protocol() ?? providerType()}
                        <Show when={duplicateContext() && protocol()}>{(label) => <span> · {label()}</span>}</Show>
                      </div>
                    </div>
                    <Switch checked={instance().enabled} readOnly={providerActionsLocked() || adding()}
                      class={cn("shrink-0", providerActionsLocked() && "opacity-50")}
                      aria-label={switchName()}
                      aria-describedby={switchError() ? errorId : status() ? statusId : undefined}
                      onCheckedChange={(enabled) => void toggleEnabled(id(), enabled)} />
                    <div class="provider-card-tools">
                    <button type="button" disabled={providerActionsLocked() || adding()} data-provider-models={id()}
                      onClick={() => editSavedInstance(id(), "models")}>
                      <Layers class="size-4" />
                      {text("provider_flow_count", { n: getRuntimeModelIds(instance(), snapshot()?.defaults).length })}
                    </button>
                    <button type="button" disabled={providerActionsLocked() || adding() || !instance().enabled || fetchingId() !== null}
                      aria-label={text("discover_models_22572a98")} title={text("discover_models_22572a98")}
                      class="shrink-0 rounded p-1 text-muted-foreground hover:text-foreground disabled:opacity-50"
                      onClick={() => { editSavedInstance(id(), "models"); void discover(instance()) }}>
                      <RefreshCw class={cn("size-3.5", fetchingId() === id() && "animate-spin")} />
                    </button>
                    <button type="button" data-provider-edit={id()}
                      aria-label={text("edit_05183656")} title={text("edit_05183656")} disabled={providerActionsLocked() || adding()}
                      class="shrink-0 rounded p-1 text-muted-foreground hover:text-foreground disabled:opacity-50"
                      onClick={() => {
                        editSavedInstance(id())
                        if (createNotice() && !pendingCreatedId()) setCreateNotice(null)
                      }}><Pencil class="size-3.5" /></button>
                    <button type="button" aria-label={text("delete_2f9daa82")} title={text("delete_2f9daa82")} disabled={providerActionsLocked() || adding()}
                      class="shrink-0 rounded p-1 text-muted-foreground hover:text-destructive disabled:opacity-50"
                      onClick={() => { setDeleteError(null); setDeleting(instance()) }}><Trash2 class="size-3.5" /></button>
                    </div>
                  </div>
                }>
                  <Show when={savedDisabledId() === id() && !instance().enabled}>
                    <p role="status" class="mb-2 text-xs text-muted-foreground">{text("provider_create_saved_disabled")}</p>
                  </Show>
                  <Show when={partial()}><p role="status" class="mb-3 text-sm text-muted-foreground">{partial()}</p></Show>
                  <InstanceEditor
                    instance={instance()}
                    step={step() === "models" ? "models" : "connection"}
                    initialSource={source()}
                    onStepChange={setStep}
                    chatModel={chat()}
                    modelsCommitted={!!partial()}
                    chatSlot={(models) => <Show when={instance().enabled}>
                      <ProviderChatChoice first={firstSetup()} current={snapshot()?.defaults?.chat?.model} models={models}
                        selected={chat()} onChange={setChat} />
                    </Show>}
                    infoSlot={(model) => <Show when={props.onOpenLimits}>
                      <button class="model-rate-link" type="button" onClick={() => setDetails({ provider: id(), model })}>
                        {text("provider_flow_catalog")}
                      </button>
                    </Show>}
                    modelSaveLabel={chat() ? text(firstSetup() ? "model_probe_and_use" : "provider_flow_save_chat") : undefined}
                    disableModelSave={firstSetup() && instance().enabled && !chat()}
                    locked={providerActionsLocked()}
                    modelOptions={optionsForInstance(id())}
                    initialRuntimeModels={getRuntimeModelIds(instance(), snapshot()?.defaults)}
                    defaults={snapshot()?.defaults}
                    onFetchModels={() => void discover(instance())}
                    fetchingModels={fetchingId() === id()}
                    fetchModelsNotice={fetchNotice()?.id === id() ? fetchNotice() ?? undefined : undefined}
                    onCancel={() => back()}
                    onSave={(value, intent, preferred) => updateInstance(id(), value, intent, preferred)}
                  />
                </Show>
                <p id={statusId} role="status" class={status() ? "mt-2 text-xs text-muted-foreground" : "sr-only"}>
                  {status()?.message}
                </p>
                <Show when={switchError()}>{(message) => (
                  <p id={errorId} role="alert" class="mt-2 text-xs text-destructive">{message()}</p>
                )}</Show>
              </li>
            )
          }}</For>
        </ul>
        <Show when={!instances().length && !adding()}>
          <p class="text-xs text-muted-foreground">{text("no_provider_instances_yet_click_add_to_create_one_9f673789")}</p>
        </Show>
      </Show>
      <div class="provider-magpie" hidden={inFlow() && step() !== "library"}>
      <Show when={capabilities.includes("magpie.handoff.v1")}>
        <MagpieSetup disabled={providerActionsLocked() || editing() !== null || (adding() && step() !== "library")} onChanged={async () => {
          await loadInstances()
          if (getBackendStorageScope() !== scope) return
          await providerStore.getState().loadCatalog()
          if (getBackendStorageScope() !== scope) return
          await appStore.getState().fetchModels()
        }} />
      </Show>

      </div>
      <ResponsiveDialog open={!!details()} onOpenChange={open => {
        if (!open && !limitSaving()) {
          if (limitDirty()) setDiscardLimits(true)
          else closeLimits()
        }
      }}>
        <ResponsiveDialogContent class="gap-2 overflow-hidden px-5 pt-5 sm:max-w-2xl" dismissable={!limitSaving()}>
          <ResponsiveDialogTitle class="me-7 break-all">{details()?.model}</ResponsiveDialogTitle>
          <ResponsiveDialogDescription>{text("model_rates_scope")}</ResponsiveDialogDescription>
          <div class="model-limit-scroll">
            <Show when={details()} keyed>{target =>
              <Loading fallback={<p role="status">{text("loading_4927a53b")}</p>}>
                <SettingsModelLimits target={target} onDraft={(dirty, busy) => { setLimitDirty(dirty); setLimitSaving(busy) }} />
              </Loading>
            }</Show>
          </div>
        </ResponsiveDialogContent>
      </ResponsiveDialog>
      <Show when={discardLimits()}>
        <ConfirmActionDialog open title={text("provider_discard_title")} description={text("provider_discard_hint")}
          cancelLabel={text("continue_editing_fd4b9e3b")} confirmLabel={text("provider_discard_confirm")}
          onClose={() => setDiscardLimits(false)} onConfirm={closeLimits} />
      </Show>
      <ResponsiveDialog open={deleting() !== null} onOpenChange={(open) => { if (!open && !deleteBusy()) setDeleting(null) }}>
        <ResponsiveDialogContent class="gap-3 p-4">
          <ResponsiveDialogTitle>{text("delete_provider_instance_c190bd28")}</ResponsiveDialogTitle>
          <ResponsiveDialogDescription>
            {text("delete_72f49a52")}{deleting()?.label || deleting()?.type}{text("default_model_preferences_that_reference_it_will_become_2c834ea2")}
          </ResponsiveDialogDescription>
          <Show when={deleteError()}><p role="alert" class="text-xs text-destructive">{text("deletion_failed_8b176752")}{deleteError()}</p></Show>
          <div class="flex justify-end gap-2">
            <Button size="sm" variant="secondary" onClick={() => setDeleting(null)} disabled={deleteBusy()}>{text("cancel_2cd0f3be")}</Button>
            <Button size="sm" variant="destructive" onClick={() => void confirmDelete()} disabled={deleteBusy()}>
              {text(deleteBusy() ? "deleting_5e8e7af5" : "delete_2f9daa82")}
            </Button>
          </div>
        </ResponsiveDialogContent>
      </ResponsiveDialog>
    </div>
  )
}
