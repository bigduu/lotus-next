import { createEffect, createMemo, createSignal, createUniqueId, For, onSettled, Show, untrack, useContext } from "solid-js"
import {
  Bot, BrainCircuit, Check, ChevronDown, ChevronRight, ClipboardCheck, ClipboardList, CodeXml, Image,
  MessageCircle, Plus, Search, Split, Workflow, Zap,
} from "@lucide/solid"
import type { ReasoningEffort } from "@services/chat/AgentService"
import { apiClient, getErrorMessage } from "@services/api"
import { providerStore } from "@shared/store/appStore/slices/providerState"
import { getRuntimeModelIds, type ProviderDefaultModelRefKey, type ProviderInstance } from "@shared/types/providerConfig"
import type { ProviderModelDescriptor } from "@shared/types/providerModelRef"
import { cn } from "@/lib/utils"
import { createStoreSelector } from "../state/createStoreSelector"
import { useModelVerification } from "../shell/modelVerification"
import { watchProviderDraft } from "../shell/settingsLeave"
import { createUiText } from "../shell/uiText"
import { Button } from "../ui/button"
import { Select, type SelectOption } from "../ui/select"
import { Switch } from "../ui/switch"
import { SubagentEffortHelp } from "./SubagentEffortHelp"
import { SettingsTasks, TaskLink } from "./SettingsTasks"
import { ResponsiveDialog, ResponsiveDialogContent, ResponsiveDialogTitle } from "../ui/responsive-dialog"
import { ProviderLandscape, ProviderMark } from "./ProviderArt"
import "./provider-defaults.css"
import { EditableModelCombobox } from "./EditableModelCombobox"
import {
  ADVANCED_ROLES,
  ChatDefaultConflict,
  PRIMARY_ROLES,
  canReconcileChat,
  confirmsModel,
  draftFromDefaults,
  emptyRef,
  hasCompatibilityRouteIssue,
  hasRoleIssue,
  hasSubagentIssue,
  isActiveChat,
  probeProviderModel,
  sameRef,
  saveDefaults,
  validateDefaults,
  withChat,
  type DefaultsDraft,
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

const taskIcons = {
  fast: Zap, vision: Image, sub_agent: Bot, task_summary: ClipboardList, memory_background: BrainCircuit,
  planning: Workflow, search: Search, code_review: CodeXml, work_review: ClipboardCheck,
}
type Task = typeof taskPurposes[number]
const taskGroups = [
  { label: "provider_pref_common", roles: secondary },
  { label: "provider_pref_memory", roles: ADVANCED_ROLES.slice(0, 2) },
  { label: "provider_pref_development", roles: ADVANCED_ROLES.slice(2) },
] as const

interface ModelFieldsProps {
  choices?: readonly ModelChoice[]
  primary?: boolean
  value: DraftRef
  instances: readonly ProviderInstance[]
  models?: readonly ProviderModelDescriptor[]
  providerLabel: string
  modelLabel: string
  effortLabel: string
  subagent?: boolean
  canUnset?: boolean
  disabled?: boolean
  ultra?: boolean
  onUltra?(enabled: boolean): void
  update(patch: Partial<DraftRef>): void
}

type ModelChoice = { provider: string; model: string; name: string; instance: ProviderInstance }

function ModelChoices(props: {
  options: readonly ModelChoice[]
  value: DraftRef
  onSelect: (choice: ModelChoice) => void
  listboxId?: string
  active?: number
}) {
  const text = createUiText()
  return (
    <For each={props.options} fallback={<p class="p-2 text-sm text-muted-foreground">{text("provider_pref_no_models")}</p>}>{(choice, index) => {
      const selected = () => props.value.provider === choice.provider && props.value.model === choice.model
      const label = choice.instance.label || choice.instance.type
      return <>
        <Show when={props.options[index() - 1]?.provider !== choice.provider}>
          <div class="flex items-center gap-2 px-2 pt-2 pb-1 text-xs text-muted-foreground" aria-hidden="true">
            <ProviderMark type={choice.instance.type} url={choice.instance.config.base_url} size={16} />
            <span class="truncate">{label}</span>
          </div>
        </Show>
        <button type="button" id={props.listboxId && props.listboxId + index()} role={props.listboxId ? "option" : undefined}
          tabindex={props.listboxId ? -1 : undefined} aria-selected={props.listboxId ? selected() ? "true" : "false" : undefined}
          aria-pressed={!props.listboxId ? selected() ? "true" : "false" : undefined} aria-label={[choice.name, label].join(" · ")}
          class={cn("flex min-h-10 w-full items-center justify-between gap-2 rounded-lg px-2 text-start text-sm hover:bg-accent",
            index() === props.active ? "bg-accent" : selected() && "bg-emerald-500/10")}
          onMouseDown={(event) => { if (props.listboxId) event.preventDefault() }}
          onClick={() => props.onSelect(choice)}>
          <span class="min-w-0 truncate">{choice.name}
            <Show when={choice.name.toLowerCase() !== choice.model.toLowerCase()}><small class="block truncate text-muted-foreground">{choice.model}</small></Show>
          </span>
          <Show when={selected()}><Check class="size-4 shrink-0" /></Show>
        </button>
      </>
    }}</For>
  )
}

const matchesModel = (choice: ModelChoice, query: string) =>
  !query || [choice.instance.label, choice.name, choice.model].some((s) => s.toLocaleLowerCase().includes(query))

function AddTask(props: {
  tasks: Task[]
  choices: readonly ModelChoice[]
  onAdded: (role: Task, value: DraftRef) => void
  disabled: boolean
}) {
  const text = createUiText()
  const [open, setOpen] = createSignal(false)
  const effortHelp = createUniqueId()
  const [task, setTask] = createSignal<Task>()
  const [query, setQuery] = createSignal("")
  const [value, setValue] = createSignal(emptyRef())
  const word = () => query().trim().toLocaleLowerCase()
  const options = createMemo(() => task() ? props.choices.filter((choice) => matchesModel(choice, word())) : [])
  const available = createMemo(() => props.tasks.filter((item) =>
    !word() || [text(item.label), text(item.description)].some((s) => s.toLocaleLowerCase().includes(word()))))
  const changeTask = (next?: Task) => { setQuery(""); setTask(next); setValue(emptyRef()) }
  const search = () => text(task() ? "provider_pref_find_model" : "provider_pref_find_task")
  const canSelect = () => !props.disabled && !!value().model &&
    props.choices.some((item) => item.provider === value().provider && item.model === value().model)
  const choose = () => {
    const role = task()
    if (!role || !props.tasks.includes(role) || !canSelect()) return
    props.onAdded(role, value())
    setOpen(false)
  }
  return (
    <>
      <Button class="w-full" variant="outline" disabled={props.disabled}
        onClick={() => { changeTask(); setOpen(true) }}>
        <Plus class="size-4" />{text("provider_pref_add_task")}
      </Button>
      <ResponsiveDialog open={open()} onOpenChange={setOpen}>
        <ResponsiveDialogContent class="bg-background">
          <div class="flex items-center gap-2 p-5 pe-12">
            <Show when={task()}>
              <button type="button" aria-label={text("provider_conn_back")} onClick={() => changeTask()}>
                <ChevronRight class="size-4 rotate-180" />
              </button>
            </Show>
            <ResponsiveDialogTitle>{text(task()?.label ?? "provider_pref_add_task")}</ResponsiveDialogTitle>
          </div>
          <div class="min-h-0 overflow-y-auto px-5 pb-4">
            <Show when={task()}>{(role) => <>
              <p class="mb-3 text-sm text-muted-foreground">{text(role().description)}</p>
              <div class="mb-3 flex items-center justify-between gap-2 rounded-lg bg-muted/50 px-3 py-1 text-sm">
                <span>{text("reasoning_level_c8c14507")}</span>
                <Select selectOnly class="border-none bg-transparent shadow-none"
                  label={text("reasoning_level_fab1021c", { v0: text(role().label) })}
                  describedBy={role().key === "sub_agent" ? effortHelp : undefined}
                  value={value().reasoningEffort || AUTO_EFFORT}
                  options={[{ value: AUTO_EFFORT, label: text("auto_7eb336e4") },
                    ...EFFORTS.map((effort) => ({ value: effort.value, label: text(effort.label) }))]}
                  onValueChange={(effort) => setValue((current) => ({ ...current,
                    reasoningEffort: effort === AUTO_EFFORT ? "" : effort as ReasoningEffort }))}
                />
              </div>
              <Show when={role().key === "sub_agent"}><SubagentEffortHelp id={effortHelp} /></Show>
            </>}</Show>
            <label class="mb-3 flex items-center gap-2 rounded-lg border px-3 text-muted-foreground focus-within:ring-1">
              <Search class="size-4 shrink-0" />
              <input type="search" class="h-10 min-w-0 flex-1 text-base text-foreground outline-none sm:text-sm"
                aria-label={search()} value={query()} placeholder={search()} onInput={(event) => setQuery(event.currentTarget.value)} />
            </label>
            <Show when={task()} fallback={
              <div class="divide-y">
                <For each={taskGroups}>{(group) => {
                  const roles = () => available().filter((item) => group.roles.some(({ key }) => key === item.key))
                  return <Show when={roles().length}>
                    <details class="group py-1" open={!!word() || group.roles === secondary}>
                      <summary class="flex min-h-10 cursor-pointer list-none items-center gap-2 text-sm font-medium">
                        {text(group.label)}
                        <span class="ms-auto text-xs text-muted-foreground">{roles().length}</span>
                        <ChevronDown class="size-4 group-open:rotate-180" />
                      </summary>
                      <For each={roles()}>{(item) => {
                        const Icon = taskIcons[item.key]
                        return <button type="button" class="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-start hover:bg-accent"
                          aria-label={text(item.label)} onClick={() => changeTask(item)}>
                          <Icon class="size-4 shrink-0 text-muted-foreground" />
                          <span class="min-w-0 flex-1">
                            <span class="block text-sm font-medium">{text(item.label)}</span>
                            <span class="block truncate text-xs text-muted-foreground">{text(item.description)}</span>
                          </span>
                          <ChevronRight class="size-4 shrink-0 text-muted-foreground" />
                        </button>
                      }}</For>
                    </details>
                  </Show>
                }}</For>
                <Show when={!available().length}><p class="text-sm text-muted-foreground">{text("provider_pref_no_task")}</p></Show>
              </div>
            }>
              <ModelChoices options={options()} value={value()} onSelect={(choice) =>
                setValue((current) => ({ ...current, provider: choice.provider, model: choice.model }))} />
            </Show>
          </div>
          <Show when={task()}>
            <div class="flex justify-end gap-2 border-t px-5 py-3">
              <Button size="sm" variant="outline" onClick={() => setOpen(false)}>{text("cancel_2cd0f3be")}</Button>
              <Button size="sm" disabled={!canSelect()} onClick={choose}>{text("provider_pref_add_task")}</Button>
            </div>
          </Show>
        </ResponsiveDialogContent>
      </ResponsiveDialog>
    </>
  )
}

// A model ID alone does not identify a default. Keep the provider and model
// together even when two gateways expose the same ID.
function ChatModelPicker(props: ModelFieldsProps) {
  const text = createUiText()
  let input!: HTMLInputElement
  const id = createUniqueId()
  const [query, setQuery] = createSignal<string>()
  const [active, setActive] = createSignal(-1)
  const instance = () => props.instances.find((item) => item.id === props.value.provider)
  const choices = createMemo(() => {
    const word = query()?.trim().toLocaleLowerCase()
    if (word === undefined || props.disabled) return []
    return (props.choices ?? []).filter((item) => matchesModel(item, word))
  })
  const close = () => { setQuery(undefined); setActive(-1) }
  const choose = (choice: ModelChoice) => {
    input.focus()
    props.update({ provider: choice.provider, model: choice.model })
    close()
  }
  const open = () => {
    input.select()
    setActive(-1)
    setQuery("")
  }
  createEffect(() => active(), (index) => {
    if (index >= 0) input.ownerDocument.getElementById(id + index)?.scrollIntoView({ block: "nearest" })
  })
  const placeholder = () => text("provider_pref_choose")
  return (
    <div class="preference-model" onFocusOut={(event) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) close()
    }}>
      <Show when={instance()}>{(provider) =>
        <ProviderMark type={provider().type} url={provider().config.base_url} size={30} />
      }</Show>
      <input role="combobox" aria-label={props.modelLabel} aria-expanded={query() !== undefined ? "true" : "false"}
        aria-autocomplete="list" aria-controls={query() !== undefined ? id : undefined}
        aria-activedescendant={choices()[active()] ? id + active() : undefined}
        ref={(node) => { input = node }} disabled={props.disabled} autocapitalize="off" autocomplete="off" spellcheck={false}
        value={props.value.model} placeholder={placeholder()} onFocus={open}
        onClick={() => { if (query() === undefined) open() }}
        onInput={(event) => {
          const model = event.currentTarget.value
          props.update({ model })
          if (props.choices?.some((item) => item.provider === props.value.provider && item.model === model)) close()
          else { setActive(-1); setQuery(model) }
        }}
        onKeyDown={(event) => {
          if (event.isComposing || event.keyCode === 229) return
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault()
            if (query() === undefined) setQuery("")
            const count = choices().length
            const delta = event.key === "ArrowDown" ? 1 : -1
            if (count) setActive((n) => n < 0 ? delta > 0 ? 0 : count - 1 : (n + delta + count) % count)
          } else if (event.key === "Enter" && choices()[active()]) {
            event.preventDefault()
            choose(choices()[active()])
          } else if (event.key === "Escape" && query() !== undefined) {
            event.stopPropagation()
            event.preventDefault()
            close()
          }
        }} />
      <button type="button" aria-label={text("expand_options_fe7f0967", { v0: props.modelLabel })} tabindex={-1}
        class="shrink-0 text-muted-foreground" disabled={props.disabled}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => { if (query() !== undefined) close(); else { input.focus(); open() } }}>
        <ChevronDown class="size-5" />
      </button>
      <Show when={query() !== undefined}>
        <div id={id} role="listbox" aria-label={props.modelLabel}
          class="absolute inset-x-0 top-full z-[140] mt-1 max-h-[min(18rem,42dvh)] overflow-auto rounded-xl border bg-popover p-1.5 text-sm text-popover-foreground shadow-md">
          <ModelChoices options={choices()} value={props.value} listboxId={id} active={active()} onSelect={choose} />
        </div>
      </Show>
    </div>
  )
}

function ModelFields(props: ModelFieldsProps) {
  const effortHelp = createUniqueId()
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
  return <>
    <div class={props.primary ? "preference-main" : "preference-fields"}>
      <Show when={props.primary}><ChatModelPicker {...props} /></Show>
      <div class="min-w-0">
        <Select selectOnly class={props.primary ? "preference-select" : "w-full"}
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
      <Show when={!props.primary}>
        <div class="min-w-0">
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
      </Show>
      <div class="min-w-0">
        <Show when={props.primary}><span aria-hidden="true" class="text-[13px]">{text("reasoning_level_c8c14507")}</span></Show>
        <Select selectOnly class={props.primary ? "preference-select font-medium" : "w-full"}
          label={props.effortLabel}
          describedBy={props.subagent ? effortHelp : undefined}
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
    <Show when={props.subagent}><SubagentEffortHelp id={effortHelp} /></Show>
  </>
}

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
  const [routesOpen, setRoutesOpen] = createSignal(tasks?.destination() === "vision")
  const state = createStoreSelector(providerStore, (value) => value)
  const snapshot = createMemo(() => state().providerSnapshot ?? state().providerRepairSnapshot)
  const canManage = () => state().providerStatus === "ready" || state().providerStatus === "degraded"
  const [baseline, setBaseline] = createSignal(draftFromDefaults())
  const [draft, setDraft] = createSignal(draftFromDefaults())
  const [saving, setSaving] = createSignal(false)
  const [error, setError] = createSignal<string | null>(null)
  const [chatConflict, setChatConflict] = createSignal(false)
  const [saved, setSaved] = createSignal(false)
  const [resolvedModels, setResolvedModels] = createSignal<ResolvedFields>({})
  let resolvedRead = 0
  let savedTimer: ReturnType<typeof setTimeout> | undefined
  let disposed = false

  // A concurrent default is valid Host state, but this setup has not probed it.
  const verification = useModelVerification()
  const firstSetup = () => verification.pending() || (props.verifyFirstModel === true && !snapshot()?.defaults?.chat)
  const canRecheck = () => verification.pending() && !!draft().roles.chat.model
  const dirty = createMemo(() => JSON.stringify(draft()) !== JSON.stringify(baseline()))
  // A first-run suggestion can enable Save without being a user edit.
  let displayed = untrack(draft)
  watchProviderDraft(() => dirty() && JSON.stringify(draft()) !== JSON.stringify(displayed))
  const compatibilitySync = createMemo(() => {
    const current = snapshot()
    return !!current?.defaults?.chat.provider &&
      current.defaults.chat.provider !== (current.default_provider_instance_id ?? "")
  })
  const adoptChat = (next: DefaultsDraft, replaceFeatures = false) => {
    const replace = (current: DefaultsDraft) => ({
      ...withChat(current, next.roles.chat),
      ...(replaceFeatures ? { chatUltra: next.chatUltra, chatTeam: next.chatTeam } : {}),
    })
    setBaseline(replace)
    setDraft(replace)
    setChatConflict(false)
    setError(null)
  }
  createEffect(() => [snapshot(), firstSetup()] as const, ([value, setup]) => {
    if (!value || untrack(saving)) return
    const next = draftFromDefaults(value)
    if (untrack(dirty)) {
      const original = untrack(baseline).roles.chat
      if (sameRef(untrack(draft).roles.chat, original) && !sameRef(next.roles.chat, original)) {
        adoptChat(next)
      }
      return
    }
    setBaseline(next)
    const candidates = setup && !value.defaults?.chat ? value.instances.filter((instance) => instance.enabled)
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
      if (role === "chat" && patch.reasoningEffort !== undefined && current.chatTeam !== undefined && current.chatUltra) {
        return { ...withChat(current, next), chatUltra: false, chatTeam: true }
      }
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
  const choices = createMemo(() => {
    const current = snapshot()
    return (current?.instances ?? []).filter((instance) => instance.enabled).flatMap((instance) => {
      const names = new Map(modelsFor(instance.id).map((item) => [item.reference.model, item.display_name]))
      return getRuntimeModelIds(instance, current?.defaults).map((model) =>
        ({ provider: instance.id, model, name: names.get(model) || model, instance }))
    })
  })
  const reloadChat = async () => {
    if (saving()) return
    setSaving(true)
    try {
      const latest = await providerStore.getState().loadProviderInstances(true)
      if (!disposed) adoptChat(draftFromDefaults(latest), true)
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
    const existing = draftFromDefaults(current).roles.chat
    const movedEdit = !sameRef(selected.roles.chat, previous.roles.chat) && !sameRef(existing, previous.roles.chat)
    if (movedEdit && !(firstSetup() && canReconcileChat(current, selected, previous))) {
      setChatConflict(true)
      setError(text("settings_field_conflict"))
      return
    }
    const invalid = validateDefaults(current, selected, state().providerRepairIssues, text)
    if (invalid) { setRoutesOpen(true); setError(invalid); return }

    const attempt = firstSetup() ? { ...verification.begin(), observed: current } : undefined
    const sync = compatibilitySync()
    setSaving(true)
    setError(null)
    setChatConflict(false)
    setSaved(false)
    clearTimeout(savedTimer)
    try {
      if (attempt) {
        await probeProviderModel(selected.roles.chat, text)
        if (!attempt.isCurrent()) return
      }
      const result = await saveDefaults(selected, previous, text, sync, attempt)
      if (!result || disposed || (attempt && !attempt.isCurrent())) return
      const { confirmed, remainingIssues } = result
      if (attempt && (!confirmsModel(confirmed.roles.chat, selected.roles.chat) || !isActiveChat(selected.roles.chat, result.convergedChat))) {
        const { providerSnapshot, providerRepairSnapshot } = providerStore.getState()
        const active = providerSnapshot ?? providerRepairSnapshot
        displayed = draftFromDefaults(active)
        setDraft(displayed)
        setBaseline(displayed)
        setError(text("model_probe_unconfirmed"))
        return
      }
      // onModelReady may return to chat before the batched signal updates.
      displayed = selected
      setDraft(confirmed)
      setBaseline(confirmed)
      if (remainingIssues.length) {
        setError(text("preferences_saved_but_references_remain_invalid_repair__777c4ffa", { v0: remainingIssues.length }))
      } else {
        if (attempt && !attempt.confirm()) throw new Error(text("model_probe_unconfirmed"))
        setSaved(true)
        savedTimer = setTimeout(() => setSaved(false), 2500)
        if (attempt) props.onModelReady?.()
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
    const teamSupported = () => isChat && draft().chatTeam !== undefined
    // Keep the ordinary preference intact under a legacy Ultra default.
    const effectiveValue = (): DraftRef => {
      if (!teamSupported() || !draft().chatUltra) return value()
      const chat = snapshot()?.defaults?.chat
      const tier = chat && confirmsModel(chat, value()) ? snapshot()?.features?.chat_ultra_effort : undefined
      return { ...value(), reasoningEffort: tier ?? "" }
    }
    const teamId = createUniqueId()
    const Icon = isChat ? MessageCircle : taskIcons[role.key]
    return (
      <div class={cn(!isChat && "py-3", invalid() && "rounded-md border border-amber-500/50 bg-amber-500/5 p-2")}>
        <Show when={!isChat}>
          <div class="mb-2 flex flex-wrap items-center gap-2 text-sm font-medium">
            <Icon class="size-4" />
            <span tabindex={role.key === "vision" ? -1 : undefined}
              ref={(node) => { if (role.key === "vision") tasks?.arrive("vision", node) }}>{label()}</span>
            <Show when={role.key === "vision"}><TaskLink task="images" /></Show>
          </div>
        </Show>
        <ModelFields primary={isChat} choices={isChat ? choices() : undefined}
          value={effectiveValue()}
          instances={snapshot()?.instances ?? []}
          models={modelsFor(value().provider)}
          providerLabel={text("provider_a386a8dd", { v0: label() })}
          modelLabel={text("model_a40c0922", { v0: label() })}
          effortLabel={text("reasoning_level_fab1021c", { v0: label() })}
          subagent={role.key === "sub_agent"}
          canUnset={!role.required && !invalid()}
          disabled={saving()}
          ultra={isChat && !teamSupported() && draft().chatUltra}
          onUltra={isChat && !teamSupported() ? (chatUltra) => setDraft((value) => chatUltra === value.chatUltra ? value : { ...value, chatUltra }) : undefined}
          update={(patch) => setRole(role.key, patch)}
        />
        <Show when={isChat}>
          <Show when={teamSupported()} fallback={
            <div class="mt-2 text-xs text-muted-foreground">
              <Show when={draft().chatUltra}><p>{text("chat_ultra_default_description")}</p></Show>
              <p>{text("chat_legacy_team_help")}</p>
            </div>
          }>
            <div class="mt-2 flex items-center gap-3">
              <Switch id={teamId} checked={draft().chatUltra || draft().chatTeam === true} disabled={saving()}
                aria-label={text("chat_team_default")} aria-describedby={teamId + "-help"}
                onCheckedChange={chatTeam => setDraft(current => ({ ...current, chatUltra: false, chatTeam }))} />
              <div>
                <label for={teamId} class="cursor-pointer text-[13px] font-medium">{text("chat_team_default")}</label>
                <p id={teamId + "-help"} class="text-xs text-muted-foreground">
                  {draft().chatUltra
                    ? text("chat_team_restore_effort", { level: text(EFFORTS.find(item => item.value === value().reasoningEffort)?.label ?? "auto_7eb336e4") })
                    : text("chat_team_default_help")}
                </p>
              </div>
            </div>
          </Show>
        </Show>
      </div>
    )
  }
  const assigned = createMemo(() => taskPurposes.filter(({ key }) => {
    const ref = draft().roles[key]
    return !!ref.provider || !!ref.model.trim() || hasRoleIssue(state().providerRepairIssues, key)
  }))
  const availableTasks = createMemo(() => taskPurposes.filter((role) => !assigned().includes(role)))
  const configuredCount = () => assigned().length + Object.keys(draft().subagentModels).length
  const hasAdvancedIssue = () => taskPurposes.some(({ key }) => hasRoleIssue(state().providerRepairIssues, key))
    || Object.keys(draft().subagentModels).some((name) => hasSubagentIssue(state().providerRepairIssues, name))
  createEffect(hasAdvancedIssue, (requiresRepair) => { if (requiresRepair) setRoutesOpen(true) })

  return (
    <Show when={canManage()}>
      <section class="provider-defaults">
        <div class="preference-hero" role="group" aria-label={text("common_model_purposes_4ad51f49")}>
          <div class="preference-scene" aria-hidden="true"><ProviderLandscape /></div>
          <div class="preference-content">
            <h3 class="flex items-center gap-2 text-sm font-medium">
              <MessageCircle class="size-4 shrink-0" aria-hidden="true" />
              {text("provider_pref_chat")}
            </h3>
            {roleEditor(chatPurpose)}
          </div>
        </div>
        <Show when={firstSetup()}>
          <p class="mx-5 my-3 text-sm text-muted-foreground">{text("model_probe_description")}</p>
        </Show>
        <Show when={hasCompatibilityRouteIssue(state().providerRepairIssues) || compatibilitySync()}>
          <p role="alert" class="mx-5 my-3 rounded-md border border-amber-500/50 p-2 text-xs text-amber-700 dark:text-amber-300">
            {text("provider_routing_is_not_synchronized_with_chat_preferen_23f833cd")}
          </p>
        </Show>
        <details class="preference-tasks" open={routesOpen()} onToggle={(event) => setRoutesOpen(event.currentTarget.open)}>
          <summary>
            <Split class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            {text("provider_by_task")}
            <span class="ms-auto"></span>
            <Show when={configuredCount()} fallback={<span class="text-xs text-muted-foreground">{text("provider_pref_none")}</span>}>
              <span class="preference-assigned">
                <For each={assigned().slice(0, 2)}>{(role) => {
                  const Icon = taskIcons[role.key]
                  return <span class="flex min-w-0 items-center gap-1.5"><Icon class="size-4 shrink-0" />
                    <span class="truncate">{text(role.key === "fast" ? "quick_task" : role.key === "vision" ? "provider_pref_vision" : role.label)}</span>
                  </span>
                }}</For>
              </span>
              <span class={cn("text-xs text-muted-foreground", configuredCount() === assigned().length && configuredCount() <= 2 && "preference-count")}>
                {text("provider_pref_count", { n: configuredCount() })}
              </span>
            </Show>
            <ChevronRight class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          </summary>
          <p class="mb-2 settings-help">{text("provider_routes_hint")}</p>
          <Show when={availableTasks().some((role) => role.key === "vision")}>
            <div class="mb-2 flex flex-wrap items-center gap-2 text-sm">
              <span tabindex={-1} ref={(node) => tasks?.arrive("vision", node)}>{text("vision_209c47b5")}</span>
              <TaskLink task="images" />
            </div>
          </Show>
          <div role="group" class="divide-y" aria-label={text("advanced_model_purposes_c23c6a8e")}>
            <For each={assigned()}>{roleEditor}</For>
          </div>
          <Show when={Object.keys(draft().subagentModels).length}>
            <div class="mt-3 space-y-2">
              <div class="text-xs font-medium text-muted-foreground">{text("subagent_model_mapping_4238aed0")}</div>
              <For each={Object.keys(draft().subagentModels)}>{(name) => {
                const value = () => draft().subagentModels[name]
                return (
                  <div class={cn("rounded-md", hasSubagentIssue(state().providerRepairIssues, name) && "border border-amber-500/50 bg-amber-500/5 p-1")}>
                    <span class="mb-1 block truncate text-xs text-muted-foreground" title={name}>{name}</span>
                    <ModelFields subagent value={value()} instances={snapshot()?.instances ?? []} models={modelsFor(value().provider)}
                      providerLabel={text("subagent_provider_7c3689a7", { v0: name })}
                      modelLabel={text("subagent_model_f8fb17fb", { v0: name })}
                      effortLabel={text("subagent_reasoning_level_f14c2262", { v0: name })}
                      disabled={saving()} update={(patch) => setSubagent(name, patch)} />
                  </div>
                )
              }}</For>
            </div>
          </Show>
          <Show when={availableTasks().length}>
            <div class="mt-3">
              <AddTask tasks={availableTasks()} choices={choices()} disabled={saving()} onAdded={(role, value) => setRole(role.key, value)} />
            </div>
          </Show>
          <details class="settings-disclosure mt-1">
            <summary>{text("provider_pref_inherit")}</summary>
            <For each={taskPurposes}>{(role) => {
              const inherited = () => !draft().roles[role.key].provider && Object.hasOwn(RESOLVED_FIELDS, role.key)
                ? resolvedModels()[RESOLVED_FIELDS[role.key as keyof typeof RESOLVED_FIELDS]] : undefined
              return <div class="mb-2 text-xs leading-5 text-muted-foreground">
                <b class="me-2 font-medium text-foreground">{text(role.label)}</b>{text(role.description)}
                <Show when={inherited()}>{(model) =>
                  <p class="break-all">{text("model_inherited_effective", { v0: model() })}</p>
                }</Show>
              </div>
            }}</For>
          </details>
        </details>
        <Show when={error()}>
          <p role="alert" class="mx-5 my-2 text-xs text-destructive">{error()}</p>
          <Show when={chatConflict()}>
            <Button size="sm" disabled={saving()} onClick={() => void reloadChat()}>
              {text("settings_reload_chat_default")}
            </Button>
          </Show>
        </Show>
        <div class="flex items-center justify-end gap-2 border-t px-5 py-3" hidden={!dirty() && !compatibilitySync() && !saving() && !saved() && !firstSetup()}>
          <Show when={saved()}><span class="text-xs text-emerald-500">{text("saved_1bd91a7d")}</span></Show>
          <Button size="sm" onClick={() => void save()} disabled={saving() || (!dirty() && !compatibilitySync() && !canRecheck())}>
            {firstSetup() ? text(saving() ? "model_probe_verifying" : "model_probe_and_use")
              : text(saving() ? "saving_ff509c9b" : "save_preferences_f96c9903")}
          </Button>
        </div>
      </section>
    </Show>
  )
}
