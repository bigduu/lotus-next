import { createSignal, Errored, lazy, Loading, Show } from "solid-js"
import { Folder } from "@lucide/solid"
import { importWithLocalPreloadRecovery } from "@/runtime/preloadErrorPolicy"
import { createUiText } from "../shell/uiText"
import { Button } from "../ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover"
import type { HostFolderBrowserProps } from "./HostFolderBrowser"

// A failed module URL stays rejected for the lifetime of the document.
const loadRetry = () => import("./HostFolderBrowser.tsx?folder-retry")
let loadPanel = () => import("./HostFolderBrowser")
const createPanel = () => lazy(() => importWithLocalPreloadRecovery(loadPanel), { export: "HostFolderBrowser" })

export function HostFolderBrowseButton(props: Omit<HostFolderBrowserProps, "onCancel"> & {
  label: string
  ariaLabel?: string
  disabled?: boolean
  triggerRef?: (element: HTMLButtonElement) => void
}) {
  const text = createUiText()
  const [opened, setOpened] = createSignal<{ path?: string; Panel: ReturnType<typeof createPanel> } | null>(null)
  // Focus the stable popover while a loading or retry button is replaced.
  // Otherwise the enclosing dialog can reclaim focus and close the picker.
  let surface: HTMLDivElement | undefined
  const focusSurface = () => surface?.focus({ preventScroll: true })
  const close = () => setOpened(null)
  // Capture the path at opening, even while the picker code is in flight.
  const changeOpen = (open: boolean) => setOpened(open ? { path: props.initialPath, Panel: createPanel() } : null)
  const retry = () => {
    focusSurface()
    loadPanel = loadRetry
    setOpened(entry => entry && { ...entry, Panel: createPanel() })
  }
  return <Popover open={!!opened()} onOpenChange={changeOpen} placement="bottom-end" fitViewport>
    <PopoverTrigger as={Button} ref={(element: HTMLButtonElement) => props.triggerRef?.(element)}
      type="button" variant="outline" aria-label={props.ariaLabel ?? props.label} disabled={props.disabled}>
      <Folder aria-hidden="true" class="size-4 shrink-0" />{props.label}
    </PopoverTrigger>
    <PopoverContent ref={(element: HTMLDivElement) => { surface = element }} tabindex={-1}
      onOpenAutoFocus={event => { event.preventDefault(); focusSurface() }}
      aria-label={props.ariaLabel ?? props.label} clipToViewport
      class="flex w-80 max-w-[calc(100vw-1.5rem)] flex-col overflow-hidden rounded-xl p-0 shadow-xl"
      style={{ "max-height": "min(21rem, var(--kb-popper-content-available-height, 100dvh))" }}>
      <Show when={!props.disabled && opened()} keyed>{(entry) => {
        const Panel = entry.Panel
        return <Errored fallback={() => <div class="space-y-2 p-3 text-sm">
          <p role="alert">{text("host_folder_load_failed")}</p>
          <Button type="button" size="sm" onClick={retry}>{text("retry_b8784c8d")}</Button>
          <Button type="button" size="sm" variant="ghost" onClick={close}>{text("close_3fd47edc")}</Button>
        </div>}>
          <Loading fallback={<div class="flex items-center justify-between p-3 text-sm">
            <p role="status">{text("loading_4927a53b")}</p>
            <Button type="button" size="sm" variant="ghost" onClick={close}>{text("close_3fd47edc")}</Button>
          </div>}>
            <Panel projectRecents={props.projectRecents} scope={props.scope} initialPath={entry.path} selectLabel={props.selectLabel}
              validate={props.validate} onCancel={close} onSelect={(folder) => {
                if (!props.disabled) props.onSelect(folder)
                close()
              }} />
          </Loading>
        </Errored>
      }}</Show>
    </PopoverContent>
  </Popover>
}
