import { createSignal, onSettled, Show } from "solid-js"
import { getBackendStorageScope, isApiError } from "@services/api"
import { magpieHandoffService, type MagpieHandoff } from "@services/config/MagpieHandoffService"
import { appStore } from "@shared/store/appStore/state"
import { providerStore } from "@shared/store/appStore/slices/providerState"
import { createUiText } from "../shell/uiText"
import { Button } from "../ui/button"
import { ResponsiveDialog, ResponsiveDialogContent, ResponsiveDialogTitle } from "../ui/responsive-dialog"
import { MagpieSetup } from "./MagpieSetup"

const INTERVAL_MS = 5_000

export function MagpieHandoffNotice(props: { visible: boolean }) {
  const text = createUiText()
  const scope = getBackendStorageScope()
  const [current, setCurrent] = createSignal<MagpieHandoff>()
  const [opened, setOpened] = createSignal<MagpieHandoff>()
  const [dismissed, setDismissed] = createSignal<string>()
  let controller: AbortController | undefined
  let allowed = true
  let reviewButton: HTMLButtonElement | undefined
  const digest = () => {
    const value = current()
    return value?.available ? value.handoff_digest : value ? null : undefined
  }
  const noticeKey = (value?: MagpieHandoff) => value?.available
    ? value.reviewed ? undefined : value.handoff_digest
    : value?.active_provider_instance_id ? `inactive:${value.active_provider_instance_id}` : undefined
  const pending = () => {
    const value = current()
    const key = noticeKey(value)
    return key && key !== dismissed() ? value : undefined
  }
  const noticeText = (value: MagpieHandoff) => value.available
    ? text("magpie_pending_notice", { v0: value.model })
    : text("magpie_pending_disconnect_notice")
  const poll = async () => {
    if (controller || !allowed || document.visibilityState === "hidden" || getBackendStorageScope() !== scope) return
    const request = new AbortController()
    controller = request
    try {
      const value = await magpieHandoffService.review(request.signal)
      if (request.signal.aborted || getBackendStorageScope() !== scope) return
      if (noticeKey(value) !== noticeKey(current())) setDismissed(undefined)
      setCurrent(value)
    } catch (failure) {
      if (request.signal.aborted || getBackendStorageScope() !== scope) return
      if (isApiError(failure) && [401, 403, 404].includes(failure.status)) {
        // Legacy or remote Hosts cannot read a local selection.
        allowed = false
        setCurrent(undefined)
        setOpened(undefined)
      }
    } finally {
      if (controller === request) controller = undefined
    }
  }
  onSettled(() => {
    void poll()
    const timer = window.setInterval(() => void poll(), INTERVAL_MS)
    const visible = () => { if (document.visibilityState === "visible") void poll() }
    document.addEventListener("visibilitychange", visible)
    return () => {
      clearInterval(timer)
      document.removeEventListener("visibilitychange", visible)
      controller?.abort()
    }
  })
  const refreshProviders = async (value: MagpieHandoff) => {
    if (opened() === value) setDismissed(noticeKey(value))
    void poll()
    await providerStore.getState().loadProviderInstances()
    if (getBackendStorageScope() !== scope) return
    await providerStore.getState().loadCatalog()
    if (getBackendStorageScope() !== scope) return
    await appStore.getState().fetchModels()
  }

  return <>
    <Show when={props.visible && !opened() && pending()}>
      {(value) => <div style={{ position: "absolute", "inset-inline": "0", top: "3.5rem", "z-index": 35, "pointer-events": "none" }} class="flex justify-center px-3">
        <div class="pointer-events-auto flex flex-wrap items-center justify-center gap-x-3 gap-y-1 rounded-lg border bg-popover px-3 py-2 shadow-lg">
        <p role="status" class="min-w-0 break-all text-sm">{noticeText(value())}</p>
        <div class="flex shrink-0 items-center gap-2">
          <Button ref={(node) => { reviewButton = node }} size="sm" variant="secondary" onClick={() => setOpened(value())}>{text(value().available ? "magpie_review" : "magpie_review_removal")}</Button>
          <Button size="sm" variant="ghost" onClick={() => setDismissed(noticeKey(value()))}>{text("magpie_pending_dismiss")}</Button>
        </div>
        </div>
      </div>}
    </Show>
    <ResponsiveDialog open={!!opened()} onOpenChange={(open) => { if (!open) setOpened(undefined) }}>
      <ResponsiveDialogContent class="max-h-[85dvh] overflow-y-auto p-4" closeLabel={text("cancel_2cd0f3be")}
        onCloseAutoFocus={(event: Event) => {
          if (reviewButton?.isConnected) {
            event.preventDefault()
            reviewButton.focus({ preventScroll: true })
          }
        }}>
        <ResponsiveDialogTitle class="sr-only">{text(opened()?.available === false ? "magpie_review_removal" : "magpie_review")}</ResponsiveDialogTitle>
        <Show when={opened()} keyed>
          {(value) => <MagpieSetup initialReview={value} currentDigest={digest()} onChanged={() => refreshProviders(value)} />}
        </Show>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  </>
}
