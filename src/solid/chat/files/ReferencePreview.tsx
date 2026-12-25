import { createSignal, onCleanup, onSettled, Show } from "solid-js"
import { decodePreview, previewFile, type FileContent, type PreviewRequest } from "@services/workspace/preview"
import { readPickedFilePreview } from "@shared/services/FileOperationsService"
import { PreviewContents } from "../../workbench/preview/FilePreview"
import { createUiText } from "../../shell/uiText"
import type { Reference } from "./references"

async function localPreview(path: string): Promise<FileContent> {
  try {
    const { mime, base64 } = await readPickedFilePreview(path)
    const chars = atob(base64)
    const bytes = new Uint8Array(chars.length)
    for (let i = 0; i < bytes.length; i++) bytes[i] = chars.charCodeAt(i)
    return await decodePreview(new Response(bytes, { headers: { "Content-Type": mime } }))
  } catch (reason) {
    return { kind: "error", reason: reason === "preview_missing" || reason === "preview_large" ||
      reason === "preview_denied" || reason === "preview_unsupported" ? reason : "preview_unavailable" }
  }
}

export function ReferencePreview(props: { file: Reference; session: Omit<PreviewRequest, "path"> }) {
  const text = createUiText()
  const [content, setContent] = createSignal<FileContent>()
  const controller = new AbortController()
  onCleanup(() => controller.abort())
  onSettled(() => {
    const { path, local } = props.file
    const read = local ? localPreview(path) : previewFile({ ...props.session, path }, controller.signal)
    void read.then(result => { if (!controller.signal.aborted) setContent(result) })
  })
  return <div class="picker-preview">
    <Show when={content()} keyed fallback={<p role="status">{text("loading_4927a53b")}</p>}>
      {data => <PreviewContents content={data} name={props.file.path}
        fail={() => setContent({ kind: "error", reason: "preview_unsupported" })} />}
    </Show>
  </div>
}
