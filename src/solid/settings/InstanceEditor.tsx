import { createEffect, createMemo, createSignal, createUniqueId, onSettled, Show, untrack } from "solid-js"
import { ChevronDown, ChevronRight } from "@lucide/solid"
import {
  getRuntimeModelIds, PROVIDER_KINDS, PROVIDER_LABELS, type DefaultsConfig,
  type NewProviderKind, type ProviderInstance, type ProviderKind,
} from "@shared/types/providerConfig"
import i18n from "@shared/i18n/runtime"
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
  openAiProtocol, openAiProtocolCapability, openAiProtocols, protocolLabel,
  buildPayload, instanceEdit, draftFromInstance, redactProviderError, str, type Draft, type InstanceSavePayload,
} from "./instanceDraft"
import { RuntimeModelsEditor, type ModelDiscoveryNotice } from "./RuntimeModelsEditor"

const UNSET = "__unset__"
const REASONING = [
  ["none", "reasoning_none"], ["low", "low_aa9e366f"], ["medium", "medium_a567bdaa"],
  ["high", "high_b1c27820"], ["xhigh", "extra_high_392d0dce"], ["max", "max_9730c15f"],
] as const
const KEY_PLACEHOLDER: Record<ProviderKind, string> = {
  anthropic: "sk-ant-…", openai: "sk-…", gemini: "AIza…", bodhi: "bhi_sk_…",
}
const BASE_URL_PLACEHOLDER: Record<Exclude<ProviderKind, "openai">, string> = {
  anthropic: "https://api.anthropic.com",
  gemini: "https://generativelanguage.googleapis.com/v1beta",
  bodhi: "http://localhost:8080",
}
const BASE_URL_ISSUE_MESSAGES = {
  "invalid-url": "provider_base_url_invalid",
  "unsupported-parts": "provider_base_url_unsupported_parts",
} as const

interface InstanceEditorProps {
  instance: ProviderInstance | null
  onSave: (payload: InstanceSavePayload) => Promise<void>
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
      <span class="mb-1 block text-xs text-muted-foreground">{props.label}</span>
      <Input type={props.type ?? "text"} autocomplete={props.type === "password" ? "new-password" : undefined} value={props.value} placeholder={props.placeholder}
        onInput={(event) => props.onChange(event.currentTarget.value)} />
    </label>
  )
}

export function InstanceEditor(props: InstanceEditorProps) {
  const text = createUiText()
  let source = untrack(() => props.instance)
  let initial = untrack(() => {
    const initial = draftFromInstance(props.instance)
    const models = props.initialRuntimeModels
    return models ? { ...initial, runtimeModels: [...models] } : initial
  })
  const [draft, setDraft] = createSignal(initial)
  createEffect(() => props.instance, (instance) => {
    if (!instance || instance === source || !source) return
    // Keep the edit base frozen while there is a draft. Untouched fields
    // are omitted on save, so a disk change cannot be echoed back.
    if (JSON.stringify(draft()) !== JSON.stringify(initial)) return
    source = instance
    initial = { ...draftFromInstance(instance), runtimeModels: [...(props.initialRuntimeModels ?? getRuntimeModelIds(instance))] }
    setDraft(initial)
  })
  watchProviderDraft(() => {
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
  const [baseUrlIssue, setBaseUrlIssue] = createSignal<ProviderBaseUrlIssue>()
  const [presetId, setPresetId] = createSignal("")
  const [hasCustomName, setHasCustomName] = createSignal(false)
  const titleId = createUniqueId()
  const presetHintId = createUniqueId()
  const baseUrlId = createUniqueId()
  const litellmId = createUniqueId()
  let heading: HTMLHeadingElement | undefined
  let baseUrlInput: HTMLInputElement | undefined
  const locked = () => saving() || props.locked === true
  onSettled(() => { restoreCommandFocus(heading ?? null) })

  const changeDraft = (change: (current: Draft) => Draft) => {
    if (!locked()) setDraft(change)
  }
  const patch = (changes: Partial<Draft>) => changeDraft((current) => ({ ...current, ...changes }))
  const changeName = (label: string) => {
    if (locked()) return
    setHasCustomName(label.trim().length > 0)
    patch({ label })
  }
  const edit = () => props.instance !== null
  const type = () => draft().type
  const baseUrlPlaceholder = () => {
    const provider = type()
    return provider === "openai"
      ? String(i18n.t("settings.providerTab.openaiBaseUrlPlaceholder"))
      : BASE_URL_PLACEHOLDER[provider]
  }
  const preset = createMemo(() => VENDOR_PRESETS.find((candidate) => candidate.id === presetId()))
  const hasStoredKey = () => props.instance?.config.api_key_configured === true
  const protocolSupported = useBambooCapabilities().includes(openAiProtocolCapability)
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

  const applyPreset = (id: string) => {
    if (locked()) return
    if (id === UNSET) { setPresetId(""); return }
    const matching = VENDOR_PRESETS.find((candidate) => candidate.id === id)
    if (!matching || (edit() && matching.provider_type !== type())) return
    setPresetId(id)
    setBaseUrlIssue(undefined)
    changeDraft((value) => {
      const keepName = hasCustomName() || (edit() && value.label.trim().length > 0)
      return {
        ...value, type: matching.provider_type, baseUrl: matching.base_url,
        label: keepName ? value.label : matching.label,
      }
    })
  }

  const reportBaseUrlIssue = (issue: ProviderBaseUrlIssue) => {
    setBaseUrlIssue(issue)
    queueMicrotask(() => baseUrlInput?.focus())
  }

  const submit = async () => {
    if (locked()) return
    const instance = props.instance
    const value = draft()
    setError(null)
    const urlIssue = validateProviderBaseUrl(value.baseUrl)
    if (urlIssue) {
      reportBaseUrlIssue(urlIssue)
      return
    }
    setBaseUrlIssue(undefined)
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
    if (hasStoredKey() && !value.apiKey.trim() && !value.clearKey && initial.baseUrl.trim() !== value.baseUrl.trim()) {
      const origin = (url: string) => { try { return new URL(url).origin } catch { return url.trim() } }
      if (origin(initial.baseUrl) !== origin(value.baseUrl)) {
        setError(text("provider_origin_key_required"))
        return
      }
    }
    const result = buildPayload(value, initial, edit(), hasStoredKey(), text)
    if ("error" in result) { setError(result.error); return }
    setSaving(true)
    try {
      if (source) result.payload.edit = instanceEdit(source, initial, result.payload)
      await props.onSave(result.payload)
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

  return (
    <section aria-labelledby={titleId} class="connection-editor space-y-4 rounded-2xl bg-background p-4">
      <h3 id={titleId} ref={(element) => { heading = element }} tabindex={-1}
        class="w-fit max-w-full break-words rounded-sm text-sm font-semibold">
        {props.instance
          ? text("provider_editor_edit_heading", { name: props.instance.label.trim() || PROVIDER_LABELS[props.instance.type] })
          : text("provider_editor_add_heading")}
      </h3>
      <fieldset disabled={locked()} aria-busy={saving() ? "true" : undefined} class="min-w-0 space-y-3">
        <div class="connection-fields">
          <div>
            <span class="mb-1 block text-xs text-muted-foreground" title={text("vendor_preset_form_hint")}>
              {text("vendor_preset_65edf224")}
            </span>
            <span id={presetHintId} class="sr-only">{text("vendor_preset_form_hint")}</span>
            <Select label={text("vendor_preset_65edf224")} class="w-full" value={presetId() || UNSET} disabled={locked()}
              onValueChange={applyPreset} describedBy={presetHintId}
              options={[
                { value: UNSET, label: text("no_preset_64c25942") },
                ...VENDOR_PRESETS.map((entry) => ({
                  value: entry.id, label: entry.label, disabled: edit() && entry.provider_type !== type(),
                })),
              ]} />
            <Show when={preset()?.note}><span class="mt-1 block text-xs text-muted-foreground">{preset()?.note}</span></Show>
          </div>

          <div>
            <span class="mb-1 block text-xs text-muted-foreground">
              {text("type_ba40014f")}{edit() ? text("cannot_be_changed_after_creation_0f2775dc") : ""}
            </span>
            <Select selectOnly label={text("provider_type_6c9c029c")} class="w-full" value={type()} disabled={edit() || locked()}
              options={(edit() ? [type()] : PROVIDER_KINDS).map((value) => ({ value, label: PROVIDER_LABELS[value] ?? value }))}
              onValueChange={(value) => {
                if (locked()) return
                setPresetId("")
                patch({ type: value as NewProviderKind })
              }} />
          </div>
        </div>
        <div class="connection-fields">
          <Field label={text("name_d44e9b3d")} value={draft().label} onChange={changeName}
            placeholder={text("e_g_my_c85274e7", { v0: PROVIDER_LABELS[type()] })} />
          <div class="flex items-center justify-between rounded-md border bg-background px-2.5 py-2">
            <span class="text-sm">{text("enable_this_instance_271435c3")}</span>
            <Switch aria-label={text("enable_this_instance_271435c3")} checked={draft().enabled} disabled={locked()}
              onCheckedChange={(enabled) => patch({ enabled, clearKey: false })} />
          </div>
        </div>
        <div class="connection-fields">
          <Field label="API Key" type="password" value={draft().apiKey} onChange={(apiKey) => patch({ apiKey, clearKey: false })}
            placeholder={draft().clearKey ? "" : hasStoredKey() ? text("configured_leave_blank_to_keep_f3805ede") : KEY_PLACEHOLDER[type()]} />
          <Show when={!draft().enabled && hasStoredKey() && !draft().apiKey}>
            <label class="flex items-center gap-2 text-xs">
              <input type="checkbox" checked={draft().clearKey} disabled={locked()}
                onChange={(event) => patch({ clearKey: event.currentTarget.checked })} />
              {text("provider_clear_key")}
            </label>
          </Show>
          <div>
            <label class="block">
              <span class="mb-1 block text-xs text-muted-foreground">{text("base_url_optional_0ae73047")}</span>
              <Input ref={(input) => { baseUrlInput = input }} inputmode="url"
                value={draft().baseUrl} placeholder={baseUrlPlaceholder()}
                aria-invalid={baseUrlIssue() ? "true" : undefined}
                aria-describedby={baseUrlIssue() ? `${baseUrlId}-error` : undefined}
                onInput={(event) => {
                  if (locked()) return
                  setBaseUrlIssue(undefined)
                  patch({ baseUrl: event.currentTarget.value })
                }} />
            </label>
            <Show when={baseUrlIssue()}>{(issue) => (
              <p id={`${baseUrlId}-error`} role="alert" class="mt-1 text-xs text-destructive">
                {text(BASE_URL_ISSUE_MESSAGES[issue()])}
              </p>
            )}</Show>
          </div>
        </div>
        <Show when={type() === "openai"}>
          <Show when={protocolConfirmed()} fallback={
            <Show when={!automatic()}>
              <p class="text-xs text-muted-foreground">{text("provider_protocol_unconfirmed")}</p>
            </Show>
          }>
            <div>
              <span class="mb-1 block text-xs text-muted-foreground">{text("provider_protocol")}</span>
              <Select selectOnly label={text("provider_protocol")} class="w-full"
                value={draft().openaiProtocol ?? ""} disabled={locked()}
                options={openAiProtocols.map((value) => ({ value, label: protocolLabel(value, text) }))}
                onValueChange={(value) => patch({ openaiProtocol: openAiProtocol(value) })} />
              <Show when={automatic() && initial.openaiProtocol !== "legacy"}>
                <p role="status" class="mt-1 text-xs text-muted-foreground">{text("provider_protocol_reactivate")}</p>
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
        />
        <EditableModelCombobox label={text("default_model_optional_d2c2a9cc")}
          value={draft().model} onChange={(model) => patch({ model })} models={defaultModelOptions()} disabled={locked()}
          placeholder={preset()?.suggested_models.join(", ") ?? "glm-5.2"} />
        <button type="button" aria-expanded={advanced() ? "true" : "false"}
          onClick={() => setAdvanced((value) => !value)}
          class="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
          {advanced() ? <ChevronDown class="size-3.5" /> : <ChevronRight class="size-3.5" />}
          {text("advanced_settings_44455611")}
        </button>
        <Show when={advanced()}>
          <div class="space-y-2.5">
            <div>
              <span class="mb-1 block text-xs text-muted-foreground">{text("reasoning_level_optional_2191ceaa")}</span>
              <Select label={text("reasoning_level_optional_2191ceaa")} class="w-full"
                value={draft().reasoningEffort || UNSET} disabled={locked()}
                onValueChange={(value) => patch({ reasoningEffort: value === UNSET ? "" : value })}
                options={[{ value: UNSET, label: text("default_unspecified_1c38331c") },
                  ...REASONING.map(([value, label]) => ({ value, label: text(label) }))]} />
            </div>
            <Show when={draft().fastModel !== null || draft().visionModel !== null}>
              <fieldset class="space-y-2 rounded-md border p-2.5">
                <legend class="px-1 text-xs font-medium">{text("runtime_models_legacy_assignments")}</legend>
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
            <Show when={typeof litellmWireTypes() === "boolean"}>
              <fieldset class="rounded-md border p-2.5">
                <legend class="px-1 text-xs font-medium">{text("provider_experiments")}</legend>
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
      </fieldset>
      <Show when={error()}><p role="alert" class="text-xs text-destructive">{error()}</p></Show>
      <span role="status" class="sr-only">{saving() ? text("saving_ff509c9b") : ""}</span>
      <div class="flex justify-end gap-2 pt-1">
        <Button type="button" size="sm" variant="secondary" onClick={props.onCancel} disabled={locked()}>
          {text("cancel_2cd0f3be")}
        </Button>
        <Button type="button" size="sm" onClick={() => void submit()} aria-disabled={locked() ? "true" : undefined}
          class="aria-disabled:cursor-not-allowed aria-disabled:opacity-50">
          {saving() ? text("saving_ff509c9b") : props.submitLabel ?? text("save_a3030bf8")}
        </Button>
      </div>
    </section>
  )
}
