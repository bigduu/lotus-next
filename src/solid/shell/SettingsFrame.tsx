import { ArrowLeft } from "@lucide/solid"
import { createUniqueId, onSettled } from "solid-js"
import type { JSX } from "@solidjs/web"
import { isCommandComposing } from "@/lib/commandComposition"
import { createUiText } from "./uiText"
import { Button } from "../ui/button"

export function SettingsFrame(props: { onClose: () => void; children: JSX.Element }) {
  const text = createUiText()
  const titleId = createUniqueId()
  let title: HTMLHeadingElement | undefined
  onSettled(() => { title?.focus({ preventScroll: true }) })

  return (
    <main class="flex h-full min-h-0 w-full flex-1 flex-col bg-background md:grid md:grid-rows-[auto_minmax(0,1fr)] md:grid-cols-[clamp(14rem,20vw,16.375rem)_minmax(0,1fr)]"
      data-slot="settings-page" aria-labelledby={titleId}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented || isCommandComposing(event)) return
        if (event.target.closest('[role="dialog"], [role="alertdialog"], [role="combobox"], [role="listbox"], [role="menu"], [data-slot="popover-content"], select')) return
        event.preventDefault()
        props.onClose()
      }}>
      <header class="flex min-h-16 shrink-0 items-center gap-2.5 bg-sidebar px-4">
        <Button type="button" size="icon" variant="ghost" onClick={props.onClose}
          title={text("back_to_chat_5b8ac6b1")} aria-label={text("back_to_chat_5b8ac6b1")}>
          <ArrowLeft aria-hidden="true" class="size-5 rtl:rotate-180" />
        </Button>
        <h1 id={titleId} ref={(element) => { title = element }} tabindex={-1}
          class="min-w-0 text-base font-semibold tracking-tight outline-none sm:text-lg">
          {text("system_settings_68ea5dd4")}
        </h1>
      </header>
      {props.children}
    </main>
  )
}
