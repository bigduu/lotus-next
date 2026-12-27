import { createMemo, createSignal, For, onCleanup, Show } from "solid-js"
import { Database, ExternalLink, RefreshCw } from "@lucide/solid"
import { isTauriEnvironment } from "@/utils/environment"
import { openExternalLink } from "@shared/utils/openExternalLink"
import { readPublicModelDirectory } from "@services/api"
import { getRuntimeModelIds, type ProviderInstancesConfig } from "@shared/types/providerConfig"
import type { ProviderModelDescriptor } from "@shared/types/providerModelRef"
import { catalogSource, costKeys, parseDirectory, modelDefaults, sharedLimits, type ModelLimitSuggestion, type ModelRates } from "@/lib/settings/modelRates"
import { formatTokenCount } from "@/lib/settings/modelLimits"
import snapshot from "@/lib/settings/model-directory.json"
import { createUiText } from "../../shell/uiText"
import { Button } from "../../ui/button"
import "./model-reference.css"

export type ModelTarget = { provider: string; model: string }

// This cache holds only public prices. A refresh never includes Host configuration.
const [directory, setDirectory] = createSignal({
  entries: parseDirectory(snapshot.catalog), date: snapshot.date, origin: "bundled" as "bundled" | "updated" | "imported",
})

function RateRow(props: { rates: ModelRates }) {
  const text = createUiText()
  return <dl class="rate-table">
    <For each={costKeys}>{key => <div>
      <dt>{text(`model_rates_${key}`)}</dt>
      <dd>{props.rates[key] === undefined ? "—" : "$" + props.rates[key]}</dd>
    </div>}</For>
  </dl>
}

export function ModelReference(props: {
  snapshot?: ProviderInstancesConfig | null
  target?: ModelTarget
  catalog?: ProviderModelDescriptor[]
  discoveries?: Record<string, ProviderModelDescriptor[]>
  models: readonly string[]
  disabled: boolean
  onApply: (model: string, entry: ModelLimitSuggestion) => void
}) {
  const text = createUiText()
  const [pending, setPending] = createSignal(false)
  const [failed, setFailed] = createSignal<"network" | "file">()
  let active: AbortController | undefined
  onCleanup(() => active?.abort())
  async function refresh(file?: File) {
    if (pending()) return
    setPending(true)
    const request = new AbortController()
    active = request
    try {
      if (file && file.size > 32_000_000) throw new Error("Model directory too large")
      const json = file ? JSON.parse(await file.text()) : await readPublicModelDirectory(request.signal)
      if (request.signal.aborted) return
      setDirectory({ entries: parseDirectory(json), date: new Date().toISOString().slice(0, 10), origin: file ? "imported" : "updated" })
      setFailed(undefined)
    } catch {
      if (!request.signal.aborted) setFailed(file ? "file" : "network")
    } finally {
      if (!request.signal.aborted) setPending(false)
    }
  }
  const routes = createMemo(() => {
    const instances = props.snapshot?.instances ?? []
    const options = instances.flatMap(instance =>
      getRuntimeModelIds(instance, props.snapshot?.defaults).map(model => ({
        provider: instance.id, model, label: (instance.label || instance.id) + " · " + model,
      })))
    const known = new Set(options.map(row => row.model))
    for (const model of props.models) {
      if (model && !known.has(model)) {
        known.add(model)
        options.push({ provider: "", model, label: model })
      }
    }
    return options
  })
  const [chosen, setChosen] = createSignal<ModelTarget>()
  const target = () => props.target ?? chosen() ?? props.snapshot?.defaults?.chat ?? routes()[0]
  const [manualSource, setSource] = createSignal<string>()
  const [alias, setAlias] = createSignal<string>()
  const referenceSource = () => manualSource() ?? catalogSource(props.snapshot?.instances.find(row => row.id === target()?.provider))
  const referenceModel = () => alias() ?? target()?.model ?? ""
  const reference = createMemo(() => directory().entries.get(referenceSource()))
  const names = createMemo(() => [...(reference()?.keys() ?? [])].sort())
  const match = () => reference()?.get(referenceModel())
  const limits = createMemo(() => {
    const route = target()
    const sameModel = (row: ProviderModelDescriptor) =>
      row.reference.provider === route?.provider && row.reference.model === route?.model
    const descriptor = props.discoveries?.[route?.provider ?? ""]?.find(sameModel) ?? props.catalog?.find(sameModel)
    const id = route?.model ?? ""
    const entry = referenceSource() ? match() : sharedLimits(directory().entries, id)
    return modelDefaults(id, descriptor?.capabilities, entry)
  })
  const activeRow = () => routes().findIndex(row => row.model === target()?.model && row.provider === target()?.provider)

  return <section class="rate-card" data-model-reference="">
    <div class="flex flex-wrap items-center gap-2">
      <Database class="size-4" />
      <h3 class="flex-1 text-sm font-semibold">{text("provider_flow_catalog")}</h3>
      <Button size="sm" variant="outline" disabled={pending()} onClick={() => void refresh()}
        title={text("model_rates_network")}>
        <RefreshCw class={pending() ? "size-4 animate-spin" : "size-4"} />{text("model_rates_refresh")}
      </Button>
    </div>
    <div class="my-3 grid gap-2.5">
      <Show when={!props.target && routes().length}>
        <label>{text("model_rates_target")}
          <select class="settings-select" value={String(activeRow())} onChange={e => {
            setChosen(routes()[Number(e.currentTarget.value)])
            setSource(undefined)
            setAlias(undefined)
          }}>
            <For each={routes()}>{(route, i) => <option value={String(i())}>{route.label}</option>}</For>
          </select>
        </label>
      </Show>
      <div class="rate-ref">
        <label>{text("model_rates_source")}
          <select class="settings-select" value={referenceSource()} onChange={e => {
            setSource(e.currentTarget.value)
            setAlias(undefined)
          }}>
            <option value="">—</option>
            <For each={[...directory().entries.keys()].sort()}>{name => <option value={name}>{name}</option>}</For>
          </select>
        </label>
        <label>{text("model_rates_model")}
          <select class="settings-select" value={match()?.id ?? ""} disabled={!reference()}
            onChange={e => setAlias(e.currentTarget.value)}>
            <option value="">{text("provider_pref_choose")}</option>
            <For each={names()}>{name => <option value={name}>{name}</option>}</For>
          </select>
        </label>
      </div>
    </div>
    <Show when={limits().context || limits().output}>
      <dl class="rate-table rate-limits">
        <For each={["context", "output"] as const}>{key => {
          const source = () => key === "context" ? limits().contextSource : limits().outputSource
          return <div data-limit-source={source()}>
            <dt>{text(key === "context" ? "model_rates_context" : "model_rates_output_limit")}</dt>
            <dd>{limits()[key] ? formatTokenCount(limits()[key]!) : "—"}</dd>
            <Show when={source()}>{origin => <small>{text(origin() === "directory" && directory().origin === "imported"
              ? "model_rates_imported" : `model_rates_from_${origin()}`)}</small>}</Show>
          </div>
        }}</For>
      </dl>
      <Show when={limits().whole}>{whole =>
        <p class="mb-2 text-xs leading-5 text-muted-foreground">{text("model_rates_whole", { total: formatTokenCount(whole()) })}</p>
      }</Show>
    </Show>
    <Show when={match()} fallback={<p class="text-sm text-muted-foreground">{text("model_rates_missing")}</p>}>
      {item => <>
        <RateRow rates={item().rates} />
        <For each={item().tiers}>{tier => <details>
          <summary class="cursor-pointer py-2 text-xs font-medium">{text("model_rates_long", { tokens: formatTokenCount(tier.threshold) })}</summary>
          <RateRow rates={tier.rates} />
        </details>}</For>
        <p class="mt-3 text-xs leading-5 text-muted-foreground">{text("model_rates_note")}</p>
      </>}
    </Show>
    <Show when={target()?.model && limits().context && limits().contextSource !== "estimate"}>
      <div class="flex flex-wrap items-center justify-end gap-2 pt-3">
        <Show when={!props.target}>
          <span class="min-w-40 flex-1 text-xs text-muted-foreground">{text("model_rates_scope")}</span>
        </Show>
        <Button variant="outline" size="sm" disabled={props.disabled}
          onClick={() => props.onApply(target()!.model, limits())}>{text("model_rates_apply")}</Button>
      </div>
    </Show>
    <p aria-live="polite" class="mt-3 text-xs leading-5 text-muted-foreground">
      {text(`model_rates_${directory().origin}`)} · {directory().origin === "imported"
        ? directory().date : text("model_rates_time", { date: directory().date })}
      <Show when={failed()}><span class="block text-destructive">
        {text(failed() === "file" ? "model_rates_invalid" : "model_rates_failed")}
      </span></Show>
    </p>
    <Show when={failed()}>
      <div class="mt-2 grid gap-2 text-xs leading-5">
        <a href={snapshot.url} target="_blank" rel="noreferrer" class="inline-flex items-center gap-1 underline"
          onClick={event => {
            if (!isTauriEnvironment()) return
            event.preventDefault()
            void openExternalLink(snapshot.url).catch(() => setFailed("network"))
          }}>models.dev/api.json <ExternalLink class="size-3" /></a>
        <label>{text("model_rates_import")}
          <input type="file" accept=".json,application/json" disabled={pending()} class="w-full min-w-0 file:me-2 file:rounded-md file:border file:px-3 file:py-2"
            onChange={event => {
              const file = event.currentTarget.files?.[0]
              event.currentTarget.value = ""
              if (file) void refresh(file)
            }} />
        </label>
      </div>
    </Show>
  </section>
}
