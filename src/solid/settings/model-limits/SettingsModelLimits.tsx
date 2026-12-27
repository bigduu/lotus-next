import { createEffect, createMemo, createSignal, For, onSettled, Show } from "solid-js"
import { Plus, X } from "@lucide/solid"
import { settingsService } from "@services/config/SettingsService"
import { observeSettings } from "@services/config/settingsChanges"
import { getErrorMessage, isApiError } from "@services/api"
import {
  serviceFactory, type EffectiveModelWindow, type ModelLimitDefault, type ModelLimitTarget,
} from "@services/common/ServiceFactory"
import { appStore } from "@shared/store/appStore/state"
import { providerStore } from "@shared/store/appStore/slices/providerState"
import { getUsedModelRoutes, removeUsedModel } from "@shared/utils/usedModels"
import {
  buildLimitRows, DEFAULT_CONTEXT_WINDOW_TOKENS, formatTokenCount,
  nextModelLimitRowId, UNLIMITED_OUTPUT, validateLimitRows, type LimitRowDraft,
} from "@/lib/settings/modelLimits"
import type { ModelLimitOverride, SectionMessage } from "@shared/types/systemConfig"
import { createUiText } from "../../shell/uiText"
import { createStoreSelector } from "../../state/createStoreSelector"
import { Badge } from "../../ui/badge"
import { Button } from "../../ui/button"
import { Input } from "../../ui/input"
import { ResponsiveDialog, ResponsiveDialogContent, ResponsiveDialogDescription, ResponsiveDialogTitle } from "../../ui/responsive-dialog"
import { Skeleton } from "../../ui/skeleton"
import { watchProviderDraft } from "../../shell/settingsLeave"
import { ModelReference, type ModelTarget } from "./ModelReference"
import type { ModelLimitSuggestion } from "@/lib/settings/modelRates"
import { EditableValueCombobox } from "./EditableValueCombobox"

const tokenPreset = (tokens: number) => {
  const value = formatTokenCount(tokens)
  return { value, label: value, description: tokens.toLocaleString("en-US") + " tokens" }
}
const CONTEXT_PRESETS = [16_000, 32_000, 64_000, 128_000, 200_000, 256_000, 258_000, 400_000, 1_000_000, 2_000_000].map(tokenPreset)
const OUTPUT_PRESETS = [4_000, 8_000, 16_000, 32_000, 64_000, 128_000].map(tokenPreset)

interface LimitsProps {
  target?: ModelTarget
  onDraft?: (dirty: boolean, busy: boolean) => void
}

export function SettingsModelLimits(props: LimitsProps = {}) {
  const text = createUiText()
  const [initial, setInitial] = createSignal<ModelLimitOverride[] | null>(null)
  const [loadError, setLoadError] = createSignal<string | null>(null)
  let generation = 0

  async function load() {
    const requested = ++generation
    setLoadError(null)
    try {
      const result = await settingsService.getTypedSection<ModelLimitOverride[]>("model-limits")
      if (requested === generation) setInitial(result.data)
    } catch (failure) {
      if (requested === generation) setLoadError(getErrorMessage(failure))
    }
  }

  onSettled(() => {
    void load()
    return () => { generation++ }
  })

  return <Show when={initial()} fallback={
    <Show when={loadError()} fallback={
      <div class="space-y-3" aria-busy="true">
        <Skeleton class="h-24 w-full rounded-lg" />
        <Skeleton class="h-64 w-full rounded-lg" />
      </div>
    }>
      <section class="space-y-2 py-3">
        <p class="text-xs text-destructive" role="alert">{text("could_not_load_model_limits_f49c4361")}{loadError()}</p>
        <Button size="sm" variant="secondary" onClick={() => void load()}>{text("retry_b8784c8d")}</Button>
      </section>
    </Show>
  } keyed>{(overrides) => <ModelLimitEditor initial={overrides} target={props.target} onDraft={props.onDraft} />}</Show>
}

function ModelLimitEditor(props: LimitsProps & { initial: ModelLimitOverride[] }) {
  const text = createUiText()
  const availableModels = createStoreSelector(appStore, (state) => state.models)
  const providerSnapshot = createStoreSelector(providerStore, (state) => state.providerSnapshot ?? state.providerRepairSnapshot)
  const discoveries = createStoreSelector(providerStore, (state) => state.discoveredModelsByProvider)
  const catalogModels = createStoreSelector(providerStore, (state) => state.catalog?.models)
  // A shortcut from model selection must not pretend that the model was already used.
  const routes = () => props.target ? [props.target] : getUsedModelRoutes()
  const [usedRoutes, setUsedRoutes] = createSignal(routes())
  const [savedOverrides, setSavedOverrides] = createSignal(props.initial)
  const [savedRows, setSavedRows] = createSignal(buildLimitRows(props.initial, usedRoutes().map(({ model }) => model)))
  const [rows, setRows] = createSignal(savedRows())
  const savedRowsById = createMemo(() => new Map(savedRows().map((row) => [row.id, row])))
  const [fallback, setFallback] = createSignal<ModelLimitDefault>()
  const [effectiveWindows, setEffectiveWindows] = createSignal(new Map<string, EffectiveModelWindow>())
  const [windowLookupFailed, setWindowLookupFailed] = createSignal(false)
  const [windowLookupAttempt, setWindowLookupAttempt] = createSignal(0)
  const [unlimited, setUnlimited] = createSignal(props.initial.some((row) => row.unlimited_output === true))
  const [busy, setBusy] = createSignal(false)
  const dirty = createMemo(() => JSON.stringify(rows()) !== JSON.stringify(savedRows()))
  watchProviderDraft(() => dirty() || busy())
  createEffect(() => [dirty(), busy()] as const, ([edited, saving]) => props.onDraft?.(edited, saving))
  const [message, setMessage] = createSignal<SectionMessage>(null)
  const [guideOpen, setGuideOpen] = createSignal(false)
  const [confirmReset, setConfirmReset] = createSignal(false)
  const [resetError, setResetError] = createSignal<string | null>(null)
  let active = true
  const [conflict, setConflict] = createSignal(false)
  let refreshId = 0
  async function refresh(discard = false) {
    if (busy() || (!discard && dirty())) return
    const id = ++refreshId
    const original = rows()
    try {
      const { data } = await settingsService.getTypedSection<ModelLimitOverride[]>("model-limits")
      if (!active || id !== refreshId || busy() || rows() !== original) return
      const next = buildLimitRows(data, usedRoutes().map(({ model }) => model))
      setSavedOverrides(data)
      setSavedRows(next)
      setRows(next)
      setMessage(null)
      setConflict(false)
    } catch (failure) {
      if (active && id === refreshId) setMessage({ kind: "error", text: getErrorMessage(failure) })
    }
  }

  onSettled(() => {
    void serviceFactory.getModelLimitDefaults().then((response) => {
      if (!active) return
      const defaults = response.model_limits?.[0]
      if (response.supports_unlimited_output === true) setUnlimited(true)
      if (defaults
        && Number.isSafeInteger(defaults.max_context_tokens) && defaults.max_context_tokens > 0
        && Number.isSafeInteger(defaults.safety_margin) && defaults.safety_margin >= 0
        && (defaults.max_output_tokens === null
          || (Number.isSafeInteger(defaults.max_output_tokens) && defaults.max_output_tokens > 0))) {
        setFallback(defaults)
        if (defaults.max_output_tokens === null) {
          setUnlimited(false)
          const clearUnsupportedOutput = (current: LimitRowDraft[]) => current.map((row) => row.max_output_tokens === UNLIMITED_OUTPUT
            ? { ...row, max_output_tokens: null }
            : row)
          setSavedRows(clearUnsupportedOutput)
          setRows(clearUnsupportedOutput)
        }
      }
    }).catch(() => undefined)
    const unsubscribe = observeSettings(({ section, type }) => {
      if (section && section !== "model-limits") return
      if (type === "config.invalid") setMessage({ kind: "error", text: text("settings_invalid_file") })
      else void refresh()
    })
    return () => { active = false; unsubscribe() }
  })

  createEffect(() => [savedOverrides(), usedRoutes(), windowLookupAttempt()] as const, ([saved, used]) => {
    // Query persisted settings. Editing a draft should not change the window
    // displayed as effective until Bamboo acknowledges the save.
    const targets = new Map<string, ModelLimitTarget>(used.map((entry) => [entry.model, entry]))
    for (const { model_pattern } of saved) {
      const model = model_pattern.trim()
      if (!props.target && model && !targets.has(model)) targets.set(model, { model })
    }
    setEffectiveWindows(new Map())
    setWindowLookupFailed(false)
    if (!targets.size) return

    const models = [...targets.values()]
    const controller = new AbortController()
    void serviceFactory.resolveModelLimitWindows(models, controller.signal).then(({ model_windows }) => {
      if (controller.signal.aborted) return
      if (model_windows.length !== models.length) {
        setWindowLookupFailed(true)
        return
      }
      const windows = new Map<string, EffectiveModelWindow>()
      for (const [index, model] of models.entries()) {
        const resolved = model_windows[index]
        if (model.provider && resolved?.provider !== model.provider) continue
        if (resolved && Number.isSafeInteger(resolved.max_context_tokens) && resolved.max_context_tokens > 0) {
          windows.set(model.model, resolved)
        }
      }
      setEffectiveWindows(windows)
    }).catch(() => {
      if (!controller.signal.aborted) setWindowLookupFailed(true)
    })
    return () => { controller.abort() }
  })

  const automatic = () => text("automatic_model_limit")
  const contextDefault = () => formatTokenCount(fallback()?.max_context_tokens ?? DEFAULT_CONTEXT_WINDOW_TOKENS)
  const outputPresets = createMemo(() => unlimited() ? [
    { value: UNLIMITED_OUTPUT, label: text("unlimited_model_output"), description: text("unlimited_model_output_description") },
    ...OUTPUT_PRESETS,
  ] : OUTPUT_PRESETS)
  const modelOptions = createMemo(() => {
    const preferences = providerSnapshot()?.defaults
    const options = [
      ...usedRoutes().map(({ model }) => model), ...rows().map((row) => row.model_pattern), ...availableModels(),
      ...(catalogModels()?.map((model) => model.reference.model) ?? []),
      preferences?.chat?.model, preferences?.fast?.model, preferences?.task_summary?.model,
      preferences?.vision?.model, preferences?.memory_background?.model, preferences?.planning?.model,
      preferences?.search?.model, preferences?.code_review?.model, preferences?.work_review?.model,
      preferences?.sub_agent?.model, ...Object.values(preferences?.subagent_models ?? {}).map((model) => model.model),
    ]
    const seen = new Set<string>()
    return options.flatMap((option) => {
      const model = typeof option === "string" ? option.trim() : ""
      if (!model) return []
      const key = model.toLocaleLowerCase()
      if (seen.has(key)) return []
      seen.add(key)
      return [{ value: model, label: model }]
    })
  })

  function update(id: string, patch: Partial<LimitRowDraft>) {
    setRows((current) => current.map((row) => row.id === id ? { ...row, ...patch } : row))
    setMessage(null)
  }

  let list!: HTMLUListElement
  const isTarget = (row: { model_pattern: string }) =>
    row.model_pattern.trim().toLowerCase() === props.target?.model.trim().toLowerCase()
  const visibleRows = createMemo(() => props.target ? rows().filter(isTarget) : rows())

  function applyLimit(model: string, entry: ModelLimitSuggestion) {
    if (!entry.context || busy()) return
    const existing = rows().find(row => row.model_pattern.trim().toLowerCase() === model.trim().toLowerCase())
    const values = {
      customized: true, max_context_tokens: formatTokenCount(entry.context),
      max_output_tokens: entry.output ? formatTokenCount(entry.output) : existing?.max_output_tokens ?? null,
    }
    const id = existing?.id ?? nextModelLimitRowId()
    if (existing) update(id, values)
    else {
      setRows(current => [...current, { id, model_pattern: model, ...values, isCustom: true, safety_margin: "" }])
      setMessage(null)
    }
    requestAnimationFrame(() => list?.querySelector('[data-row="' + id + '"]')?.scrollIntoView({ block: "nearest" }))
  }

  function add() {
    setRows((current) => [...current, {
      id: nextModelLimitRowId(), model_pattern: "", isCustom: true, customized: true,
      max_context_tokens: contextDefault(), max_output_tokens: null, safety_margin: "",
    }])
    setMessage(null)
    requestAnimationFrame(() => {
      if (!list.isConnected) return
      list.lastElementChild?.scrollIntoView({ block: "nearest" })
    })
  }

  function remove(row: LimitRowDraft) {
    if (!row.isCustom) {
      removeUsedModel(row.model_pattern)
      setUsedRoutes((current) => current.filter(({ model }) => model !== row.model_pattern))
    }
    setRows((current) => current.filter((candidate) => candidate.id !== row.id))
    setMessage(null)
  }

  async function persist(overrides: ModelLimitOverride[], clearAll = false) {
    if (busy()) return
    setBusy(true)
    if (clearAll) setResetError(null)
    else setMessage(null)
    try {
      ++refreshId
      const { data: persisted } = await settingsService.patchTypedSection<ModelLimitOverride[]>("model-limits", savedOverrides(), overrides)
      if (!active) return
      setConflict(false)
      const discovered = routes()
      setEffectiveWindows(new Map())
      setSavedOverrides(persisted)
      setUsedRoutes(discovered)
      const nextRows = buildLimitRows(persisted, discovered.map(({ model }) => model))
      setSavedRows(nextRows)
      setRows(nextRows)
      if (clearAll) setConfirmReset(false)
      setMessage({ kind: "ok", text: text(clearAll ? "restored_global_defaults_4f47beee" : "saved_1bd91a7d") })
    } catch (failure) {
      if (!active) return
      const changed = isApiError(failure) && failure.status === 409
      setConflict(changed)
      const explanation = changed ? text("settings_field_conflict") : getErrorMessage(failure)
      if (clearAll) setResetError(explanation)
      else setMessage({ kind: "error", text: explanation })
    } finally {
      if (active) setBusy(false)
    }
  }

  function save() {
    if (busy()) return
    const result = validateLimitRows(visibleRows(), unlimited())
    if ("error" in result) {
      setMessage({ kind: "error", text: result.error })
      return
    }
    if (!props.target) return void persist(result.overrides)
    // Editing one model must not normalize hidden rows or drop newer Host fields.
    const next = savedOverrides().slice()
    const index = next.findIndex(isTarget)
    if (index < 0) next.push(...result.overrides)
    else next.splice(index, 1, ...result.overrides)
    void persist(next)
  }

  return <section data-settings-model-limits="" class="space-y-3">
    <ModelReference snapshot={providerSnapshot()} target={props.target} catalog={catalogModels()} discoveries={discoveries()}
      models={modelOptions().map(option => option.value)} disabled={busy()} onApply={applyLimit} />
    <div class="limit-actions">
      <button class="settings-expand" type="button" aria-expanded={guideOpen() ? "true" : "false"} onClick={() => setGuideOpen(open => !open)}>
        {text("limits_guide")}
      </button>
      <Button size="sm" variant="secondary" hidden={!!props.target} disabled={busy()} onClick={add}>
        <Plus class="size-4" aria-hidden="true" />{text("add_model_e552c2ac")}
      </Button>
      <Show when={guideOpen()}>
        <div class="settings-help col-span-full space-y-2 pb-2">
          <p>{text("limits_plain")}</p>
          <p>{text("models_confirmed_through_sending_appear_automatically_u_1e3a1de2")}</p>
          <p>{text("choose_or_type_a_model_pattern_context_and_output_limit_eb2906c4")}</p>
          <Show when={fallback()}>{(defaults) =>
            <div class="py-2 text-xs text-muted-foreground">
              {text("model_limits_compatibility_fallback")}
              {" · "}{text("model_limits_context_limit")} <span class="font-medium text-foreground">{formatTokenCount(defaults().max_context_tokens)}</span>
              {" · "}{text("max_output_d6601037")} <span class="font-medium text-foreground"><Show when={defaults().max_output_tokens} fallback={automatic()}>{(tokens) => formatTokenCount(tokens())}</Show></span>
              {" · "}{text("safety_margin_40253c60")} <span class="font-medium text-foreground">{formatTokenCount(defaults().safety_margin)}</span>
            </div>
          }</Show>
        </div>
      </Show>
    </div>

    <Show when={windowLookupFailed()}>
      <div class="flex items-center gap-2">
        <p role="status" class="text-xs text-muted-foreground">{text("model_limits_effective_context_lookup_failed")}</p>
        <Button size="sm" variant="ghost" onClick={() => setWindowLookupAttempt((attempt) => attempt + 1)}>
          {text("retry_b8784c8d")}
        </Button>
      </div>
    </Show>

    <ul ref={(element) => { list = element }} class="model-capacities divide-y">
      <For each={visibleRows()} keyed={(row) => row.id}>{(row) => {
        const model = () => row().model_pattern || text("new_model")
        const disabled = () => busy() || !row().customized
        const saved = () => savedRowsById().get(row().id)
        const isDraft = createMemo(() => {
          const current = row()
          const previous = saved()
          return !previous
            || previous.model_pattern.trim() !== current.model_pattern.trim()
            || previous.customized !== current.customized
            || previous.max_context_tokens !== current.max_context_tokens
            || previous.max_output_tokens !== current.max_output_tokens
            || previous.safety_margin !== current.safety_margin
        })
        const needsModel = () => row().customized && !row().model_pattern.trim()
        const modelHintId = () => row().id + "-model-required"
        const effective = () => {
          const savedPattern = saved()?.model_pattern.trim()
          return savedPattern === row().model_pattern.trim() ? effectiveWindows().get(props.target?.model ?? savedPattern) : undefined
        }
        const effectiveContext = () => {
          const window = effective()
          if (!window) return undefined
          const tokens = formatTokenCount(window.max_context_tokens)
          return window.uses_context_fallback === true ? text("model_limits_context_fallback", { tokens }) : tokens
        }
        const outputSummary = () => {
          const window = effective()
          if (!window?.provider || !window.output_limit_source) return
          const limit = window.max_output_tokens
          if (window.output_limit_source === "unknown" && limit === null) {
            return text("model_limits_output_unknown")
          }
          if (limit == null || !Number.isSafeInteger(limit) || limit <= 0) return
          const tokens = formatTokenCount(limit)
          switch (window.output_limit_source) {
            case "configured": return text("model_limits_output_configured", { tokens })
            case "reported": return text("model_limits_output_reported", { tokens })
            case "both": return text("model_limits_output_both", { tokens })
          }
        }
        const status = () => {
          if (isDraft()) return { variant: "warning", label: "model_limits_unsaved_draft" } as const
          if (!row().customized) return { variant: "secondary", label: "follow_defaults_a44f9f9f" } as const
          if (!effective()) return { variant: "secondary", label: "model_limits_saved_unverified" } as const
          return { variant: "success", label: "overridden_4ae1bfcb" } as const
        }
        return <li class="limit-row" data-row={row().id} data-customized={row().customized ? "" : undefined}>
          <div class={row().isCustom ? "limit-row-heading limit-pattern" : "limit-row-heading"}>
            <div class="min-w-0 flex-1">
              <Show when={row().isCustom} fallback={
                <div class="flex min-w-0 items-center text-sm font-medium" title={row().model_pattern}>
                  <span class="truncate">{row().model_pattern}</span>
                </div>
              }>
                <EditableValueCombobox label={text("model_pattern_e5fe9bd4")}
                  value={row().model_pattern} onChange={(value) => update(row().id, { model_pattern: value })}
                  options={modelOptions()} placeholder={text("e_g_gpt_5_or_glm_5_3_63bebb83")} disabled={busy()}
                  required describedBy={needsModel() ? modelHintId() : undefined} />
              </Show>
              <div class="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                <Show when={row().customized || isDraft()} fallback={<>
                  <span>{text("follow_defaults_a44f9f9f")}</span>
                  <span title={effective()?.provider}>{text("model_limits_context_limit")} {effectiveContext() ?? "—"}</span>
                </>}>
                  <Badge class="max-w-full whitespace-normal" variant={status().variant}>{text(status().label)}</Badge>
                </Show>
              </div>
              <Show when={outputSummary()}>{(summary) =>
                <p data-output-limit class="mt-1 flex flex-wrap items-baseline gap-x-2 text-xs leading-relaxed text-muted-foreground">
                  <span>{summary()}</span>
                  <bdi class="min-w-0 [overflow-wrap:anywhere]">{effective()?.provider}</bdi>
                </p>
              }</Show>
              <Show when={needsModel()}>
                <p id={modelHintId()} class="mt-1 text-xs text-muted-foreground">{text("model_pattern_is_required_327363dc")}</p>
              </Show>
            </div>
            <div class="flex items-center gap-1">
              <Show when={!row().customized} fallback={
                <Show when={!row().isCustom}>
                  <Button size="sm" variant="ghost" class="h-8 px-2" disabled={busy()} onClick={() => update(row().id, {
                    customized: false, max_context_tokens: "", max_output_tokens: null, safety_margin: "",
                  })}>{text("reset_to_default_ba2e93e7")}</Button>
                </Show>
              }>
                <Button size="sm" variant="ghost" class="h-8 px-2" disabled={busy()} onClick={() => {
                  const window = effective()
                  update(row().id, {
                    customized: true,
                    max_context_tokens: window ? formatTokenCount(window.max_context_tokens) : contextDefault(),
                  })
                }}>{text("customize_4eafa9e9")}</Button>
              </Show>
              <Button hidden={!!props.target} size="icon" variant="ghost" class="size-8 text-muted-foreground hover:text-destructive"
                aria-label={text("remove_6135d415") + " · " + model()} title={text("remove_6135d415")}
                disabled={busy()} onClick={() => remove(row())}><X aria-hidden="true" /></Button>
            </div>
          </div>
          <Show when={row().customized}>
            <div class="limit-fields">
              <div title={effective()?.provider}>
                <p>{text("model_limits_context_limit")}</p>
                <EditableValueCombobox label={text("context_window_74c09029", { v0: model() })}
                  value={row().max_context_tokens} onChange={(value) => update(row().id, { max_context_tokens: value })}
                  options={CONTEXT_PRESETS} placeholder={text("e_g_258k_or_1m_0a242a0c")} disabled={disabled()} inputMode="decimal" />
                <Show when={effectiveContext()}>{(tokens) =>
                  <p class="mt-1 text-xs text-muted-foreground">{text(
                    isDraft() ? "model_limits_current_context" : "model_limits_effective_context", { tokens: tokens() },
                  )}</p>
                }</Show>
              </div>
              <div>
                <p>{text("max_output_d6601037")}</p>
                <EditableValueCombobox label={text("maximum_output_5e8920ca", { v0: model() })}
                  value={row().max_output_tokens ?? ""} onChange={(value) => update(row().id, { max_output_tokens: value })}
                  options={outputPresets()} placeholder={automatic()} disabled={disabled()} inputMode="decimal" />
              </div>
              <div>
                <p>{text("safety_margin_40253c60")}</p>
                <Input class="h-8 text-xs" aria-label={text("safety_margin_b3945952", { v0: model() })}
                  aria-describedby={row().id + "-reserve-hint"}
                  inputmode="decimal" placeholder={automatic()} value={row().safety_margin} disabled={disabled()}
                  onInput={(event) => update(row().id, { safety_margin: event.currentTarget.value })} />
                <p id={row().id + "-reserve-hint"} class="mt-1 text-xs leading-relaxed text-muted-foreground">
                  {text("limits_reserve_hint")}
                </p>
              </div>
            </div>
          </Show>
        </li>
      }}</For>
    </ul>
    <Show when={!rows().length}>
      <div class="px-3 py-8 text-center text-xs text-muted-foreground">{text("models_you_have_used_appear_here_after_sending_you_can__d8f967ba")}</div>
    </Show>


    <div class="model-limit-actions flex flex-wrap items-center justify-between gap-2">
      <Show when={message()}>{(notice) =>
        <p role={notice().kind === "error" ? "alert" : "status"} class={notice().kind === "error" ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>{notice().text}</p>
      }</Show>
      <div class="ml-auto flex flex-wrap gap-2">
        <Button size="sm" variant="secondary" hidden={!!props.target} disabled={busy()} onClick={() => { setResetError(null); setConfirmReset(true) }}>
          {text("reset_all_to_default_3b6c48ce")}
        </Button>
        <Show when={conflict()}>
          <Button size="sm" variant="secondary" disabled={busy()} onClick={() => void refresh(true)}>{text("settings_discard_reload")}</Button>
        </Show>
        <Button size="sm" disabled={busy() || (!!props.target && !dirty())} onClick={save}>{text(busy() ? "saving_ff509c9b" : "save_a3030bf8")}</Button>
      </div>
    </div>

    <ResponsiveDialog open={confirmReset()} onOpenChange={(open) => { if (!busy()) setConfirmReset(open) }}>
      <ResponsiveDialogContent class="gap-0 p-4 sm:max-w-sm" dismissable={!busy()}>
        <ResponsiveDialogTitle>{text("clear_all_model_limits_86ec2499")}</ResponsiveDialogTitle>
        <ResponsiveDialogDescription class="mt-2 leading-relaxed">{text("remove_all_per_model_overrides_used_models_stay_in_the__d570aece")}</ResponsiveDialogDescription>
        <Show when={resetError()}><p role="alert" class="mt-2 text-xs text-destructive">{resetError()}</p></Show>
        <div class="mt-4 flex justify-end gap-2">
          <Button size="sm" variant="secondary" disabled={busy()} onClick={() => setConfirmReset(false)}>{text("cancel_2cd0f3be")}</Button>
          <Button size="sm" variant="destructive" disabled={busy()} onClick={() => void persist([], true)}>
            {text(busy() ? "processing_d3d21191" : "clear_bce23772")}
          </Button>
        </div>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  </section>
}
