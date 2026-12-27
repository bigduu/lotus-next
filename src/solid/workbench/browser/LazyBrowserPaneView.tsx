import { createEffect, createSignal, Errored, getOwner, Loading, omit, onCleanup, runWithOwner, Show, type Accessor } from "solid-js"
import { importWithLocalPreloadRecovery } from "@/runtime/preloadErrorPolicy"
import { createUiText } from "../../shell/uiText"
import { Button } from "../../ui/button"
import type { BrowserPaneView, BrowserPaneViewProps, createBrowserSession } from "./BrowserPane"

type PaneModule = { BrowserPaneView: typeof BrowserPaneView; createBrowserSession: typeof createBrowserSession }
type Ready = { View: typeof BrowserPaneView; browser: BrowserPaneViewProps["browser"] }
// Keep the controller and view in one retryable entry. A second static entry
// would leave them depending on the same cached, failed controller chunk.
const paneUrl = "./BrowserPane.tsx"
let retryNumber = 0
const loadPane = (): Promise<PaneModule> => retryNumber === 0
  ? import("./BrowserPane")
  : import(/* @vite-ignore */ `${paneUrl}?browser-retry=${retryNumber}`)

// A restored browser can be active behind a different workbench tab. Its
// controller belongs to the shell, so hiding the view never replaces it.
export function createLazyBrowserSession(sessionId: Accessor<string | null>, active: Accessor<boolean>,
  load?: () => Promise<PaneModule>) {
  const owner = getOwner()
  const [ready, setReady] = createSignal<Ready>()
  const [failed, setFailed] = createSignal(false)
  let pending: { id: string; open: (browser: Ready["browser"]) => void } | undefined
  let loading = false
  let disposed = false
  onCleanup(() => { disposed = true; pending = undefined })

  const start = () => {
    if (loading || ready() || disposed) return
    loading = true
    setFailed(false)
    void importWithLocalPreloadRecovery(load ?? loadPane).then(module => {
      if (disposed) return
      const browser = runWithOwner(owner, () => module.createBrowserSession(sessionId, active))
      const entry = pending
      pending = undefined
      if (entry && active() && sessionId() === entry.id) entry.open(browser)
      setReady({ View: module.BrowserPaneView, browser })
    }).catch(() => {
      if (disposed) return
      pending = undefined
      loading = false
      setFailed(true)
    })
  }
  createEffect(() => active() ? sessionId() : null, id => {
    if (id !== pending?.id) pending = undefined
    if (id && !failed()) start()
  })
  return {
    ready, failed,
    browser: () => ready()?.browser,
    requestEntryOpen(id: string, current: () => boolean, onOpen?: () => void) {
      // The link and its entry share one lifetime until the first download
      // finishes. No deferred intent survives dismissal, replacement or retry.
      const open = (browser: Ready["browser"]) => {
        if (!current()) return
        onOpen?.()
        if (!browser.hasPendingDialog()) browser.requestEntryOpen(id)
      }
      const loaded = ready()
      if (loaded) open(loaded.browser)
      else if (!failed()) pending = { id, open }
    },
    retry() {
      if (!load) retryNumber++
      start()
    },
  }
}

export function LazyBrowserPaneView(props: Omit<BrowserPaneViewProps, "browser"> & {
  runtime: ReturnType<typeof createLazyBrowserSession>
}) {
  const text = createUiText()
  const [attempt, setAttempt] = createSignal(1)
  const failure = () => <div role="alert" class="space-y-3 p-3 text-sm">
    <p>{text("browser_view_load_failed")}</p>
    <Button variant="outline" onClick={() => {
      if (props.runtime.failed()) props.runtime.retry()
      else setAttempt(current => current + 1)
    }}>{text("retry_b8784c8d")}</Button>
  </div>
  const loading = () => <p role="status" class="p-3 text-sm">{text("loading_4927a53b")}</p>
  return <Show when={!props.runtime.failed()} fallback={failure()}>
    <Show when={props.runtime.ready()} keyed fallback={loading()}>{({ View, browser }) =>
      <Show when={attempt()} keyed>{(_attempt) =>
        <Errored fallback={failure}><Loading fallback={loading()}>
          <View {...omit(props, "runtime")} browser={browser} />
        </Loading></Errored>
      }</Show>
    }</Show>
  </Show>
}
