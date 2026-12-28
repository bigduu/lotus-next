import { onCleanup } from "solid-js"
import type { JSX } from "@solidjs/web"
import { createUiText } from "../../shell/uiText"
import { Dialog, DialogContent, DialogTitle } from "../../ui/dialog"

export function MetricDialog(props: { title: string; children: JSX.Element; onClose: () => void }) {
  const t = createUiText()
  const opener = document.activeElement
  let panel: HTMLDivElement | undefined
  const focusDialog = () => {
    if (panel?.isConnected && !panel.contains(panel.ownerDocument.activeElement)) {
      panel.focus({ preventScroll: true })
    }
  }
  onCleanup(() => {
    if (!(opener instanceof HTMLElement) || opener === document.body) return
    requestAnimationFrame(() => {
      if (opener.isConnected && document.activeElement === document.body) opener.focus({ preventScroll: true })
    })
  })
  return (
    <Dialog open onOpenChange={(open) => { if (!open) props.onClose() }}>
      <DialogContent responsive tabIndex={-1} closeLabel={t("close_3fd47edc")}
        class="mx-dialog gap-4 overflow-y-auto p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:p-6"
        ref={(node: HTMLDivElement) => {
          panel = node
          // The settings page also handles Escape, including before portal autofocus runs.
          queueMicrotask(focusDialog)
        }}
        onOpenAutoFocus={(event: Event) => { event.preventDefault(); focusDialog() }}>
        <DialogTitle class="pr-8 leading-snug">{props.title}</DialogTitle>
        {props.children}
      </DialogContent>
    </Dialog>
  )
}
