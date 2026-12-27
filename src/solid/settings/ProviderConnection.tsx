import { createMemo, createSignal, For, Show } from "solid-js"
import { CircleHelp, Eye, EyeOff, Globe, Info, KeyRound, Link2, LockKeyhole } from "@lucide/solid"
import { validateProviderBaseUrl, type ProviderBaseUrlIssue } from "@services/config/providerBaseUrl"
import { PROVIDER_LABELS, type NewProviderKind, type ProviderKind } from "@shared/types/providerConfig"
import { VENDOR_PRESETS } from "@/lib/providerPresets"
import { createUiText } from "../shell/uiText"
import { Input } from "../ui/input"
import { ProviderLandscape } from "./ProviderArt"
import type { Draft } from "./instanceDraft"

export const defaultBase: Record<ProviderKind, string> = {
  openai: new URL("v1", "https://api.openai.com").href,
  anthropic: new URL("v1", "https://api.anthropic.com").href,
  gemini: new URL("v1beta", "https://generativelanguage.googleapis.com").href,
  bodhi: "",
}
const codingBases: Record<string, string> = {
  zhipu: "https://open.bigmodel.cn/api/coding/paas/v4",
  zai: "https://api.z.ai/api/coding/paas/v4",
}

export const presetFor = (value: Draft) => {
  const base = value.baseUrl.trim().replace(/\/+$/, "")
  if (!base || base === defaultBase[value.type]) return value.type
  return VENDOR_PRESETS.find((p) => p.provider_type === value.type &&
    (p.base_url === base || codingBases[p.id] === base))?.id ?? "custom"
}

export function presetFields(id: string, protocolSupported: boolean): Partial<Draft> {
  const vendor = VENDOR_PRESETS.find((p) => p.id === id)
  const type = vendor?.provider_type ?? (id === "custom" ? "openai" : id as NewProviderKind)
  const openaiProtocol = protocolSupported && id === "openai" ? "responses"
    : protocolSupported && ["deepseek", "qwen", "kimi"].includes(id) ? "chat_completions" : "legacy"
  return {
    type, label: vendor?.label ?? (id === "custom" ? "" : PROVIDER_LABELS[type]),
    baseUrl: vendor?.base_url ?? (id === "custom" ? "" : defaultBase[type]), openaiProtocol,
  }
}

export const addressOrigin = (value: string) => {
  try { return new URL(value).origin } catch { return value.trim() }
}

// Avoid repeating userinfo or query parameters in the preview, even before blur.
export function requestBase(draft: Pick<Draft, "baseUrl" | "type">, custom: boolean) {
  const url = draft.baseUrl.trim() || (custom ? "" : defaultBase[draft.type])
  return !url || validateProviderBaseUrl(url) ? "" : url.replace(/\/+$/, "")
}

const suffix = /\/(?:chat\/completions|responses|messages|models(?:\/[^/]+:(?:streamGenerateContent|generateContent))?)$/i
export function withoutEndpoint(base: string) {
  if (!base || !suffix.test(new URL(base).pathname)) return ""
  return base.replace(suffix, "")
}

export function BaseUrlField(props: {
  value: string
  presetId: string
  type: ProviderKind
  inputId: string
  required: boolean
  inputRef: (input: HTMLInputElement) => void
  issue?: ProviderBaseUrlIssue | "required"
  onChange: (url: string) => void
}) {
  const text = createUiText()
  const resetTo = () => VENDOR_PRESETS.find((v) => v.id === props.presetId)?.base_url ?? defaultBase[props.type]
  const corrected = () => withoutEndpoint(requestBase({ baseUrl: props.value, type: props.type }, true))
  const coding = () => codingBases[props.presetId]
  const custom = () => props.presetId === "custom"
  return (
    <div class="relative">
      <Show when={!custom() && resetTo()}>
        <button type="button" class="conn-link absolute end-0 top-0" onClick={() => props.onChange(resetTo())}>
          {text("provider_conn_reset")}
        </button>
      </Show>
      <label class="block">
        <span class="conn-label pe-28" aria-hidden="true">{props.required ? "Base URL" : text("base_url_optional_0ae73047")}</span>
        <span class="relative block">
          <Link2 class="conn-icon" aria-hidden="true" />
          <Input ref={props.inputRef} inputmode="url" autocomplete="off" autocapitalize="off" spellcheck={false}
            class="ps-9" value={props.value} placeholder={custom() ? new URL("v1", "https://gateway.example.com").href : resetTo()}
            aria-label={props.required ? "Base URL" : text("base_url_optional_0ae73047")}
            aria-invalid={props.issue ? "true" : undefined}
            aria-describedby={props.issue ? props.inputId + "-error" : props.inputId}
            onInput={(event) => props.onChange(event.currentTarget.value)} />
        </span>
      </label>
      <Show when={props.issue} fallback={
        <p id={props.inputId} class="conn-hint">{text("provider_conn_base")}</p>
      }>{(issue) => (
        <p id={props.inputId + "-error"} role="alert" class="mt-1 text-xs text-destructive">
          {text(issue() === "required" ? "provider_conn_base_required" : issue() === "invalid-url"
            ? "provider_base_url_invalid" : "provider_base_url_unsupported_parts")}
        </p>
      )}</Show>
      <Show when={corrected()}>{(base) => (
        <div class="mt-2 flex flex-wrap items-center gap-2 rounded-lg bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-300">
          <Info class="size-4 shrink-0" aria-hidden="true" />
          <span class="min-w-36 flex-1">{text("provider_conn_suffix")}</span>
          <button type="button" class="font-semibold underline-offset-2 hover:underline" onClick={() => props.onChange(base())}>
            {text("provider_conn_trim")}
          </button>
        </div>
      )}</Show>
      <Show when={coding() && coding() !== props.value}>
        <button type="button" class="conn-link mt-1" onClick={() => props.onChange(coding())}>{text("provider_conn_coding")}</button>
      </Show>
    </div>
  )
}

const keyPlaceholder: Record<ProviderKind, string> = {
  anthropic: "sk-ant-…", openai: "sk-…", gemini: "AIza…", bodhi: "bhi_sk_…",
}

export function CredentialField(props: {
  draft: Draft
  stored: boolean
  changedOrigin: boolean
  clearedOnChange: boolean
  standalone: boolean
  onPatch: (changes: Partial<Draft>) => void
}) {
  const text = createUiText()
  const [replacing, setReplacing] = createSignal(false)
  const [visible, setVisible] = createSignal(false)
  let input: HTMLInputElement | undefined
  const hideStored = () => props.stored && !props.standalone && !replacing()
  const replace = (value: boolean) => {
    setReplacing(value)
    setVisible(false)
    props.onPatch({ apiKey: "", clearKey: false })
    if (value) queueMicrotask(() => input?.focus())
  }
  return (
    <div>
      <Show when={!hideStored()} fallback={
        <>
          <span class="conn-label">API Key / Token</span>
          <div class="flex min-h-10 items-center gap-2 rounded-lg bg-muted px-3 text-sm text-muted-foreground">
            <LockKeyhole class="size-4 shrink-0" aria-hidden="true" />
            <span class="flex-1">{text(props.draft.clearKey ? "provider_clear_key" : "provider_conn_keep")}</span>
            <button type="button" class="conn-link" data-provider-action="replace" onClick={() => replace(true)}>
              {text("provider_conn_replace")}
            </button>
          </div>
        </>
      }>
        <div class="relative">
          <Show when={replacing()}>
            <button type="button" class="conn-link absolute end-0 top-0" onClick={() => replace(false)}>{text("cancel_2cd0f3be")}</button>
          </Show>
          <label class="block">
            <span class="conn-label">{props.standalone ? "API Key" : "API Key / Token"}</span>
            <span class="relative block">
              <KeyRound class="conn-icon" aria-hidden="true" />
              <Input ref={(element) => { input = element }} type={visible() ? "text" : "password"} autocomplete="new-password"
                aria-label="API Key" class="ps-9 pe-11" value={props.draft.apiKey} autocapitalize="off" spellcheck={false}
                onInput={(event) => props.onPatch({ apiKey: event.currentTarget.value, clearKey: false })}
                placeholder={props.stored && props.standalone ? text("configured_leave_blank_to_keep_f3805ede") : keyPlaceholder[props.draft.type]} />
            </span>
          </label>
          <button type="button" class="absolute end-0 bottom-0 grid size-10 place-items-center rounded-lg text-muted-foreground hover:text-foreground"
            aria-label={text(visible() ? "provider_conn_conceal" : "provider_conn_reveal")} onClick={() => setVisible(!visible())}>
            <Show when={visible()} fallback={<Eye class="size-4" />}><EyeOff class="size-4" /></Show>
          </button>
        </div>
      </Show>
      <Show when={!props.draft.enabled && props.stored && !props.draft.apiKey}>
        <label class="mt-2 flex items-center gap-2 text-xs">
          <input type="checkbox" checked={props.draft.clearKey}
            onChange={(event) => props.onPatch({ clearKey: event.currentTarget.checked })} />
          {text("provider_clear_key")}
        </label>
      </Show>
      <Show when={!props.draft.clearKey && !props.draft.apiKey && (props.changedOrigin || props.clearedOnChange)} fallback={
        <Show when={!hideStored()}><p class="conn-hint">{text("provider_conn_secret")}</p></Show>
      }>
        <p role="status" class="mt-1 text-xs text-destructive">{text("provider_conn_reenter")}</p>
      </Show>
    </div>
  )
}

export function RequestPreview(props: {
  draft: Draft
  custom: boolean
  protocolConfirmed: boolean
  note?: string
}) {
  const text = createUiText()
  const base = createMemo(() => requestBase(props.draft, props.custom))
  const auth = () => props.draft.type === "gemini" ? "x-goog-api-key" : props.draft.type === "anthropic" ? "x-api-key" : "Bearer Token"
  const paths = createMemo(() => {
    if (props.draft.type === "gemini") return ["/models/{model}:streamGenerateContent?alt=sse"]
    if (props.draft.type === "anthropic") return ["/messages"]
    if (!props.protocolConfirmed || props.draft.openaiProtocol === "legacy") return ["/chat/completions", "/responses"]
    return props.draft.openaiProtocol === "responses" ? ["/responses"] : ["/chat/completions"]
  })
  return (
    <aside class="min-w-0 text-[.8125rem]">
      <div class="conn-preview overflow-hidden rounded-2xl border bg-background shadow-xs">
        <div class="conn-preview-art relative isolate flex min-h-[4.625rem] items-center gap-2.5 px-[1.125rem]">
          <div class="absolute inset-y-0 end-0 -z-10 w-[65%] overflow-hidden"><ProviderLandscape /></div>
          <span class="grid size-8 shrink-0 place-items-center rounded-lg bg-background/85"><Globe class="size-[1.125rem]" /></span>
          <span class="font-semibold">{text("provider_conn_preview")}</span>
        </div>
        <div class="divide-y px-[1.125rem] text-muted-foreground" aria-live="polite">
          <Show when={base()} fallback={<p class="py-5">{text(props.draft.baseUrl.trim() ? "provider_base_url_invalid" : "provider_conn_base_required")}</p>}>
            <For each={["GET", "POST"]}>{(method) => (
              <div class="py-4">
                <div class="flex items-center justify-between gap-2 font-medium">
                  <span>{text(method === "GET" ? "provider_conn_fetch" : "provider_conn_chat")}</span>
                  <span class="font-mono text-[.6875rem] font-semibold text-primary">{method}</span>
                </div>
                <For each={method === "GET" ? ["/models"] : paths()}>{(path) => (
                  <code class="mt-2 block font-mono text-xs leading-5 wrap-anywhere">
                    {base()}<wbr /><strong class="font-semibold text-primary">{path}</strong>
                  </code>
                )}</For>
              </div>
            )}</For>
            <p class="flex items-center gap-2 py-3 text-xs"><LockKeyhole class="size-3.5 shrink-0" />{auth()}</p>
          </Show>
        </div>
      </div>
      <details class="settings-disclosure mx-1 mt-3 text-muted-foreground" open>
        <summary class="!w-full"><CircleHelp class="size-4 shrink-0" />{text("provider_conn_help")}</summary>
        <p class="mt-1 leading-relaxed">{text("provider_conn_address_hint", { path: paths()[0] })}</p>
        <Show when={props.note}><p class="mt-2 leading-relaxed wrap-anywhere">{props.note}</p></Show>
      </details>
    </aside>
  )
}
