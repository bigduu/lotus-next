import { createEffect, createSignal, onCleanup, onSettled, Show } from "solid-js"
import { Check, ChevronLeft, ChevronRight, Copy, FileText, X } from "@lucide/solid"
import { getBackendHost } from "@services/api"
import { previewFile, type FileContent, type PreviewRequest } from "@services/workspace/preview"
import { copyText } from "@shared/utils/clipboard"
import { Button } from "../../ui/button"
import { createUiText } from "../../shell/uiText"

function Pdf(props: { bytes: Uint8Array; fail: () => void }) {
  const text = createUiText()
  const [page, setPage] = createSignal(1)
  const [pages, setPages] = createSignal(0)
  const [rendered, setRendered] = createSignal(0)
  let canvas!: HTMLCanvasElement
  let disposed = false
  let task: import("pdfjs-dist").PDFDocumentLoadingTask | undefined
  const document = (async () => {
    const [pdf, worker] = await Promise.all([import("pdfjs-dist"), import("pdfjs-dist/build/pdf.worker.min.mjs?url")])
    if (disposed) return
    pdf.GlobalWorkerOptions.workerSrc = worker.default
    task = pdf.getDocument({
      data: props.bytes, isEvalSupported: false, useWorkerFetch: false, useWasm: false,
      disableFontFace: true, maxImageSize: 16_777_216, enableXfa: false,
    })
    task.onPassword = props.fail
    const result = await task.promise
    if (!disposed) setPages(result.numPages)
    return result
  })()
  onCleanup(() => { disposed = true; void task?.destroy().catch(() => {}) })

  createEffect(page, number => {
    let cancelled = false
    let rendering: import("pdfjs-dist").RenderTask | undefined
    void document.then(async pdf => {
      if (!pdf || cancelled) return
      const sheet = await pdf.getPage(number)
      if (cancelled) return
      const size = sheet.getViewport({ scale: 1 })
      const scale = Math.min(3, 2800 / Math.max(size.width, size.height))
      const viewport = sheet.getViewport({ scale })
      canvas.width = Math.ceil(viewport.width)
      canvas.height = Math.ceil(viewport.height)
      rendering = sheet.render({ canvas, viewport })
      await rendering.promise
      sheet.cleanup()
      if (!cancelled) setRendered(number)
    }).catch(() => { if (!cancelled && !disposed) props.fail() })
    return () => { cancelled = true; rendering?.cancel() }
  })

  return <>
    <div class="flex items-center justify-center gap-3 border-b p-1">
      <Button variant="ghost" size="icon" aria-label={text("subagent_previous_page")} disabled={page() <= 1 || rendered() !== page()}
        onClick={() => setPage(n => n - 1)}><ChevronLeft /></Button>
      <span role="status" class="text-xs tabular-nums">{rendered() === page() ? page() + " / " + pages() : text("loading_4927a53b")}</span>
      <Button variant="ghost" size="icon" aria-label={text("subagent_next_page")} disabled={page() >= pages() || rendered() !== page()}
        onClick={() => setPage(n => n + 1)}><ChevronRight /></Button>
    </div>
    <div class="min-h-0 flex-1 overflow-auto bg-muted p-3" tabindex={0}>
      <canvas ref={(element) => { canvas = element }} class="mx-auto h-auto max-w-full shadow-sm" hidden={rendered() !== page()} />
    </div>
  </>
}

function Contents(props: { content: FileContent; name: string; fail: () => void }) {
  const text = createUiText()
  const data = props.content
  if (data.kind === "error") return <p role="alert" class="p-5 text-sm text-muted-foreground">{text(data.reason)}</p>
  if (data.kind === "pdf") return <Pdf bytes={data.bytes} fail={props.fail} />
  if (data.kind === "image") {
    const src = URL.createObjectURL(data.blob)
    onCleanup(() => URL.revokeObjectURL(src))
    return <div class="grid min-h-0 flex-1 place-items-center overflow-auto bg-muted/40 p-3">
      <img class="max-h-full max-w-full object-contain" alt={props.name} src={src} onError={props.fail} />
    </div>
  }
  return <pre tabindex={0} class="min-h-0 flex-1 overflow-auto whitespace-pre-wrap p-4 font-mono text-sm leading-relaxed [overflow-wrap:anywhere]">{data.text}</pre>
}

export function FilePreview(props: { request: PreviewRequest; close: () => void }) {
  const text = createUiText()
  const local = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/.test(getBackendHost())
  const [content, setContent] = createSignal<FileContent>()
  const [copy, setCopy] = createSignal<"copied_8f6f8d97" | "preview_copy_failed">()
  const name = () => props.request.path.split("/").at(-1)!
  let section!: HTMLElement
  const controller = new AbortController()
  const fail = () => setContent({ kind: "error", reason: "preview_unsupported" })
  onCleanup(() => controller.abort())
  onSettled(() => {
    if (controller.signal.aborted) return
    section.focus({ preventScroll: true })
    void previewFile(props.request, controller.signal).then(result => {
      if (!controller.signal.aborted) setContent(result)
    })
  })
  return <section ref={el => { section = el }} tabindex={-1} data-file-preview="" aria-label={text("preview_read_only")} class="flex min-h-0 min-w-0 flex-1 flex-col"
    onKeyDown={e => { if (e.key === "Escape" && !e.defaultPrevented) { e.preventDefault(); props.close() } }}>
    <header class="flex min-h-14 shrink-0 items-center gap-2 border-b px-3">
      <FileText aria-hidden="true" class="size-5 shrink-0 text-muted-foreground" />
      <div class="min-w-0 flex-1">
        <h2 class="truncate text-sm font-medium" dir="auto">{name()}</h2>
        <p class="text-xs text-muted-foreground">{text("preview_read_only")}</p>
      </div>
      <Button variant="ghost" size="icon" aria-label={text("close_preview_1eb05d31")} onClick={props.close}><X /></Button>
    </header>
    <div class="flex shrink-0 items-center gap-2 border-b bg-muted/30 px-3 py-2 text-xs">
      <div class="min-w-0 flex-1">
        <p class="mb-1 text-muted-foreground">{text(local ? "preview_here" : "preview_host")}</p>
        <p dir="ltr" class="max-h-20 select-text overflow-auto font-mono [overflow-wrap:anywhere]">{props.request.path}</p>
      </div>
      <Button size="sm" variant="outline" class="shrink-0" onClick={() => {
        void copyText(props.request.path).then(() => setCopy("copied_8f6f8d97"), () => setCopy("preview_copy_failed"))
      }}><Show when={copy() === "copied_8f6f8d97"} fallback={<Copy />}><Check /></Show>{text("preview_copy")}</Button>
    </div>
    <Show when={copy()}>{key => <span role="status" class="px-3 py-1 text-xs">{text(key())}</span>}</Show>
    <Show when={content()} keyed fallback={<p role="status" class="p-4 text-sm">{text("loading_4927a53b")}</p>}>
      {result => <Contents name={name()} content={result} fail={fail} />}
    </Show>
  </section>
}
