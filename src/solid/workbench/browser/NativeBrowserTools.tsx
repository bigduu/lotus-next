import { createSignal, For, onSettled, Show } from "solid-js"
import { Cookie, LoaderCircle, Puzzle, Trash2 } from "@lucide/solid"
import { manageNativeBrowser, type ManageReport, type ManageRequest } from "@services/browser/nativeBrowserBridge"
import { createUiText } from "../../shell/uiText"
import { Button } from "../../ui/button"

/** Mount only inside an opened popover, keyed to the active shared page. */
export function NativeBrowserTools(props: { id: string; section: "cookies" | "extensions"; disabled: boolean }) {
  const text = createUiText()
  const [pending, setPending] = createSignal(false)
  const [failed, setFailed] = createSignal(false)
  const [report, setReport] = createSignal<ManageReport | null>(null)
  const blocked = () => props.disabled || pending()
  let disposed = false
  const run = async (request: ManageRequest) => {
    if (disposed || blocked()) return
    setPending(true)
    setFailed(false)
    try {
      const result = await manageNativeBrowser(request)
      // Native cancellation carries no message or list. Keep known entries.
      if (!disposed && (request.action === "listExtensions" || result.message)) setReport(result)
    } catch {
      // A native error can contain file paths or payloads. Never echo it.
      if (!disposed) setFailed(true)
    } finally {
      if (!disposed) setPending(false)
    }
  }
  onSettled(() => {
    if (props.section === "extensions") void run({ action: "listExtensions", id: props.id })
    return () => { disposed = true }
  })
  return (
    <div class="mt-2 flex flex-col gap-2 border-t pt-2 text-sm" aria-busy={pending() ? "true" : "false"}>
      {props.section === "cookies" ? (
        <>
          <Button variant="outline" size="sm" disabled={blocked()} onClick={() => void run({ action: "importCookies", id: props.id })}>
            <Cookie />{text("browser_import_cookies")}
          </Button>
          <p class="text-xs text-muted-foreground">{text("browser_import_cookies_help")}</p>
        </>
      ) : (
        <>
          <div class="px-2 text-xs font-medium text-muted-foreground">{text("browser_extensions")}</div>
          <For each={report()?.extensions}>{extension => (
            <div class="flex min-w-0 items-center gap-2 pl-2">
              <span class="min-w-0 flex-1 truncate" title={extension.name}>{extension.name}</span>
              <Button variant="ghost" size="icon" class="size-8" disabled={blocked()}
                aria-label={text("browser_remove_extension", { name: extension.name })}
                onClick={() => void run({ action: "removeExtension", id: props.id, extension: extension.id })}>
                <Trash2 />
              </Button>
            </div>
          )}</For>
          <Button variant="ghost" size="sm" class="justify-start" disabled={blocked()}
            onClick={() => void run({ action: "addExtension", id: props.id })}>
            <Puzzle />{text("browser_add_extension")}
          </Button>
          <p class="px-2 text-xs text-muted-foreground">{text("browser_extensions_help")}</p>
        </>
      )}
      <Show when={pending()}><LoaderCircle class="size-4 animate-spin" aria-label={text("loading_4927a53b")} /></Show>
      <Show when={!pending() && !failed() && report()?.message}><p role="status" class="break-words px-2 text-xs">{report()?.message}</p></Show>
      <Show when={failed()}><p role="alert" class="px-2 text-xs text-destructive">{text("browser_management_failed")}</p></Show>
    </div>
  )
}
