import { Database, Download, ExternalLink, RefreshCw } from "@lucide/solid"
import { createSignal, onCleanup, onSettled, Show } from "solid-js"
import { isApiError } from "@services/api"
import { miniLMService, type MiniLMState } from "@services/plugin"
import { createUiText } from "../../shell/uiText"
import { Button } from "../../ui/button"

export function MiniLMPanel(props: { onReadyChange?: (ready: boolean) => void }) {
  const text = createUiText()
  const [model, setModel] = createSignal<MiniLMState>()
  const [problem, setProblem] = createSignal<"model_unavailable" | "model_unsupported">()
  const [busy, setBusy] = createSignal(false)
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  let pending = false

  const request = async (install = false) => {
    if (pending || controller.signal.aborted) return
    pending = true
    setBusy(true)
    clearTimeout(timer)
    try {
      const result = await (install ? miniLMService.install : miniLMService.status)(controller.signal)
      if (controller.signal.aborted) return
      setProblem(undefined)
      setModel(result)
      props.onReadyChange?.(result.status === "ready")
      if (result.status === "downloading") timer = setTimeout(() => { void request() }, 1000)
    } catch (error) {
      if (controller.signal.aborted) return
      setModel(undefined)
      setProblem(isApiError(error) && error.status === 404 ? "model_unsupported" : "model_unavailable")
      props.onReadyChange?.(false)
    } finally {
      pending = false
      if (!controller.signal.aborted) setBusy(false)
    }
  }
  onSettled(() => { void request() })
  onCleanup(() => {
    clearTimeout(timer)
    controller.abort()
    props.onReadyChange?.(false)
  })

  const status = () => {
    const state = model()
    if (!state) return text(problem() ?? "checking_0d32f419")
    switch (state.status) {
      case "missing": return text("model_missing")
      case "invalid": return text("model_invalid")
      case "ready": return text("model_ready")
      case "failed": return text(`model_error_${state.error ?? "internal"}`)
      case "downloading": return text("model_progress", {
        v0: (state.received_bytes / 1e6).toFixed(1), v1: (state.total_bytes / 1e6).toFixed(1),
      })
    }
  }
  const downloading = () => model()?.status === "downloading"
  const retry = () => model()?.status === "invalid" || model()?.status === "failed"
  return (
    <article class="space-y-3 rounded-lg border bg-card p-3">
      <div class="flex flex-wrap items-center gap-2">
        <Database class="size-4 shrink-0 text-muted-foreground" />
        <h4 class="text-sm font-medium">{text("model_minilm_title")}</h4>
        <a href="https://github.com/bigduu/Bamboo-agent/releases/tag/model-minilm-zh-en-v1"
          class="ml-auto inline-flex items-center gap-1 text-xs text-muted-foreground hover:underline" target="_blank" rel="noreferrer">
          {text("model_release_details")}<ExternalLink class="size-3" />
        </a>
      </div>
      <p class="text-xs leading-relaxed text-muted-foreground">{text("model_minilm_description")}</p>
      <div class="flex flex-wrap items-center justify-between gap-2">
        <span role="status" class={problem() || retry() ? "text-xs text-destructive" : "text-xs font-medium"}>{status()}</span>
        <Show when={!downloading()}>
          <div class="flex flex-wrap gap-2">
            <Button size="sm" variant="ghost" disabled={busy()} onClick={() => void request()} aria-label={text("model_refresh")}>
              <RefreshCw class="size-4" />{text(problem() ? "retry_b8784c8d" : "refresh_aee88743")}
            </Button>
            <Show when={retry() || model()?.status === "missing"}>
              <Button size="sm" disabled={busy()} onClick={() => void request(true)}>
                <Download class="size-4" />{text(retry() ? "model_reinstall" : "model_install")}
              </Button>
            </Show>
          </div>
        </Show>
      </div>
      <Show when={downloading()}>
        <progress class="block h-1.5 w-full accent-primary" aria-label={text("model_progress_label")}
          value={model()?.received_bytes} max={model()?.total_bytes} />
      </Show>
    </article>
  )
}
