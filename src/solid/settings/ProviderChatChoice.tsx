import { createEffect, For, Show } from "solid-js"
import { createUiText } from "../shell/uiText"
import { watchProviderDraft } from "../shell/settingsLeave"

export function ProviderChatChoice(props: {
  models: readonly string[]
  current?: string
  selected: string
  first: boolean
  onChange: (model: string) => void
}) {
  const text = createUiText()
  watchProviderDraft(() => !!props.selected)
  createEffect(() => [props.models, props.first, props.selected] as const, ([models, first, selected]) => {
    const next = selected && models.includes(selected) ? selected : first && models.length === 1 ? models[0] : ""
    if (selected !== next) props.onChange(next)
  })
  return <label class="grid min-w-0 gap-1.5 text-xs font-medium">
    {text("provider_pref_chat")}
    <select class="settings-select w-full min-w-0" data-provider-chat="" value={props.selected}
      onChange={event => props.onChange(event.currentTarget.value)}>
      <option value="">{props.current ? text("provider_flow_keep", { model: props.current }) : text("provider_pref_choose")}</option>
      <For each={props.models}>{model => <option value={model}>{model}</option>}</For>
    </select>
    <Show when={props.first}><span class="font-normal leading-5 text-muted-foreground">{text("model_probe_description")}</span></Show>
  </label>
}
