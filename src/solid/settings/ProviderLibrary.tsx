import { createMemo, createSignal, For, Show } from "solid-js"
import { ArrowLeft, ArrowRight, Cable, Check, ChevronRight, Search } from "@lucide/solid"
import { VENDOR_PRESETS } from "@/lib/providerPresets"
import { createUiText } from "../shell/uiText"
import { Input } from "../ui/input"
import { ProviderLandscape, ProviderMark } from "./ProviderArt"

export type ProviderStep = "library" | "connection" | "models"

export function ProviderSteps(props: { step: ProviderStep; editing: boolean; onBack(): void; locked: boolean }) {
  const text = createUiText()
  const index = () => ["library", "connection", "models"].indexOf(props.step)
  const labels = ["provider_flow_pick", "provider_flow_connect", "provider_flow_models"] as const
  return <div class="provider-steps">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <button type="button" class="inline-flex min-h-9 items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
        disabled={props.locked} onClick={props.onBack}>
        <ArrowLeft class="size-4" />{text("provider_9e218722")}
      </button>
      <Show when={!props.editing}>
        <ol class="flex items-center gap-2 text-xs">
          <For each={labels}>{(label, n) =>
            <li class="flex items-center gap-1.5" aria-current={index() === n() ? "step" : undefined}>
              <span class="step-dot" data-past={index() > n() ? "" : undefined}>
                {index() > n() ? <Check class="size-3" /> : n() + 1}
              </span>
              <span class="step-name">{text(label)}</span>
            </li>}
          </For>
        </ol>
      </Show>
    </div>
    <h3 tabindex={-1} class="settings-title mt-4">{text(props.step === "library" ? "provider_flow_title" : labels[index()])}</h3>
    <p class="mt-1.5 text-sm leading-6 text-muted-foreground">{text(
      props.step === "library" ? "provider_flow_select" : props.step === "connection" ? "provider_flow_help" : "provider_flow_mix",
    )}</p>
  </div>
}

export function ProviderLibrary(props: { onChoose(id: string): void; locked: boolean }) {
  const text = createUiText()
  const [query, setQuery] = createSignal("")
  const vendors = createMemo(() => [
    ["openai", "OpenAI", "GPT · o-series"], ["anthropic", "Anthropic", "Claude"],
    ["gemini", "Google Gemini", "Gemini"], ["deepseek", "DeepSeek", text("provider_flow_dual")],
    ["kimi", "Kimi", "Moonshot AI"], ["qwen", text("provider_flow_qwen"), "Alibaba Cloud"],
    ["zhipu", text("provider_flow_zhipu"), text("provider_flow_dual")],
    ["minimax-cn", "MiniMax", text("provider_flow_region")], ["zai", "Z.ai", "GLM"],
  ].filter(([id, name, hint]) => {
    const models = VENDOR_PRESETS.find((p) => p.id === id)?.suggested_models ?? []
    return [id, name, hint, ...models].join(" ").toLowerCase().includes(query().trim().toLowerCase())
  }))
  return <div class="space-y-6">
    <button class="gateway-action" type="button" data-provider-preset="custom" disabled={props.locked}
      onClick={() => props.onChoose("custom")}>
      <span class="gateway-scene"><ProviderLandscape /></span>
      <span class="provider-logo"><Cable class="size-6" /></span>
      <span class="relative min-w-0">
        <b class="text-base font-semibold">{text("provider_conn_custom")}</b>
        <span class="mt-1 block text-sm text-foreground/75">{text("provider_flow_gateway")}</span>
      </span>
      <span class="gateway-button">{text("provider_flow_configure")} <ArrowRight class="size-4" /></span>
    </button>
    <div>
      <div class="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h4 class="font-semibold">{text("provider_flow_vendors")}</h4>
        <label class="relative w-60 max-w-full">
          <Search aria-hidden="true" class="absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input type="search" class="ps-9" value={query()} onInput={(e) => setQuery(e.currentTarget.value)}
            placeholder={text("provider_flow_search")} aria-label={text("provider_flow_search")} />
        </label>
      </div>
      <div class="provider-tiles">
        <For each={vendors()}>{(entry) => <button type="button" disabled={props.locked}
          data-provider-preset={entry[0]} onClick={() => props.onChoose(entry[0])}>
          <span class="provider-logo"><ProviderMark type={entry[0].replace("-cn", "")} /></span>
          <span class="min-w-0 flex-1">
            <span class="block text-[.9375rem] font-semibold">{entry[1]}</span>
            <span class="mt-1 block text-xs text-muted-foreground">{entry[2]}</span>
          </span>
          <ChevronRight class="size-4 shrink-0 text-muted-foreground" />
        </button>}</For>
      </div>
      <Show when={!vendors().length}><p class="my-5 text-sm text-muted-foreground" role="status">{text("provider_flow_empty")}</p></Show>
    </div>
  </div>
}
