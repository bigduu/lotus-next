import { For, lazy, Loading, Show } from "solid-js"
import type { ComponentProps } from "@solidjs/web"
import { importWithLocalPreloadRecovery } from "@/runtime/preloadErrorPolicy"
import { createUiText } from "../shell/uiText"
import type { SearchablePicker } from "./searchable-picker"

type PickerProps = ComponentProps<typeof SearchablePicker>

// An import can fail in a shared dependency whose URL the browser remembers.
// Keep selection available without a page reload or losing the current draft.
function NativePicker(props: PickerProps) {
  const selected = () => props.options.find(option => option.value === props.value)
  const label = () => props.selectedLabel ?? selected()?.label ?? props.label
  return <select id={props.id} class={props.triggerClass} title={props.title ?? selected()?.detail}
    aria-label={props.includeValueInLabel && label() !== props.label ? `${props.label} · ${label()}` : props.label}
    disabled={props.disabled || !props.options.length}
    onChange={event => {
      const next = event.currentTarget.value
      // A caller can decline a stale choice. Only its value commits a change.
      event.currentTarget.value = props.value
      props.onSelect(next)
    }}>
    <Show when={!selected()}><option disabled selected value={props.value}>{label()}</option></Show>
    <For each={props.options} keyed={option => option.value}>{option =>
      <option value={option().value} selected={option().value === props.value}>
        {option().detail ? `${option().label} · ${option().detail}` : option().label}
      </option>
    }</For>
  </select>
}

const Picker = lazy(() => importWithLocalPreloadRecovery(() => import("./searchable-picker"))
  .catch(() => ({ SearchablePicker: NativePicker })), { export: "SearchablePicker" })

export function LazySearchablePicker(props: PickerProps) {
  const text = createUiText()
  return <Loading fallback={<span role="status" class={props.triggerClass}>
    {props.selectedLabel ?? props.label} · {text("loading_4927a53b")}
  </span>}>
    <Picker {...props} />
  </Loading>
}
