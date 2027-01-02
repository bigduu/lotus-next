import { createEffect, createMemo, createSignal, createUniqueId, For, onSettled, Show, untrack } from "solid-js"
import {
  getRuntimeModelIds, PROVIDER_KINDS, PROVIDER_LABELS, type DefaultsConfig,
  type NewProviderKind, type ProviderInstance,
} from "@shared/types/providerConfig"
import type { JSX } from "@solidjs/web"
import { ArrowRight, ChevronLeft, Pencil, SlidersHorizontal } from "@lucide/solid"
import type { ProviderModelDescriptor } from "@shared/types/providerModelRef"
import { ProviderInstanceMutationError } from "@shared/store/appStore/slices/providerState"
import { validateProviderBaseUrl, type ProviderBaseUrlIssue } from "@services/config/providerBaseUrl"
import { restoreCommandFocus } from "@/lib/commandFocusReturn"
import { VENDOR_PRESETS } from "@/lib/providerPresets"
import { watchProviderDraft } from "../shell/settingsLeave"
import { useBambooCapabilities } from "../bootstrap/Root"
import { createUiText } from "../shell/uiText"
import { Button } from "../ui/button"
import { Input } from "../ui/input"
import { Switch } from "../ui/switch"
import { Textarea } from "../ui/textarea"
import { Select } from "../ui/select"
import { EditableModelCombobox } from "./EditableModelCombobox"
import {
  openAiProtocolCapability, protocolLabel,
  buildPayload, instanceEdit, draftFromInstance, redactProviderError, str, type Draft, type InstanceSavePayload,
} from "./instanceDraft"
import { RuntimeModelsEditor, type ModelDiscoveryNotice } from "./RuntimeModelsEditor"
import { ProviderMark } from "./ProviderArt"
import { addressOrigin, BaseUrlField, CredentialField, defaultBase, presetFields, presetFor, requestBase, RequestPreview } from "./ProviderConnection"
import "./providerConnection.css"

const UNSET = "__unset__"
const magpieHeader = { "X-Magpie-Session": { type: "format", template: "{session_affinity}" } }
const magpieOverrides = JSON.stringify({ common: { headers: magpieHeader } }, null, 2)
const REASONING = [
  ["none", "reasoning_none"], ["low", "low_aa9e366f"], ["medium", "medium_a567bdaa"],
  ["high", "high_b1c27820"], ["xhigh", "extra_high_392d0dce"], ["max", "max_9730c15f"],
] as const
export type InstanceSaveIntent = "discover" | "manual" | "connection" | "models"

interface InstanceEditorProps {
  instance: ProviderInstance | null
  onSave: (payload: InstanceSavePayload, intent?: InstanceSaveIntent, chatModel?: string) => Promise<void>
  step?: "connection" | "models"
  preset?: string
  initialSource?: "upstream" | "manual"
  onStepChange?: (step: "connection" | "models") => void
  chatSlot?: (models: readonly string[]) => JSX.Element
  infoSlot?: (id: string) => JSX.Element
  chatModel?: string
  modelSaveLabel?: string
  disableModelSave?: boolean
  modelsCommitted?: boolean
  onCancel: () => void
  locked?: boolean
  submitLabel?: string
  modelOptions?: readonly ProviderModelDescriptor[]
  initialRuntimeModels?: readonly string[]
  defaults?: DefaultsConfig
  onFetchModels?: () => void
  fetchingModels?: boolean
  fetchModelsNotice?: ModelDiscoveryNotice
}

function Field(props: {
  label: string; value: string; onChange: (value: string) => void; type?: string; placeholder?: string
}) {
  return (
    <label class="block">
      <span class="conn-label">{props.label}</span>
      <Input type={props.type ?? "text"} autocomplete={props.type === "password" ? "new-password" : undefined} value={props.value} placeholder={props.placeholder}
        onInput={(event) => props.onChange(event.currentTarget.value)} />
    </label>
  )
}

export function InstanceEditor(props: InstanceEditorProps) {
  const text = createUiText()
  const protocolSupported = useBambooCapabilities().includes(openAiProtocolCapability)
  const standalone = () => props.step === undefined
  const onModels = () => props.step === "models"
  const [editingFromModels, setEditingFromModels] = createSignal(false)
  let validateModels: (() => boolean) | undefined
  let source = untrack(() => props.instance)
  const readSource = () => {
    const value = draftFromInstance(props.instance)
    if (!props.instance && props.preset) Object.assign(value, presetFields(props.preset, protocolSupported))
    if (props.initialRuntimeModels) value.runtimeModels = [...props.initialRuntimeModels]
    return value
  }
  let initial = untrack(readSource)
  const [draft, setDraft] = createSignal(initial)
  const [presetId, setPresetId] = createSignal(untrack(() => source ? presetFor(initial) : props.preset ?? ""))
  const [clearedOnChange, setClearedOnChange] = createSignal(false)
  createEffect(() => props.instance, (instance) => {
    if (!instance || instance === source || !source) return
    // Freeze the base while a draft is dirty. A live file edit must not be
    // silently adopted as the comparison base of an unsaved user change.
    if (JSON.stringify(draft()) !== JSON.stringify(initial)) return
    source = instance
    initial = readSource()
    setPresetId(presetFor(initial))
    setDraft(initial)
  })
  // Admission is a separate server write from the first-chat probe. If the
  // probe fails, retry only the preference against the admitted model list.
  createEffect(() => props.modelsCommitted, (committed) => {
    if (!committed || !props.instance) return
    source = props.instance
    initial = readSource()
    setDraft(initial)
  })
  const [offlineId, setOfflineId] = createSignal("")
  const offline = () => props.step === "connection" && !draft().enabled && !editingFromModels()
  watchProviderDraft(() => {
    if (offline() && offlineId().trim()) return true
    const current = draft()
    return (Object.keys(current) as (keyof Draft)[]).some((key) => {
      if (key === "runtimeModels" || key === "modelCapabilities") {
        return JSON.stringify(initial[key]) !== JSON.stringify(current[key])
      }
      return initial[key] !== current[key]
    })
  })
  const [advanced, setAdvanced] = createSignal(!!initial.requestOverridesJson || !!initial.responsesOnlyModels ||
    initial.fastModel !== null || initial.visionModel !== null)
  const [saving, setSaving] = createSignal(false)
  const [error, setError] = createSignal<string | null>(null)
  const [baseUrlIssue, setBaseUrlIssue] = createSignal<ProviderBaseUrlIssue | "required">()
  const [hasCustomName, setHasCustomName] = createSignal(false)
  const titleId = createUniqueId()
  const presetHintId = createUniqueId()
  const baseUrlId = createUniqueId()
  const litellmId = createUniqueId()
  let heading: HTMLHeadingElement | undefined
  let progress!: HTMLSpanElement
  let baseUrlInput: HTMLInputElement | undefined
  const locked = () => saving() || props.locked === true
  onSettled(() => { restoreCommandFocus(heading ?? null) })

  const changeDraft = (change: (current: Draft) => Draft) => {
    if (!locked()) { setDraft(change); setError(null) }
  }
  const patch = (changes: Partial<Draft>) => changeDraft((current) => ({ ...current, ...changes }))
  // Only replace an empty editor or our exact template. Never parse and
  // rewrite user rules, including differently cased headers or partial JSON.
  const hasTemplate = () => draft().requestOverridesJson.trim() === magpieOverrides
  const toggleTemplate = () => {
    if (hasTemplate()) patch({ requestOverridesJson: "" })
    else if (!draft().requestOverridesJson.trim()) patch({ requestOverridesJson: magpieOverrides })
  }
  const changeName = (label: string) => {
    if (locked()) return
    setHasCustomName(label.trim().length > 0)
    patch({ label })
  }
  const edit = () => props.instance !== null
  const type = () => draft().type
  const custom = () => presetId() === "custom"
  const preset = createMemo(() => VENDOR_PRESETS.find((candidate) => candidate.id === presetId()))
  // A cleared vendor address falls back to that vendor, never to the
  // official host of a compatible wire protocol.
  const effectiveDraft = (value = draft()) => !value.baseUrl.trim() && preset()
    ? { ...value, baseUrl: preset()!.base_url } : value
  const hasStoredKey = () => props.instance?.config.api_key_configured === true
  const serviceOrigin = (value: Draft) => addressOrigin(value.baseUrl.trim() || defaultBase[value.type])
  const changedOrigin = () => hasStoredKey() && serviceOrigin(initial) !== serviceOrigin(effectiveDraft())
  const protocolConfirmed = () => protocolSupported && draft().openaiProtocol !== null
  const automatic = () => draft().openaiProtocol === "legacy"
  const litellmWireTypes = () => props.instance?.experiments?.litellm_wire_types
  const connectionChanged = createMemo(() => {
    const config = props.instance?.config
    const value = draft()
    return !!config && (
      value.baseUrl.trim() !== str(config.base_url).trim() ||
      !!value.apiKey.trim() ||
      value.targetProvider !== str(config.target_provider)
    )
  })

  const updateAddress = (changes: Partial<Draft>, switching = false) => {
    if (locked()) return
    setBaseUrlIssue(undefined)
    const next = { ...draft(), ...changes }
    // A replacement key may only travel to the destination it was entered for.
    if (next.apiKey && (switching || serviceOrigin(effectiveDraft(next)) !== serviceOrigin(effectiveDraft()) || next.type !== type())) {
      next.apiKey = ""
      setClearedOnChange(true)
    }
    patch(next)
  }
  const applyPreset = (id: string) => {
    if (locked() || id === presetId()) return
    const fields = presetFields(id, protocolSupported)
    if (edit() && fields.type !== type()) return
    if (edit() || hasCustomName()) fields.label = draft().label
    if (edit()) delete fields.openaiProtocol
    setPresetId(id)
    updateAddress(fields, true)
  }
  const vendor = () => presetId().replace(/-anthropic$/, "")
  const dual = () => vendor() === "deepseek" || vendor() === "zhipu"
  const miniMax = () => presetId() === "minimax" || presetId() === "minimax-cn"
  const types = () => edit() ? [type()] : dual() ? ["openai", "anthropic"] as const
    : preset() ? [type()] : PROVIDER_KINDS
  const changeType = (value: string) => {
    if (locked() || edit() || value === type()) return
    if (dual()) applyPreset(value === "anthropic" ? vendor() + "-anthropic" : vendor())
    else if (custom() || !presetId()) updateAddress({ type: value as NewProviderKind })
    else applyPreset(value)
  }
  const providerTitle = () => custom() ? text("provider_conn_custom") : preset()?.label ?? PROVIDER_LABELS[type()]
  const presetOptions = () => [
    { value: "custom", label: text("provider_conn_custom") },
    ...PROVIDER_KINDS.map((id) => ({ value: id, label: PROVIDER_LABELS[id] })),
    ...VENDOR_PRESETS.map((entry) => ({ value: entry.id, label: entry.label })),
  ]

  const reportBaseUrlIssue = (issue: ProviderBaseUrlIssue | "required") => {
    setBaseUrlIssue(issue)
    queueMicrotask(() => baseUrlInput?.focus())
  }
  const addOffline = () => {
    const id = offlineId().trim()
    if (!id || locked()) return
    if (!draft().runtimeModels.includes(id)) patch({ runtimeModels: [...draft().runtimeModels, id] })
    setOfflineId("")
  }
  const editConnection = () => {
    setEditingFromModels(true)
    setError(null)
    props.onStepChange?.("connection")
  }
  const cancelConnection = () => {
    if (!editingFromModels()) return props.onCancel()
    const { runtimeModels, modelCapabilities, model } = draft()
    setDraft({ ...initial, runtimeModels, modelCapabilities, model })
    setPresetId(presetFor(initial))
    setBaseUrlIssue(undefined)
    setClearedOnChange(false)
    setError(null)
    props.onStepChange?.("models")
  }

  const submit = async (intent?: InstanceSaveIntent) => {
    if (locked()) return
    if (intent === "models" && (props.disableModelSave || validateModels?.() === false)) return
    const instance = props.instance
    const pending = effectiveDraft()
    // A connection save must not admit any in-progress model selections.
    const connectionOnly = props.step === "connection"
    const value = connectionOnly && !offline() ? {
      ...pending, model: initial.model, runtimeModels: initial.runtimeModels, modelCapabilities: initial.modelCapabilities,
    } : pending
    setError(null)
    if (offline() && offlineId().trim()) {
      setError(text("provider_picker_pending"))
      return
    }
    const urlIssue = !edit() && custom() && !value.baseUrl.trim() ? "required" : validateProviderBaseUrl(value.baseUrl)
    if (urlIssue) {
      if (onModels()) editConnection()
      reportBaseUrlIssue(urlIssue)
      return
    }
    setBaseUrlIssue(undefined)
    if (/^Bearer\s+/i.test(value.apiKey.trim())) {
      setError(text("provider_conn_secret"))
      return
    }
    if (instance) {
      const required = getRuntimeModelIds({
        ...instance,
        config: { fast_model: value.fastModel, vision_model: value.visionModel },
      }, props.defaults)
      const missing = required.find((model) => !value.runtimeModels.includes(model))
      if (missing) {
        setError(text("runtime_models_in_use", { model: missing }))
        return
      }
    }
    if (changedOrigin() && !value.apiKey.trim() && !value.clearKey) {
      setError(text("provider_origin_key_required"))
      return
    }
    const result = buildPayload(value, initial, edit(), hasStoredKey(), text)
    if ("error" in result) { setError(result.error); return }
    const opener = document.activeElement
    if (opener instanceof HTMLButtonElement && progress.closest("section")?.contains(opener)) {
      progress.focus({ preventScroll: true })
    }
    setSaving(true)
    try {
      if (source) result.payload.edit = instanceEdit(source, initial, result.payload)
      if (!intent) await props.onSave(result.payload)
      else if (intent === "models") await props.onSave(result.payload, intent, props.chatModel)
      else await props.onSave(result.payload, intent)

      // During a round trip back to connection settings, rebase confirmed
      // connection fields only. Preserve the original model conflict checks.
      if (connectionOnly && source && props.instance?.id === source.id) {
        const { runtimeModels, modelCapabilities, model } = pending
        const previous = source.config
        source = { ...props.instance, config: {
          ...props.instance.config, model: previous.model, runtime_models: previous.runtime_models,
          model_capabilities: previous.model_capabilities,
        } }
        initial = { ...readSource(), model: initial.model, runtimeModels: initial.runtimeModels, modelCapabilities: initial.modelCapabilities }
        setDraft({ ...initial, runtimeModels, modelCapabilities, model })
        setClearedOnChange(false)
      }
    } catch (caught) {
      if (caught instanceof ProviderInstanceMutationError) {
        if (caught.conflict) setError(text("settings_field_conflict"))
        else if (caught.baseUrlIssue) reportBaseUrlIssue(caught.baseUrlIssue)
        else setError(text("provider_save_rejected"))
      } else {
        setError(redactProviderError(caught, [value.apiKey.trim()]))
      }
    } finally {
      setSaving(false)
      queueMicrotask(() => {
        if (document.activeElement !== progress) return
        if (baseUrlIssue()) baseUrlInput?.focus()
        else if (error() && opener instanceof HTMLElement && opener.isConnected) opener.focus()
        else heading?.focus({ preventScroll: true })
      })
    }
  }

  const defaultModelOptions = createMemo(() => draft().runtimeModels.map((model): ProviderModelDescriptor =>
    props.modelOptions?.find((item) => item.reference.model === model) ?? {
      reference: { provider: props.instance?.id ?? "", model },
      display_name: model,
      provider_display_name: props.instance?.label ?? "",
      capabilities: { supports_tools: true, supports_vision: false, supports_reasoning: false },
      source: "manual",
    },
  ))

  const localDefault = () => (
    <EditableModelCombobox label={text("default_model_optional_d2c2a9cc")}
      value={draft().model} onChange={(model) => patch({ model })} models={defaultModelOptions()} disabled={locked()}
      placeholder={preset()?.suggested_models.join(", ") ?? text("default_unspecified_1c38331c")} />
  )

  const action = (intent: InstanceSaveIntent, label: string, secondary = false) => (
    <Button type="button" data-provider-action={intent} variant={secondary ? "outline" : "default"}
      onClick={() => void submit(intent)} disabled={locked() || (intent === "models" && (props.disableModelSave || (!draft().runtimeModels.length && !initial.runtimeModels.length)))}>
      {saving() && !secondary ? text("saving_ff509c9b") : label}
      <Show when={intent === "discover"}><ArrowRight class="size-4" /></Show>
    </Button>
  )

  const message = () => <Show when={error()}><p role="alert" class="text-xs leading-5 text-destructive wrap-anywhere">{error()}</p></Show>

  return (
    <section aria-labelledby={titleId} class="connection-editor min-w-0">
      <h3 id={titleId} ref={(element) => { heading = element }} tabindex={-1}
        class={standalone() ? "text-sm font-semibold" : "sr-only"}>
        {props.instance
          ? text("provider_editor_edit_heading", { name: props.instance.label.trim() || PROVIDER_LABELS[props.instance.type] })
          : text("provider_editor_add_heading")}
      </h3>
      <span data-provider-saving="" ref={(node) => { progress = node }} tabindex={-1} role="status" class="sr-only">
        {saving() ? text("saving_ff509c9b") : ""}
      </span>
      <fieldset disabled={locked()} aria-busy={saving() ? "true" : undefined} class="min-w-0">
        <Show when={!onModels()}>
          <div class="conn-layout">
            <div class="min-w-0 space-y-4">
              <div class="flex items-center gap-3 border-b pb-4">
                <div class="grid size-11 shrink-0 place-items-center rounded-xl bg-muted">
                  <ProviderMark type={type()} url={effectiveDraft().baseUrl} size={24} />
                </div>
                <div class="min-w-0 flex-1">
                  <Show when={!edit()} fallback={<div class="truncate text-[.9375rem] font-semibold">{draft().label || providerTitle()}</div>}>
                    <span id={presetHintId} class="sr-only">{text("vendor_preset_form_hint")}</span>
                    <Select label={text("vendor_preset_65edf224")} describedBy={presetHintId}
                      class="conn-vendor" value={presetId() || "custom"} disabled={locked()}
                      options={presetOptions()} onValueChange={applyPreset} />
                  </Show>
                  <span class="block truncate text-[.8125rem] text-muted-foreground">
                    {edit() ? providerTitle() : custom() ? text("provider_flow_gateway") : text("vendor_preset_65edf224")}
                  </span>
                </div>
                <Show when={edit()}><span class="conn-badge">{text("provider_conn_saved")}</span></Show>
              </div>

              <div class="conn-fields">
                <Field label={text("name_d44e9b3d")} value={draft().label} onChange={changeName}
                  placeholder={text("e_g_my_c85274e7", { v0: PROVIDER_LABELS[type()] })} />
                <div>
                  <Show when={miniMax()} fallback={
                    <>
                      <span class="conn-label">{text("provider_type_6c9c029c")}</span>
                      <Select selectOnly label={text("provider_type_6c9c029c")} class="w-full" value={type()}
                        disabled={types().length === 1 || locked()}
                        options={types().map((value) => ({ value, label: PROVIDER_LABELS[value] }))}
                        onValueChange={changeType} />
                    </>
                  }>
                    <span class="conn-label">{text("provider_conn_region")}</span>
                    <Select selectOnly label={text("provider_conn_region")} class="w-full" value={presetId()}
                      disabled={locked()} onValueChange={applyPreset}
                      options={presetOptions().filter(({ value }) => value.startsWith("minimax"))} />
                  </Show>
                </div>
              </div>

              <BaseUrlField value={draft().baseUrl} type={type()} presetId={presetId()} required={custom() && !edit()}
                inputId={baseUrlId} inputRef={(input) => { baseUrlInput = input }} issue={baseUrlIssue()}
                onChange={(baseUrl) => updateAddress({ baseUrl })} />
              <CredentialField draft={draft()} stored={hasStoredKey()} changedOrigin={changedOrigin()}
                standalone={standalone()} clearedOnChange={clearedOnChange()} onPatch={patch} />

              <Show when={type() === "openai"}>
                <Show when={protocolConfirmed()} fallback={
                  <Show when={!automatic()}>
                    <p class="text-xs text-muted-foreground">{text("provider_protocol_unconfirmed")}</p>
                  </Show>
                }>
                  <div>
                    <span class="conn-label">{text("provider_protocol")}</span>
                    <div class="conn-protocol" role="group" aria-label={text("provider_protocol")}>
                      <For each={["legacy", "responses", "chat_completions"] as const}>{(value) => (
                        <button type="button" aria-pressed={draft().openaiProtocol === value ? "true" : "false"}
                          aria-label={protocolLabel(value, text)} onClick={() => patch({ openaiProtocol: value })}>
                          {value === "legacy" ? text("auto_7eb336e4") : protocolLabel(value, text)}
                        </button>
                      )}</For>
                    </div>
                    <Show when={automatic() && initial.openaiProtocol !== "legacy"}>
                      <p role="status" class="conn-hint">{text("provider_protocol_reactivate")}</p>
                    </Show>
                  </div>
                </Show>
              </Show>
              <Show when={type() === "bodhi"}>
                <div>
                  <span class="mb-1 block text-xs text-muted-foreground">{text("upstream_target_optional_df6cf793")}</span>
                  <Select label={text("upstream_target_optional_df6cf793")} class="w-full"
                    value={draft().targetProvider || UNSET} disabled={locked()}
                    onValueChange={(value) => patch({ targetProvider: value === UNSET ? "" : value })}
                    options={[
                      { value: UNSET, label: text("not_set_2f5f1d6f") },
                      { value: "openai", label: "OpenAI" }, { value: "anthropic", label: "Anthropic" },
                      { value: "gemini", label: "Gemini" },
                    ]} />
                </div>
              </Show>

              <div class="flex items-center justify-between gap-3">
                <div>
                  <span class="block text-sm font-medium">{text("provider_conn_enable")}</span>
                  <span class="conn-hint">{text(draft().enabled ? "provider_conn_enable_hint" : "provider_conn_disable_hint")}</span>
                </div>
                <Switch aria-label={text("enable_this_instance_271435c3")} checked={draft().enabled} disabled={locked()}
                  onCheckedChange={(enabled) => patch({ enabled, clearKey: false })} />
              </div>
              <Show when={offline()}>
                <div>
                  <span class="conn-label">{text("runtime_models_custom_id")}</span>
                  <div class="flex gap-2">
                    <Input aria-label={text("runtime_models_custom_id")} value={offlineId()}
                      placeholder="vendor/custom-model" autocomplete="off" autocapitalize="off" spellcheck={false}
                      onInput={(event) => { setOfflineId(event.currentTarget.value); setError(null) }}
                      onKeyDown={(event) => {
                        if (event.key !== "Enter" || event.isComposing || event.keyCode === 229) return
                        event.preventDefault()
                        addOffline()
                      }} />
                    <Button type="button" variant="outline" class="h-10" disabled={!offlineId().trim()} onClick={addOffline}>
                      {text("runtime_models_add")}
                    </Button>
                  </div>
                  <div class="mt-2 flex max-h-32 flex-wrap gap-2 overflow-auto">
                    <For each={draft().runtimeModels}>{(model) => (
                      <label class="flex min-w-0 items-center gap-2 rounded-lg bg-muted px-2 py-1.5 text-xs">
                        <input type="checkbox" checked aria-label={model}
                          onChange={() => patch({ runtimeModels: draft().runtimeModels.filter((id) => id !== model) })} />
                        <span class="wrap-anywhere">{model}</span>
                      </label>
                    )}</For>
                  </div>
                </div>
              </Show>
              <div class="border-y">
                <button type="button" aria-expanded={advanced() ? "true" : "false"}
                  onClick={() => setAdvanced((value) => !value)} class="settings-expand !min-h-11 !w-full">
                  <SlidersHorizontal class="size-4 shrink-0" />{text("advanced_settings_44455611")}
                </button>
                <Show when={advanced()}>
                  <div class="space-y-3 py-3">
                    <div>
                      <span class="mb-1 block text-xs text-muted-foreground">{text("reasoning_level_optional_2191ceaa")}</span>
                      <Select label={text("reasoning_level_optional_2191ceaa")} class="w-full"
                        value={draft().reasoningEffort || UNSET} disabled={locked()}
                        onValueChange={(value) => patch({ reasoningEffort: value === UNSET ? "" : value })}
                        options={[{ value: UNSET, label: text("default_unspecified_1c38331c") },
                          ...REASONING.map(([value, label]) => ({ value, label: text(label) }))]} />
                    </div>
                    <Show when={draft().fastModel !== null || draft().visionModel !== null}>
                      <fieldset class="space-y-2 py-2">
                        <legend class="text-xs font-medium">{text("runtime_models_legacy_assignments")}</legend>
                        <p class="text-xs text-muted-foreground">{text("runtime_models_legacy_assignments_hint")}</p>
                        <Show when={draft().fastModel !== null}>
                          <Field label={text("runtime_models_legacy_fast_model")} value={draft().fastModel ?? ""}
                            onChange={(fastModel) => patch({ fastModel })} />
                        </Show>
                        <Show when={draft().visionModel !== null}>
                          <Field label={text("runtime_models_legacy_vision_model")} value={draft().visionModel ?? ""}
                            onChange={(visionModel) => patch({ visionModel })} />
                        </Show>
                      </fieldset>
                    </Show>
                    <Show when={type() === "openai" && (automatic() || draft().responsesOnlyModels)}>
                      <label class="block">
                        <span class="mb-1 block text-xs text-muted-foreground">{text("responses_only_models_optional_separate_with_spaces_com_ff7e394c")}</span>
                        <Show when={!automatic() && protocolConfirmed()}>
                          <span class="mb-1 block text-xs text-muted-foreground">{text("provider_protocol_inactive")}</span>
                        </Show>
                        <Textarea class="min-h-14 resize-y font-mono text-xs" value={draft().responsesOnlyModels}
                          readonly={!automatic()}
                          placeholder={"gpt-5.3-codex\ngpt-5*"}
                          onInput={(event) => patch({ responsesOnlyModels: event.currentTarget.value })} />
                      </label>
                    </Show>
                    <label class="block">
                      <span class="mb-1 block text-xs text-muted-foreground">{text("request_overrides_optional_json_6388420b")}</span>
                      <Textarea class="min-h-20 resize-y font-mono text-xs" value={draft().requestOverridesJson}
                        placeholder='{"common":{"headers":{"X-Custom":"value"}}}'
                        onInput={(event) => patch({ requestOverridesJson: event.currentTarget.value })} />
                    </label>
                    <Show when={type() !== "bodhi"}>
                      <details class="text-xs leading-relaxed">
                        <summary class="cursor-pointer font-medium">{text("provider_magpie_sessions")}</summary>
                        <p class="my-2 text-muted-foreground">{text("provider_magpie_sessions_hint")}</p>
                        <Show when={!draft().requestOverridesJson.trim() || hasTemplate()} fallback={
                          <div class="space-y-1">
                            <p>{text("provider_magpie_sessions_merge")}</p>
                            <code class="select-all break-all">{JSON.stringify(magpieHeader)}</code>
                          </div>
                        }>
                          <Button type="button" size="sm" variant="outline" disabled={locked()} onClick={toggleTemplate}>
                            {text(hasTemplate() ? "provider_magpie_sessions_remove" : "provider_magpie_sessions_insert")}
                          </Button>
                        </Show>
                      </details>
                    </Show>
                    <Show when={typeof litellmWireTypes() === "boolean"}>
                      <fieldset class="py-2">
                        <legend class="text-xs font-medium">{text("provider_experiments")}</legend>
                        <div class="flex items-start justify-between gap-3">
                          <div class="min-w-0 space-y-1">
                            <label for={litellmId} class="block text-sm font-medium">{text("provider_experiments_litellm")}</label>
                            <p id={`${litellmId}-hint`} class="text-xs text-muted-foreground">{text("provider_experiments_litellm_hint")}</p>
                          </div>
                          <Switch id={litellmId} aria-describedby={`${litellmId}-hint`} disabled={locked()}
                            checked={draft().litellmWireTypes ?? litellmWireTypes()}
                            onCheckedChange={(checked) => patch({ litellmWireTypes: checked === litellmWireTypes() ? undefined : checked })} />
                        </div>
                      </fieldset>
                    </Show>
                  </div>
                </Show>
              </div>
              <Show when={!standalone()}>
                {message()}
                <div class="conn-actions">
                  <Button type="button" variant="ghost" disabled={locked()} onClick={cancelConnection}>
                    <ChevronLeft class="size-4" />{text(edit() || props.submitLabel ? "cancel_2cd0f3be" : "provider_conn_back")}
                  </Button>
                  <Show when={!props.submitLabel} fallback={action("discover", props.submitLabel ?? "")}>
                    <Show when={draft().enabled} fallback={action("connection", text("provider_conn_save_disabled"))}>
                      <Show when={!editingFromModels()}>
                        {edit() ? action("connection", text("provider_conn_save_only"), true)
                          : action("manual", text("provider_conn_manual"), true)}
                      </Show>
                      {action("discover", text("provider_conn_discover"))}
                    </Show>
                  </Show>
                </div>
              </Show>
            </div>
            <Show when={type() !== "bodhi"}>
              <RequestPreview draft={effectiveDraft()} custom={custom() && !edit()} protocolConfirmed={protocolConfirmed()} note={preset()?.note} />
            </Show>
          </div>
        </Show>
        <Show when={standalone() || onModels() || editingFromModels()}>
          <div hidden={!standalone() && !onModels()}>
            <Show when={onModels()}>
              <div class="conn-summary">
                <span class="grid size-10 shrink-0 place-items-center rounded-lg bg-background">
                  <ProviderMark type={type()} url={effectiveDraft().baseUrl} size={22} />
                </span>
                <div class="min-w-0 flex-1">
                  <div class="flex flex-wrap items-center gap-2">
                    <b class="truncate text-[.9375rem] font-semibold">{draft().label || providerTitle()}</b>
                    <span class="conn-badge">{text(draft().enabled ? "provider_conn_saved" : "disabled_a8c3698b")}</span>
                  </div>
                  <div class="conn-hint wrap-anywhere">
                    {requestBase(draft(), false) || PROVIDER_LABELS[type()]}
                    <Show when={type() === "openai" && protocolConfirmed()}> · {protocolLabel(draft().openaiProtocol!, text)}</Show>
                  </div>
                </div>
                <Button type="button" variant="ghost" data-provider-action="edit-connection" onClick={editConnection}
                  aria-label={text("provider_conn_edit")} class="conn-link shrink-0 px-2">
                  <Pencil class="size-4" /><span>{text("provider_conn_edit")}</span>
                </Button>
              </div>
            </Show>
            <RuntimeModelsEditor
              value={draft().runtimeModels}
              onChange={(runtimeModels) => patch({ runtimeModels })}
              candidates={props.modelOptions ?? []}
              onFetchModels={props.instance?.enabled && !connectionChanged() && !locked() ? props.onFetchModels : undefined}
              fetchingModels={props.fetchingModels}
              fetchModelsNotice={props.fetchModelsNotice}
              fetchModelsHint={!edit() ? text("runtime_models_fetch_save_first")
                : props.instance?.enabled === false ? text("runtime_models_fetch_enable_first")
                  : connectionChanged() ? text("runtime_models_fetch_save_changes") : undefined}
              modelCapabilities={draft().modelCapabilities}
              onVisionChange={(model, supports_vision) => changeDraft((value) => ({
                ...value, modelCapabilities: {
                  ...value.modelCapabilities, [model]: { ...value.modelCapabilities[model], supports_vision },
                },
              }))}
              initialSource={props.initialSource}
              onEditConnection={props.onStepChange ? editConnection : undefined}
              validateRef={(validate) => { validateModels = validate }}
              exampleIds={preset()?.suggested_models}
              infoSlot={props.infoSlot}
              requiredModels={props.step && props.instance ? getRuntimeModelIds({ ...props.instance, config: {} }, props.defaults) : undefined}
              defaultsSlot={<Show when={!standalone()}>
                <div class="pt-3" hidden={!draft().runtimeModels.length && !draft().model}>
                  {props.chatSlot?.(draft().runtimeModels)}
                  <details class="settings-disclosure mt-2" open={Boolean(initial.model)}>
                    <summary class="!w-full">{text("provider_conn_default")}</summary>
                    {localDefault()}
                  </details>
                </div>
              </Show>}
              actionsSlot={<Show when={onModels()}>
                <div class="conn-model-actions">
                  {message()}
                  {action("models", props.modelSaveLabel ?? text("provider_conn_save_models", { n: draft().runtimeModels.length }))}
                  <Button type="button" variant="ghost" onClick={props.onCancel} disabled={locked()}>
                    {text("provider_conn_later")}
                  </Button>
                </div>
              </Show>}
            />
            <Show when={standalone()}>
              {localDefault()}
              {message()}
              <div class="flex justify-end gap-2 pt-1">
                <Button type="button" size="sm" variant="secondary" onClick={props.onCancel} disabled={locked()}>
                  {text("cancel_2cd0f3be")}
                </Button>
                <Button type="button" size="sm" onClick={() => void submit()} disabled={locked()}>
                  {saving() ? text("saving_ff509c9b") : props.submitLabel ?? text("save_a3030bf8")}
                </Button>
              </div>
            </Show>
          </div>
        </Show>
      </fieldset>
    </section>
  )
}
