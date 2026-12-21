import { Dynamic, type JSX } from "@solidjs/web"
import { createSignal, onCleanup, Show } from "solid-js"
import { getErrorMessage } from "@services/api"
import { createUiText } from "../../shell/uiText"
import { Button } from "../../ui/button"
import { Switch } from "../../ui/switch"

export type SectionMessage = { kind: "ok" | "error"; text: string } | null

export function StatusLine(props: { message: SectionMessage }) {
  return <Show when={props.message}>{(message) => (
    <p role={message().kind === "error" ? "alert" : "status"}
      class={message().kind === "error" ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>{message().text}</p>
  )}</Show>
}

export function createSystemAction() {
  const text = createUiText()
  const [busy, setBusy] = createSignal(false)
  const [message, setMessage] = createSignal<SectionMessage>(null)
  let active = true
  let inFlight = false
  onCleanup(() => { active = false })
  const run = async (commit: () => Promise<void>, success: Parameters<typeof text>[0] = "saved_1bd91a7d") => {
    if (inFlight) return
    inFlight = true
    setBusy(true)
    setMessage(null)
    try {
      await commit()
      if (active) setMessage({ kind: "ok", text: text(success) })
    } catch (error) {
      if (active) setMessage({ kind: "error", text: getErrorMessage(error) })
    } finally {
      inFlight = false
      if (active) setBusy(false)
    }
  }
  return { busy, message, setMessage, run }
}

export function SystemSection(props: { title: string; children: JSX.Element; scope?: string; standalone?: boolean; hideHeading?: boolean }) {
  return (
    <section aria-label={props.title} class="space-y-2 py-3">
      <Show when={!props.hideHeading}>
        <div class="flex flex-wrap items-baseline gap-x-2">
          <Dynamic component={props.standalone ? "h3" : "h4"} class="settings-subheading">{props.title}</Dynamic>
          <Show when={props.scope}><span class="text-[13px] text-muted-foreground">{props.scope}</span></Show>
        </div>
      </Show>
      {props.children}
    </section>
  )
}

export function SettingToggle(props: {
  label: string; description?: string; checked: boolean; disabled?: boolean; onChange: (checked: boolean) => void
}) {
  return (
    <div class="flex items-start justify-between gap-3">
      <div class="min-w-0">
        <div class="settings-field-label">{props.label}</div>
        <Show when={props.description}><p class="settings-help">{props.description}</p></Show>
      </div>
      <Switch aria-label={props.label} checked={props.checked} disabled={props.disabled} onCheckedChange={props.onChange} />
    </div>
  )
}

export function SaveSection(props: { disabled?: boolean; hint?: string; action: ReturnType<typeof createSystemAction>; onSave: () => void }) {
  const text = createUiText()
  return (
    <div class="system-save">
      <div>
        <Show when={props.hint}><p class="settings-help">{props.hint}</p></Show>
        <StatusLine message={props.action.message()} />
      </div>
      <Button size="sm" class="ml-auto" disabled={props.disabled || props.action.busy()} onClick={props.onSave}>
        {text(props.action.busy() ? "saving_ff509c9b" : "save_a3030bf8")}
      </Button>
    </div>
  )
}
