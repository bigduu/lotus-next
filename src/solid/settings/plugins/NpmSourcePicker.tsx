import { createSignal, onCleanup, Show } from "solid-js"
import { parseNpmSource, sameNpmSource, type NpmSource } from "@services/plugin/npmSource"
import { createUiText } from "../../shell/uiText"
import { Button } from "../../ui/button"

export function npmLabel(source: NpmSource["source"], text: ReturnType<typeof createUiText>) {
  switch (source) {
    case "auto": return text("plugin_npm_auto")
    case "npm": return text("plugin_npm_official")
    case "tencent": return text("plugin_npm_tencent")
    case "npmmirror": return text("plugin_npm_aliyun")
    case "custom": return text("plugin_npm_custom")
  }
}

interface Props {
  current: NpmSource
  disabled: boolean
  recoverableRegistry?: string
  onSave: (next: NpmSource, rawRegistry?: string) => Promise<boolean>
}

export function NpmSourcePicker(props: Props) {
  const text = createUiText()
  let registryInput: HTMLInputElement | undefined
  let alive = true
  onCleanup(() => { alive = false })
  const [draft, setDraft] = createSignal<NpmSource>()
  const [saving, setSaving] = createSignal(false)
  const [saved, setSaved] = createSignal<NpmSource>()
  const value = () => draft() ?? props.current
  const registry = () => {
    const next = value()
    return next.source === "custom" ? next.registry : ""
  }
  const parsed = () => parseNpmSource(value())
  const save = async () => {
    const next = parsed()
    if (next && !props.disabled && !sameNpmSource(next, props.current)) {
      setSaving(true)
      setSaved(undefined)
      try {
        const confirmed = await props.onSave(next, next.source === "custom" ? registry() : undefined)
        if (alive && confirmed && sameNpmSource(next, props.current)) setSaved(next)
      } finally {
        if (alive) {
          setSaving(false)
          setDraft(undefined)
        }
      }
    }
  }
  const restoreRegistry = () => {
    const registry = props.recoverableRegistry
    if (registry === undefined || props.disabled || saving()) return
    setDraft({ source: "custom", registry })
    queueMicrotask(() => {
      if (alive && registryInput?.isConnected) registryInput.focus()
    })
  }
  return <section class="space-y-2 rounded-lg border p-4 text-sm" aria-label={text("plugin_npm_source")}>
    <div class="flex flex-wrap items-center gap-2">
      <label for="plugin-npm-source" class="mr-auto font-medium">{text("plugin_npm_source")}</label>
      <div class="flex min-w-0 max-w-full items-center gap-2">
        <select id="plugin-npm-source" class="settings-select min-w-0" disabled={props.disabled}
          value={value().source} onChange={(event) => {
            const source = event.currentTarget.value
            if (source === "custom") setDraft({ source, registry: props.current.source === "custom" ? props.current.registry : "" })
            else setDraft(parseNpmSource({ source }))
          }}>
          <option value="auto">{npmLabel("auto", text)}</option>
          <option value="npm">{npmLabel("npm", text)}</option>
          <option value="tencent">{npmLabel("tencent", text)}</option>
          <option value="npmmirror">{npmLabel("npmmirror", text)}</option>
          <option value="custom">{npmLabel("custom", text)}</option>
        </select>
        <span class="shrink-0 text-xs text-muted-foreground" role="status">
          {saving() ? text("saving_ff509c9b") : !draft() && sameNpmSource(props.current, saved()) ? text("saved_1bd91a7d") : ""}
        </span>
        <Button size="sm" disabled={props.disabled || saving() || !parsed() || sameNpmSource(props.current, parsed())} onClick={() => void save()}>
          {text("save_a3030bf8")}
        </Button>
      </div>
    </div>
    <Show when={value().source === "custom"}>
      <input ref={(input) => { registryInput = input }} type="url" class="w-full rounded-md border bg-background px-3 py-2" disabled={props.disabled}
        aria-label={text("plugin_npm_url")} placeholder="https://registry.example.com/npm" spellcheck={false}
        value={registry()} onInput={(event) => setDraft({ source: "custom", registry: event.currentTarget.value })} />
      <p class={registry() && !parsed() ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>{text("plugin_npm_url")}</p>
    </Show>
    <Show when={props.recoverableRegistry !== undefined && (!draft() || registry() !== props.recoverableRegistry)}>
      <Button size="sm" variant="outline" disabled={props.disabled || saving()} onClick={restoreRegistry}>
        {text("plugin_npm_restore_url")}
      </Button>
    </Show>
    <p class="text-xs leading-relaxed text-muted-foreground">
      {text(value().source === "auto" ? "plugin_npm_auto_hint" : "plugin_npm_fixed_hint")}
    </p>
  </section>
}
