import { For, createSignal, onCleanup, Show } from "solid-js"
import { ArrowUpRight, ArrowLeft, Kanban, PanelLeftOpen, RotateCcw, SlidersHorizontal } from "@lucide/solid"
import { launch, dubhiveSnapshot, teamOrigin, type Instance } from "@services/project/dubhive"
import { ProjectBinding } from "./DubhiveLink"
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
  const local = !isTauriEnvironment() && location.protocol === "http:" &&
    ["localhost", "127.0.0.1"].includes(location.hostname)
  const [instances, setInstances] = createSignal<Instance[]>([])
  const [profile, setProfile] = createSignal("embedded")
  const [settings, setSettings] = createSignal(false)
  const [ready, setReady] = createSignal(false)
  const [failed, setFailed] = createSignal(false)
  const [board, setBoard] = createSignal<URL>()
  const remote = () => instances().find(i => i.profile === profile())?.web
  let frame: HTMLIFrameElement | undefined
  let attempt = 0
  let timer: ReturnType<typeof setTimeout>
  async function refresh(id = profile()) {
    const current = ++attempt
    clearTimeout(timer)
    setProfile(id)
    setReady(false)
    setBoard(undefined)
    setFailed(false)
    try {
      const { instances } = await dubhiveSnapshot()
      if (current !== attempt) return
      setInstances(instances.map(i => ({ ...i, web: i.web ? teamOrigin(i.web) : null })))
      if (!instances.some(i => i.profile === id)) setProfile("embedded")
      if (remote() || !local) return
      const url = await launch(true)
      if (current !== attempt) return
      setBoard(url)
      timer = setTimeout(() => { if (!ready()) setFailed(true) }, 15000)
    } catch { if (current === attempt) setFailed(true) }
  }
  function receive(event: MessageEvent) {
    if (!frame || event.origin !== board()?.origin || event.source !== frame.contentWindow ||
        event.data?.type !== "dubhive:workspace") return
    const ok = event.data.status === "ready"
    if (ok || event.data.status === "signed-out") {
      setReady(ok)
      setFailed(!ok)
    }
  }
  window.addEventListener("message", receive)
  onCleanup(() => {
    ++attempt
    clearTimeout(timer)
    window.removeEventListener("message", receive)
  })
  void refresh()
  async function external(event: MouseEvent) {
    if (remote() && !isTauriEnvironment()) return
    event.preventDefault()
    const popup = !isTauriEnvironment() ? window.open("about:blank", "_blank") : null
    if (popup) popup.opener = null
    try {
      const url = remote() || (await launch(false)).href
      if (popup) popup.location.replace(url)
      else if (isTauriEnvironment()) await openExternalLink(url)
      else location.assign(url)
    } catch { popup?.close(); setFailed(true) }
  }
  return <section class="flex min-h-0 min-w-0 flex-1 flex-col bg-background" data-testid="dubhive-workspace">
    <header class="flex min-h-12 items-center gap-2 border-b px-3 text-sm">
      <Show when={props.menu}>
        <button ref={props.menuRef} class="p-2" aria-label={text("menu_4ce4cafd")} onClick={props.onMenu}>
          <PanelLeftOpen class="size-4" />
        </button>
      </Show>
      <Button variant="ghost" size="icon" aria-label={text("back_to_chat_5b8ac6b1")} data-testid="dubhive-back" onClick={props.onClose}><ArrowLeft class="size-4" /></Button>
      <select class="min-w-0 flex-1 truncate rounded-md border-0 bg-background p-2 text-sm font-medium" aria-label={text("dubhive_instance")}
        data-testid="dubhive-switch" value={profile()} onChange={e => void refresh(e.currentTarget.value)}>
        <For each={instances()}>{i => <option value={i.profile} selected={i.profile === profile()}>{i.web ? i.name : text("dubhive_local")}</option>}</For>
      </select>
      <Button variant="ghost" size="icon" aria-label={text("dubhive_binding")} data-testid="dubhive-manage" onClick={() => setSettings(true)}><SlidersHorizontal class="size-4" /></Button>
      <Button variant="ghost" size="icon" data-testid="dubhive-refresh" aria-label={text("refresh_aee88743")} onClick={() => void refresh()}><RotateCcw class="size-4" /></Button>
      <a class="p-2" href={remote() || "#"} target="_blank" rel="noopener noreferrer" aria-label={text("dubhive_external")} onClick={external}><ArrowUpRight class="size-4" /></a>
    </header>
    <Show when={settings()}><ProjectBinding onClose={() => {setSettings(false); void refresh()}} /></Show>
    <div class="relative min-h-0 flex-1">
      <Show when={!ready()}>
        <div class="absolute inset-0 flex flex-col items-center justify-center gap-4 overflow-auto p-6 text-center">
          <Kanban class="size-9 text-primary" />
          <h1 class="text-xl font-semibold">Dubhive</h1>
          <p class="max-w-sm text-sm leading-relaxed text-muted-foreground">
            {text(failed() ? "dubhive_unavailable" : remote() ? "dubhive_standalone" : local ? "loading_4927a53b" : "dubhive_local")}
          </p>
          <Show when={remote() || !local}>
            <a class="inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground"
              href={remote() || "#"} data-testid="dubhive-board" rel="noopener noreferrer" target="_blank" onClick={external}>
              {text("dubhive_external")}<ArrowUpRight class="size-4" />
            </a>
            <span class="text-xs text-muted-foreground">{remote()}</span>
          </Show>
        </div>
      </Show>
      <Show when={board()} keyed>{url =>
        <iframe ref={element => { frame = element }} data-testid="dubhive-frame" title={text("dubhive_board_title")}
          class={["absolute inset-0 size-full border-0", { invisible: !ready() }]}
          referrerpolicy="no-referrer" src={url.href} />
      }</Show>
    </div>
  </section>
}
