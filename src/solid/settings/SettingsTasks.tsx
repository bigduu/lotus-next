import { ArrowRight } from "@lucide/solid"
import { createContext, Show, useContext } from "solid-js"
import { createUiText } from "../shell/uiText"

export const taskTabs = {
  vision: "providers", images: "system", dream: "system", memory: "jiandu", jianduSetup: "plugins", access: "system",
} as const
export type SettingsTask = keyof typeof taskTabs
const labels = {
  jianduSetup: "plugins_e806fbbe",
  vision: "settings_vision", images: "settings_image_fallback", memory: "jiandu_memory_6567932c", access: "settings_server_access",
} as const

export const SettingsTasks = createContext<{
  advanced: () => boolean
  destination: () => SettingsTask | undefined
  open: (task: SettingsTask) => void
  arrive: (task: SettingsTask, node: HTMLElement) => void
} | null>(null)

export function TaskLink(props: { task: SettingsTask }) {
  const tasks = useContext(SettingsTasks)
  const text = createUiText()
  return <Show when={tasks}>{(nav) =>
    <Show when={props.task !== "images" || nav().advanced()} fallback={
      <p class="text-xs text-muted-foreground">{text("settings_image_advanced")}</p>
    }>
      <button type="button" class="inline-flex items-center gap-1 py-1 text-start text-sm font-medium text-primary underline-offset-4 hover:underline"
        onClick={() => nav().open(props.task)}>
        {props.task === "dream" ? "Auto Dream" : text(labels[props.task])}
        <ArrowRight class="size-3.5 shrink-0" aria-hidden="true" />
      </button>
    </Show>
  }</Show>
}

export function focusTask(node: HTMLElement) {
  if (!node.isConnected) return
  node.focus({ preventScroll: true })
  // Only scroll the editor. Scrolling ancestors can move the page header out of view.
  const pane = node.closest<HTMLElement>(".settings-scroll")
  if (pane) pane.scrollTop += node.getBoundingClientRect().top - pane.getBoundingClientRect().top - 16
}
