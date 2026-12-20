import { ChevronRight, MessageSquare, SlidersHorizontal } from "@lucide/solid"
import { createEffect, createMemo, createSignal, For, onSettled, Show, untrack, useContext } from "solid-js"
import type { ReasoningEffort } from "@services/chat/AgentService"
import { apiClient, getErrorMessage } from "@services/api"
import { providerStore } from "@shared/store/appStore/slices/providerState"
import { getRuntimeModelIds, type ProviderDefaultModelRefKey, type ProviderInstance } from "@shared/types/providerConfig"
import type { ProviderModelDescriptor } from "@shared/types/providerModelRef"
import { cn } from "@/lib/utils"
import { createStoreSelector } from "../state/createStoreSelector"
import { watchProviderDraft } from "../shell/settingsLeave"
import { createUiText } from "../shell/uiText"
import { Button } from "../ui/button"
import { Select, type SelectOption } from "../ui/select"
import { SettingsTasks, TaskLink } from "./SettingsTasks"
import { EditableModelCombobox } from "./EditableModelCombobox"
import {
  ADVANCED_ROLES,
  ChatDefaultConflict,
  PRIMARY_ROLES,
  draftFromDefaults,
  emptyRef,
  hasCompatibilityRouteIssue,
  hasRoleIssue,
  hasSubagentIssue,
  sameRef,
  saveDefaults,
  validateDefaults,
  withChat,
  type DraftRef,
} from "./providerDefaults"

const UNSET = "__unset__"
const AUTO_EFFORT = "__auto__"
const EFFORTS = [
  { value: "none", label: "reasoning_none" },
  { value: "low", label: "low_aa9e366f" },
  { value: "medium", label: "medium_a567bdaa" },
  { value: "high", label: "high_b1c27820" },
  { value: "xhigh", label: "extra_high_392d0dce" },
  { value: "max", label: "max_9730c15f" },
] as const

type Purpose = typeof PRIMARY_ROLES[number] | typeof ADVANCED_ROLES[number]
const [chatPurpose, ...secondary] = PRIMARY_ROLES
const taskPurposes = [...secondary, ...ADVANCED_ROLES]

interface ModelFieldsProps {
  primary?: boolean
  value: DraftRef
  instances: readonly ProviderInstance[]
  models?: readonly ProviderModelDescriptor[]
  providerLabel: string
  modelLabel: string
  effortLabel: string
  canUnset?: boolean
  disabled?: boolean
  ultra?: boolean
  onUltra?(enabled: boolean): void
  update(patch: Partial<DraftRef>): void
}

function ModelFields(props: ModelFieldsProps) {
  const text = createUiText()
  const selectedProvider = () => props.value.provider || (props.canUnset ? UNSET : undefined)

  const providerOptions = createMemo(() => {
    const current = props.value.provider
    const options: SelectOption[] = props.instances.map((instance) => ({
      value: instance.id,
      label: (instance.label || instance.type) + (instance.enabled ? "" : text("disabled_7f9b2a77")),
      disabled: !instance.enabled,
    }))
    if (current && !props.instances.some((instance) => instance.id === current)) {
      options.unshift({ value: current, label: current + text("invalid_replace_67f9041a"), disabled: true })
    }
    if (props.canUnset) options.unshift({ value: UNSET, label: text("not_set_2f5f1d6f") })
    return options
  })
  const effortOptions = createMemo(() => [
    { value: AUTO_EFFORT, label: text("auto_7eb336e4") },
    ...EFFORTS.map((effort) => ({ value: effort.value, label: text(effort.label) })),
    ...(props.onUltra ? [{ value: "ultra", label: text("ultra_orchestration_5857fcd7") }] : []),
  ])
  return (
    <div class="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_9rem]">
      <div class="min-w-0">
        <Show when={props.primary}><span aria-hidden="true" class="mb-1 block text-xs text-muted-foreground">{text("provider_9e218722")}</span></Show>
        <Select selectOnly class="w-full"
          label={props.providerLabel}
          value={selectedProvider()}
          disabled={props.disabled}
          options={providerOptions()}
          placeholder={text("provider_9e218722")}
          onValueChange={(value) => {
            // Rebuilding the option list can echo the still-rendered selection
            // while a new Host default is queued. Only user changes reset a model.
            if (value === selectedProvider()) return
            props.update(value === UNSET ? emptyRef() : { provider: value, model: "" })
          }}
        />
      </div>
      <div class="min-w-0">
        <Show when={props.primary}><span aria-hidden="true" class="mb-1 block text-xs text-muted-foreground">{text("model_c98e118e")}</span></Show>
        <EditableModelCombobox
          label={props.modelLabel}
          hideLabel
          value={props.value.model}
          models={props.models}
          placeholder={text("model_id_8b84338d")}
          disabled={!props.value.provider || props.disabled}
          onChange={(model) => props.update({ model })}
        />
      </div>
      <div class="min-w-0">
        <Show when={props.primary}><span aria-hidden="true" class="mb-1 block text-xs text-muted-foreground">{text("reasoning_level_c8c14507")}</span></Show>
        <Select selectOnly class="w-full"
          label={props.effortLabel}
          options={effortOptions()}
          disabled={!props.value.provider || props.disabled}
          value={props.ultra ? "ultra" : props.value.reasoningEffort || AUTO_EFFORT}
          onValueChange={(effort) => {
            props.onUltra?.(effort === "ultra")
            if (effort !== "ultra") props.update({ reasoningEffort: effort === AUTO_EFFORT ? "" : effort as ReasoningEffort })
          }}
        />
      </div>
    </div>
  )
}

const PROBE_ERRORS = {
  authentication_failed: "model_probe_auth_failed",
  model_unavailable: "model_probe_unavailable",
  timed_out: "model_probe_timed_out",
  request_failed: "model_probe_request_failed",
} as const

// These roles are resolved by the server for the no-overrides chat route.
const RESOLVED_FIELDS = {
  fast: "fast_model",
  task_summary: "summarization_model",
  memory_background: "background_model",
} as const
type ResolvedFields = Partial<Record<typeof RESOLVED_FIELDS[keyof typeof RESOLVED_FIELDS], string>>

export function DefaultsEditor(props: { verifyFirstModel?: boolean; onModelReady?: () => void }) {
  const text = createUiText()
  const tasks = useContext(SettingsTasks)
  const openVision = tasks?.destination() === "vision"
  const state = createStoreSelector(providerStore, (value) => value)
  const snapshot = createMemo(() => state().providerSnapshot ?? state().providerRepairSnapshot)
  const canManage = () => state().providerStatus === "ready" || state().providerStatus === "degraded"
  const [baseline, setBaseline] = createSignal(draftFromDefaults(undefined, false))
  const [draft, setDraft] = createSignal(draftFromDefaults(undefined, false))
  let routes!: HTMLDetailsElement
  const [saving, setSaving] = createSignal(false)
  const [error, setError] = createSignal<string | null>(null)
  const [chatConflict, setChatConflict] = createSignal(false)
  const [saved, setSaved] = createSignal(false)
  const [resolvedModels, setResolvedModels] = createSignal<ResolvedFields>({})
  let resolvedRead = 0
  let savedTimer: ReturnType<typeof setTimeout> | undefined
  let disposed = false

  const firstSetup = () => props.verifyFirstModel === true && !snapshot()?.defaults?.chat
  const dirty = createMemo(() => JSON.stringify(draft()) !== JSON.stringify(baseline()))
  // A first-run suggestion can enable Save without being a user edit.
  let displayed = untrack(draft)
  watchProviderDraft(() => dirty() && JSON.stringify(draft()) !== JSON.stringify(displayed))
  const compatibilitySync = createMemo(() => {
    const current = snapshot()
    return !!current?.defaults?.chat.provider &&
      current.defaults.chat.provider !== (current.default_provider_instance_id ?? "")
  })
  const adoptChat = (chat: DraftRef) => {
    setBaseline((current) => withChat(current, chat))
    setDraft((current) => withChat(current, chat))
    setChatConflict(false)
    setError(null)
  }
  createEffect(() => [snapshot(), firstSetup()] as const, ([value, setup]) => {
    if (!value || untrack(saving)) return
    const next = draftFromDefaults(value.defaults, value.features?.chat_ultra_by_default === true)
    if (untrack(dirty)) {
      const original = untrack(baseline).roles.chat
      if (sameRef(untrack(draft).roles.chat, original) && !sameRef(next.roles.chat, original)) {
        adoptChat(next.roles.chat)
      }
      return
    }
    setBaseline(next)
    const candidates = setup ? value.instances.filter((instance) => instance.enabled)
      .flatMap((instance) => getRuntimeModelIds(instance).map((model) => ({ provider: instance.id, model }))) : []
    displayed = candidates.length === 1
      ? { ...next, roles: { ...next.roles, chat: { ...candidates[0], reasoningEffort: "" } } }
      : next
    setDraft(displayed)
  })
  createEffect(() => [snapshot(), props.verifyFirstModel] as const, ([current, supportsVerification]) => {
    const revision = ++resolvedRead
    setResolvedModels({})
    if (!current?.defaults?.chat || !supportsVerification) return
    void apiClient.get<ResolvedFields>("execute/defaults", { cache: "no-store" }).then((result) => {
      if (!disposed && revision === resolvedRead) setResolvedModels(result)
    }).catch(() => undefined)
  })
  onSettled(() => () => {
    disposed = true
    clearTimeout(savedTimer)
  })

  const applyPatch = (value: DraftRef, patch: Partial<DraftRef>): DraftRef => {
    const next = { ...value, ...patch }
    return next.provider === value.provider && next.model === value.model &&
      next.reasoningEffort === value.reasoningEffort ? value : next
  }
  const setRole = (role: ProviderDefaultModelRefKey, patch: Partial<DraftRef>) =>
    setDraft((current) => {
      const value = current.roles[role]
      const next = applyPatch(value, patch)
      return next === value ? current : { ...current, roles: { ...current.roles, [role]: next } }
    })
  const setSubagent = (name: string, patch: Partial<DraftRef>) =>
    setDraft((current) => {
      const value = current.subagentModels[name] ?? emptyRef()
      const next = applyPatch(value, patch)
      return next === value ? current : { ...current, subagentModels: { ...current.subagentModels, [name]: next } }
    })

  const modelsFor = (provider: string) => provider && state().catalog
    ? state().getModelsForProvider(provider) : []
  const reloadChat = async () => {
    if (saving()) return
    setSaving(true)
    try {
      const latest = await providerStore.getState().loadProviderInstances(true)
      if (!disposed) adoptChat(draftFromDefaults(latest.defaults, false).roles.chat)
    } catch (caught) {
      if (!disposed) setError(getErrorMessage(caught))
    } finally {
      if (!disposed) setSaving(false)
    }
  }
  const save = async () => {
    const current = snapshot()
    if (!current || saving()) return
    const selected = draft()
    const previous = baseline()
    const existing = draftFromDefaults(current.defaults, false).roles.chat
    if (!sameRef(selected.roles.chat, previous.roles.chat) && !sameRef(existing, previous.roles.chat)) {
      setChatConflict(true)
      setError(text("settings_field_conflict"))
      return
    }
    const invalid = validateDefaults(current, selected, state().providerRepairIssues, text)
    if (invalid) { routes.open = true; setError(invalid); return }

    const verify = firstSetup()
    const sync = compatibilitySync()
    setSaving(true)
    setError(null)
    setChatConflict(false)
    setSaved(false)
    clearTimeout(savedTimer)
    try {
      if (verify) {
        const chat = selected.roles.chat
        const response = await apiClient.post<{ status: "ready" | keyof typeof PROBE_ERRORS }>(
          "bamboo/settings/provider-instances/" + encodeURIComponent(chat.provider) + "/probe",
          { model: chat.model.trim() },
        )
        if (disposed) return
        if (response.status !== "ready") {
          throw new Error(text(PROBE_ERRORS[response.status] ?? "model_probe_request_failed"))
        }
      }
      const { confirmed, remainingIssues } = await saveDefaults(selected, previous, text, sync)
      if (disposed) return
      // onModelReady may return to chat before the batched signal updates.
      displayed = selected
      setDraft(confirmed)
      setBaseline(confirmed)
      if (remainingIssues.length) {
        setError(text("preferences_saved_but_references_remain_invalid_repair__777c4ffa", { v0: remainingIssues.length }))
      } else {
        setSaved(true)
        savedTimer = setTimeout(() => setSaved(false), 2500)
        if (verify) props.onModelReady?.()
      }
    } catch (caught) {
      if (!disposed) {
        setChatConflict(caught instanceof ChatDefaultConflict)
        setError(getErrorMessage(caught))
      }
    } finally {
      if (!disposed) setSaving(false)
    }
  }

  const roleEditor = (role: Purpose) => {
    const label = () => text(role.label)
    const value = () => draft().roles[role.key]
    const invalid = () => hasRoleIssue(state().providerRepairIssues, role.key)
    const isChat = role.key === "chat"
    const inherited = () => {
      if (value().provider || !Object.hasOwn(RESOLVED_FIELDS, role.key)) return undefined
      return resolvedModels()[RESOLVED_FIELDS[role.key as keyof typeof RESOLVED_FIELDS]]
    }
    return (
      <div class={cn("rounded-md border border-transparent", !isChat && "py-3", invalid() && "border-amber-500/50 bg-amber-500/5 p-2")}>
        <Show when={!isChat}>
          <div class="mb-2 text-sm font-medium" tabindex={role.key === "vision" ? -1 : undefined}
            ref={(node) => { if (role.key === "vision") tasks?.arrive("vision", node) }}>{label()}</div>
          <p class="mb-2 text-xs leading-relaxed text-muted-foreground">{text(role.description)}</p>
          <Show when={role.key === "vision"}><TaskLink task="images" /></Show>
        </Show>
        <ModelFields primary={isChat}
          value={value()}
          instances={snapshot()?.instances ?? []}
          models={modelsFor(value().provider)}
          providerLabel={text("provider_a386a8dd", { v0: label() })}
          modelLabel={text("model_a40c0922", { v0: label() })}
          effortLabel={text("reasoning_level_fab1021c", { v0: label() })}
          canUnset={!role.required && !invalid()}
          disabled={saving()}
          ultra={isChat && draft().chatUltra}
          onUltra={isChat ? (chatUltra) => setDraft((value) => chatUltra === value.chatUltra ? value : { ...value, chatUltra }) : undefined}
          update={(patch) => setRole(role.key, patch)}
        />
        <Show when={inherited()}>{(model) =>
          <p class="mt-2 text-[11px] text-muted-foreground">{text("model_inherited_effective", { v0: model() })}</p>
        }</Show>
        <Show when={isChat && draft().chatUltra}>
          <p class="mt-2 text-[11px] text-muted-foreground">{text("chat_ultra_default_description")}</p>
        </Show>
      </div>
    )
  }
  const advancedConfigured = () => taskPurposes.filter(({ key }) => {
    const ref = draft().roles[key]
    return !!ref.provider && !!ref.model.trim()
  }).length + Object.keys(draft().subagentModels).length
  const hasAdvancedIssue = () => taskPurposes.some(({ key }) => hasRoleIssue(state().providerRepairIssues, key))
    || Object.keys(draft().subagentModels).some((name) => hasSubagentIssue(state().providerRepairIssues, name))

  return (
    <Show when={canManage()}>
      <section class="provider-defaults rounded-2xl bg-background p-4">
        <h3 class="mb-3 flex items-center gap-2 text-sm font-semibold">
          <MessageSquare class="size-4 text-muted-foreground" aria-hidden="true" />
          {text("default_model_preferences_acdce210")}
        </h3>
        <Show when={firstSetup()}>
          <p class="mb-3 text-sm text-muted-foreground">{text("model_probe_description")}</p>
        </Show>
        <Show when={hasCompatibilityRouteIssue(state().providerRepairIssues) || compatibilitySync()}>
          <p role="alert" class="mb-2 rounded-md border border-amber-500/50 p-2 text-xs text-amber-700 dark:text-amber-300">
            {text("provider_routing_is_not_synchronized_with_chat_preferen_23f833cd")}
          </p>
        </Show>
        <div role="group" aria-label={text("common_model_purposes_4ad51f49")}>
          {roleEditor(chatPurpose)}
        </div>
        <details ref={(element) => { routes = element }} open={openVision || hasAdvancedIssue()} class="settings-disclosure mt-4 border-t">
          <summary>
            <SlidersHorizontal aria-hidden="true" />
            {text("provider_by_task")}
            <Show when={advancedConfigured()}>{(count) => <span class="text-xs text-muted-foreground">
              {text("configured_e17db314", { v0: count() })}
            </span>}</Show>
            <ChevronRight aria-hidden="true" />
          </summary>
          <p class="mb-2 text-xs leading-relaxed text-muted-foreground">{text("provider_routes_hint")}</p>
          <div role="group" aria-label={text("advanced_model_purposes_c23c6a8e")} class="divide-y">
            <For each={taskPurposes}>{roleEditor}</For>
          </div>
          <Show when={Object.keys(draft().subagentModels).length}>
            <div class="mt-3 space-y-2">
              <div class="text-xs font-medium text-muted-foreground">{text("subagent_model_mapping_4238aed0")}</div>
              <For each={Object.keys(draft().subagentModels)}>{(name) => {
                const value = () => draft().subagentModels[name]
                return (
                  <div class={cn("rounded-md", hasSubagentIssue(state().providerRepairIssues, name) && "border border-amber-500/50 bg-amber-500/5 p-1")}>
                    <span class="mb-1 block truncate text-xs text-muted-foreground" title={name}>{name}</span>
                    <ModelFields value={value()} instances={snapshot()?.instances ?? []} models={modelsFor(value().provider)}
                      providerLabel={text("subagent_provider_7c3689a7", { v0: name })}
                      modelLabel={text("subagent_model_f8fb17fb", { v0: name })}
                      effortLabel={text("subagent_reasoning_level_f14c2262", { v0: name })}
                      disabled={saving()} update={(patch) => setSubagent(name, patch)} />
                  </div>
                )
              }}</For>
            </div>
          </Show>
        </details>
        <Show when={error()}>
          <p role="alert" class="mt-2 text-xs text-destructive">{error()}</p>
          <Show when={chatConflict()}>
            <Button size="sm" disabled={saving()} onClick={() => void reloadChat()}>
              {text("settings_reload_chat_default")}
            </Button>
          </Show>
        </Show>
        <div class="mt-2.5 flex items-center justify-end gap-2" hidden={!dirty() && !compatibilitySync() && !saving() && !saved() && !firstSetup()}>
          <Show when={saved()}><span class="text-xs text-emerald-500">{text("saved_1bd91a7d")}</span></Show>
          <Button size="sm" onClick={() => void save()} disabled={saving() || (!dirty() && !compatibilitySync())}>
            {firstSetup() ? text(saving() ? "model_probe_verifying" : "model_probe_and_use")
              : text(saving() ? "saving_ff509c9b" : "save_preferences_f96c9903")}
          </Button>
        </div>
      </section>
    </Show>
  )
}
