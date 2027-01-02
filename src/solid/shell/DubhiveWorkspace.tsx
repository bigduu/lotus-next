import { createSignal, onCleanup, Show } from "solid-js"
import { ArrowUpRight, ArrowLeft, Kanban, PanelLeftOpen, RotateCcw } from "@lucide/solid"
import { dubhiveUrl } from "../../runtime/browserRuntime"
import { openExternalLink } from "@shared/utils/openExternalLink"
import { isTauriEnvironment } from "@/utils/environment"
import { Button } from "../ui/button"
import { createUiText } from "./uiText"

export function DubhiveWorkspace(props: {
  menu: boolean
  menuRef: (button: HTMLButtonElement) => void
  onMenu: () => void
  onClose: () => void
}) {
  const text = createUiText()
  const hub = new URL(dubhiveUrl())
  const local = !isTauriEnvironment() && hub.protocol === "http:" && location.protocol === "http:" &&
    ["localhost", "127.0.0.1"].includes(hub.hostname) && hub.hostname === location.hostname &&
    hub.origin !== location.origin
  const connect = new URL(hub)
  if (local) connect.searchParams.set("lotusConnect", location.origin)
  const board = new URL(hub)
  board.searchParams.set("view", "issues")
  board.searchParams.set("layout", "board")
  board.searchParams.set("lotusEmbed", "1")
  board.searchParams.set("lotusOrigin", location.origin)
  const [ready, setReady] = createSignal(false)
  const [attempt, setAttempt] = createSignal(1)
  let frame: HTMLIFrameElement | undefined
  let connecting = false
  function refresh() {
    setReady(false)
    setAttempt(n => n + 1)
  }
  function receive(event: MessageEvent) {
    if (!frame || event.origin !== hub.origin || event.source !== frame.contentWindow ||
        event.data?.type !== "dubhive:workspace") return
    if (event.data.status === "ready") {
      connecting = false
      setReady(true)
    } else if (event.data.status === "signed-out") {
      setReady(false)
    }
  }
  function resume() {
    if (connecting && !document.hidden && !ready()) refresh()
  }
  window.addEventListener("message", receive)
  window.addEventListener("focus", resume)
  onCleanup(() => {
    window.removeEventListener("message", receive)
    window.removeEventListener("focus", resume)
  })
  function external(event: MouseEvent) {
    if (!isTauriEnvironment()) return
    event.preventDefault()
    void openExternalLink(hub.href)
  }
  return <section class="flex min-h-0 min-w-0 flex-1 flex-col bg-background" data-testid="dubhive-workspace">
    <header class="flex min-h-12 items-center gap-2 border-b px-3 text-sm">
      <Show when={props.menu}>
        <button ref={props.menuRef} class="p-2" aria-label={text("menu_4ce4cafd")} onClick={props.onMenu}>
          <PanelLeftOpen class="size-4" />
        </button>
      </Show>
      <Button variant="ghost" size="icon" aria-label={text("back_to_chat_5b8ac6b1")} data-testid="dubhive-back" onClick={props.onClose}><ArrowLeft class="size-4" /></Button>
      <span class="flex-1 truncate font-medium">{text("owner_ticket_title")}</span>
      <Show when={local}>
        <Button variant="ghost" size="icon" data-testid="dubhive-refresh" aria-label={text("refresh_aee88743")} onClick={refresh}><RotateCcw class="size-4" /></Button>
      </Show>
      <a class="p-2" href={hub.href} target="_blank" rel="noopener noreferrer" aria-label={text("dubhive_external")} onClick={external}><ArrowUpRight class="size-4" /></a>
    </header>
    <div class="relative min-h-0 flex-1">
      <Show when={!ready()}>
        <div class="absolute inset-0 flex flex-col items-center justify-center gap-4 overflow-auto p-6 text-center">
          <Kanban class="size-9 text-primary" />
          <h1 class="text-xl font-semibold">Dubhive</h1>
          <p class="max-w-sm text-sm leading-relaxed text-muted-foreground">{text(local ? "dubhive_signin_hint" : "dubhive_standalone")}</p>
          <a class="inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground"
            href={connect.href} data-testid="dubhive-login" rel="noopener noreferrer" target="_blank"
            onClick={event => { connecting = true; external(event) }}>
            {text(local ? "dubhive_signin" : "dubhive_external")}<ArrowUpRight class="size-4" />
          </a>
          <span class="text-xs text-muted-foreground">{hub.origin}</span>
        </div>
      </Show>
      <Show when={local && attempt()} keyed>{n =>
        <iframe ref={frame} data-testid="dubhive-frame" title={text("owner_ticket_title")}
          class={["absolute inset-0 size-full border-0", { invisible: !ready() }]}
          referrerpolicy="no-referrer" src={board.href + "&visit=" + n} />
      }</Show>
    </div>
  </section>
}
