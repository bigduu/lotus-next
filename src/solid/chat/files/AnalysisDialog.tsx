import { createSignal, For, onCleanup, Show } from "solid-js"
import { getBackendHost, getBackendStorageScope } from "@services/api"
import { pickAnalysisFile, readPickedZipText, type ZipTextEntry } from "@shared/services/FileOperationsService"
import { isTauriEnvironment } from "@/utils/environment"
import { createUiText } from "../../shell/uiText"
import { Button } from "../../ui/button"
import { Input } from "../../ui/input"
import { ResponsiveDialog, ResponsiveDialogContent, ResponsiveDialogTitle } from "../../ui/responsive-dialog"
import { HostFolderBrowseButton } from "../../workspace/HostFolderBrowseButton"
import { createWorkspaceFolderSelection } from "../../workspace/workspaceFolderSelection"
import { checkAnalysisWorkspace, type AnalysisWorkspace } from "./analysisWorkspace"
import { fileSnapshot, zipTextLimit } from "./fileSnapshot"

type Selection = { path: string; kind: "file"; entries?: never } | { path: string; kind: "zip"; entries?: ZipTextEntry[] }

export function AnalysisDialog(props: {
  provider?: string
  close: () => void
  onInsert: (text: string) => void
  onPrepare: (workspace: AnalysisWorkspace) => void
}) {
  const text = createUiText()
  const host = getBackendHost()
  const backend = getBackendStorageScope()
  const folder = createWorkspaceFolderSelection()
  const [selection, setSelection] = createSignal<Selection>()
  const [selected, setSelected] = createSignal<string[]>([])
  const [path, setPath] = createSignal("")
  const [review, setReview] = createSignal<AnalysisWorkspace>()
  const [error, setError] = createSignal("")
  const [busy, setBusy] = createSignal(false)
  const controller = new AbortController()
  onCleanup(() => controller.abort())
  const current = () => !controller.signal.aborted && backend === getBackendStorageScope()
  const run = async (action: () => Promise<void>) => {
    if (busy() || !current()) return
    setBusy(true)
    setError("")
    try {
      await action()
    } catch (reason) {
      if (current()) setError(text(reason === "preview_denied" ? "analysis_denied"
        : reason === "preview_missing" ? "analysis_missing" : reason === "preview_large" ? "analysis_large"
        : reason === "zip_encrypted" ? "analysis_encrypted"
        : reason === "preview_unsupported" && selection()?.kind === "zip" ? "analysis_bad_zip" : "analysis_unavailable"))
    } finally {
      if (current()) setBusy(false)
    }
  }
  const choose = () => run(async () => {
    const picked = await pickAnalysisFile()
    if (!current() || !picked) return
    setSelection(/\.zip$/i.test(picked) ? { path: picked, kind: "zip" } : { path: picked, kind: "file" })
    setSelected([])
    setPath("")
    setReview(undefined)
  })
  const list = (file: Selection) => run(async () => {
    const entries = await readPickedZipText(file.path, [])
    if (!current() || file.kind !== "zip") return
    if (!entries.length) { setError(text("analysis_empty")); return }
    setSelection({ ...file, entries })
  })
  const total = () => selection()?.entries?.reduce((sum, item) =>
    sum + (selected().includes(item.name) ? item.size : 0), 0) ?? 0
  const insert = (file: Selection) => run(async () => {
    const snapshot = await fileSnapshot(file.path, file.kind === "zip" ? selected() : undefined)
    if (current()) props.onInsert(snapshot)
  })
  const setFolder = (value: string) => {
    setError("")
    setPath(value)
    setReview(undefined)
    setSelection(undefined)
  }
  const check = () => run(async () => {
    const result = await checkAnalysisWorkspace({ path: path().trim(), backend }, controller.signal)
    if (!current()) return
    if (result.error) setError(text(result.error))
    else setReview(result.workspace)
  })

  return <ResponsiveDialog open onOpenChange={open => { if (!open) props.close() }}>
    <ResponsiveDialogContent class="gap-4 p-5 sm:max-w-lg sm:pb-5">
      <ResponsiveDialogTitle>{text("analysis_open")}</ResponsiveDialogTitle>
      <div class="min-h-0 space-y-4 overflow-y-auto text-sm">
        <p class="break-words">{text("analysis_location", { host })}</p>
        <Show when={isTauriEnvironment()}>
          <section class="space-y-2 rounded-lg border p-3">
            <Button type="button" size="sm" variant="outline" disabled={busy()} onClick={choose}>{text("analysis_choose")}</Button>
            <p class="text-xs text-muted-foreground">{text("analysis_snapshot")}</p>
            <Show when={props.provider}>{provider => <p class="break-all text-xs">{text("provider_9e218722")} · {provider()}</p>}</Show>
            <Show when={selection()} keyed>{file => <>
              <p class="break-all" dir="ltr">{file.path}</p>
              <Show when={file.entries}>{entries => <>
                <p class="text-xs">{text("analysis_limit")}</p>
                <div class="max-h-44 overflow-y-auto">
                  <For each={entries()}>{entry => <label class="flex items-start gap-2 py-1">
                    <input class="mt-1" type="checkbox" checked={selected().includes(entry.name)} disabled={busy()}
                      onChange={event => setSelected(event.currentTarget.checked
                        ? [...selected(), entry.name] : selected().filter(item => item !== entry.name))} />
                    <span class="min-w-0 flex-1 break-all" dir="ltr">{entry.name}</span>
                    <small>{entry.size} B</small>
                  </label>}</For>
                </div>
                <Show when={total() > zipTextLimit}><p role="alert" class="text-destructive">{text("analysis_large")}</p></Show>
              </>}</Show>
              <Show when={file.kind === "zip" && !file.entries} fallback={
                <Button type="button" size="sm" disabled={busy() || file.kind === "zip" && (!selected().length || total() > zipTextLimit)}
                  onClick={() => insert(file)}>{text("analysis_insert")}</Button>
              }>
                <Button type="button" size="sm" disabled={busy()} onClick={() => list(file)}>{text("analysis_list")}</Button>
              </Show>
            </>}</Show>
          </section>
        </Show>
        <section class="space-y-2">
          <h3 class="font-medium">{text("analysis_folder")}</h3>
          <Show when={folder.scope()} fallback={<p>{text("analysis_unsupported")}</p>}>{scope => <>
            <div class="flex flex-wrap gap-2">
              <Input class="min-w-36 flex-1" aria-label={text("workspace_folder_path_input")} disabled={busy()}
                placeholder={text("absolute_path_e_g_home_you_project_52ea40f9")} value={path()}
                onInput={event => setFolder(event.currentTarget.value)} />
              <HostFolderBrowseButton scope={scope()} label={text("host_folder_browse")} disabled={busy()}
                selectLabel={text("host_folder_select")} validate={folder.validate} onSelect={setFolder} />
            </div>
            <Show when={review()} fallback={
              <Button type="button" size="sm" disabled={busy() || !path().trim()} onClick={check}>{text("analysis_check")}</Button>
            }>{workspace => <>
              <p class="break-all rounded-md bg-muted p-2" dir="ltr">{workspace().path}</p>
              <p>{text("analysis_ready")}</p>
              <p>{text("analysis_permissions")}</p>
              <Button type="button" size="sm" disabled={busy()} onClick={() => {
                if (current()) props.onPrepare(workspace())
              }}>{text("analysis_prepare")}</Button>
            </>}</Show>
          </>}</Show>
        </section>
        <Show when={busy()}><p role="status">{text("loading_4927a53b")}</p></Show>
        <Show when={error()}><p role="alert" class="text-destructive">{error()}</p></Show>
      </div>
      <Button type="button" variant="outline" onClick={props.close}>{text("cancel_2cd0f3be")}</Button>
    </ResponsiveDialogContent>
  </ResponsiveDialog>
}
