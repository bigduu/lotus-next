import { createEffect, createSignal, For, onCleanup, onSettled, Show } from "solid-js"
import { Check, ChevronLeft, ChevronRight, Copy, FileText, X } from "@lucide/solid"
import { getBackendHost } from "@services/api"
import type { OfficePage } from "@services/workspace/officePreview"
import "./office.css"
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
    <div class="flex items-center justify-center gap-3 p-1">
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

function OfficePreview(props: { pages: OfficePage[] }) {
  const text = createUiText()
  const [index, setIndex] = createSignal(0)
  const current = () => props.pages[index()]
  return <div class="office-preview">
    <div>
      <span>{text("picker_excerpt")}</span>
      <select aria-label={text("picker_page")} value={index()} onChange={e => setIndex(Number(e.currentTarget.value))}>
        <For each={props.pages}>{(page, i) =>
          <option value={i()}>{i() + 1} / {props.pages.length} {page.name}</option>
        }</For>
      </select>
    </div>
    <Show when={current()} keyed>{page => <div tabindex={0}>
      <Show when={page.rows.length} fallback={<p>{text("picker_blank")}</p>}>
        <Show when={page.rows.some(row => row.length > 1)} fallback={
          <For each={page.rows}>{row => <p>{row[0]}</p>}</For>
        }>
          <table><tbody><For each={page.rows}>{row =>
            <tr><For each={row}>{cell => <td>{cell}</td>}</For></tr>
          }</For></tbody></table>
        </Show>
      </Show>
    </div>}</Show>
  </div>
}

export function PreviewContents(props: { content: FileContent; name: string; fail: () => void }) {
  const text = createUiText()
  const data = props.content
  if (data.kind === "error") return <p role="alert" class="p-5 text-sm text-muted-foreground">{text(data.reason)}</p>
  if (data.kind === "pdf") return <Pdf bytes={data.bytes} fail={props.fail} />
  if (data.kind === "office") return <OfficePreview pages={data.pages} />
  if ("blob" in data) {
    const src = URL.createObjectURL(data.blob)
    onCleanup(() => URL.revokeObjectURL(src))
    if (data.kind === "video") return <video aria-label={props.name} controls playsinline preload="metadata"
      style={{ width: "100%", "min-height": "0", flex: 1, background: "black" }} src={src} onError={props.fail} />
    if (data.kind === "audio") return <audio aria-label={props.name} controls preload="metadata"
      style={{ width: "90%", margin: "auto" }} src={src} onError={props.fail} />
    return <div class="grid min-h-0 flex-1 place-items-center overflow-auto bg-muted/40 p-3">
      <img class="max-h-full max-w-full object-contain" alt={props.name} src={src} onError={props.fail} />
    </div>
  }
  if (data.kind === "word") return <article tabindex={0} class="min-h-0 flex-1 overflow-auto whitespace-pre-wrap p-4 text-sm leading-relaxed [overflow-wrap:anywhere]">{data.text}</article>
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
    <header class="flex min-h-14 shrink-0 items-center gap-2 px-3">
      <FileText aria-hidden="true" class="size-5 shrink-0 text-muted-foreground" />
      <div class="min-w-0 flex-1">
        <h2 class="truncate text-sm font-medium" dir="auto">{name()}</h2>
        <p class="text-xs text-muted-foreground">{text("preview_read_only")}</p>
      </div>
      <Button variant="ghost" size="icon" aria-label={text("close_preview_1eb05d31")} onClick={props.close}><X /></Button>
    </header>
    <div class="flex shrink-0 items-center gap-2 px-3 pb-3 text-xs">
      <div class="min-w-0 flex-1">
        <p class="mb-1 text-muted-foreground">{text(local ? "preview_here" : "preview_host")}</p>
        <p dir="ltr" class="max-h-20 select-text overflow-auto font-mono [overflow-wrap:anywhere]">{props.request.path}</p>
      </div>
      <Button size="sm" variant="ghost" class="shrink-0" onClick={() => {
        void copyText(props.request.path).then(() => setCopy("copied_8f6f8d97"), () => setCopy("preview_copy_failed"))
      }}><Show when={copy() === "copied_8f6f8d97"} fallback={<Copy />}><Check /></Show>{text("preview_copy")}</Button>
    </div>
    <Show when={copy()}>{key => <span role="status" class="px-3 py-1 text-xs">{text(key())}</span>}</Show>
    <Show when={content()} keyed fallback={<p role="status" class="p-4 text-sm">{text("loading_4927a53b")}</p>}>
      {result => <PreviewContents name={name()} content={result} fail={fail} />}
    </Show>
  </section>
}
