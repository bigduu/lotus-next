import { createMemo, createSignal, createUniqueId, For, Show, untrack } from "solid-js"
import type { JSX } from "@solidjs/web"
import { ArrowDown, Check, CircleAlert, CircleCheck, CloudDownload, Image, Info, Layers, LockKeyhole, Plus, RefreshCw, Search, X } from "@lucide/solid"
import type { ProviderModelDescriptor } from "@shared/types/providerModelRef"
import { cn } from "@/lib/utils"
import { watchProviderDraft } from "../shell/settingsLeave"
import { createUiText } from "../shell/uiText"
import { Button } from "../ui/button"
import { Input } from "../ui/input"
import "./runtime-models.css"

export interface ModelDiscoveryNotice {
  text: string
  tone: "loading" | "success" | "warning" | "error"
}

interface RuntimeModelsEditorProps {
  value: readonly string[]
  onChange: (models: string[]) => void
  candidates: readonly ProviderModelDescriptor[]
  modelCapabilities: Record<string, { supports_vision?: boolean | null }>
  onVisionChange: (model: string, supportsVision: boolean | null) => void
  onFetchModels?: () => void
  fetchingModels?: boolean
  fetchModelsNotice?: ModelDiscoveryNotice
  fetchModelsHint?: string
  initialSource?: "upstream" | "manual"
  requiredModels?: readonly string[]
  exampleIds?: readonly string[]
  onEditConnection?: () => void
  validateRef?: (validate: () => boolean) => void
  infoSlot?: (model: string) => JSX.Element
  defaultsSlot?: JSX.Element
  actionsSlot?: JSX.Element
}

/** Discovery offers choices. Only explicit changes update the shared selection. */
export function RuntimeModelsEditor(props: RuntimeModelsEditorProps) {
  const text = createUiText()
  const id = createUniqueId()
  const [manual, setManual] = createSignal(untrack(() => props.initialSource === "manual"))
  const [query, setQuery] = createSignal("")
  const [custom, setCustom] = createSignal("")
  const [added, setAdded] = createSignal("")
  const [pending, setPending] = createSignal(false)
  const [history, setHistory] = createSignal<string[]>([])
  // A removed local model may not be in the latest response. Keep it available for undo.
  const [removed, setRemoved] = createSignal<string[]>([])
  let customInput!: HTMLInputElement
  let review!: HTMLElement
  watchProviderDraft(() => Boolean(custom().trim()))

  const selected = createMemo(() => new Set(props.value))
  const required = createMemo(() => new Set(props.requiredModels))
  const locked = (model: string) => selected().has(model) && required().has(model)
  const upstream = createMemo(() => {
    const models = new Map<string, ProviderModelDescriptor>()
    for (const item of props.candidates) {
      const model = item.reference.model.trim()
      if (model) models.set(model, item)
    }
    return models
  })
  const label = (model: string) => upstream().get(model)?.display_name || model
  const isCustom = (model: string) => history().includes(model) || upstream().get(model)?.source === "manual"
  const results = createMemo(() => {
    const models = new Set([...upstream().keys(), ...history(), ...props.value, ...removed()])
    const search = query().trim().toLocaleLowerCase()
    return [...models].filter((model) => !search ||
      model.toLocaleLowerCase().includes(search) || label(model).toLocaleLowerCase().includes(search))
  })
  const selectable = createMemo(() => results().filter((model) => !locked(model)))
  const allSelected = () => selectable().length > 0 && selectable().every((model) => selected().has(model))
  const examples = createMemo(() => props.exampleIds?.filter((model) => !selected().has(model) && !isCustom(model)).slice(0, 2))
  const change = (models: readonly string[], include: boolean) => {
    const next = new Set(selected())
    const local: string[] = []
    for (const model of models) {
      if (include) next.add(model)
      else if (!locked(model)) {
        next.delete(model)
        if (!upstream().has(model) && !isCustom(model)) local.push(model)
      }
    }
    if (local.length) setRemoved((items) => [...new Set([...items, ...local])])
    props.onChange([...next])
    setAdded("")
  }
  const remove = (model: string, trigger: HTMLButtonElement) => {
    // Keep keyboard review in the list after its focused button disappears.
    const buttons = () => [...review.querySelectorAll<HTMLButtonElement>("button.runtime-remove")]
    const index = document.activeElement === trigger ? buttons().indexOf(trigger) : -1
    change([model], false)
    if (index >= 0) queueMicrotask(() => {
      const next = buttons()
      const target = next[index] ?? next.at(-1) ?? review
      target.focus()
    })
  }
  const openManual = (model?: string) => {
    setManual(true)
    if (model && !custom().trim()) {
      setCustom(model)
      setAdded("")
    }
    queueMicrotask(() => customInput.focus())
  }
  const duplicate = () => selected().has(custom().trim())
  const addCustom = () => {
    const model = custom().trim()
    if (!model || duplicate()) return
    if (!upstream().has(model) && !isCustom(model)) setHistory((ids) => [...ids, model])
    props.onChange([...props.value, model])
    setAdded(model)
    setCustom("")
    setPending(false)
    customInput.focus()
  }
  props.validateRef?.(() => {
    if (!custom().trim()) return true
    setPending(true)
    openManual()
    return false
  })
  const warning = () => props.fetchModelsNotice?.tone === "warning" || props.fetchModelsNotice?.tone === "error"
  const canFetch = () => !!props.onFetchModels && !props.fetchingModels
  const fetchModels = () => { if (canFetch()) props.onFetchModels?.() }

  return (
    <fieldset data-testid="runtime-models-editor" class="runtime-picker min-w-0">
      <legend class="sr-only">{text("provider_model_help")}</legend>
      <div class="runtime-layout">
        <div class="min-w-0">
          <div class="runtime-tabs">
            <button type="button" aria-pressed={!manual() ? "true" : "false"} aria-controls={id + "-upstream"} onClick={() => setManual(false)}>
              <CloudDownload />{text("provider_picker_upstream")}
            </button>
            <button type="button" aria-pressed={manual() ? "true" : "false"} aria-controls={id + "-manual"} onClick={() => openManual()}>
              <Plus />{text("provider_picker_manual")}
            </button>
            <button type="button" hidden={manual()} disabled={!canFetch()}
              aria-label={text("provider_picker_fetch")} title={text("provider_picker_fetch")}
              aria-busy={props.fetchingModels ? "true" : "false"} onClick={fetchModels}>
              <RefreshCw class={cn(props.fetchingModels && "motion-safe:animate-spin")} />
              <span>{text(props.fetchModelsNotice ? "provider_picker_refresh" : "provider_picker_fetch")}</span>
            </button>
          </div>

          <div id={id + "-upstream"} hidden={manual()}>
            <Show when={props.fetchModelsHint} fallback={
              <Show when={props.fetchModelsNotice} fallback={
                <p class="runtime-idle">
                  {text(props.fetchingModels ? "provider_picker_fetching"
                    : props.candidates.length || props.value.length ? "provider_picker_available" : "provider_picker_no_matches")}
                </p>
              }>{(notice) => (
                <div class="runtime-notice" data-tone={notice().tone}>
                  <Show when={warning()} fallback={
                    <Show when={notice().tone === "success"}><CircleCheck /></Show>
                  }><CircleAlert /></Show>
                  <div>
                    <p role={notice().tone === "error" ? "alert" : "status"}>{notice().text}</p>
                    <Show when={warning()}>
                      <div class="flex flex-wrap gap-x-4 gap-y-1">
                        <Show when={props.onEditConnection}>
                          <button type="button" onClick={() => props.onEditConnection?.()}>{text("provider_picker_edit")}</button>
                        </Show>
                        <button type="button" disabled={!canFetch()} onClick={fetchModels}>{text("retry_b8784c8d")}</button>
                        <button type="button" onClick={() => openManual()}>{text("provider_picker_manual_action")}</button>
                      </div>
                    </Show>
                  </div>
                </div>
              )}</Show>
            }><p class="mt-3 text-sm text-muted-foreground">{props.fetchModelsHint}</p></Show>

            <Show when={results().length || query().trim()}>
              <div class="mt-4 mb-2 flex items-center gap-3">
                <div class="relative min-w-0 flex-1">
                  <Search class="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                  <Input type="search" class="h-10 ps-9" aria-label={text("provider_picker_search")}
                    placeholder={text("provider_picker_search_hint")} value={query()}
                    onInput={(event) => setQuery(event.currentTarget.value)} />
                </div>
                <button type="button" class="runtime-bulk" disabled={!selectable().length}
                  onClick={() => change(selectable(), !allSelected())}>
                  {text(allSelected() ? "provider_picker_clear" : "provider_picker_select")}
                </button>
              </div>
            </Show>
            <div class="runtime-list">
              <For each={results()} fallback={
                <Show when={query().trim()}>
                  <div class="runtime-empty">
                    <p>{text("provider_picker_no_matches")}</p>
                    <button type="button" onClick={() => openManual(query().trim())}>{text("provider_picker_use_id")}</button>
                  </div>
                </Show>
              }>{(model) => (
                <label class="runtime-option">
                  <input type="checkbox" class="size-4 shrink-0" checked={selected().has(model)}
                    aria-label={model} disabled={locked(model)} aria-description={locked(model) ? text("provider_picker_required", { model }) : undefined}
                    onChange={(event) => change([model], event.currentTarget.checked)} />
                  <span class="min-w-0 flex-1">
                    <span class="block">{label(model)}</span>
                    <Show when={label(model) !== model}>
                      <span class="block font-mono text-xs font-normal text-muted-foreground">{model}</span>
                    </Show>
                  </span>
                  <Show when={locked(model) || isCustom(model)}>
                    <small>{text(locked(model) ? "provider_picker_in_use" : "provider_picker_custom_badge")}</small>
                  </Show>
                </label>
              )}</For>
            </div>
          </div>

          <div id={id + "-manual"} class="runtime-manual pt-5" hidden={!manual()}>
            <label class="mb-2 block text-sm font-medium" for={id + "-input"}>{text("provider_picker_custom")}</label>
            <div class="flex items-center gap-2">
              <Input id={id + "-input"} ref={(input) => { customInput = input }}
                class="h-10 flex-1" value={custom()} autocapitalize="off" autocomplete="off" spellcheck={false}
                aria-label={text("provider_picker_custom")} aria-describedby={id + "-hint"}
                aria-invalid={duplicate() || pending() ? "true" : "false"} placeholder={props.exampleIds?.[0] || "vendor/custom-model"}
                onInput={(event) => { setCustom(event.currentTarget.value); setPending(false); setAdded("") }}
                onKeyDown={(event) => {
                  if (event.key !== "Enter" || event.isComposing || event.keyCode === 229) return
                  event.preventDefault()
                  addCustom()
                }} />
              <Button type="button" disabled={!custom().trim() || duplicate()} class="h-10" onClick={addCustom}>
                <Plus />{text("provider_picker_add")}
              </Button>
            </div>
            <div id={id + "-hint"} class="mt-2 text-xs/5 text-muted-foreground">
              <p>{text("provider_picker_entry")}</p>
              <Show when={pending() || duplicate()}>
                <p role="alert" class="mt-2 text-destructive">{text(pending() ? "provider_picker_pending" : "provider_picker_duplicate")}</p>
              </Show>
              <Show when={added()}>{(model) => (
                <p role="status" class="runtime-added"><Check />{text("provider_picker_added", { model: model() })}</p>
              )}</Show>
            </div>

            <Show when={examples()?.length && !custom().trim()}>
              <div class="runtime-chips">
                <p>{text("provider_picker_examples")}</p>
                <For each={examples()}>{(model) => (
                  <button type="button" onClick={() => openManual(model)}>{model}</button>
                )}</For>
              </div>
            </Show>
            <Show when={history().length}>
              <div class="runtime-chips">
                <p>{text("provider_picker_history")}</p>
                <For each={history()}>{(model) => (
                  <button type="button" aria-pressed={selected().has(model) ? "true" : "false"} disabled={locked(model)}
                    onClick={() => change([model], !selected().has(model))}>
                    <Show when={selected().has(model)} fallback={<Plus />}><Check /></Show>
                    {model}
                  </button>
                )}</For>
              </div>
            </Show>
            <p class="runtime-note"><Info />{text("provider_picker_mix")}</p>
          </div>

          <Show when={props.value.length}>
            <div class="runtime-review">
              <span>{text("provider_picker_count", { count: props.value.length })}</span>
              <Button type="button" onClick={() => {
                review.focus({ preventScroll: true })
                review.scrollIntoView({ block: "start" })
              }}>
                {text("provider_picker_review")}<ArrowDown />
              </Button>
            </div>
          </Show>
        </div>

        <section class="runtime-selection" ref={(element) => { review = element }} tabindex={-1}
          aria-labelledby={id + "-title"}>
          <div class="mb-3 flex items-center justify-between gap-2">
            <h4 class="text-base font-semibold" id={id + "-title"}>{text("provider_picker_selected")}</h4>
            <span class="runtime-count" role="status" aria-label={text("provider_picker_count", { count: props.value.length })}>
              {props.value.length}
            </span>
          </div>
          <div class="runtime-selected">
            <For each={props.value} fallback={
              <div class="runtime-empty"><Layers />{text("provider_picker_empty")}</div>
            }>{(model) => (
              <div class="py-2.5">
                <div class="flex items-start justify-between gap-1">
                  <div class="min-w-0">
                    <span class="block text-sm/6 font-medium" title={model}>{label(model)}</span>
                    <Show when={isCustom(model)}>
                      <small>{text("provider_picker_custom_badge")}</small>
                    </Show>
                  </div>
                  <Show when={locked(model)} fallback={
                    <button class="runtime-remove" type="button" aria-label={text("provider_picker_remove", { model })}
                      onClick={(event) => remove(model, event.currentTarget)}><X /></button>
                  }>
                    <span class="runtime-remove" title={text("provider_picker_required", { model })}><LockKeyhole /></span>
                  </Show>
                </div>
                <div class="runtime-meta">
                  <label class="runtime-vision">
                    <Image />{text("provider_picker_vision")}
                    <select aria-label={text("provider_picker_vision_for", { model })}
                      value={String(props.modelCapabilities[model]?.supports_vision ?? "unknown")}
                      onChange={(event) => {
                        const value = event.currentTarget.value
                        props.onVisionChange(model, value === "unknown" ? null : value === "true")
                      }}>
                      <option value="unknown">{text("provider_picker_unknown")}</option>
                      <option value="true">{text("provider_picker_yes")}</option>
                      <option value="false">{text("provider_picker_no")}</option>
                    </select>
                  </label>
                  {props.infoSlot?.(model)}
                </div>
              </div>
            )}</For>
          </div>
          {props.defaultsSlot}
          {props.actionsSlot}
        </section>
      </div>
    </fieldset>
  )
}
