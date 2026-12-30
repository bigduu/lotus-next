import { createSignal, For, onCleanup, Show } from "solid-js"
import { FileOperationsService } from "@shared/services/FileOperationsService"
import { fileMessage } from "@shared/utils/draftFiles"
import {
  confirmedDraft, exchangeName, exportDraft, imageSource, previewDraftFile, type DraftPreview,
} from "@shared/utils/draftExchange"
import { appStore } from "@shared/store/appStore/state"
import type { InputState } from "@shared/store/appStore/slices/inputStateSlice"
import { createUiText } from "../shell/uiText"
import { Button } from "../ui/button"
import { ResponsiveDialog, ResponsiveDialogContent, ResponsiveDialogTitle } from "../ui/responsive-dialog"

export type ExchangeTarget = {
  key: string
  input: InputState
  uncertain: boolean
  retained: boolean
  current(): boolean
}

async function decode(url: string) {
  const image = new Image()
  image.src = url
  await image.decode()
  return { width: image.naturalWidth, height: image.naturalHeight }
}

export function DraftExchangeDialog(props: { target: ExchangeTarget; close(): void }) {
  const text = createUiText()
  const target = props.target
  const { content, attachments } = target.input
  const exporting = Boolean(content || attachments.length)
  const [preview, setPreview] = createSignal<DraftPreview>()
  const [busy, setBusy] = createSignal(false)
  const [message, setMessage] = createSignal<"exchange_saved" | "exchange_invalid" | "exchange_failed" | "exchange_changed">()
  let picker!: HTMLInputElement
  let closed = false
  onCleanup(() => { closed = true })
  const current = () => !closed && target.current()
  const uncertain = () => target.uncertain || preview()?.status === "unconfirmed"
  const images = () => exporting ? attachments : preview()?.images ?? []
  const body = () => {
    const file = preview()
    return file ? fileMessage(file.text, file.files) : content
  }
  async function run(action: () => Promise<void>) {
    if (!current() || busy()) return
    setBusy(true)
    setMessage(undefined)
    try { await action() }
    catch { if (current()) setMessage(exporting ? "exchange_failed" : "exchange_invalid") }
    finally { if (!closed) setBusy(false) }
  }
  const save = () => run(async () => {
    const json = await exportDraft({ text: content, images: attachments, files: [] }, target.uncertain, decode)
    if (!current()) return
    const result = await FileOperationsService.saveFile({
      content: json, filters: FileOperationsService.FILTERS.JSON, defaultPath: exchangeName, valid: current,
    })
    if (!current() || result.error === "User cancelled save operation") return
    setMessage(result.success ? "exchange_saved" : "exchange_failed")
  })
  function choose() {
    const files = Array.from(picker.files ?? [])
    picker.value = ""
    if (!files.length || exporting || target.uncertain || target.retained) return
    void run(async () => {
      setPreview(undefined)
      const [file] = files
      if (files.length !== 1) throw Error()
      const draft = await previewDraftFile(file, decode, current)
      if (draft && current()) setPreview(draft)
    })
  }
  function confirm() {
    const file = preview()
    if (!file || busy() || !current() || exporting || target.retained || uncertain()) return
    const draft = confirmedDraft(file)
    if (!draft) return
    const ok = appStore.getState().fillEmptyDraft(target.key, target.input, {
      content: fileMessage(draft.text, draft.files), attachments: draft.images,
    })
    if (ok) props.close()
    else setMessage("exchange_changed")
  }

  return <ResponsiveDialog open onOpenChange={open => { if (!open) props.close() }}>
    <ResponsiveDialogContent class="gap-3 p-5 sm:max-w-lg sm:pb-5"
      onEscapeKeyDown={(event: KeyboardEvent) => { event.preventDefault(); props.close() }}>
      <ResponsiveDialogTitle>{text("exchange_title")}</ResponsiveDialogTitle>
      <Show when={current()} fallback={<p role="alert">{text("exchange_changed")}</p>}>
        <div class="min-h-0 space-y-3 overflow-y-auto text-sm">
          <p>{text("exchange_help")}</p>
          <p class="text-xs text-muted-foreground">{text("exchange_limits")}</p>
          <Show when={uncertain()}><p role="status">{text("exchange_read_only")}</p></Show>
          <Show when={target.retained && !exporting && !target.uncertain}><p>{text("exchange_held")}</p></Show>
          <Show when={body()}>{value => <pre class="max-h-52 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-muted p-3 text-xs">{value()}</pre>}</Show>
          <For each={images()}>{image => <div class="flex items-center gap-2">
            <Show when={/^image\/(png|jpeg)$/.test(image.type)}>
              <img src={imageSource(image)} alt="" class="size-12 rounded object-contain" />
            </Show>
            <span class="break-all">{image.name}</span>
          </div>}</For>
          <Show when={message()}>{key => <p role="status">{text(key())}</p>}</Show>
        </div>
        <div class="flex flex-wrap justify-end gap-2">
          <Show when={exporting}>
            <Button type="button" disabled={busy()} onClick={save}>{text("exchange_export")}</Button>
          </Show>
          <Show when={!exporting && !target.retained && !target.uncertain}>
            <input type="file" hidden ref={element => { picker = element }} accept=".json,application/json" onChange={choose} />
            <Button type="button" variant="outline" disabled={busy()} onClick={() => picker.click()}>{text("exchange_choose")}</Button>
            <Show when={preview()?.status === "draft"}>
              <Button type="button" disabled={busy()} onClick={confirm}>{text("exchange_fill")}</Button>
            </Show>
          </Show>
        </div>
      </Show>
    </ResponsiveDialogContent>
  </ResponsiveDialog>
}
