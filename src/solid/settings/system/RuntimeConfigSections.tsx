import { RefreshCw } from "@lucide/solid"
import { createEffect, createMemo, createSignal, createUniqueId, For, onCleanup, onSettled, Show } from "solid-js"
import { backendSupports, onBackendFeatures } from "@/lib/backendFeatures"
import { createExternalSnapshot } from "../../chat/snapshots"
import { apiClient, getErrorMessage } from "@services/api"
import type { BambooSubagentsConfig } from "@services/common/ServiceFactory"
import { createUiText } from "../../shell/uiText"
import { Button } from "../../ui/button"
import { Input } from "../../ui/input"
import { Select } from "../../ui/select"
import { Switch } from "../../ui/switch"
import type { ContextManagementStrategy, SaveSystemSection, SystemBambooConfig } from "./createSystemConfig"
import { createRetrievalWindow, RetrievalWindowSettings } from "./RetrievalWindowSettings"
import { createField } from "./draft"
import { createSystemAction, SaveSection, SettingToggle, StatusLine, SystemSection } from "./SystemFields"

type ConfigProps = { config: SystemBambooConfig; saveSection: SaveSystemSection }

export function ProxySettings(props: ConfigProps) {
  const text = createUiText()
  const http = createField(() => props.config.http_proxy)
  const https = createField(() => props.config.https_proxy)
  const action = createSystemAction()
  return (
    <SystemSection title={text("agent_5e84ea61")}>
      <label class="block space-y-1 text-xs text-muted-foreground">
        {text("http_proxy_fe51a8c8")}
        <Input placeholder="http://proxy.example.com:8080" disabled={action.busy()} value={http.value() ?? ""} onInput={(event) => http.set(event.currentTarget.value)} />
      </label>
      <label class="block space-y-1 text-xs text-muted-foreground">
        {text("https_proxy_67047f31")}
        <Input placeholder="https://proxy.example.com:8080" disabled={action.busy()} value={https.value() ?? ""} onInput={(event) => https.set(event.currentTarget.value)} />
      </label>
      <SaveSection action={action} disabled={!http.dirty() && !https.dirty()} onSave={() => { void action.run(async () => {
        await props.saveSection({
          ...(http.dirty() && { http_proxy: (http.value() ?? "").trim() }),
          ...(https.dirty() && { https_proxy: (https.value() ?? "").trim() }),
        }, { http_proxy: http.base(), https_proxy: https.base() })
        http.clear()
        https.clear()
      }) }} />
    </SystemSection>
  )
}

const strategies = [
  { value: "summary", label: "context_full_summary_label", description: "context_full_summary_description", unconfirmed: "the_backend_has_not_confirmed_the_summary_policy_it_is__a1931a8d" },
  { value: "message_summary", label: "context_message_summary_label", description: "context_message_summary_description", unconfirmed: "context_message_summary_unconfirmed" },
  { value: "retrieval_window", label: "context_retrieval_window_label", description: "context_retrieval_window_description", unconfirmed: "the_backend_has_not_confirmed_the_retrieval_window_poli_f71a7519" },
  { value: "state_first", label: "context_state_first_label", description: "context_state_first_description", unconfirmed: "context_state_first_unconfirmed" },
] as const

const defaultStrategy = "retrieval_window"

function readStrategy(config: SystemBambooConfig) {
  const value = config.effective_context_strategy ?? config.context_management?.strategy
  return value === undefined ? defaultStrategy : strategies.find((option) => option.value === value)?.value
}

export function ContextManagementSettings(props: ConfigProps) {
  const text = createUiText()
  const supportsStateFirst = createExternalSnapshot(onBackendFeatures, () => backendSupports("context_state_first"))
  const choices = () => strategies.filter(option => option.value !== "state_first" || supportsStateFirst() || props.config.context_management?.strategy === "state_first")
  const groupId = createUniqueId()
  const initial = readStrategy(props.config) ?? defaultStrategy
  const [selected, setSelected] = createSignal<ContextManagementStrategy>(initial)
  const [persisted, setPersisted] = createSignal(initial)
  const [persistedAsyncSummary, setPersistedAsyncSummary] = createSignal(props.config.features?.async_message_summary)
  const [asyncSummary, setAsyncSummary] = createSignal(persistedAsyncSummary() === true)
  // A hidden retrieval draft still owns the original base across strategy switches.
  let strategyBase = props.config.context_management
  const retrieval = createRetrievalWindow(strategyBase?.retrieval_window)
  const editingRetrieval = () => selected() === "retrieval_window" && retrieval.dirty()
  createEffect(() => props.config, (snapshot) => {
    const strategy = readStrategy(snapshot)
    if (strategy) {
      if (!retrieval.dirty() && (selected() === persisted() || selected() === strategy)) {
        setSelected(strategy)
        strategyBase = snapshot.context_management
      }
      retrieval.setPersisted(snapshot.context_management?.retrieval_window)
      setPersisted(strategy)
    }
    const enabled = snapshot.features?.async_message_summary
    if (asyncSummary() === (persistedAsyncSummary() === true)) setAsyncSummary(enabled === true)
    setPersistedAsyncSummary(enabled)
  })
  const canEditAsyncSummary = () =>
    selected() === "message_summary" && persisted() === "message_summary" && typeof persistedAsyncSummary() === "boolean"
  const asyncSummaryChanged = () => canEditAsyncSummary() && asyncSummary() !== persistedAsyncSummary()
  const action = createSystemAction()

  const editContext = () => {
    if (!retrieval.dirty() && selected() === persisted()) strategyBase = props.config.context_management
    action.setMessage(null)
  }
  const save = () => {
    if (asyncSummaryChanged()) {
      const enabled = asyncSummary()
      return action.run(async () => {
        const result = await props.saveSection({ features: { async_message_summary: enabled } })
        if (result.features?.async_message_summary !== enabled) throw new Error(text("context_async_summary_unconfirmed"))
        setPersistedAsyncSummary(enabled)
      })
    }
    const strategy = selected()
    return action.run(async () => {
      const patch = strategy === "state_first"
        ? retrieval.requiredPolicy()
        : strategy === "retrieval_window" ? retrieval.changes(persisted() !== "retrieval_window") : undefined
      const context = patch && Object.keys(patch).length ? { strategy, retrieval_window: patch } : { strategy }
      const result = await props.saveSection({ context_management: context }, { context_management: strategyBase })
      // Missing settings imply the default on load, but cannot confirm a write.
      const confirmed = result.effective_context_strategy ?? result.context_management?.strategy
      if (confirmed !== strategy) throw new Error(text(strategies.find((option) => option.value === strategy)!.unconfirmed))
      const saved = result.context_management?.retrieval_window
      if (patch && !retrieval.confirmed(patch, saved)) throw new Error(text("context_retrieval_unconfirmed"))
      retrieval.accept(saved)
      strategyBase = result.context_management
      setPersisted(confirmed)
    }, "compact_status_strategy_saved")
  }

  return (
    <SystemSection title={text("context_management_29dde6e6")}>
      <div role="radiogroup" aria-label={text("context_management_29dde6e6")} class="space-y-2">
        <For each={choices()}>{(option) => (
          <label class={`flex cursor-pointer items-start gap-3 rounded-md border p-3 ${selected() === option.value ? "border-primary/40 bg-primary/5" : "border-border"}`}>
            <input type="radio" name={groupId} value={option.value} checked={selected() === option.value} disabled={action.busy()}
              aria-labelledby={`${groupId}-${option.value}-label`} aria-describedby={`${groupId}-${option.value}-description`}
              class="mt-0.5 size-4 shrink-0" style={{ "accent-color": "var(--primary)" }}
              onChange={() => {
                editContext()
                setSelected(option.value)
              }} />
            <span class="min-w-0 space-y-1">
              <span id={`${groupId}-${option.value}-label`} class="block text-sm">{text(option.label)}</span>
              <span id={`${groupId}-${option.value}-description`} class="block text-xs leading-relaxed text-muted-foreground">{text(option.description)}</span>
            </span>
          </label>
        )}</For>
      </div>
      <Show when={canEditAsyncSummary()}>
        <SettingToggle label={text("context_async_summary_label")} description={text("context_async_summary_description")}
          checked={asyncSummary()} disabled={action.busy()}
          onChange={(enabled) => { setAsyncSummary(enabled); action.setMessage(null) }} />
      </Show>
      <p class="text-xs leading-relaxed text-muted-foreground">{text("no_restart_is_needed_changes_apply_to_the_next_run_acti_24de7c6e")}</p>
      <Show when={selected() === "retrieval_window"}>
        <RetrievalWindowSettings draft={retrieval} disabled={action.busy()} onEdit={editContext} />
        <p class="rounded-md bg-muted px-2 py-1.5 text-xs leading-relaxed text-muted-foreground">{text("sessions_with_existing_summaries_are_not_converted_auto_d1b0f8c0")}</p>
      </Show>
      <SaveSection action={action} disabled={(selected() === persisted() && !asyncSummaryChanged() && !editingRetrieval())
        || (selected() === "retrieval_window" && !retrieval.canSave(persisted() === "retrieval_window"))} onSave={() => { void save() }} />
    </SystemSection>
  )
}

export function MemorySettings(props: ConfigProps) {
  const text = createUiText()
  const enabled = createField(() => props.config.memory?.auto_dream_enabled)
  const seconds = createField(() => props.config.memory?.auto_dream_interval_secs?.toString())
  const action = createSystemAction()
  const save = () => action.run(async () => {
    const interval = Number(seconds.value() ?? 1800)
    if (!Number.isInteger(interval) || interval < 60) throw new Error(text("interval_must_be_an_integer_of_at_least_60_seconds_2e4fa5c6"))
    await props.saveSection({ memory: {
      ...(enabled.dirty() && { auto_dream_enabled: enabled.value() }),
      ...(seconds.dirty() && { auto_dream_interval_secs: interval }),
    } }, { memory: enabled.base() !== undefined || seconds.base() !== undefined ? {
      auto_dream_enabled: enabled.base(),
      auto_dream_interval_secs: seconds.base() === undefined ? undefined : Number(seconds.base()),
    } : undefined })
    enabled.clear()
    seconds.clear()
  })
  return (
    <SystemSection title={text("memory_7a6335b3")}>
      <SettingToggle label={text("automatic_organization_auto_dream_1e2006e6")}
        description={text("organize_session_memory_periodically_in_the_background_95c196c4")} disabled={action.busy()} checked={enabled.value() ?? true} onChange={enabled.set} />
      <label class="flex items-center justify-between gap-2 text-sm">
        {text("organization_interval_seconds_0a821075")}
        <Input class="w-28 text-right" inputmode="numeric" placeholder="1800" disabled={action.busy()} value={seconds.value() ?? "1800"} onInput={(event) => seconds.set(event.currentTarget.value)} />
      </label>
      <SaveSection action={action} disabled={!enabled.dirty() && !seconds.dirty()} onSave={() => { void save() }} />
    </SystemSection>
  )
}

export function SubagentSettings(props: ConfigProps) {
  const text = createUiText()
  const concurrency = createField(() => String(props.config.subagents?.max_concurrent ?? ""))
  const totalSeconds = createField(() => String(props.config.subagents?.max_total_secs ?? ""))
  const idleSeconds = createField(() => String(props.config.subagents?.max_idle_secs ?? ""))
  const action = createSystemAction()
  const save = () => action.run(async () => {
    const patch: BambooSubagentsConfig = {}
    const base: BambooSubagentsConfig = {}
    const edits = [
      ["max_concurrent", concurrency, "concurrency_must_be_an_integer_of_at_least_1_9240ee0f"],
      ["max_total_secs", totalSeconds, "subagent_time_limit_invalid"],
      ["max_idle_secs", idleSeconds, "subagent_time_limit_invalid"],
    ] as const
    for (const [field, input, message] of edits) {
      if (!input.dirty()) continue
      const draft = input.value()
      base[field] = input.base() ? Number(input.base()) : null
      const value = draft.trim() ? Number(draft) : null
      if (value !== null && (!Number.isSafeInteger(value) || value < 1)) throw new Error(text(message))
      if (value !== (props.config.subagents?.[field] ?? null)) patch[field] = value
    }
    if (Object.keys(patch).length) {
      const saved = (await props.saveSection({ subagents: patch }, { subagents: base })).subagents
      const timeFields = ["max_total_secs", "max_idle_secs"] as const
      if (timeFields.some((field) => patch[field] !== undefined && (saved?.[field] ?? null) !== patch[field])) {
        throw new Error(text("subagent_time_limits_unconfirmed"))
      }
    }
    concurrency.clear()
    totalSeconds.clear()
    idleSeconds.clear()
  })
  return (
    <SystemSection title={text("sub_agent_acd37b4c")}>
      <label class="flex items-center justify-between gap-2">
        <div>
          <div class="text-sm">{text("maximum_concurrency_dd9fd5ce")}</div>
          <div class="text-xs text-muted-foreground">{text("maximum_simultaneous_subagent_processes_leave_blank_for_c6efded8")}</div>
        </div>
        <Input class="w-24 text-right" inputmode="numeric" placeholder="8" disabled={action.busy()}
          value={concurrency.value()}
          onInput={(event) => concurrency.set(event.currentTarget.value)} />
      </label>
      <label class="flex items-center justify-between gap-2 text-sm">
        {text("subagent_total_time_seconds")}
        <Input class="w-24 text-right" inputmode="numeric" placeholder="3600" disabled={action.busy()}
          value={totalSeconds.value()}
          onInput={(event) => totalSeconds.set(event.currentTarget.value)} />
      </label>
      <label class="flex items-center justify-between gap-2 text-sm">
        {text("subagent_idle_time_seconds")}
        <Input class="w-24 text-right" inputmode="numeric" placeholder="900" disabled={action.busy()}
          value={idleSeconds.value()}
          onInput={(event) => idleSeconds.set(event.currentTarget.value)} />
      </label>
      <p class="text-xs text-muted-foreground">{text("subagent_time_limits_defaults")}</p>
      <SaveSection action={action}
        disabled={!concurrency.dirty() && !totalSeconds.dirty() && !idleSeconds.dirty()}
        onSave={() => { void save() }} />
    </SystemSection>
  )
}

const normalizeNames = (names: string[]) => [...new Set(names.map((name) => name.trim()).filter(Boolean))].sort()

export function ToolSettings(props: ConfigProps) {
  const text = createUiText()
  const edited = createField(() => props.config.tools?.disabled)
  const [available, setAvailable] = createSignal<string[]>([])
  const disabled = createMemo(() => normalizeNames(edited.value() ?? []))
  const saved = createMemo(() => normalizeNames(edited.base() ?? []))
  const [loadError, setLoadError] = createSignal<string | null>(null)
  const [loading, setLoading] = createSignal(false)
  const action = createSystemAction()
  const names = createMemo(() => normalizeNames([...available(), ...disabled()]))
  const selected = createMemo(() => new Set(disabled()))
  const dirty = () => saved().length !== disabled().length || saved().some((name, index) => name !== disabled()[index])
  let request: AbortController | undefined

  const loadTools = async () => {
    request?.abort()
    const read = new AbortController()
    request = read
    setLoading(true)
    setLoadError(null)
    try {
      const result = await apiClient.get<{ tools: string[] }>("bamboo/tools", { signal: read.signal })
      if (!read.signal.aborted) setAvailable(normalizeNames(result.tools))
    } catch (error) {
      if (!read.signal.aborted) setLoadError(getErrorMessage(error))
    } finally {
      if (!read.signal.aborted) setLoading(false)
    }
  }
  onSettled(() => { void loadTools() })
  onCleanup(() => { request?.abort() })

  const toggle = (name: string, enabled: boolean) => {
    const next = new Set(disabled())
    if (enabled) next.delete(name)
    else next.add(name)
    edited.set(normalizeNames([...next]))
  }
  const save = () => action.run(async () => {
    const requested = disabled()
    await props.saveSection({ tools: { disabled: requested } }, { tools: { disabled: edited.base() } })
    edited.clear()
  })

  return (
    <SystemSection title={text("tool_5ca6730d")}>
      <p class="text-xs text-muted-foreground">{text("disabled_tools_are_removed_globally_from_models_availab_566d0b52")}</p>
      <div class="flex items-center justify-end">
        <Button variant="ghost" size="icon" disabled={loading()} aria-label={text("reload_tool_list_979c8a01")} onClick={() => { void loadTools() }}>
          <RefreshCw class="size-3.5" />
        </Button>
      </div>
      <Show when={loadError()}><p role="alert" class="text-xs text-destructive">{text("could_not_load_tool_list_875327bd")}{loadError()}</p></Show>
      <Show when={names().length > 0} fallback={<p class="text-xs text-muted-foreground">{text(loading() ? "loading_4927a53b" : "no_tools_yet_dae2b2c5")}</p>}>
        <ul class="max-h-56 space-y-1.5 overflow-y-auto pr-1">
          <For each={names()}>{(name) => (
            <li class="flex items-center justify-between gap-2">
              <code class="truncate font-mono text-xs">{name}</code>
              <Switch aria-label={name} disabled={action.busy()} checked={!selected().has(name)} onCheckedChange={(enabled) => toggle(name, enabled)} />
            </li>
          )}</For>
        </ul>
      </Show>
      <SaveSection action={action} disabled={!dirty()} onSave={() => { void save() }} />
    </SystemSection>
  )
}

type FallbackMode = "placeholder" | "error" | "ocr"
const fallbackMode = (value: string | undefined): FallbackMode => value === "error" || value === "ocr" ? value : "placeholder"

export function ImageHookSettings(props: ConfigProps) {
  const text = createUiText()
  const state = () => ({ enabled: props.config.hooks?.image_fallback?.enabled === true, mode: fallbackMode(props.config.hooks?.image_fallback?.mode) })
  const action = createSystemAction()
  const options = createMemo(() => [
    { value: "placeholder", label: text("replace_with_placeholder_text_a3640565") },
    { value: "error", label: text("return_an_error_3d9f8301") },
    { value: "ocr", label: text("extract_text_with_ocr_f28621fc") },
  ])
  const apply = (enabled: boolean, mode: FallbackMode) => action.run(async () => {
    const previous = state()
    const change = enabled !== previous.enabled ? { enabled } : { mode }
    await props.saveSection({ hooks: { image_fallback: change } })
  })
  return (
    <SystemSection hideHeading title={text("image_preflight_fallback_db10bcdd")}>
      <SettingToggle label={text("image_preflight_fallback_db10bcdd")}
        description={text("choose_how_to_handle_images_when_the_model_does_not_sup_91164dd4")} checked={state().enabled}
        disabled={action.busy()} onChange={(enabled) => { void apply(enabled, state().mode) }} />
      <div class="flex items-center justify-between gap-2">
        <span class="text-sm">{text("fallback_method_7d710102")}</span>
        <Select label={text("fallback_method_7d710102")} class="w-44" options={options()} value={state().mode}
          disabled={!state().enabled || action.busy()} onValueChange={(mode) => { void apply(state().enabled, fallbackMode(mode)) }} />
      </div>
      <StatusLine message={action.message()} />
    </SystemSection>
  )
}
